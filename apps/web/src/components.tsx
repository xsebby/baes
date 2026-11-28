import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  activeTuning,
  TUNINGS,
  type PlaylistSummary,
  type Track,
  type TrackPatch,
} from '@baes/core';
import { formatSeconds, formatDuration, useAuth } from './state';
import { usePlayer } from './player';
import { ContextMenu, ShareModal, type MenuItem } from './menu';
import {
  DevicesIcon,
  LyricsIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  ShuffleIcon,
} from './player-icons';

// ---- likes ----

interface LikesState {
  likedIds: Set<string>;
  toggleLike: (trackId: string) => void;
}

const LikesContext = createContext<LikesState | null>(null);

export function LikesProvider({ children }: { children: React.ReactNode }) {
  const { client } = useAuth();
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    client
      .listLikedTrackIds()
      .then((r) => setLikedIds(new Set(r.trackIds)))
      .catch(() => {});
  }, [client]);

  const toggleLike = useCallback(
    (trackId: string) => {
      setLikedIds((prev) => {
        const next = new Set(prev);
        if (next.has(trackId)) {
          next.delete(trackId);
          client.unlikeTrack(trackId).catch(() => {});
        } else {
          next.add(trackId);
          client.likeTrack(trackId).catch(() => {});
        }
        return next;
      });
    },
    [client],
  );

  return <LikesContext.Provider value={{ likedIds, toggleLike }}>{children}</LikesContext.Provider>;
}

export function useLikes(): LikesState {
  const ctx = useContext(LikesContext);
  if (!ctx) throw new Error('useLikes outside provider');
  return ctx;
}

// ---- track row ----

export function TrackRow({
  track,
  queue,
  onAddToPlaylist,
  onEdit,
  trailing,
}: {
  track: Track;
  queue: Track[];
  onAddToPlaylist: (track: Track) => void;
  onEdit?: (track: Track) => void;
  trailing?: React.ReactNode;
}) {
  const { client, user } = useAuth();
  const { playTrack, current } = usePlayer();
  const { likedIds, toggleLike } = useLikes();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [sharing, setSharing] = useState(false);
  const closeMenu = useCallback(() => setMenu(null), []);
  const active = current?.id === track.id;
  const liked = likedIds.has(track.id);

  const menuItems: MenuItem[] = [
    { label: 'Add to playlist…', onSelect: () => onAddToPlaylist(track) },
    { label: liked ? 'Remove from liked' : 'Like', onSelect: () => toggleLike(track.id) },
    ...(user?.role === 'owner' ? [{ label: 'Share…', onSelect: () => setSharing(true) }] : []),
    ...(user?.canDownload
      ? [
          {
            label: 'Download',
            onSelect: () => {
              window.location.href = `${client.mediaUrl(track.streamUrl)}&download=1`;
            },
          },
        ]
      : []),
    ...(onEdit ? [{ label: 'Edit details…', onSelect: () => onEdit(track) }] : []),
  ];

  return (
    <div
      className={`track-row${menu ? ' menu-open' : ''}`}
      onClick={() => playTrack(track, queue)}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {track.artUrl ? (
        <img className="art" src={client.artUrl(track.artUrl, 160)} alt="" />
      ) : (
        <div className="art">♪</div>
      )}
      <div className="meta">
        <div className={`title${active ? ' active' : ''}`}>{track.title}</div>
        <div className="sub">
          {track.artistName ?? 'Unknown artist'}
          {track.albumTitle ? ` · ${track.albumTitle}` : ''}
        </div>
      </div>
      <button
        className={`rowbtn${liked ? ' liked' : ''}`}
        title={liked ? 'Unlike' : 'Like'}
        onClick={(e) => {
          e.stopPropagation();
          toggleLike(track.id);
        }}
      >
        {liked ? '♥' : '♡'}
      </button>
      <button
        className="rowbtn"
        title="Add to playlist"
        onClick={(e) => {
          e.stopPropagation();
          onAddToPlaylist(track);
        }}
      >
        +
      </button>
      {onEdit && (
        <button
          className="rowbtn"
          title="Edit metadata"
          onClick={(e) => {
            e.stopPropagation();
            onEdit(track);
          }}
        >
          ✎
        </button>
      )}
      <div className="dur">{formatDuration(track.durationMs)}</div>
      {trailing}
      <button
        className="rowbtn more"
        title="More"
        aria-label="More options"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setMenu(menu ? null : { x: r.right - 200, y: r.bottom + 4 });
        }}
      >
        ⋯
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={closeMenu} />}
      {sharing && (
        <ShareModal
          target={{ kind: 'track', id: track.id, title: track.title }}
          onClose={() => setSharing(false)}
        />
      )}
    </div>
  );
}

// ---- add-to-playlist modal ----

export function AddToPlaylistModal({ track, onClose }: { track: Track; onClose: () => void }) {
  const { client } = useAuth();
  const [playlists, setPlaylists] = useState<PlaylistSummary[] | null>(null);
  const [title, setTitle] = useState('');

  useEffect(() => {
    client
      .listPlaylists()
      .then((r) => setPlaylists(r.playlists.filter((p) => p.source === 'local')))
      .catch(() => setPlaylists([]));
  }, [client]);

  async function addTo(playlistId: string) {
    await client.addToPlaylist(playlistId, track.id);
    onClose();
  }

  async function createAndAdd() {
    if (!title.trim()) return;
    const { playlist } = await client.createPlaylist(title.trim());
    await client.addToPlaylist(playlist.id, track.id);
    onClose();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>
          Add <span className="muted">“{track.title}”</span> to…
        </h3>
        <input
          placeholder="New playlist name…"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && createAndAdd()}
        />
        {title.trim() && (
          <div className="row" onClick={createAndAdd}>
            <span style={{ color: 'var(--accent)' }}>＋ Create “{title.trim()}” and add</span>
          </div>
        )}
        {playlists === null ? (
          <div className="muted small">Loading…</div>
        ) : (
          playlists.map((p) => (
            <div key={p.id} className="row" onClick={() => addTo(p.id)}>
              <span>{p.title}</span>
              <span className="muted small" style={{ marginLeft: 'auto' }}>
                {p.trackCount}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ---- bottom player bar ----

export function PlayerBar({
  onExpand,
  onLyrics,
  lyricsOpen = false,
}: {
  onExpand?: () => void;
  onLyrics?: () => void;
  lyricsOpen?: boolean;
}) {
  const { client } = useAuth();
  const {
    current,
    playing,
    positionSec,
    durationSec,
    volume,
    rate,
    preservePitch,
    shuffle,
    toggleShuffle,
    toggle,
    next,
    previous,
    seekTo,
    setVolume,
    setRate,
    setPreservePitch,
    devices,
    selfId,
    activeDevice,
    transferTo,
    canPickSpeaker,
    pickSpeaker,
    bassBoost,
    setBassBoost,
  } = usePlayer();
  const { likedIds, toggleLike } = useLikes();
  const [dragSec, setDragSec] = useState<number | null>(null);
  const [showSpeed, setShowSpeed] = useState(false);
  const [showDevices, setShowDevices] = useState(false);

  if (!current) return null;
  const elsewhere = activeDevice && activeDevice.id !== selfId ? activeDevice : null;
  const shown = dragSec ?? positionSec;
  const tuning = activeTuning(rate, preservePitch);
  const liked = likedIds.has(current.id);

  return (
    <div className="playerbar">
      <div className="now">
        {current.artUrl ? (
          <img src={client.artUrl(current.artUrl, 160)} alt="" />
        ) : (
          <div className="art">♪</div>
        )}
        <div className="meta" style={{ minWidth: 0 }}>
          <div className="title" style={{ fontSize: 14, fontWeight: 600 }}>
            {current.title}
          </div>
          <div className="sub muted small">{current.artistName ?? 'Unknown artist'}</div>
          {elsewhere && <div className="playing-on">Playing on {elsewhere.name}</div>}
        </div>
        <button
          className={`rowbtn${liked ? ' liked' : ''}`}
          style={{ visibility: 'visible' }}
          onClick={() => toggleLike(current.id)}
        >
          {liked ? '♥' : '♡'}
        </button>
      </div>

      <div className="center">
        <div className="controls">
          <button
            onClick={toggleShuffle}
            title="Shuffle"
            aria-label="Shuffle"
            aria-pressed={shuffle}
            style={{ color: shuffle ? 'var(--accent)' : undefined }}
          >
            <ShuffleIcon size={18} />
          </button>
          <button onClick={previous} title="Previous" aria-label="Previous">
            <PreviousIcon size={20} />
          </button>
          <button className="play" onClick={toggle} title="Play/pause" aria-label="Play or pause">
            {playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
          </button>
          <button onClick={next} title="Next" aria-label="Next">
            <NextIcon size={20} />
          </button>
        </div>
        <div className="scrub">
          <span className="t">{formatSeconds(shown)}</span>
          <input
            type="range"
            min={0}
            max={Math.max(durationSec, 1)}
            step={0.5}
            value={Math.min(shown, durationSec || shown)}
            onChange={(e) => setDragSec(Number(e.target.value))}
            onMouseUp={() => {
              if (dragSec != null) seekTo(dragSec);
              setDragSec(null);
            }}
          />
          <span className="t" style={{ textAlign: 'right' }}>
            {formatSeconds(durationSec)}
          </span>
        </div>
      </div>

      <div className="right">
        {onLyrics && (
          <button
            className="rowbtn"
            style={{ visibility: 'visible', color: lyricsOpen ? 'var(--accent)' : undefined }}
            title="Lyrics"
            aria-label="Lyrics"
            aria-pressed={lyricsOpen}
            onClick={onLyrics}
          >
            <LyricsIcon size={18} />
          </button>
        )}
        <div style={{ position: 'relative' }}>
          <button
            className="rowbtn"
            style={{ visibility: 'visible', color: elsewhere ? 'var(--accent)' : undefined }}
            title="Devices"
            aria-label="Devices"
            onClick={() => setShowDevices((v) => !v)}
          >
            <DevicesIcon size={18} />
          </button>
          {showDevices && (
            <div className="devices-pop">
              <div className="muted small" style={{ marginBottom: 8 }}>
                Play on
              </div>
              {[...devices]
                .sort((a, b) => (a.id === selfId ? -1 : b.id === selfId ? 1 : 0))
                .map((d) => {
                  const on = (activeDevice?.id ?? selfId) === d.id;
                  return (
                    <button
                      key={d.id}
                      className={`device-row${on ? ' active' : ''}`}
                      onClick={() => {
                        transferTo(d.id);
                        setShowDevices(false);
                      }}
                    >
                      <span className="device-kind">
                        {d.kind === 'desktop' ? '🖥' : d.kind === 'phone' ? '📱' : '🌐'}
                      </span>
                      <span className="device-text">
                        <span className="device-name">
                          {d.id === selfId
                            ? `This ${d.kind === 'desktop' ? 'app' : 'browser'}`
                            : d.name}
                        </span>
                        {d.state?.track && d.id !== selfId && (
                          <span className="device-now">
                            {d.state.playing ? 'Playing' : 'Paused'} · {d.state.track.title}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              {devices.length <= 1 && (
                <div className="muted small" style={{ marginTop: 6, lineHeight: 1.4 }}>
                  Open bæs on another computer or in the desktop app and it shows up here.
                </div>
              )}
              {canPickSpeaker && !elsewhere && (
                <button
                  className="device-row"
                  onClick={() => {
                    pickSpeaker();
                    setShowDevices(false);
                  }}
                >
                  <span className="device-kind">🔈</span>
                  <span className="device-text">
                    <span className="device-name">AirPlay or Cast speaker…</span>
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
        <div style={{ position: 'relative' }}>
          <button
            className="rowbtn"
            style={{ visibility: 'visible', fontVariantNumeric: 'tabular-nums' }}
            title="Speed & pitch"
            onClick={() => setShowSpeed((v) => !v)}
          >
            {tuning && tuning.hz !== 440
              ? `${tuning.hz} Hz`
              : `${rate.toFixed(2).replace(/0$/, '')}×`}
          </button>
          {showSpeed && (
            <div className="speed-pop">
              <div className="sp-head">
                <span className="muted small">Playback speed</span>
                <span className="sp-value">{rate.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={1.5}
                step={0.05}
                value={rate}
                onChange={(e) => setRate(Number(e.target.value))}
              />
              <div style={{ display: 'flex', gap: 6, margin: '8px 0' }}>
                {[0.8, 0.9, 1, 1.15, 1.25].map((r) => (
                  <button
                    key={r}
                    className={`opt${rate === r ? ' active' : ''}`}
                    style={{ padding: '3px 8px', fontSize: 12 }}
                    onClick={() => setRate(r)}
                  >
                    {r}×
                  </button>
                ))}
              </div>
              <div className="sp-mode">
                <button
                  className={`opt${preservePitch ? ' active' : ''}`}
                  onClick={() => setPreservePitch(true)}
                >
                  Keep pitch
                </button>
                <button
                  className={`opt${!preservePitch ? ' active' : ''}`}
                  onClick={() => setPreservePitch(false)}
                >
                  Slowed / sped
                </button>
              </div>
              <div className="sp-semi">
                <span className="muted small">Semitones</span>
                <div className="sp-semi-ctl">
                  <button
                    className="opt"
                    onClick={() => {
                      const semis = Math.round(12 * Math.log2(rate)) - 1;
                      if (semis < -7) return;
                      setPreservePitch(false);
                      setRate(Number(Math.pow(2, semis / 12).toFixed(4)));
                    }}
                  >
                    −
                  </button>
                  <span className="sp-semi-val">
                    {(() => {
                      const s = Math.round(12 * Math.log2(rate));
                      return `${s > 0 ? '+' : ''}${s} st`;
                    })()}
                  </span>
                  <button
                    className="opt"
                    onClick={() => {
                      const semis = Math.round(12 * Math.log2(rate)) + 1;
                      if (semis > 7) return;
                      setPreservePitch(false);
                      setRate(Number(Math.pow(2, semis / 12).toFixed(4)));
                    }}
                  >
                    ＋
                  </button>
                </div>
              </div>
              {!elsewhere && (
                <div className="sp-bass">
                  <span className="muted small">Bass boost</span>
                  <div className="sp-mode">
                    {[
                      [0, 'Off'],
                      [4, 'Low'],
                      [8, 'Mid'],
                      [12, 'High'],
                    ].map(([db, label]) => (
                      <button
                        key={db}
                        className={`opt${bassBoost === db ? ' active' : ''}`}
                        onClick={() => setBassBoost(db as number)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="sp-tuning">
                <span className="muted small">Tuning</span>
                <div className="sp-tuning-grid">
                  {TUNINGS.map((t) => (
                    <button
                      key={t.hz}
                      className={`opt${tuning?.hz === t.hz ? ' active' : ''}`}
                      onClick={() => {
                        setPreservePitch(t.hz === 440);
                        setRate(t.rate);
                      }}
                    >
                      <span className="sp-hz">{t.hz} Hz</span>
                      <span className="sp-name">{t.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
        {onExpand && (
          <button
            className="rowbtn"
            style={{ visibility: 'visible', fontSize: 17 }}
            title="Fullscreen"
            onClick={onExpand}
          >
            ⛶
          </button>
        )}
        <span className="muted small">🔊</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
        />
      </div>
    </div>
  );
}

// ---- edit-track modal ----

export function EditTrackModal({
  track,
  onClose,
  onSaved,
}: {
  track: Track;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useAuth();
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(track.artistName ?? '');
  const [album, setAlbum] = useState(track.albumTitle ?? '');
  const [busy, setBusy] = useState(false);

  async function save() {
    if (busy) return;
    setBusy(true);
    const patch: TrackPatch = {};
    if (title.trim() && title.trim() !== track.title) patch.title = title.trim();
    if (artist.trim() !== (track.artistName ?? '')) patch.artistName = artist.trim() || null;
    if (album.trim() !== (track.albumTitle ?? '')) patch.albumTitle = album.trim() || null;
    try {
      await client.updateTrack(track.id, patch);
      onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Edit track</h3>
        <label className="muted small">Title</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
        <label className="muted small">Artist</label>
        <input
          value={artist}
          placeholder="Unknown artist"
          onChange={(e) => setArtist(e.target.value)}
        />
        <label className="muted small">Album</label>
        <input value={album} placeholder="No album" onChange={(e) => setAlbum(e.target.value)} />
        <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
          <button className="primary" disabled={busy || !title.trim()} onClick={save}>
            Save
          </button>
          <button className="iconbtn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="iconbtn"
            style={{ marginLeft: 'auto', color: 'var(--danger)' }}
            disabled={busy}
            onClick={async () => {
              if (!confirm(`Delete “${track.title}” from the library?`)) return;
              setBusy(true);
              try {
                const res = await client.deleteTrack(track.id);
                if (res.note) alert(res.note);
                onSaved();
                onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}
