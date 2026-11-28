import { useEffect, useMemo, useRef, useState } from 'react';
import { activeLine, parseLrc, type Lyrics } from '@baes/core';
import { useAuth } from './state';
import { usePlayer } from './player';

// ---- Lyrics: synced lines that follow the song (click one to jump there),
// plain text when that's all there is, and for the owner: paste lyrics, or
// sync them by tapping along. ----

const cache = new Map<string, Lyrics>();

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

export function LyricsView({ onClose }: { onClose: () => void }) {
  const { client, user } = useAuth();
  const { current, positionSec, seekTo, playing, toggle } = usePlayer();
  const owner = user?.role === 'owner';
  const id = current?.id ?? null;
  const [lyrics, setLyrics] = useState<Lyrics | null>(id ? (cache.get(id) ?? null) : null);
  const [error, setError] = useState(false);
  const [mode, setMode] = useState<'view' | 'edit' | 'sync'>('view');

  useEffect(() => {
    setMode('view');
    setError(false);
    if (!id) return;
    const hit = cache.get(id);
    setLyrics(hit ?? null);
    if (hit) return;
    let cancelled = false;
    client
      .lyrics(id)
      .then((l) => {
        cache.set(id, l);
        if (!cancelled) setLyrics(l);
      })
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [client, id]);

  const save = async (text: string) => {
    if (!id) return;
    const saved = await client.setLyrics(id, text);
    const next = saved ?? (await client.lyrics(id));
    cache.set(id, next);
    setLyrics(next);
    setMode('view');
  };

  if (!current) return null;

  let body: React.ReactNode;
  if (mode === 'edit') {
    body = (
      <LyricsEditor
        initial={lyrics?.synced ?? lyrics?.plain ?? ''}
        onCancel={() => setMode('view')}
        onSave={save}
      />
    );
  } else if (mode === 'sync') {
    body = (
      <TapSync
        text={
          lyrics?.plain ??
          (lyrics?.synced
            ? parseLrc(lyrics.synced)
                .map((l) => l.text)
                .join('\n')
            : '')
        }
        positionSec={positionSec}
        playing={playing}
        onPlay={toggle}
        onRestart={() => seekTo(0)}
        onCancel={() => setMode('view')}
        onSave={save}
      />
    );
  } else if (error) {
    body = <p className="lyrics-empty">Couldn't load lyrics.</p>;
  } else if (!lyrics) {
    body = <p className="lyrics-empty">Looking for lyrics…</p>;
  } else if (lyrics.synced) {
    body = <SyncedLines lrc={lyrics.synced} positionSec={positionSec} onSeek={seekTo} />;
  } else if (lyrics.plain) {
    body = (
      <div className="lyrics-plain">
        {lyrics.plain.split('\n').map((l, i) => (
          <p key={i}>{l || ' '}</p>
        ))}
      </div>
    );
  } else {
    body = (
      <p className="lyrics-empty">
        No lyrics found for this song.
        {owner && ' You can add them yourself.'}
      </p>
    );
  }

  return (
    <div className="lyrics-view">
      <div className="lyrics-head">
        <div className="lyrics-song">
          <div className="lyrics-title">{current.title}</div>
          <div className="muted small">{current.artistName ?? 'Unknown artist'}</div>
        </div>
        {owner && mode === 'view' && lyrics && (
          <>
            {(lyrics.plain || lyrics.synced) && (
              <button className="opt" onClick={() => setMode('sync')}>
                {lyrics.synced ? 'Re-sync' : 'Sync'}
              </button>
            )}
            <button className="opt" onClick={() => setMode('edit')}>
              {lyrics.synced || lyrics.plain ? 'Edit' : 'Add lyrics'}
            </button>
          </>
        )}
        <button className="opt" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="lyrics-body">{body}</div>
      {mode === 'view' && lyrics?.source === 'lrclib' && (
        <div className="lyrics-credit muted small">Lyrics from LRCLIB</div>
      )}
    </div>
  );
}

function SyncedLines({
  lrc,
  positionSec,
  onSeek,
}: {
  lrc: string;
  positionSec: number;
  onSeek: (sec: number) => void;
}) {
  const lines = useMemo(() => parseLrc(lrc), [lrc]);
  // A hair early, so the line lights up as it's sung rather than after.
  const at = activeLine(lines, positionSec + 0.25);
  const listRef = useRef<HTMLDivElement>(null);
  const userScrolledAt = useRef(0);

  useEffect(() => {
    // Leave the scroll alone for a few seconds after the user scrolls.
    if (Date.now() - userScrolledAt.current < 3000) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-i="${Math.max(0, at)}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [at]);

  return (
    <div
      className="lyrics-lines"
      ref={listRef}
      onWheel={() => (userScrolledAt.current = Date.now())}
      onTouchMove={() => (userScrolledAt.current = Date.now())}
    >
      {lines.map((l, i) => (
        <button
          key={i}
          data-i={i}
          className={`lyric${i === at ? ' now' : i < at ? ' past' : ''}`}
          onClick={() => onSeek(l.time)}
        >
          {l.text || '♪'}
        </button>
      ))}
    </div>
  );
}

function LyricsEditor({
  initial,
  onCancel,
  onSave,
}: {
  initial: string;
  onCancel: () => void;
  onSave: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <div className="lyrics-edit">
      <p className="muted small">
        Paste the lyrics, one line per line. Times like [01:23.45] at the start of lines make them
        follow the song. Or save plain lyrics and use Sync to tap along. Save empty to look them up
        again.
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        autoFocus
        spellCheck={false}
      />
      <div className="lyrics-actions">
        <button className="opt" onClick={onCancel}>
          Cancel
        </button>
        <button
          className="opt active"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onSave(text).finally(() => setBusy(false));
          }}
        >
          Save
        </button>
      </div>
    </div>
  );
}

/** Play the song and tap (or press Space) as each line starts. */
function TapSync({
  text,
  positionSec,
  playing,
  onPlay,
  onRestart,
  onCancel,
  onSave,
}: {
  text: string;
  positionSec: number;
  playing: boolean;
  onPlay: () => void;
  onRestart: () => void;
  onCancel: () => void;
  onSave: (text: string) => Promise<void>;
}) {
  const lines = useMemo(() => text.split('\n').filter((l) => l.trim()), [text]);
  const [times, setTimes] = useState<number[]>([]);
  const pos = useRef(positionSec);
  pos.current = positionSec;
  const next = times.length;
  const done = next >= lines.length;

  const tap = () => {
    if (!done) setTimes((t) => [...t, pos.current]);
  };
  const tapRef = useRef(tap);
  tapRef.current = tap;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        tapRef.current();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setTimes((t) => t.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    document
      .querySelector(`.tap-line[data-i="${next}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [next]);

  return (
    <div className="lyrics-sync">
      <p className="muted small">
        Play the song and tap <b>Next line</b> (or press Space) right as each line starts. Backspace
        undoes the last tap.
      </p>
      <div className="lyrics-actions">
        <button className="opt" onClick={onRestart}>
          From the start
        </button>
        <button className="opt" onClick={onPlay}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <button className="opt active" onClick={tap} disabled={done}>
          Next line
        </button>
      </div>
      <div className="lyrics-lines tap">
        {lines.map((l, i) => (
          <div
            key={i}
            data-i={i}
            className={`tap-line${i === next ? ' now' : i < next ? ' past' : ''}`}
          >
            <span className="tap-time">{times[i] !== undefined ? fmt(times[i]!) : ''}</span>
            {l}
          </div>
        ))}
      </div>
      <div className="lyrics-actions">
        <button className="opt" onClick={onCancel}>
          Cancel
        </button>
        <button className="opt" onClick={() => setTimes([])} disabled={!times.length}>
          Start over
        </button>
        <button
          className="opt active"
          disabled={!done}
          onClick={() => void onSave(lines.map((l, i) => `[${fmt(times[i]!)}] ${l}`).join('\n'))}
        >
          Save synced lyrics
        </button>
      </div>
    </div>
  );
}
