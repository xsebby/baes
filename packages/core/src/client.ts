import type { ConnectCommand, DeviceKind, DeviceState } from './connect.js';
import type { Lyrics } from './lyrics.js';
import type {
  AlbumDetail,
  AlbumTracklist,
  AlbumSummary,
  ApiErrorBody,
  ArtistDetail,
  ArtistSummary,
  CreateInviteResponse,
  HealthResponse,
  LibraryRoot,
  LoginRequest,
  LoginResponse,
  PlayEventInput,
  PlaylistDetail,
  PlaylistSummary,
  RecentPlay,
  DuplicateGroup,
  TagSummary,
  ShareKind,
  ShareLink,
  SharedView,
  DuplicateStatus,
  RedeemInviteRequest,
  ImportJob,
  ImportPreviewResponse,
  ScanStatus,
  SpotifyStatus,
  TrackPatch,
  Track,
  User,
} from './types.js';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getToken?: () => string | null | Promise<string | null>;
  fetchImpl?: typeof fetch;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly getToken: NonNullable<ApiClientOptions['getToken']>;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ApiClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.getToken = opts.getToken ?? (() => null);
    // Wrap rather than store bare `fetch` — browsers throw "Illegal invocation"
    // when fetch is called detached from its global.
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    const token = await this.getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (!res.ok) {
      let parsed: Partial<ApiErrorBody> = {};
      try {
        parsed = (await res.json()) as ApiErrorBody;
      } catch {
        // non-JSON error body
      }
      throw new ApiError(res.status, parsed.error ?? 'unknown', parsed.message ?? res.statusText);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  health(): Promise<HealthResponse> {
    return this.request('GET', '/api/health');
  }

  login(req: LoginRequest): Promise<LoginResponse> {
    return this.request('POST', '/api/auth/login', req);
  }

  /** First-run owner bootstrap; only succeeds while the server has zero users. */
  setup(req: LoginRequest): Promise<LoginResponse> {
    return this.request('POST', '/api/auth/setup', req);
  }

  logout(): Promise<void> {
    return this.request('POST', '/api/auth/logout');
  }

  me(): Promise<User> {
    return this.request('GET', '/api/auth/me');
  }

  redeemInvite(req: RedeemInviteRequest): Promise<LoginResponse> {
    return this.request('POST', '/api/auth/invite/redeem', req);
  }

  createInvite(role: 'listener' | 'owner' = 'listener'): Promise<CreateInviteResponse> {
    return this.request('POST', '/api/admin/invites', { role });
  }

  // ---- Library ----

  listTracks(opts: { q?: string; tag?: string; limit?: number; offset?: number } = {}): Promise<{
    tracks: Track[];
  }> {
    const params = new URLSearchParams();
    if (opts.q) params.set('q', opts.q);
    if (opts.tag) params.set('tag', opts.tag);
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.offset) params.set('offset', String(opts.offset));
    const qs = params.toString();
    return this.request('GET', `/api/tracks${qs ? `?${qs}` : ''}`);
  }

  listAlbums(): Promise<{ albums: AlbumSummary[] }> {
    return this.request('GET', '/api/albums');
  }

  getAlbum(id: string): Promise<AlbumDetail> {
    return this.request('GET', `/api/albums/${id}`);
  }

  listArtists(): Promise<{ artists: ArtistSummary[] }> {
    return this.request('GET', '/api/artists');
  }

  getArtist(id: string): Promise<ArtistDetail> {
    return this.request('GET', `/api/artists/${id}`);
  }

  refreshStreamUrl(trackId: string): Promise<{ url: string; expiresAt: string }> {
    return this.request('GET', `/api/tracks/${trackId}/stream-url`);
  }

  reportPlays(events: PlayEventInput[]): Promise<void> {
    return this.request('POST', '/api/plays', { events });
  }

  authStatus(): Promise<{ needsSetup: boolean }> {
    return this.request('GET', '/api/auth/status');
  }

  createShare(opts: {
    kind: ShareKind;
    targetId: string;
    allowDownload?: boolean;
    /** null = never expires */
    expiresInDays?: number | null;
  }): Promise<ShareLink> {
    return this.request('POST', '/api/shares', opts);
  }

  listShares(): Promise<{ shares: ShareLink[] }> {
    return this.request('GET', '/api/shares');
  }

  revokeShare(id: string): Promise<void> {
    return this.request('DELETE', `/api/shares/${id}`);
  }

  /** Public: no token needed. */
  openShare(token: string): Promise<SharedView> {
    return this.request('GET', `/api/s/${encodeURIComponent(token)}`);
  }

  listTags(): Promise<{ tags: TagSummary[] }> {
    return this.request('GET', '/api/tags');
  }

  setTagLabel(tag: string, label: string): Promise<void> {
    return this.request('PUT', `/api/tags/${encodeURIComponent(tag)}`, { label });
  }

  listDuplicates(): Promise<{ status: DuplicateStatus; groups: DuplicateGroup[] }> {
    return this.request('GET', '/api/admin/duplicates');
  }

  /** Marks every pair among these tracks as "not duplicates". */
  dismissDuplicates(trackIds: string[]): Promise<void> {
    return this.request('POST', '/api/admin/duplicates/dismiss', { trackIds });
  }

  findDuplicates(): Promise<DuplicateStatus> {
    return this.request('POST', '/api/admin/duplicates/scan');
  }

  recentPlays(limit = 30): Promise<{ plays: RecentPlay[] }> {
    return this.request('GET', `/api/plays/recent?limit=${limit}`);
  }

  /** Resolve a signed relative media path against the server base URL. */
  /** Absolute cover URL valid for a day, for services that fetch it themselves. */
  artLink(id: string): Promise<{ url: string; expiresAt: string }> {
    return this.request('GET', `/api/art/${id}/link`);
  }

  mediaUrl(relative: string): string {
    return `${this.baseUrl}${relative}`;
  }

  /** A cover at most `width` px wide (the server keeps resized copies). */
  artUrl(relative: string, width?: 160 | 640): string {
    return this.mediaUrl(width ? withWidth(relative, width) : relative);
  }

  // ---- Playlists & likes ----

  listPlaylists(): Promise<{ playlists: PlaylistSummary[] }> {
    return this.request('GET', '/api/playlists');
  }

  createPlaylist(title: string): Promise<{ playlist: { id: string; title: string } }> {
    return this.request('POST', '/api/playlists', { title });
  }

  getPlaylist(id: string): Promise<PlaylistDetail> {
    return this.request('GET', `/api/playlists/${id}`);
  }

  deletePlaylist(id: string): Promise<void> {
    return this.request('DELETE', `/api/playlists/${id}`);
  }

  addToPlaylist(playlistId: string, trackId: string): Promise<{ item: { id: string } }> {
    return this.request('POST', `/api/playlists/${playlistId}/items`, { trackId });
  }

  removeFromPlaylist(playlistId: string, itemId: string): Promise<void> {
    return this.request('DELETE', `/api/playlists/${playlistId}/items/${itemId}`);
  }

  renamePlaylist(id: string, title: string): Promise<void> {
    return this.request('PATCH', `/api/playlists/${id}`, { title });
  }

  /** `itemIds` must be every live item in the playlist, in the new order. */
  reorderPlaylist(id: string, itemIds: string[]): Promise<void> {
    return this.request('PUT', `/api/playlists/${id}/order`, { itemIds });
  }

  // ---- Spotify ----

  spotifyStatus(): Promise<SpotifyStatus> {
    return this.request('GET', '/api/spotify/status');
  }

  spotifyAuthStart(): Promise<{ url: string }> {
    return this.request('POST', '/api/spotify/auth-start');
  }

  spotifySyncNow(): Promise<void> {
    return this.request('POST', '/api/spotify/sync');
  }

  spotifyDisconnect(): Promise<void> {
    return this.request('DELETE', '/api/spotify/link');
  }

  listLikedTracks(): Promise<{ tracks: Track[] }> {
    return this.request('GET', '/api/likes');
  }

  listLikedTrackIds(): Promise<{ trackIds: string[] }> {
    return this.request('GET', '/api/likes/ids');
  }

  likeTrack(trackId: string): Promise<void> {
    return this.request('PUT', `/api/tracks/${trackId}/like`);
  }

  unlikeTrack(trackId: string): Promise<void> {
    return this.request('DELETE', `/api/tracks/${trackId}/like`);
  }

  // ---- Admin: library roots + scanning ----

  listRoots(): Promise<{ roots: LibraryRoot[] }> {
    return this.request('GET', '/api/admin/roots');
  }

  addRoot(path: string): Promise<{ root: LibraryRoot }> {
    return this.request('POST', '/api/admin/roots', { path });
  }

  removeRoot(id: string): Promise<void> {
    return this.request('DELETE', `/api/admin/roots/${id}`);
  }

  startScan(force = false): Promise<ScanStatus> {
    return this.request('POST', '/api/admin/scan', { force });
  }

  scanStatus(): Promise<ScanStatus> {
    return this.request('GET', '/api/admin/scan/status');
  }

  // ---- Ingest ----

  updateTrack(id: string, patch: TrackPatch): Promise<void> {
    return this.request('PATCH', `/api/tracks/${id}`, patch);
  }

  deleteTrack(id: string): Promise<{ deletedFile: boolean; note: string | null }> {
    return this.request('DELETE', `/api/tracks/${id}`);
  }

  previewImportUrl(url: string): Promise<ImportPreviewResponse> {
    return this.request('POST', '/api/import-url/preview', { url });
  }

  importUrl(url: string, selectedIds?: string[]): Promise<{ job: ImportJob }> {
    return this.request('POST', '/api/import-url', { url, selectedIds });
  }

  listImportJobs(): Promise<{ jobs: ImportJob[] }> {
    return this.request('GET', '/api/import-jobs');
  }

  // ---- Album tracklists ----

  createTracklist(
    albumId: string,
    name: string,
    trackIds: string[] = [],
  ): Promise<{ tracklist: AlbumTracklist }> {
    return this.request('POST', `/api/albums/${albumId}/tracklists`, { name, trackIds });
  }

  createTracklistFromText(
    albumId: string,
    name: string,
    text: string,
  ): Promise<{ tracklist: AlbumTracklist; matched: number; unmatched: string[] }> {
    return this.request('POST', `/api/albums/${albumId}/tracklists/from-text`, { name, text });
  }

  updateTracklist(id: string, patch: { name?: string; trackIds?: string[] }): Promise<void> {
    return this.request('PATCH', `/api/tracklists/${id}`, patch);
  }

  deleteTracklist(id: string): Promise<void> {
    return this.request('DELETE', `/api/tracklists/${id}`);
  }

  /** Dominant colors of an album/playlist cover (quadrant averages). */
  artColors(id: string): Promise<{ colors: string[] }> {
    return this.request('GET', `/api/art-colors/${id}`);
  }

  /** Upload/replace an album cover (browser FormData with a single `file`). */
  async uploadAlbumCover(albumId: string, form: FormData): Promise<void> {
    const headers: Record<string, string> = {};
    const token = await this.getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await this.fetchImpl(`${this.baseUrl}/api/albums/${albumId}/cover`, {
      method: 'POST',
      headers,
      body: form,
    });
    if (!res.ok)
      throw new ApiError(res.status, 'upload_failed', `Cover upload failed (${res.status})`);
  }

  /** Upload a playlist cover image (browser FormData with a single `file`). */
  async uploadPlaylistCover(playlistId: string, form: FormData): Promise<void> {
    const headers: Record<string, string> = {};
    const token = await this.getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await this.fetchImpl(`${this.baseUrl}/api/playlists/${playlistId}/cover`, {
      method: 'POST',
      headers,
      body: form,
    });
    if (!res.ok)
      throw new ApiError(res.status, 'upload_failed', `Cover upload failed (${res.status})`);
  }

  /** Lyrics (looked up on first open). */
  lyrics(trackId: string): Promise<Lyrics> {
    return this.request('GET', `/api/tracks/${trackId}/lyrics`);
  }

  /** Owner: paste lyrics (LRC timestamps make them synced); empty text = look up again. */
  setLyrics(trackId: string, text: string): Promise<Lyrics | undefined> {
    return this.request('PUT', `/api/tracks/${trackId}/lyrics`, { text });
  }

  // ---- Devices (see connect.ts) ----

  /** The device's event stream: server-sent events, read with fetch so it can carry the token. */
  async connectEvents(
    device: { id: string; name: string; kind: DeviceKind },
    signal: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = { accept: 'text/event-stream' };
    const token = await this.getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    const q = new URLSearchParams({ device: device.id, name: device.name, kind: device.kind });
    const res = await this.fetchImpl(`${this.baseUrl}/api/connect/events?${q}`, {
      headers,
      signal,
    });
    if (!res.ok || !res.body) throw new ApiError(res.status, 'connect_failed', res.statusText);
    return res;
  }

  connectState(device: string, state: Omit<DeviceState, 'at'> | null): Promise<void> {
    return this.request('POST', '/api/connect/state', { device, state });
  }

  connectCommand(from: string, target: string, command: ConnectCommand): Promise<void> {
    return this.request('POST', '/api/connect/command', { from, target, command });
  }

  /** Multipart upload (browser): pass a FormData with one or more `file` parts. */
  async uploadFiles(form: FormData): Promise<{ saved: string[]; rejected: string[] }> {
    const headers: Record<string, string> = {};
    const token = await this.getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await this.fetchImpl(`${this.baseUrl}/api/upload`, {
      method: 'POST',
      headers,
      body: form,
    });
    if (!res.ok) {
      throw new ApiError(res.status, 'upload_failed', `Upload failed (${res.status})`);
    }
    return (await res.json()) as { saved: string[]; rejected: string[] };
  }
}

/** Adds the resize parameter to an art URL (`?w=` or `&w=`). */
export function withWidth(url: string, width: 160 | 640): string {
  return `${url}${url.includes('?') ? '&' : '?'}w=${width}`;
}
