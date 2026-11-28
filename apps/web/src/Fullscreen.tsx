import { useEffect, useRef, useState } from 'react';
import { formatSeconds, useAuth } from './state';
import { usePlayer } from './player';
import { loadTheme } from './theme';
import { SpeakerVisualizer } from './visualizer';
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon, ShuffleIcon } from './player-icons';

/** Average color of a region of the cover, sampled via canvas. */
function sampleColors(img: HTMLImageElement): string[] {
  const canvas = document.createElement('canvas');
  const size = 48;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return ['#3a2f5c', '#1c4a5e', '#5c2f45'];
  ctx.drawImage(img, 0, 0, size, size);
  const regions: [number, number][] = [
    [0, 0],
    [size / 2, 0],
    [0, size / 2],
    [size / 2, size / 2],
  ];
  const colors: string[] = [];
  for (const [rx, ry] of regions) {
    const data = ctx.getImageData(rx, ry, size / 2, size / 2).data;
    let r = 0,
      g = 0,
      b = 0,
      n = 0;
    for (let i = 0; i < data.length; i += 16) {
      r += data[i]!;
      g += data[i + 1]!;
      b += data[i + 2]!;
      n++;
    }
    const boost = (v: number) => Math.min(255, Math.round((v / n) * 1.25));
    colors.push(`rgb(${boost(r)}, ${boost(g)}, ${boost(b)})`);
  }
  return colors;
}

export function FullscreenPlayer({ onClose }: { onClose: () => void }) {
  const { client } = useAuth();
  const {
    current,
    playing,
    positionSec,
    durationSec,
    shuffle,
    toggleShuffle,
    toggle,
    next,
    previous,
    seekTo,
  } = usePlayer();
  const [colors, setColors] = useState<string[]>(['#3a2f5c', '#1c4a5e', '#5c2f45', '#2f5c3a']);
  const [dragSec, setDragSec] = useState<number | null>(null);
  const fsStyle = loadTheme().fsStyle;
  const rootRef = useRef<HTMLDivElement>(null);
  const { getLevel, getSpectrum } = usePlayer();
  const particlesRef = useRef<HTMLCanvasElement>(null);
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

  // NCS-style reactivity: pump the smoothed audio level into a CSS variable.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      rootRef.current?.style.setProperty('--level', getLevel().toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [getLevel]);

  const artSrc = current?.artUrl ? client.mediaUrl(current.artUrl) : null;

  useEffect(() => {
    if (!artSrc) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        setColors(sampleColors(img));
      } catch {
        // canvas tainted or decode issue — keep defaults
      }
    };
    img.src = artSrc;
  }, [artSrc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === ' ') {
        e.preventDefault();
        toggle();
      }
      if (e.key === 'ArrowRight') seekTo(Math.min(positionSec + 10, durationSec));
      if (e.key === 'ArrowLeft') seekTo(Math.max(positionSec - 10, 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, toggle, seekTo, positionSec, durationSec]);

  if (!current) return null;
  const shown = dragSec ?? positionSec;

  return (
    <div ref={rootRef} className={`fs fs-style-${fsStyle}`} onDoubleClick={onClose}>
      <div className="fs-bg" aria-hidden>
        {fsStyle !== 'minimal' &&
          fsStyle !== 'speaker' &&
          colors.map((c, i) => (
            <div key={i} className={`fs-blob fs-blob-${i}`} style={{ background: c }} />
          ))}
        {fsStyle === 'aurora' && <div className="fs-sheen" />}
        {fsStyle === 'pulse' && playing && (
          <div className="fs-pulse" style={{ background: colors[0] }} />
        )}
        {fsStyle === 'minimal' && (
          <div
            className="fs-minimal-grad"
            style={{
              background: `radial-gradient(ellipse at 50% 30%, ${colors[0]} 0%, transparent 65%)`,
            }}
          />
        )}
      </div>

      {fsStyle === 'speaker' && <canvas ref={particlesRef} className="viz-particles" aria-hidden />}

      <button className="fs-close" onClick={onClose} title="Exit fullscreen (Esc)">
        ✕
      </button>

      <div className="fs-center">
        {fsStyle === 'speaker' ? (
          <SpeakerVisualizer
            particlesRef={particlesRef}
            artSrc={current.artUrl ? client.artUrl(current.artUrl, 640) : null}
            color={accent || '#8ab4ff'}
            playing={playing}
            getSpectrum={getSpectrum}
            getLevel={getLevel}
          />
        ) : artSrc ? (
          <img className={`fs-art${playing ? '' : ' paused'}`} src={artSrc} alt="" />
        ) : (
          <div className="fs-art fs-art-empty">♪</div>
        )}
        <div className="fs-title">{current.title}</div>
        <div className="fs-artist">
          {current.artistName ?? 'Unknown artist'}
          {current.albumTitle ? ` — ${current.albumTitle}` : ''}
        </div>

        <div className="fs-progress">
          <span>{formatSeconds(shown)}</span>
          <input
            className="fs-seek"
            type="range"
            min={0}
            max={Math.max(durationSec, 1)}
            step={0.5}
            value={Math.min(shown, durationSec || shown)}
            onChange={(e) => setDragSec(Number(e.target.value))}
            onPointerUp={() => {
              if (dragSec != null) seekTo(dragSec);
              setDragSec(null);
            }}
          />
          <span>{formatSeconds(durationSec)}</span>
        </div>

        <div className="fs-controls">
          <button
            onClick={toggleShuffle}
            style={{ color: shuffle ? 'var(--accent)' : undefined }}
            title="Shuffle"
            aria-label="Shuffle"
            aria-pressed={shuffle}
          >
            <ShuffleIcon size={22} />
          </button>
          <button onClick={previous} title="Previous" aria-label="Previous">
            <PreviousIcon size={26} />
          </button>
          <button
            className="fs-play"
            onClick={toggle}
            title="Play/pause"
            aria-label="Play or pause"
          >
            {playing ? <PauseIcon size={24} /> : <PlayIcon size={24} />}
          </button>
          <button onClick={next} title="Next" aria-label="Next">
            <NextIcon size={26} />
          </button>
          {/* Balances shuffle so play sits in the middle. */}
          <span className="fs-spacer" aria-hidden />
        </div>
      </div>
    </div>
  );
}
