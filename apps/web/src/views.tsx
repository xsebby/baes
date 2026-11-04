import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AlbumTracklist,
  ImportEraPreviewItem,
  ImportJob,
  ImportPreviewItem,
  SpotifyStatus,
  AlbumDetail,
  AlbumSummary,
  ArtistDetail,
  ArtistSummary,
  LibraryRoot,
  PlaylistDetail,
  PlaylistSummary,
  ScanStatus,
  Track,
} from '@baes/core';
import { formatDuration, useAuth } from './state';
import { usePlayer } from './player';
import { EditTrackModal, TrackRow } from './components';
import { ShareModal, SharedLinksSection } from './menu';
import { go } from './routes';

export type View =
  | { type: 'library' }
  | { type: 'album'; id: string }
  | { type: 'artist'; id: string }
  | { type: 'playlist'; id: string }
  | { type: 'liked' }
  | { type: 'admin' };

interface ViewProps {
  navigate: (v: View) => void;
  onAddToPlaylist: (t: Track) => void;
}

// ---- login ----

export function Login({ onBack }: { onBack?: () => void } = {}) {
  const { signIn, client } = useAuth();
  // Only a brand-new server offers owner setup; otherwise it's just sign-in.
  const [needsSetup, setNeedsSetup] = useState(false);
  useEffect(() => {
    client
      .authStatus()
      .then((s) => {
        setNeedsSetup(s.needsSetup);
        if (s.needsSetup) setSetup(true);
      })
      .catch(() => {});
  }, [client]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(username.trim(), password, setup);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <h1>bæs</h1>
        <p>{setup ? 'Create the owner account' : 'Sign in to your library'}</p>
        <input
          placeholder="Username"
          value={username}
          autoCapitalize="none"
          onChange={(e) => setUsername(e.target.value)}
        />
        <input
          placeholder="Password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy || username.length < 2 || password.length < 10}>
          {setup ? 'Create & sign in' : 'Sign in'}
        </button>
        {needsSetup && (
          <button type="button" className="toggle" onClick={() => setSetup((v) => !v)}>
            {setup ? 'Already set up? Sign in' : 'Fresh server? Create owner account'}
          </button>
        )}
        {onBack && (
          <button type="button" className="toggle" onClick={onBack}>
            ← Back
          </button>
        )}
      </form>
    </div>
  );
}

// ---- library (segments) ----

export type Segment = 'songs' | 'albums' | 'artists' | 'playlists';

export function LibraryView({
  navigate,
  onAddToPlaylist,
  query,
  segment,
  setSegment,
}: ViewProps & {
  query: string;
  segment: Segment;
  setSegment: (s: Segment) => void;
}) {
  const { client } = useAuth();
  const [tracks, setTracks] = useState<Track[]>([]);
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [artists, setArtists] = useState<ArtistSummary[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [editTrack, setEditTrack] = useState<Track | null>(null);
  const [newPlaylistOpen, setNewPlaylistOpen] = useState(false);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    async (q: string) => {
      try {
        const [t, al, ar, pl] = await Promise.all([
          client.listTracks({ q: q || undefined, limit: 500 }),
          client.listAlbums(),
          client.listArtists(),
          client.listPlaylists(),
        ]);
        setTracks(t.tracks);
        setAlbums(al.albums);
        setArtists(ar.artists);
        setPlaylists(pl.playlists);
      } finally {
        setLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(query), query ? 250 : 0);
  }, [query, load]);

  return (
    <>
      <div className="segments">
        {(['songs', 'albums', 'artists', 'playlists'] as const).map((s) => (
          <button
            key={s}
            className={`segment${segment === s ? ' active' : ''}`}
            onClick={() => setSegment(s)}
          >
            {s[0]!.toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>
      <div className="content">
        {loading ? (
          <div className="empty">Loading…</div>
        ) : segment === 'songs' ? (
          tracks.length === 0 ? (
            <div className="empty">{query ? 'No matches' : 'No music yet — scan in Admin'}</div>
          ) : (
            <>
              <div className="list-tools">
                <span className="muted small">{tracks.length} tracks</span>
                <button
                  className={`segment${selectMode ? ' active' : ''}`}
                  onClick={() => {
                    setSelectMode((v) => !v);
                    setSelected(new Set());
                  }}
                >
                  {selectMode ? 'Done' : 'Select'}
                </button>
              </div>
              {tracks.map((t) =>
                selectMode ? (
                  <div
                    key={t.id}
                    className={`track-row selectable${selected.has(t.id) ? ' selected' : ''}`}
                    onClick={() => toggleSelected(t.id)}
                  >
                    <div className={`checkbox${selected.has(t.id) ? ' checked' : ''}`}>
                      {selected.has(t.id) ? '✓' : ''}
                    </div>
                    <div className="meta">
                      <div className="title">{t.title}</div>
                      <div className="sub">{t.artistName ?? 'Unknown artist'}</div>
                    </div>
                    <div className="dur">{formatDuration(t.durationMs)}</div>
                  </div>
                ) : (
                  <TrackRow
                    key={t.id}
                    track={t}
                    queue={tracks}
                    onAddToPlaylist={onAddToPlaylist}
                    onEdit={setEditTrack}
                  />
                ),
              )}
            </>
          )
        ) : segment === 'albums' ? (
          <div className="album-grid">
            {albums.map((a) => (
              <div
                key={a.id}
                className="album-card"
                onClick={() => navigate({ type: 'album', id: a.id })}
              >
                {a.artUrl ? (
                  <img className="cover" src={client.artUrl(a.artUrl, 640)} alt="" />
                ) : (
                  <div className="cover">◎</div>
                )}
                <div className="t">{a.title}</div>
                <div className="s">
                  {a.artistName ?? 'Unknown'} · {a.trackCount}
                </div>
              </div>
            ))}
          </div>
        ) : segment === 'artists' ? (
          artists.map((a) => (
            <div
              key={a.id}
              className="list-row"
              onClick={() => navigate({ type: 'artist', id: a.id })}
            >
              <div className="bubble">◉</div>
              <div className="name">{a.name}</div>
              <div className="count">{a.trackCount} tracks</div>
            </div>
          ))
        ) : (
          <>
            <div className="list-row" onClick={() => navigate({ type: 'liked' })}>
              <div className="bubble" style={{ color: 'var(--heart)' }}>
                ♥
              </div>
              <div className="name">Liked songs</div>
            </div>
            <div className="list-row" onClick={() => setNewPlaylistOpen(true)}>
              <div className="bubble" style={{ color: 'var(--accent)' }}>
                ＋
              </div>
              <div className="name" style={{ color: 'var(--accent)' }}>
                New playlist…
              </div>
            </div>
            {playlists.map((p) => (
              <div
                key={p.id}
                className="list-row"
                onClick={() => navigate({ type: 'playlist', id: p.id })}
              >
                {p.artUrl ? (
                  <img
                    className="bubble"
                    style={{ borderRadius: 8, objectFit: 'cover' }}
                    src={client.artUrl(p.artUrl, 640)}
                    alt=""
                  />
                ) : (
                  <div className="bubble">☰</div>
                )}
                <div className="name">{p.title}</div>
                <div className="count">{p.trackCount} tracks</div>
              </div>
            ))}
          </>
        )}
      </div>
      {selectMode && selected.size > 0 && (
        <div className="select-bar">
          <span>
            {selected.size} selected
            {deleting ? ' — deleting…' : ''}
          </span>
          <button className="iconbtn" onClick={() => setSelected(new Set(tracks.map((t) => t.id)))}>
            All
          </button>
          <button
            className="primary danger"
            disabled={deleting}
            onClick={async () => {
              if (!confirm(`Delete ${selected.size} track(s) from the library?`)) return;
              setDeleting(true);
              try {
                let externalNote = false;
                for (const id of selected) {
                  const res = await client.deleteTrack(id).catch(() => null);
                  if (res && !res.deletedFile) externalNote = true;
                }
                if (externalNote) {
                  alert(
                    'Some tracks live in your own music folders — they were removed from the library, but the files remain and a future rescan will re-add them unless you delete the files at the source.',
                  );
                }
                setSelected(new Set());
                setSelectMode(false);
                void load(query);
              } finally {
                setDeleting(false);
              }
            }}
          >
            Delete
          </button>
        </div>
      )}
      {editTrack && (
        <EditTrackModal
          track={editTrack}
          onClose={() => setEditTrack(null)}
          onSaved={() => load(query)}
        />
      )}
      {newPlaylistOpen && (
        <div className="modal-backdrop" onClick={() => setNewPlaylistOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>New playlist</h3>
            <input
              autoFocus
              placeholder="Playlist name"
              value={newPlaylistTitle}
              onChange={(e) => setNewPlaylistTitle(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key === 'Enter' && newPlaylistTitle.trim()) {
                  await client.createPlaylist(newPlaylistTitle.trim());
                  setNewPlaylistTitle('');
                  setNewPlaylistOpen(false);
                  void load(query);
                }
              }}
            />
            <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
              <button
                className="primary"
                disabled={!newPlaylistTitle.trim()}
                onClick={async () => {
                  await client.createPlaylist(newPlaylistTitle.trim());
                  setNewPlaylistTitle('');
                  setNewPlaylistOpen(false);
                  void load(query);
                }}
              >
                Create
              </button>
              <button className="iconbtn" onClick={() => setNewPlaylistOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ---- detail views ----

function DetailShell({
  navigate,
  children,
}: {
  navigate: (v: View) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="content">
      <button className="backbtn" onClick={() => navigate({ type: 'library' })}>
        ← Library
      </button>
      {children}
    </div>
  );
}

function PlayAllButton({ tracks }: { tracks: Track[] }) {
  const { playTrack } = usePlayer();
  if (tracks.length === 0) return null;
  return (
    <button className="primary" onClick={() => playTrack(tracks[0]!, tracks)}>
      ▶ Play
    </button>
  );
}

/**
 * Cover links stay the same all day, so after uploading a new cover the old
 * image would stay on screen; a throwaway parameter makes the browser refetch.
 */
function withVersion(url: string, version: number) {
  return version ? `${url}&v=${version}` : url;
}

export function AlbumView({ id, navigate, onAddToPlaylist }: ViewProps & { id: string }) {
  const { client, user } = useAuth();
  const [album, setAlbum] = useState<AlbumDetail | null>(null);
  const [sharing, setSharing] = useState(false);
  const [coverVersion, setCoverVersion] = useState(0);
  const [tracklistId, setTracklistId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AlbumTracklist | 'new' | null>(null);

  const load = useCallback(() => {
    client
      .getAlbum(id)
      .then(setAlbum)
      .catch(() => {});
  }, [client, id]);
  useEffect(load, [load]);

  if (!album) return <div className="empty">Loading…</div>;

  const activeList = album.tracklists.find((t) => t.id === tracklistId) ?? null;
  const byId = new Map(album.tracks.map((t) => [t.id, t]));
  const shownTracks = activeList
    ? activeList.trackIds.flatMap((tid) => {
        const t = byId.get(tid);
        return t ? [t] : [];
      })
    : album.tracks;

  return (
    <DetailShell navigate={navigate}>
      <div className="detail-header">
        {album.artUrl ? (
          <img
            className="cover"
            src={withVersion(client.artUrl(album.artUrl, 640), coverVersion)}
            alt=""
          />
        ) : (
          <div className="cover">◎</div>
        )}
        <div>
          <h2>{album.versions.length ? album.baseTitle : album.title}</h2>
          <div className="sub">
            {album.artistName ?? 'Unknown artist'}
            {album.year ? ` · ${album.year}` : ''} · {album.tracks.length} tracks
          </div>

          <div className="tracklist-bar">
            {album.versions.length > 1 && (
              <select
                className="tracklist-select"
                value={album.id}
                onChange={(e) => {
                  setTracklistId(null);
                  navigate({ type: 'album', id: e.target.value });
                }}
              >
                {album.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label} ({v.trackCount})
                  </option>
                ))}
              </select>
            )}
            <select
              className="tracklist-select"
              value={tracklistId ?? ''}
              onChange={(e) => setTracklistId(e.target.value || null)}
            >
              <option value="">All tracks ({album.tracks.length})</option>
              {album.tracklists.map((tl) => (
                <option key={tl.id} value={tl.id}>
                  {tl.name} ({tl.trackIds.length})
                </option>
              ))}
            </select>
            <button className="iconbtn" onClick={() => setEditing('new')} title="New tracklist">
              ＋
            </button>
            {activeList && (
              <button className="iconbtn" onClick={() => setEditing(activeList)} title="Edit">
                ✎
              </button>
            )}
          </div>
          <div className="actions">
            <PlayAllButton tracks={shownTracks} />
            {user?.role === 'owner' && (
              <button className="iconbtn" onClick={() => setSharing(true)}>
                Share
              </button>
            )}
            <label className="iconbtn" style={{ cursor: 'pointer' }}>
              Set cover
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const form = new FormData();
                  form.append('file', f);
                  await client.uploadAlbumCover(album.id, form);
                  setCoverVersion(Date.now());
                  load();
                }}
              />
            </label>
          </div>
        </div>
      </div>
      {shownTracks.map((t) => (
        <TrackRow key={t.id} track={t} queue={shownTracks} onAddToPlaylist={onAddToPlaylist} />
      ))}
      {editing && (
        <TracklistEditor
          album={album}
          tracklist={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(nextId) => {
            setEditing(null);
            setTracklistId(nextId);
            load();
          }}
        />
      )}
      {sharing && (
        <ShareModal
          target={{ kind: 'album', id: album.id, title: album.title }}
          onClose={() => setSharing(false)}
        />
      )}
    </DetailShell>
  );
}

/** Build a tracklist by tapping album tracks in the order they should play. */
function TracklistEditor({
  album,
  tracklist,
  onClose,
  onSaved,
}: {
  album: AlbumDetail;
  tracklist: AlbumTracklist | null;
  onClose: () => void;
  onSaved: (id: string | null) => void;
}) {
  const { client } = useAuth();
  const [name, setName] = useState(tracklist?.name ?? '');
  const [order, setOrder] = useState<string[]>(tracklist?.trackIds ?? []);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [pickedOnly, setPickedOnly] = useState(false);
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteReport, setPasteReport] = useState<string | null>(null);

  function toggle(trackId: string) {
    setOrder((prev) =>
      prev.includes(trackId) ? prev.filter((x) => x !== trackId) : [...prev, trackId],
    );
  }

  async function save() {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      if (tracklist) {
        await client.updateTracklist(tracklist.id, { name: name.trim(), trackIds: order });
        onSaved(tracklist.id);
      } else {
        const res = await client.createTracklist(album.id, name.trim(), order);
        onSaved(res.tracklist.id);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{tracklist ? 'Edit tracklist' : 'New tracklist'}</h3>
        <input
          autoFocus
          placeholder="e.g. Official, Fanmade v2"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {!tracklist && (
          <div className="opt-row" style={{ paddingBottom: 4 }}>
            <button
              className={`opt${!pasteMode ? ' active' : ''}`}
              onClick={() => setPasteMode(false)}
            >
              Pick tracks
            </button>
            <button
              className={`opt${pasteMode ? ' active' : ''}`}
              onClick={() => setPasteMode(true)}
            >
              Paste a tracklist
            </button>
          </div>
        )}
        {pasteMode && !tracklist ? (
          <>
            <textarea
              className="paste-box"
              placeholder={'1. Butterfly Doors\n2. Arm & Leg\n3. Bouldercrest\n…'}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            {pasteReport && <div className="muted small">{pasteReport}</div>}
            <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
              <button
                className="primary"
                disabled={!name.trim() || !pasteText.trim() || busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const res = await client.createTracklistFromText(
                      album.id,
                      name.trim(),
                      pasteText,
                    );
                    if (res.unmatched.length) {
                      setPasteReport(
                        `Matched ${res.matched}. Not found: ${res.unmatched.slice(0, 10).join(', ')}`,
                      );
                      setTimeout(() => onSaved(res.tracklist.id), 1500);
                    } else {
                      onSaved(res.tracklist.id);
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Create from paste
              </button>
              <button className="iconbtn" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <input
              placeholder="Search this album…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="tl-editor-tools">
              <span className="muted small">
                Tap tracks in the order they should play — {order.length} selected
              </span>
              <button
                className={`opt${pickedOnly ? ' active' : ''}`}
                onClick={() => setPickedOnly((p) => !p)}
              >
                {pickedOnly ? 'Show all' : 'Show picked'}
              </button>
              {order.length > 0 && (
                <button className="opt" onClick={() => setOrder([])}>
                  Clear
                </button>
              )}
            </div>
            {(pickedOnly
              ? order.flatMap((tid) => {
                  const t = album.tracks.find((x) => x.id === tid);
                  return t ? [t] : [];
                })
              : album.tracks.filter((t) => {
                  const q = filter.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    t.title.toLowerCase().includes(q) ||
                    (t.artistName ?? '').toLowerCase().includes(q)
                  );
                })
            ).map((t) => {
              const pos = order.indexOf(t.id);
              return (
                <div
                  key={t.id}
                  className={`row${pos >= 0 ? ' picked' : ''}`}
                  onClick={() => toggle(t.id)}
                >
                  <span className={`pick-num${pos >= 0 ? ' on' : ''}`}>
                    {pos >= 0 ? pos + 1 : ''}
                  </span>
                  <span style={{ flex: 1 }}>{t.title}</span>
                  <span className="muted small">{formatDuration(t.durationMs)}</span>
                </div>
              );
            })}
            <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
              <button className="primary" disabled={!name.trim() || busy} onClick={save}>
                Save
              </button>
              <button className="iconbtn" onClick={onClose}>
                Cancel
              </button>
              {tracklist && (
                <button
                  className="iconbtn"
                  style={{ marginLeft: 'auto', color: 'var(--danger)' }}
                  onClick={async () => {
                    if (!confirm(`Delete tracklist “${tracklist.name}”?`)) return;
                    await client.deleteTracklist(tracklist.id);
                    onSaved(null);
                  }}
                >
                  Delete
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function ArtistView({ id, navigate, onAddToPlaylist }: ViewProps & { id: string }) {
  const { client } = useAuth();
  const [artist, setArtist] = useState<ArtistDetail | null>(null);

  useEffect(() => {
    client
      .getArtist(id)
      .then(setArtist)
      .catch(() => {});
  }, [client, id]);

  if (!artist) return <div className="empty">Loading…</div>;

  const byAlbum = new Map<string, { title: string; albumId: string | null; tracks: Track[] }>();
  for (const t of artist.tracks) {
    const key = t.albumId ?? '__none__';
    if (!byAlbum.has(key)) {
      byAlbum.set(key, {
        title: t.albumTitle ?? 'Singles & loosies',
        albumId: t.albumId,
        tracks: [],
      });
    }
    byAlbum.get(key)!.tracks.push(t);
  }
  const sections = [...byAlbum.values()].sort((a, b) =>
    a.albumId === null ? 1 : b.albumId === null ? -1 : a.title.localeCompare(b.title),
  );

  return (
    <DetailShell navigate={navigate}>
      <div className="detail-header">
        <div>
          <h2>{artist.name}</h2>
          <div className="sub">{artist.tracks.length} tracks</div>
          <div className="actions">
            <PlayAllButton tracks={artist.tracks} />
          </div>
        </div>
      </div>
      {sections.map((s) => (
        <div key={s.albumId ?? 'none'}>
          <div className="section-title">{s.title}</div>
          {s.tracks.map((t) => (
            <TrackRow key={t.id} track={t} queue={s.tracks} onAddToPlaylist={onAddToPlaylist} />
          ))}
        </div>
      ))}
    </DetailShell>
  );
}

export function PlaylistView({ id, navigate, onAddToPlaylist }: ViewProps & { id: string }) {
  const { client, user } = useAuth();
  const [playlist, setPlaylist] = useState<PlaylistDetail | null>(null);
  const [sharing, setSharing] = useState(false);
  const [coverVersion, setCoverVersion] = useState(0);

  const load = useCallback(() => {
    client
      .getPlaylist(id)
      .then(setPlaylist)
      .catch(() => {});
  }, [client, id]);
  useEffect(load, [load]);

  if (!playlist) return <div className="empty">Loading…</div>;
  const queue = playlist.items.flatMap((i) => (i.track ? [i.track] : []));
  const isMirror = playlist.source === 'spotify';

  return (
    <DetailShell navigate={navigate}>
      <div className="detail-header">
        {playlist.artUrl ? (
          <img
            className="cover"
            src={withVersion(client.artUrl(playlist.artUrl, 640), coverVersion)}
            alt=""
          />
        ) : null}
        <div>
          <h2>{playlist.title}</h2>
          <div className="sub">{playlist.items.length} tracks</div>
          <div className="actions">
            <PlayAllButton tracks={queue} />
            {user?.role === 'owner' && !isMirror && (
              <button className="iconbtn" onClick={() => setSharing(true)}>
                Share
              </button>
            )}
            <label className="iconbtn" style={{ cursor: 'pointer' }}>
              Set cover
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const form = new FormData();
                  form.append('file', f);
                  await client.uploadPlaylistCover(playlist.id, form);
                  setCoverVersion(Date.now());
                  load();
                }}
              />
            </label>
            <button
              className="iconbtn"
              onClick={async () => {
                if (confirm(`Delete playlist “${playlist.title}”?`)) {
                  await client.deletePlaylist(playlist.id);
                  navigate({ type: 'library' });
                }
              }}
            >
              Delete
            </button>
          </div>
        </div>
      </div>
      {playlist.items.map((item) =>
        item.track ? (
          <TrackRow
            key={item.itemId}
            track={item.track}
            queue={queue}
            onAddToPlaylist={onAddToPlaylist}
            trailing={
              isMirror ? undefined : (
                <button
                  className="rowbtn"
                  title="Remove from playlist"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await client.removeFromPlaylist(playlist.id, item.itemId);
                    load();
                  }}
                >
                  ✕
                </button>
              )
            }
          />
        ) : item.external ? (
          <a
            key={item.itemId}
            className="track-row"
            style={{ opacity: 0.55, textDecoration: 'none', color: 'inherit' }}
            href={`https://open.spotify.com/track/${item.external.spotifyId}`}
            target="_blank"
            rel="noreferrer"
            title="Not in your library — opens in Spotify"
          >
            {item.external.artUrl ? (
              <img className="art" src={item.external.artUrl} alt="" />
            ) : (
              <div className="art">♪</div>
            )}
            <div className="meta">
              <div className="title">{item.external.title}</div>
              <div className="sub">{item.external.artist} · via Spotify ↗</div>
            </div>
            <div className="dur">
              {item.external.durationMs ? formatDuration(item.external.durationMs) : ''}
            </div>
          </a>
        ) : null,
      )}
      {sharing && (
        <ShareModal
          target={{ kind: 'playlist', id: playlist.id, title: playlist.title }}
          onClose={() => setSharing(false)}
        />
      )}
    </DetailShell>
  );
}

export function LikedView({ navigate, onAddToPlaylist }: ViewProps) {
  const { client } = useAuth();
  const [tracks, setTracks] = useState<Track[] | null>(null);

  useEffect(() => {
    client
      .listLikedTracks()
      .then((r) => setTracks(r.tracks))
      .catch(() => setTracks([]));
  }, [client]);

  if (!tracks) return <div className="empty">Loading…</div>;
  return (
    <DetailShell navigate={navigate}>
      <div className="detail-header">
        <div>
          <h2>Liked songs</h2>
          <div className="sub">{tracks.length} tracks</div>
          <div className="actions">
            <PlayAllButton tracks={tracks} />
          </div>
        </div>
      </div>
      {tracks.map((t) => (
        <TrackRow key={t.id} track={t} queue={tracks} onAddToPlaylist={onAddToPlaylist} />
      ))}
    </DetailShell>
  );
}

// ---- admin ----

export function AdminView({ navigate }: { navigate: (v: View) => void }) {
  const { client, signOut } = useAuth();
  const [roots, setRoots] = useState<LibraryRoot[]>([]);
  const [scan, setScan] = useState<ScanStatus | null>(null);
  const [newPath, setNewPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([client.listRoots(), client.scanStatus()]);
      setRoots(r.roots.filter((x) => x.enabled));
      setScan(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    }
  }, [client]);

  useEffect(() => {
    void refresh();
    return () => {
      if (poll.current) clearInterval(poll.current);
    };
  }, [refresh]);

  useEffect(() => {
    if (scan?.running && !poll.current) poll.current = setInterval(refresh, 1500);
    if (!scan?.running && poll.current) {
      clearInterval(poll.current);
      poll.current = null;
    }
  }, [scan?.running, refresh]);

  return (
    <DetailShell navigate={navigate}>
      <div className="detail-header">
        <div>
          <h2>Admin</h2>
        </div>
      </div>

      <div className="section-title">Library roots</div>
      <div style={{ display: 'flex', gap: 8, padding: '4px 8px 12px' }}>
        <input
          style={{
            flex: 1,
            maxWidth: 420,
            background: 'var(--panel)',
            border: 'none',
            borderRadius: 8,
            padding: '10px 12px',
            color: 'var(--text)',
          }}
          placeholder="/srv/music"
          value={newPath}
          onChange={(e) => setNewPath(e.target.value)}
        />
        <button
          className="primary"
          onClick={async () => {
            setError(null);
            try {
              await client.addRoot(newPath.trim());
              setNewPath('');
              void refresh();
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Failed');
            }
          }}
        >
          Add
        </button>
      </div>
      {roots.map((r) => (
        <div key={r.id} className="list-row" style={{ cursor: 'default' }}>
          <div className="name">{r.path}</div>
          <div className="count">
            {r.lastScanAt ? `scanned ${new Date(r.lastScanAt).toLocaleString()}` : 'never scanned'}
          </div>
          <button
            className="iconbtn"
            onClick={async () => {
              if (confirm(`Remove root ${r.path}?`)) {
                await client.removeRoot(r.id);
                void refresh();
              }
            }}
          >
            ✕
          </button>
        </div>
      ))}

      <div className="section-title">Scan</div>
      <div style={{ padding: '4px 8px' }} className="muted small">
        {scan?.running
          ? `Scanning… ${scan.scanned} files (${scan.added} new, ${scan.updated} updated)`
          : scan?.startedAt
            ? `Last scan: ${scan.scanned} scanned, ${scan.added} added, ${scan.updated} updated, ${scan.removed} removed${scan.duplicates ? `, ${scan.duplicates} duplicates skipped` : ''}${scan.errors.length ? `, ${scan.errors.length} errors` : ''}`
            : 'No scan yet'}
      </div>
      {scan?.errors.slice(0, 3).map((e, i) => (
        <div key={i} className="small" style={{ color: '#ff9f6b', padding: '2px 8px' }}>
          {e.file}: {e.message}
        </div>
      ))}
      <div style={{ padding: '10px 8px', display: 'flex', gap: 10 }}>
        <button
          className="primary"
          disabled={scan?.running}
          onClick={async () => {
            setScan(await client.startScan());
          }}
        >
          {scan?.running ? 'Scanning…' : 'Scan now'}
        </button>
        <button
          className="iconbtn"
          title="Re-reads tags for every file (use after grouping/tagging changes)"
          disabled={scan?.running}
          onClick={async () => {
            setScan(await client.startScan(true));
          }}
        >
          Rescan tags
        </button>
      </div>

      {error && (
        <div className="error" style={{ textAlign: 'left', padding: 8 }}>
          {error}
        </div>
      )}

      <SharedLinksSection />

      <IngestSection />

      <SpotifySection />

      <div style={{ padding: '30px 8px' }}>
        <button
          style={{ color: 'var(--danger)' }}
          onClick={() => void signOut().then(() => go('/'))}
        >
          Sign out
        </button>
      </div>
    </DetailShell>
  );
}

function SpotifySection() {
  const { client } = useAuth();
  const [status, setStatus] = useState<SpotifyStatus | null>(null);

  const refresh = useCallback(() => {
    client
      .spotifyStatus()
      .then(setStatus)
      .catch(() => {});
  }, [client]);
  useEffect(refresh, [refresh]);

  useEffect(() => {
    if (!status?.sync.running) return;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [status?.sync.running, refresh]);

  if (!status) return null;

  return (
    <>
      <div className="section-title">Spotify</div>
      {!status.configured ? (
        <div className="muted small" style={{ padding: '4px 8px' }}>
          Not configured — set SPOTIFY_CLIENT_ID and PUBLIC_URL on the server.
        </div>
      ) : !status.connected ? (
        <div style={{ padding: '8px' }}>
          <button
            className="primary"
            onClick={async () => {
              const { url } = await client.spotifyAuthStart();
              window.location.href = url;
            }}
          >
            Connect Spotify
          </button>
        </div>
      ) : (
        <div style={{ padding: '4px 8px' }}>
          <div className="muted small">
            Connected ·{' '}
            {status.sync.running
              ? `syncing… ${status.sync.tracks} tracks (${status.sync.matched} matched)`
              : status.lastSyncAt
                ? `last sync ${new Date(status.lastSyncAt).toLocaleString()} — ${status.sync.matched} matched to your library`
                : 'never synced'}
            {status.sync.lastError ? ` — error: ${status.sync.lastError}` : ''}
            {status.sync.skipped.length
              ? ` — ${status.sync.skipped.length} Spotify-owned playlists unavailable (${status.sync.skipped.slice(0, 3).join(', ')}${status.sync.skipped.length > 3 ? '…' : ''})`
              : ''}
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
            <button
              className="primary"
              disabled={status.sync.running}
              onClick={async () => {
                await client.spotifySyncNow().catch(() => {});
                refresh();
              }}
            >
              Sync now
            </button>
            <button
              className="iconbtn"
              onClick={async () => {
                if (confirm('Disconnect Spotify?')) {
                  await client.spotifyDisconnect();
                  refresh();
                }
              }}
            >
              Disconnect
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function IngestSection() {
  const { client } = useAuth();
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [eraPreview, setEraPreview] = useState<{
    url: string;
    eras: ImportEraPreviewItem[];
  } | null>(null);
  const [preview, setPreview] = useState<{ url: string; items: ImportPreviewItem[] } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pickerSearch, setPickerSearch] = useState('');
  const [eraSearch, setEraSearch] = useState('');
  const [loadingEra, setLoadingEra] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const refreshJobs = useCallback(() => {
    client
      .listImportJobs()
      .then((r) => setJobs(r.jobs))
      .catch(() => {});
  }, [client]);
  useEffect(refreshJobs, [refreshJobs]);

  useEffect(() => {
    if (!jobs.some((j) => j.status === 'running')) return;
    const t = setInterval(refreshJobs, 2000);
    return () => clearInterval(t);
  }, [jobs, refreshJobs]);

  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setUploadMsg(null);
    try {
      const form = new FormData();
      for (const f of files) form.append('file', f);
      const res = await client.uploadFiles(form);
      setUploadMsg(
        `${res.saved.length} uploaded${res.rejected.length ? `, ${res.rejected.length} rejected (not audio)` : ''} — scanning…`,
      );
    } catch (e) {
      setUploadMsg(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function startImport() {
    if (!url.trim()) return;
    const importUrl = url.trim();
    setImportBusy(true);
    setUploadMsg(null);
    try {
      const parsed = new URL(importUrl);
      const isTracker =
        parsed.hostname === 'artistgrid.cx' ||
        parsed.hostname === 'www.artistgrid.cx' ||
        (parsed.hostname === 'docs.google.com' && parsed.pathname.includes('/spreadsheets/'));
      if (isTracker) {
        const result = await client.previewImportUrl(importUrl);
        if (result.kind === 'eras') {
          setEraPreview({ url: importUrl, eras: result.eras });
          setEraSearch('');
        } else {
          setPreview({ url: importUrl, items: result.items });
          setSelectedIds(new Set(result.items.map((item) => item.id)));
          setPickerSearch('');
        }
      } else {
        await client.importUrl(importUrl);
        setUrl('');
        refreshJobs();
      }
    } catch (e) {
      setUploadMsg(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setImportBusy(false);
    }
  }

  async function chooseEra(name: string) {
    if (!eraPreview) return;
    setImportBusy(true);
    setLoadingEra(name);
    setUploadMsg(null);
    try {
      const eraUrl = new URL(eraPreview.url);
      eraUrl.searchParams.set('era', name);
      const result = await client.previewImportUrl(eraUrl.toString());
      if (result.kind !== 'tracks') throw new Error('ArtistGrid did not return the era’s songs');
      setPreview({ url: eraUrl.toString(), items: result.items });
      setSelectedIds(new Set(result.items.map((item) => item.id)));
      setPickerSearch('');
      setEraPreview(null);
    } catch (e) {
      setUploadMsg(e instanceof Error ? e.message : 'Could not load this era');
    } finally {
      setImportBusy(false);
      setLoadingEra(null);
    }
  }

  async function importSelected() {
    if (!preview || selectedIds.size === 0) return;
    setImportBusy(true);
    setUploadMsg(null);
    try {
      await client.importUrl(preview.url, [...selectedIds]);
      setPreview(null);
      setSelectedIds(new Set());
      setUrl('');
      refreshJobs();
    } catch (e) {
      setUploadMsg(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setImportBusy(false);
    }
  }

  const filteredPreviewItems =
    preview?.items.filter((item) => {
      const query = pickerSearch.trim().toLocaleLowerCase();
      return (
        !query ||
        [item.title, item.artist, item.album, item.quality]
          .filter(Boolean)
          .some((value) => String(value).toLocaleLowerCase().includes(query))
      );
    }) ?? [];
  const filteredEras =
    eraPreview?.eras.filter(
      (era) =>
        !eraSearch.trim() ||
        era.name.toLocaleLowerCase().includes(eraSearch.trim().toLocaleLowerCase()),
    ) ?? [];

  return (
    <>
      <div className="section-title">Upload music</div>
      <div style={{ padding: '4px 8px' }}>
        <label className="primary" style={{ cursor: 'pointer' }}>
          {busy ? 'Uploading…' : '⬆ Choose audio files'}
          <input
            type="file"
            accept="audio/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.opus,.aiff"
            multiple
            disabled={busy}
            style={{ display: 'none' }}
            onChange={(e) => onFiles(e.target.files)}
          />
        </label>
        {uploadMsg && (
          <div className="muted small" style={{ marginTop: 6 }}>
            {uploadMsg}
          </div>
        )}
      </div>

      <div className="section-title">Import from URL</div>
      <div style={{ display: 'flex', gap: 8, padding: '4px 8px' }}>
        <input
          style={{
            flex: 1,
            maxWidth: 420,
            background: 'var(--panel)',
            border: 'none',
            borderRadius: 8,
            padding: '10px 12px',
            color: 'var(--text)',
          }}
          placeholder="URL, Pillowcase, TrackerHub, or ArtistGrid era link"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && startImport()}
        />
        <button className="primary" disabled={importBusy || !url.trim()} onClick={startImport}>
          {importBusy ? 'Loading…' : 'Import'}
        </button>
      </div>
      {jobs.slice(0, 5).map((j) => (
        <div key={j.id} className="small" style={{ padding: '2px 8px' }}>
          <span
            style={{
              color:
                j.status === 'done'
                  ? '#7dd87d'
                  : j.status === 'error'
                    ? 'var(--danger)'
                    : 'var(--accent)',
            }}
          >
            {j.status}
          </span>{' '}
          <span className="muted">{j.url.slice(0, 60)}</span>
          {j.error && <span style={{ color: 'var(--danger)' }}> — {j.error}</span>}
        </div>
      ))}
      {eraPreview && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !importBusy) setEraPreview(null);
          }}
        >
          <div className="modal import-picker" role="dialog" aria-modal="true">
            <div className="import-picker-heading">
              <div>
                <h3>Choose an era</h3>
                <div className="muted small">{eraPreview.eras.length} eras available</div>
              </div>
              <button className="iconbtn" disabled={importBusy} onClick={() => setEraPreview(null)}>
                ✕
              </button>
            </div>
            <input
              autoFocus
              className="import-picker-search"
              placeholder="Search eras"
              value={eraSearch}
              onChange={(event) => setEraSearch(event.target.value)}
            />
            <div className="import-picker-list era-picker-list">
              {filteredEras.map((era) => (
                <button
                  className="import-era-option"
                  key={era.name}
                  disabled={importBusy || era.playableTracks === 0}
                  onClick={() => chooseEra(era.name)}
                >
                  <span className="import-era-art">
                    <span>♪</span>
                    {era.coverUrl && (
                      <img
                        src={era.coverUrl}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(event) => {
                          event.currentTarget.style.display = 'none';
                        }}
                      />
                    )}
                  </span>
                  <span className="import-track-copy">
                    <span className="import-track-title">{era.name}</span>
                    <span className="muted small">
                      {loadingEra === era.name
                        ? 'Loading songs…'
                        : `${era.playableTracks} playable · ${era.totalTracks} total`}
                    </span>
                  </span>
                  <span className="import-era-arrow">›</span>
                </button>
              ))}
              {filteredEras.length === 0 && (
                <div className="muted small import-picker-empty">No matching eras</div>
              )}
            </div>
            <div className="import-picker-footer">
              <button className="iconbtn" disabled={importBusy} onClick={() => setEraPreview(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {preview && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !importBusy) setPreview(null);
          }}
        >
          <div className="modal import-picker" role="dialog" aria-modal="true">
            <div className="import-picker-heading">
              <div>
                <h3>Choose songs</h3>
                <div className="muted small">
                  {selectedIds.size} of {preview.items.length} selected
                </div>
              </div>
              <button className="iconbtn" disabled={importBusy} onClick={() => setPreview(null)}>
                ✕
              </button>
            </div>
            <input
              autoFocus
              className="import-picker-search"
              placeholder="Search songs"
              value={pickerSearch}
              onChange={(event) => setPickerSearch(event.target.value)}
            />
            <div className="import-picker-actions">
              <button
                className="iconbtn"
                onClick={() => setSelectedIds(new Set(preview.items.map((item) => item.id)))}
              >
                Select all
              </button>
              <button className="iconbtn" onClick={() => setSelectedIds(new Set())}>
                Clear
              </button>
            </div>
            <div className="import-picker-list">
              {filteredPreviewItems.map((item) => (
                <label className="import-track-option" key={item.id}>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(item.id)}
                    onChange={() => {
                      setSelectedIds((current) => {
                        const next = new Set(current);
                        if (next.has(item.id)) next.delete(item.id);
                        else next.add(item.id);
                        return next;
                      });
                    }}
                  />
                  <span className="import-track-copy">
                    <span className="import-track-title">{item.title}</span>
                    <span className="muted small">
                      {[item.artist, item.album, item.year, item.quality, item.sourceHost]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </label>
              ))}
              {filteredPreviewItems.length === 0 && (
                <div className="muted small import-picker-empty">No matching songs</div>
              )}
            </div>
            <div className="import-picker-footer">
              <button className="iconbtn" disabled={importBusy} onClick={() => setPreview(null)}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={importBusy || selectedIds.size === 0}
                onClick={importSelected}
              >
                {importBusy
                  ? 'Starting…'
                  : `Download ${selectedIds.size} song${selectedIds.size === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
