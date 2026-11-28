import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { albums, artists, lyrics, tracks } from '@baes/db';
import type { Lyrics } from '@baes/core';
import type { Database } from '../db.js';

/**
 * Lyrics: from LRCLIB (free, open, has time-synced lyrics) the first time a
 * song's lyrics are opened, cached in the `lyrics` table; the owner can paste
 * their own (unreleased songs won't be on any lyrics site).
 */
const LRCLIB = 'https://lrclib.net/api';
// LRCLIB asks clients to say who they are; kept generic.
const USER_AGENT = 'self-hosted-music-player/1.0';
/** "Found nothing" is retried after this long (lyrics get added over time). */
const RETRY_NONE_MS = 7 * 24 * 60 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 8000;

interface LrclibRecord {
  trackName: string;
  artistName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

const LRC_LINE = /^\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/m;

async function lrclib(path: string, params: Record<string, string>) {
  const res = await fetch(`${LRCLIB}${path}?${new URLSearchParams(params)}`, {
    headers: { 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`lrclib ${res.status}`);
  return (await res.json()) as unknown;
}

/** Best LRCLIB match for a song, or null. Throws when LRCLIB is unreachable. */
export async function lookupLyrics(song: {
  title: string;
  artist: string | null;
  album: string | null;
  durationSec: number;
}): Promise<{ synced: string | null; plain: string | null } | null> {
  if (!song.artist) return null; // a title alone matches too many songs
  const pick = (r: LrclibRecord) =>
    r.instrumental || (!r.syncedLyrics && !r.plainLyrics)
      ? null
      : { synced: r.syncedLyrics || null, plain: r.plainLyrics || null };

  // Exact match first (LRCLIB allows ±2s on duration).
  const exact = (await lrclib('/get', {
    track_name: song.title,
    artist_name: song.artist,
    ...(song.album ? { album_name: song.album } : {}),
    duration: String(Math.round(song.durationSec)),
  })) as LrclibRecord | null;
  if (exact) return pick(exact);

  // Then search, keeping results close in length (a different version of
  // the song would be out of sync).
  const found = ((await lrclib('/search', {
    track_name: song.title,
    artist_name: song.artist,
  })) ?? []) as LrclibRecord[];
  const close = found
    .filter((r) => Math.abs(r.duration - song.durationSec) <= 3)
    .sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics));
  for (const r of close) {
    const p = pick(r);
    if (p) return p;
  }
  return null;
}

const toLyrics = (row: {
  synced: string | null;
  plain: string | null;
  source: Lyrics['source'];
}): Lyrics => ({
  synced: row.synced,
  plain: row.plain,
  source: row.source,
});

const pasteBody = z.object({ text: z.string().max(100_000) });

export const lyricsRoutes: FastifyPluginAsync<{
  db: Database;
  lookup?: typeof lookupLyrics;
}> = async (app, opts) => {
  const { db } = opts;
  const lookup = opts.lookup ?? lookupLyrics;
  // One lookup per track at a time, however many people open it at once.
  const inFlight = new Map<string, Promise<Lyrics>>();

  async function fetchAndStore(trackId: string): Promise<Lyrics | null> {
    const [song] = await db
      .select({
        title: tracks.title,
        durationMs: tracks.durationMs,
        artist: artists.name,
        album: albums.title,
      })
      .from(tracks)
      .leftJoin(artists, eq(tracks.artistId, artists.id))
      .leftJoin(albums, eq(tracks.albumId, albums.id))
      .where(eq(tracks.id, trackId))
      .limit(1);
    if (!song) return null;
    const found = await lookup({
      title: song.title,
      artist: song.artist,
      album: song.album,
      durationSec: song.durationMs / 1000,
    });
    const row = {
      trackId,
      synced: found?.synced ?? null,
      plain: found?.plain ?? null,
      source: (found ? 'lrclib' : 'none') as Lyrics['source'],
      updatedAt: new Date(),
    };
    await db.insert(lyrics).values(row).onConflictDoUpdate({ target: lyrics.trackId, set: row });
    return toLyrics(row);
  }

  app.get('/api/tracks/:id/lyrics', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      return reply.code(404).send({ error: 'not_found', message: 'Track not found' });
    }
    const [cached] = await db.select().from(lyrics).where(eq(lyrics.trackId, id)).limit(1);
    const stale =
      cached?.source === 'none' && Date.now() - cached.updatedAt.getTime() > RETRY_NONE_MS;
    if (cached && !stale) return toLyrics(cached);

    let job = inFlight.get(id);
    if (!job) {
      job = fetchAndStore(id)
        .then((l) => l ?? Promise.reject(new Error('not_found')))
        .finally(() => inFlight.delete(id));
      inFlight.set(id, job);
    }
    try {
      return await job;
    } catch (err) {
      if ((err as Error).message === 'not_found') {
        return reply.code(404).send({ error: 'not_found', message: 'Track not found' });
      }
      req.log.warn({ err }, 'lyrics lookup failed');
      // Don't cache a network failure; say "none" for now and try again next time.
      return cached ? toLyrics(cached) : { synced: null, plain: null, source: 'none' };
    }
  });

  // Paste lyrics (LRC timestamps make them synced). Empty text goes back to
  // looking them up automatically.
  app.put('/api/tracks/:id/lyrics', { preHandler: app.requireOwner }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = pasteBody.safeParse(req.body);
    if (!body.success || !z.string().uuid().safeParse(id).success) {
      return reply.code(400).send({ error: 'bad_request', message: 'text' });
    }
    const [track] = await db
      .select({ id: tracks.id })
      .from(tracks)
      .where(eq(tracks.id, id))
      .limit(1);
    if (!track) return reply.code(404).send({ error: 'not_found', message: 'Track not found' });

    const text = body.data.text.replace(/\r\n?/g, '\n').trim();
    if (!text) {
      await db.delete(lyrics).where(eq(lyrics.trackId, id));
      return reply.code(204).send();
    }
    const synced = LRC_LINE.test(text);
    const row = {
      trackId: id,
      synced: synced ? text : null,
      plain: synced ? null : text,
      source: 'manual' as const,
      updatedAt: new Date(),
    };
    await db.insert(lyrics).values(row).onConflictDoUpdate({ target: lyrics.trackId, set: row });
    return toLyrics(row);
  });
};
