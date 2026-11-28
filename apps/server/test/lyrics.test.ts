import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { activeLine, parseLrc } from '@baes/core';
import { loadConfig } from '../src/config.js';
import { buildApp } from '../src/app.js';
import { lookupLyrics } from '../src/routes/lyrics.js';
import { writeFixtureLibrary } from './fixtures.js';

let app: FastifyInstance;
let musicDir: string;
let dataDir: string;
let owner = '';
let trackId = '';
const auth = () => ({ authorization: `Bearer ${owner}` });
const get = () =>
  app.inject({ method: 'GET', url: `/api/tracks/${trackId}/lyrics`, headers: auth() });
const put = (text: string) =>
  app.inject({
    method: 'PUT',
    url: `/api/tracks/${trackId}/lyrics`,
    headers: auth(),
    payload: { text },
  });

beforeAll(async () => {
  musicDir = await mkdtemp(path.join(tmpdir(), 'baes-lyrics-music-'));
  dataDir = await mkdtemp(path.join(tmpdir(), 'baes-lyrics-data-'));
  await writeFixtureLibrary(musicDir);
  app = await buildApp(
    loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: 'pglite:memory',
      DATA_DIR: dataDir,
      WEB_DIST: path.join(tmpdir(), 'baes-no-web-build'),
    }),
  );
  owner = (
    await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { username: 'owner', password: 'owner-password-1' },
    })
  ).json().token;
  await app.inject({
    method: 'POST',
    url: '/api/admin/roots',
    headers: auth(),
    payload: { path: musicDir },
  });
  await app.inject({ method: 'POST', url: '/api/admin/scan', headers: auth() });
  for (let i = 0; i < 100; i++) {
    const s = (
      await app.inject({ method: 'GET', url: '/api/admin/scan/status', headers: auth() })
    ).json();
    if (!s.running && s.finishedAt) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  trackId = (await app.inject({ method: 'GET', url: '/api/tracks', headers: auth() })).json()
    .tracks[0].id;
});

afterAll(async () => {
  await app.close();
  await rm(musicDir, { recursive: true, force: true });
  await rm(dataDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('lyrics', () => {
  it('says none when nothing is found, and takes pasted lyrics', async () => {
    expect((await get()).json()).toEqual({ synced: null, plain: null, source: 'none' });

    const lrc = '[00:01.50] first line\n[00:04.00] second line';
    expect((await put(lrc)).json()).toMatchObject({ synced: lrc, plain: null, source: 'manual' });
    expect((await get()).json()).toMatchObject({ synced: lrc, source: 'manual' });

    expect((await put('just words\nno timing')).json()).toMatchObject({
      synced: null,
      plain: 'just words\nno timing',
    });

    // Clearing goes back to looking them up.
    expect((await put('')).statusCode).toBe(204);
    expect((await get()).json().source).toBe('none');
  });

  it('only the owner can paste', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/tracks/${trackId}/lyrics`,
      payload: { text: 'x' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('unknown tracks are 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/tracks/00000000-0000-0000-0000-000000000000/lyrics',
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
  });

  it('looks up LRCLIB: exact match, then a search close in length', async () => {
    const song = { title: '808', artist: 'Lil Uzi Vert', album: null, durationSec: 200 };
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      if (url.includes('/get?')) return new Response('{}', { status: 404 });
      return Response.json([
        {
          trackName: '808 (live)',
          artistName: 'Lil Uzi Vert',
          duration: 260,
          instrumental: false,
          plainLyrics: 'wrong',
          syncedLyrics: '[00:01.00] wrong',
        },
        {
          trackName: '808',
          artistName: 'Lil Uzi Vert',
          duration: 201,
          instrumental: false,
          plainLyrics: 'right',
          syncedLyrics: '[00:01.00] right',
        },
      ]);
    });
    expect(await lookupLyrics(song)).toEqual({ synced: '[00:01.00] right', plain: 'right' });
    expect(calls[0]).toContain('track_name=808');
    expect(calls[0]).toContain('duration=200');

    // No artist: don't guess.
    expect(await lookupLyrics({ ...song, artist: null })).toBeNull();
  });
});

describe('LRC', () => {
  it('parses stamps, including repeated ones', () => {
    const lines = parseLrc('[ar: x]\n[00:01.5] a\n[00:03.25][00:10.00] chorus\nno stamp');
    expect(lines).toEqual([
      { time: 1.5, text: 'a' },
      { time: 3.25, text: 'chorus' },
      { time: 10, text: 'chorus' },
    ]);
    expect(activeLine(lines, 0)).toBe(-1);
    expect(activeLine(lines, 3.3)).toBe(1);
    expect(activeLine(lines, 99)).toBe(2);
  });
});
