import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import TrackPlayer, {
  AppKilledPlaybackBehavior,
  Capability,
  Event,
  PitchAlgorithm,
  RepeatMode,
  State,
  useActiveTrack,
  useIsPlaying,
  useProgress,
  useTrackPlayerEvents,
} from 'react-native-track-player';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  devicePosition,
  type ConnectCommand,
  type ConnectDevice,
  type PlayEventInput,
  type Track,
} from '@baes/core';
import { useAuth } from './auth';
import { useDownloads } from './downloads';
import { useConnect } from './connect';
import { setBassBoost as setNativeBassBoost } from '../modules/baes-audio';

const KEY_RATE = 'baes.rate';
const KEY_KEEP_PITCH = 'baes.keepPitch';
const KEY_BASS = 'baes.bassBoost';
/** Bass boost steps in dB: off, low, medium, high. */
export const BASS_LEVELS = [0, 4, 8, 12];
const MAX_SENT_QUEUE = 500;

/** At most MAX_SENT_QUEUE tracks around `track`, for handing a queue to another device. */
function queueAround(queue: Track[], track: Track) {
  const q = queue.some((t) => t.id === track.id) ? queue : [track];
  const at = q.findIndex((t) => t.id === track.id);
  const start = Math.max(0, Math.min(at - 50, q.length - MAX_SENT_QUEUE));
  return { queue: q.slice(start, start + MAX_SENT_QUEUE), index: at - start };
}

interface PlayerState {
  current: Track | null;
  queue: Track[];
  playing: boolean;
  loading: boolean;
  positionSec: number;
  durationSec: number;
  rate: number;
  keepPitch: boolean;
  shuffle: boolean;
  toggleShuffle: () => void;
  setRate: (r: number) => void;
  setKeepPitch: (b: boolean) => void;
  playTrack: (track: Track, queue?: Track[]) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seekTo: (seconds: number) => void;
  /** Your other open players (computers, browsers), and this phone. */
  devices: ConnectDevice[];
  selfId: string;
  /** The device the controls drive: this phone, or another one you're controlling. */
  activeDevice: ConnectDevice | null;
  transferTo: (deviceId: string) => void;
  /** Bass boost in dB (this phone only). */
  bassBoost: number;
  setBassBoost: (db: number) => void;
}

const PlayerContext = createContext<PlayerState | null>(null);

/** Signed stream URLs carry their expiry; fresh = >90s of validity left. */
function urlIsFresh(streamPath: string): boolean {
  const m = /[?&]exp=(\d+)/.exec(streamPath);
  if (!m) return false;
  return Number(m[1]) * 1000 - Date.now() > 90 * 1000;
}

function shuffledFrom<T>(items: T[], firstIndex: number): T[] {
  const rest = items.filter((_, i) => i !== firstIndex);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  return [items[firstIndex]!, ...rest];
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { client } = useAuth();
  const { localUri } = useDownloads();
  const [queue, setQueue] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [rate, setRateState] = useState(1);
  const [keepPitch, setKeepPitchState] = useState(true);
  const [shuffle, setShuffle] = useState(false);
  const [ready, setReady] = useState(false);

  const rateRef = useRef(1);
  const keepPitchRef = useRef(true);
  const shuffleRef = useRef(false);
  const queueRef = useRef<Track[]>([]);
  queueRef.current = queue;

  const activeTrack = useActiveTrack();
  const { playing } = useIsPlaying();
  const progress = useProgress(500);

  // Whatever the native player is on — the lock screen and headphone buttons
  // can change tracks without going through us.
  const current = useMemo(() => {
    const id = activeTrack?.id as string | undefined;
    if (!id) return null;
    return queue.find((t) => t.id === id) ?? null;
  }, [activeTrack, queue]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await TrackPlayer.setupPlayer({ autoHandleInterruptions: true });
      } catch {
        // already initialised by a previous mount
      }
      if (cancelled) return;
      await TrackPlayer.updateOptions({
        android: {
          appKilledPlaybackBehavior: AppKilledPlaybackBehavior.StopPlaybackAndRemoveNotification,
        },
        capabilities: [
          Capability.Play,
          Capability.Pause,
          Capability.SkipToNext,
          Capability.SkipToPrevious,
          Capability.SeekTo,
        ],
        compactCapabilities: [Capability.Play, Capability.Pause, Capability.SkipToNext],
      });
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Speed and pitch stick around between launches (people who pick 432 Hz
  // want it on everything).
  useEffect(() => {
    void Promise.all([SecureStore.getItemAsync(KEY_RATE), SecureStore.getItemAsync(KEY_KEEP_PITCH)])
      .then(([r, k]) => {
        const savedRate = Number(r);
        if (savedRate >= 0.5 && savedRate <= 1.5) {
          rateRef.current = savedRate;
          setRateState(savedRate);
        }
        if (k === 'false') {
          keepPitchRef.current = false;
          setKeepPitchState(false);
        }
      })
      .catch(() => {});
  }, []);

  // Rate resets per item — re-apply whenever the native player advances.
  useTrackPlayerEvents([Event.PlaybackActiveTrackChanged], () => {
    void TrackPlayer.setRate(rateRef.current);
  });

  // Report a play once a track has really been listened to: 30s, or half of
  // anything shorter. Sent immediately so a later pause or kill can't lose
  // it; failed sends (offline) ride along with the next one.
  const playRef = useRef<{ trackId: string; startedAt: number; reported: boolean } | null>(null);
  const unsentPlays = useRef<PlayEventInput[]>([]);
  const activeId = activeTrack?.id as string | undefined;
  useEffect(() => {
    playRef.current = activeId
      ? { trackId: activeId, startedAt: Date.now(), reported: false }
      : null;
  }, [activeId]);
  useEffect(() => {
    const play = playRef.current;
    if (!client || !play || play.reported) return;
    const threshold = progress.duration > 0 ? Math.min(30, progress.duration / 2) : 30;
    // Right after a track change, progress can still be the previous track's.
    if (progress.position < threshold || Date.now() - play.startedAt < 5000) return;
    play.reported = true;
    const events: PlayEventInput[] = [
      ...unsentPlays.current,
      {
        trackId: play.trackId,
        playedMs: Math.round(progress.position * 1000),
        startedAt: new Date(play.startedAt).toISOString(),
        deviceId: Platform.OS,
      },
    ];
    unsentPlays.current = [];
    client.reportPlays(events).catch(() => {
      unsentPlays.current = [...events, ...unsentPlays.current].slice(-200);
    });
  }, [client, progress.position, progress.duration]);

  const toRNTrack = useCallback(
    async (t: Track, resolveUrl: boolean) => {
      const local = localUri(t.id);
      let url: string;
      if (local) {
        url = local;
      } else {
        let streamPath = t.streamUrl;
        if (resolveUrl && !urlIsFresh(streamPath)) {
          try {
            streamPath = (await client!.refreshStreamUrl(t.id)).url;
          } catch {
            // offline or transient failure — fall through with what we have
          }
        }
        url = `${client!.mediaUrl(streamPath)}&profile=compat`;
      }
      return {
        id: t.id,
        url,
        title: t.title,
        artist: t.artistName ?? 'Unknown artist',
        album: t.albumTitle ?? undefined,
        artwork: t.artUrl ? client!.mediaUrl(t.artUrl) : undefined,
        duration: t.durationMs / 1000,
        // Linear = pitch follows speed (slowed, tunings); Music keeps pitch.
        // Set per item, so changing it means reloading the queue.
        pitchAlgorithm: keepPitchRef.current ? PitchAlgorithm.Music : PitchAlgorithm.Linear,
      };
    },
    [client, localUri],
  );

  /** Play `ordered` from `start` (optionally partway in). */
  const load = useCallback(
    (ordered: Track[], start: number, startSec = 0) => {
      setQueue(ordered);
      setLoading(true);
      void (async () => {
        try {
          // Only the starting track needs a guaranteed-fresh signed URL; the
          // rest still have plenty of validity when they come around.
          const rnTracks = await Promise.all(ordered.map((t, i) => toRNTrack(t, i === start)));
          await TrackPlayer.setQueue(rnTracks);
          await TrackPlayer.skip(start, startSec > 0 ? startSec : undefined);
          await TrackPlayer.setRate(rateRef.current);
          await TrackPlayer.play();
        } catch {
          // playback failed to start; UI stays on the previous track
        } finally {
          setLoading(false);
        }
      })();
    },
    [toRNTrack],
  );
  const loadRef = useRef(load);
  loadRef.current = load;

  const playTrack = useCallback(
    (track: Track, newQueue?: Track[]) => {
      if (!client || !ready) return;
      const base = newQueue ?? queueRef.current;
      const startIndex = Math.max(
        0,
        base.findIndex((t) => t.id === track.id),
      );
      const ordered = shuffleRef.current ? shuffledFrom(base, startIndex) : base;
      const orderedStart = shuffleRef.current
        ? 0
        : Math.max(
            0,
            ordered.findIndex((t) => t.id === track.id),
          );

      loadRef.current(ordered, orderedStart);
    },
    [client, ready],
  );

  const toggle = useCallback(() => {
    if (playing) void TrackPlayer.pause();
    else void TrackPlayer.play();
  }, [playing]);

  const seekTo = useCallback((seconds: number) => {
    void TrackPlayer.seekTo(seconds);
  }, []);

  const next = useCallback(() => {
    void TrackPlayer.skipToNext().catch(() => {});
  }, []);

  /** Restart the track first, like every other music player. */
  const previous = useCallback(() => {
    if (progress.position > 3) {
      void TrackPlayer.seekTo(0);
      return;
    }
    void TrackPlayer.skipToPrevious().catch(() => TrackPlayer.seekTo(0));
  }, [progress.position]);

  const setRate = useCallback((r: number) => {
    rateRef.current = r;
    setRateState(r);
    void TrackPlayer.setRate(r);
    void SecureStore.setItemAsync(KEY_RATE, String(r)).catch(() => {});
  }, []);

  const setKeepPitch = useCallback(
    (b: boolean) => {
      if (keepPitchRef.current === b) return;
      keepPitchRef.current = b;
      setKeepPitchState(b);
      void SecureStore.setItemAsync(KEY_KEEP_PITCH, String(b)).catch(() => {});
      // The pitch mode is baked into each loaded item: reload the queue
      // where we are so the change is heard right away.
      void (async () => {
        try {
          const index = await TrackPlayer.getActiveTrackIndex();
          if (index === undefined || !queueRef.current.length) return;
          const [{ position }, { playing: wasPlaying }] = await Promise.all([
            TrackPlayer.getProgress(),
            TrackPlayer.getPlaybackState().then((st) => ({
              playing: st.state === State.Playing || st.state === State.Buffering,
            })),
          ]);
          const rnTracks = await Promise.all(
            queueRef.current.map((t, i) => toRNTrack(t, i === index)),
          );
          await TrackPlayer.setQueue(rnTracks);
          await TrackPlayer.skip(index, position);
          await TrackPlayer.setRate(rateRef.current);
          if (wasPlaying) await TrackPlayer.play();
        } catch {
          // stays on the old mode until the next track loads
        }
      })();
    },
    [toRNTrack],
  );

  const toggleShuffle = useCallback(() => {
    shuffleRef.current = !shuffleRef.current;
    setShuffle(shuffleRef.current);
    void TrackPlayer.setRepeatMode(RepeatMode.Off);
  }, []);

  // ---- Bass boost (native audio tap, modules/baes-audio) ----
  const [bassBoost, setBassState] = useState(0);
  useEffect(() => {
    void SecureStore.getItemAsync(KEY_BASS)
      .then((v) => {
        const db = Number(v);
        if (BASS_LEVELS.includes(db) && db > 0) {
          setBassState(db);
          setNativeBassBoost(db);
        }
      })
      .catch(() => {});
  }, []);
  const setBassBoost = useCallback((db: number) => {
    setBassState(db);
    setNativeBassBoost(db);
    void SecureStore.setItemAsync(KEY_BASS, String(db)).catch(() => {});
  }, []);

  // ---- Devices: see and control your other players (like Spotify Connect) ----
  /** null = automatic (follow another device that's playing while this one is idle). */
  const [target, setTarget] = useState<string | null>(null);
  const handOffRef = useRef<(to: string) => void>(() => {});
  const onCommand = useCallback(
    (cmd: ConnectCommand) => {
      switch (cmd.type) {
        case 'play': {
          if (!cmd.queue[cmd.index]) return;
          // The queue loaded below picks this up; setKeepPitch would also
          // reload the old queue at the same time.
          if (cmd.preservePitch !== undefined) {
            keepPitchRef.current = cmd.preservePitch;
            setKeepPitchState(cmd.preservePitch);
          }
          if (cmd.rate) setRate(cmd.rate);
          setTarget(null);
          loadRef.current(cmd.queue, cmd.index, cmd.positionSec);
          return;
        }
        case 'pause':
          void TrackPlayer.pause();
          return;
        case 'resume':
          void TrackPlayer.play();
          return;
        case 'next':
          next();
          return;
        case 'previous':
          previous();
          return;
        case 'seek':
          void TrackPlayer.seekTo(cmd.positionSec);
          return;
        case 'rate':
          setKeepPitch(cmd.preservePitch);
          setRate(cmd.rate);
          return;
        case 'transfer':
          handOffRef.current(cmd.to);
          return;
      }
    },
    [next, previous, setRate, setKeepPitch],
  );
  const { selfId, devices, offsetMs, report, command } = useConnect(client, onCommand);

  // Tell the other devices what this phone is doing.
  const positionRef = useRef(0);
  positionRef.current = progress.position;
  const durationRef = useRef(0);
  durationRef.current = progress.duration;
  const lastSeekAt = useRef(0);
  useEffect(() => {
    const send = () =>
      report(
        current
          ? {
              track: current,
              playing: !!playing,
              positionSec: positionRef.current,
              durationSec: durationRef.current || current.durationMs / 1000,
              rate,
              preservePitch: keepPitch,
            }
          : null,
      );
    send();
    const timer = setInterval(() => playing && send(), 30_000);
    return () => clearInterval(timer);
  }, [current, playing, rate, keepPitch, report]);
  // Seeks (here or from the lock screen) move the position others show.
  useEffect(() => {
    if (!current) return;
    const expected = lastSeekAt.current;
    lastSeekAt.current = progress.position;
    if (Math.abs(progress.position - expected) > 3) {
      report({
        track: current,
        playing: !!playing,
        positionSec: progress.position,
        durationSec: progress.duration || current.durationMs / 1000,
        rate,
        preservePitch: keepPitch,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress.position]);

  const others = devices.filter((d) => d.id !== selfId);
  const followed =
    target && target !== selfId
      ? (others.find((d) => d.id === target) ?? null)
      : target === null && !current
        ? (others.find((d) => d.state?.playing) ?? others.find((d) => d.state?.track) ?? null)
        : null;
  const remote = followed?.state ?? null;

  useEffect(() => {
    if (target && target !== selfId && devices.length && !devices.some((d) => d.id === target)) {
      setTarget(null);
    }
  }, [devices, target, selfId]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!remote?.playing) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [remote?.playing]);

  const handOff = useCallback(
    (to: string) => {
      if (to === selfId) return;
      const cur = current;
      if (cur) {
        const { queue: q, index } = queueAround(queueRef.current, cur);
        void command(to, {
          type: 'play',
          queue: q,
          index,
          positionSec: positionRef.current,
          rate: rateRef.current,
          preservePitch: keepPitchRef.current,
        });
        void TrackPlayer.pause();
      }
      setTarget(to);
    },
    [command, current, selfId],
  );
  handOffRef.current = handOff;

  const transferTo = useCallback(
    (to: string) => {
      if (followed) {
        if (to !== followed.id) void command(followed.id, { type: 'transfer', to });
        setTarget(to);
        return;
      }
      if (to === selfId) setTarget(selfId);
      else handOff(to);
    },
    [followed, command, handOff, selfId],
  );

  // Picking a tuning sets pitch mode and speed back to back; send them to the
  // other device as one command so they can't arrive out of order.
  const pendingRate = useRef<{ id: string; rate: number; pp: boolean } | null>(null);
  const sendRate = useCallback(
    (id: string, change: { rate?: number; pp?: boolean }) => {
      const first = !pendingRate.current;
      const base = pendingRate.current ?? {
        id,
        rate: remote?.rate ?? 1,
        pp: remote?.preservePitch ?? true,
      };
      pendingRate.current = { ...base, ...change, id };
      if (!first) return;
      setTimeout(() => {
        const p = pendingRate.current!;
        pendingRate.current = null;
        void command(p.id, { type: 'rate', rate: p.rate, preservePitch: p.pp });
      }, 0);
    },
    [command, remote?.rate, remote?.preservePitch],
  );

  const activeDevice = followed ?? devices.find((d) => d.id === selfId) ?? null;

  const value = useMemo<PlayerState>(() => {
    const shared = {
      shuffle,
      toggleShuffle,
      devices,
      selfId,
      activeDevice,
      transferTo,
      bassBoost,
      setBassBoost,
    };
    if (followed) {
      const id = followed.id;
      const st = followed.state;
      return {
        ...shared,
        current: st?.track ?? null,
        queue: [],
        playing: st?.playing ?? false,
        loading: false,
        positionSec: st ? devicePosition(st, now + offsetMs) : 0,
        durationSec: st?.durationSec ?? 0,
        rate: st?.rate ?? 1,
        keepPitch: st?.preservePitch ?? true,
        setRate: (r: number) => sendRate(id, { rate: r }),
        setKeepPitch: (b: boolean) => sendRate(id, { pp: b }),
        playTrack: (track: Track, newQueue?: Track[]) => {
          const around = queueAround(newQueue ?? [track], track);
          void command(id, { type: 'play', ...around, positionSec: 0 });
        },
        toggle: () => void command(id, { type: st?.playing ? 'pause' : 'resume' }),
        next: () => void command(id, { type: 'next' }),
        previous: () => void command(id, { type: 'previous' }),
        seekTo: (sec: number) => void command(id, { type: 'seek', positionSec: sec }),
      };
    }
    return {
      ...shared,
      current,
      queue,
      playing: playing ?? false,
      loading,
      positionSec: progress.position,
      durationSec: progress.duration,
      rate,
      keepPitch,
      setRate,
      setKeepPitch,
      playTrack,
      toggle,
      next,
      previous,
      seekTo,
    };
  }, [
    shuffle,
    toggleShuffle,
    devices,
    selfId,
    activeDevice,
    transferTo,
    bassBoost,
    setBassBoost,
    followed,
    now,
    offsetMs,
    sendRate,
    command,
    current,
    queue,
    playing,
    loading,
    progress.position,
    progress.duration,
    rate,
    keepPitch,
    setRate,
    setKeepPitch,
    playTrack,
    toggle,
    next,
    previous,
    seekTo,
  ]);

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerState {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within PlayerProvider');
  return ctx;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function formatSeconds(sec: number): string {
  return formatDuration(sec * 1000);
}
