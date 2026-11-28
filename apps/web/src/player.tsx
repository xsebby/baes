import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  activeTuning,
  devicePosition,
  withWidth,
  type ConnectCommand,
  type ConnectDevice,
  type Track,
} from '@baes/core';
import { useAuth } from './state';
import { thisDevice, useConnect } from './connect';

interface PlayerState {
  current: Track | null;
  queue: Track[];
  playing: boolean;
  positionSec: number;
  durationSec: number;
  volume: number;
  rate: number;
  preservePitch: boolean;
  shuffle: boolean;
  toggleShuffle: () => void;
  playTrack: (track: Track, queue?: Track[]) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seekTo: (sec: number) => void;
  setVolume: (v: number) => void;
  setRate: (r: number) => void;
  setPreservePitch: (b: boolean) => void;
  /** 0..1 smoothed audio energy for reactive visuals; 0 when unavailable. */
  getLevel: () => number;
  /** Frequency magnitudes (0..255, low to high), or null when unavailable. */
  getSpectrum: () => Uint8Array | null;
  /** Your other open players (desktop app, other browsers), and this one. */
  devices: ConnectDevice[];
  selfId: string;
  /** The device the controls drive: this one, or another you're controlling. */
  activeDevice: ConnectDevice | null;
  transferTo: (deviceId: string) => void;
  /** AirPlay / Cast picker, where the browser has one. */
  canPickSpeaker: boolean;
  pickSpeaker: () => void;
  /** Bass boost in dB, one of BASS_LEVELS (this device only). */
  bassBoost: number;
  setBassBoost: (db: number) => void;
}

const MAX_SENT_QUEUE = 500;
/** Bass boost steps in dB: off, low, medium, high. */
export const BASS_LEVELS = [0, 4, 8, 12];

/** At most MAX_SENT_QUEUE tracks around `track`, for handing a queue to another device. */
function queueAround(queue: Track[], track: Track) {
  const q = queue.some((t) => t.id === track.id) ? queue : [track];
  const at = q.findIndex((t) => t.id === track.id);
  const start = Math.max(0, Math.min(at - 50, q.length - MAX_SENT_QUEUE));
  const slice = q.slice(start, start + MAX_SENT_QUEUE);
  return { queue: slice, index: at - start };
}

const PlayerContext = createContext<PlayerState | null>(null);

/** What the desktop app (apps/desktop/preload.cjs) passes on to Discord. */
interface NowPlaying {
  title: string;
  artist: string | null;
  album: string | null;
  /** Absolute cover URL Discord can fetch, or null. */
  artUrl: string | null;
  positionSec: number;
  durationSec: number;
  rate: number;
  /** Tuning in Hz when one is on (not 440), e.g. 432. */
  tuning: number | null;
}

declare global {
  interface Window {
    /** Only present inside the bæs desktop app. */
    baesDesktop?: { setNowPlaying: (np: NowPlaying | null) => void };
  }
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { client } = useAuth();
  const audioRef = useRef<HTMLAudioElement>(new Audio());
  const [current, setCurrent] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [playing, setPlaying] = useState(false);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [volume, setVolumeState] = useState(
    () => Number(localStorage.getItem('baes.volume') ?? '1') || 1,
  );
  // Speed and pitch stick around between visits (people who pick 432 Hz
  // want it on everything).
  const [rate, setRateState] = useState(() => {
    const r = Number(readSetting('baes.rate'));
    return r >= 0.5 && r <= 1.5 ? r : 1;
  });
  const [preservePitch, setPreservePitchState] = useState(
    () => readSetting('baes.preservePitch') !== 'false',
  );
  const rateRef = useRef(rate);
  const preservePitchRef = useRef(preservePitch);
  const [shuffle, setShuffle] = useState(false);
  const shuffleRef = useRef(false);
  const toggleShuffle = useCallback(() => {
    shuffleRef.current = !shuffleRef.current;
    setShuffle(shuffleRef.current);
  }, []);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const freqRef = useRef<Uint8Array<ArrayBuffer> | null>(null);

  // Bass boost in dB (0 = off). Local to this device; remembered.
  const [bassBoost, setBassBoostState] = useState(() => {
    const db = Number(readSetting('baes.bassBoost'));
    return BASS_LEVELS.includes(db) ? db : 0;
  });
  const bassBoostRef = useRef(bassBoost);
  const bassRef = useRef<{ bass: BiquadFilterNode; headroom: GainNode } | null>(null);
  const applyBass = useCallback((db: number) => {
    const nodes = bassRef.current;
    if (!nodes) return;
    const t = nodes.bass.context.currentTime;
    nodes.bass.gain.setTargetAtTime(db, t, 0.05);
    nodes.headroom.gain.setTargetAtTime(Math.pow(10, (-db * 0.5) / 20), t, 0.05);
  }, []);
  const setBassBoost = useCallback(
    (db: number) => {
      bassBoostRef.current = db;
      setBassBoostState(db);
      applyBass(db);
      writeSetting('baes.bassBoost', String(db));
    },
    [applyBass],
  );

  // Lazily wire the analyser on first play (AudioContext needs a user gesture).
  const ensureAnalyser = useCallback(() => {
    if (analyserRef.current) return;
    try {
      const Ctx =
        window.AudioContext ??
        (window as never as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const src = ctx.createMediaElementSource(audioRef.current);
      // Bass boost: a low shelf, with the volume pulled down a bit to match so
      // boosted kicks don't clip.
      const bass = ctx.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 120;
      const headroom = ctx.createGain();
      bassRef.current = { bass, headroom };
      applyBass(bassBoostRef.current);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.82;
      src.connect(bass);
      bass.connect(headroom);
      headroom.connect(analyser);
      analyser.connect(ctx.destination);
      analyserRef.current = analyser;
      freqRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    } catch {
      // analysis unavailable — visuals fall back to time-based animation
    }
  }, [applyBass]);

  const getSpectrum = useCallback((): Uint8Array | null => {
    const analyser = analyserRef.current;
    const buf = freqRef.current;
    if (!analyser || !buf) return null;
    analyser.getByteFrequencyData(buf);
    return buf;
  }, []);

  const getLevel = useCallback((): number => {
    const analyser = analyserRef.current;
    const buf = freqRef.current;
    if (!analyser || !buf) return 0;
    analyser.getByteFrequencyData(buf);
    // weight the low end — kick/bass is what you want visuals to breathe with
    let sum = 0;
    const n = Math.max(8, Math.floor(buf.length * 0.25));
    for (let i = 0; i < n; i++) sum += buf[i]!;
    return Math.min(1, sum / n / 220);
  }, []);

  // Refs so MediaSession/ended handlers see fresh values without re-binding.
  const currentRef = useRef(current);
  currentRef.current = current;
  const queueRef = useRef(queue);
  queueRef.current = queue;

  const playTrack = useCallback(
    (track: Track, newQueue?: Track[], startSec = 0) => {
      const audio = audioRef.current;
      setCurrent(track);
      if (newQueue) setQueue(newQueue);
      void (async () => {
        let path = track.streamUrl;
        try {
          path = (await client.refreshStreamUrl(track.id)).url;
        } catch {
          // fall back to the embedded URL
        }
        audio.src = client.mediaUrl(path);
        if (startSec > 0) {
          audio.addEventListener(
            'loadedmetadata',
            () => {
              audio.currentTime = startSec;
            },
            { once: true },
          );
        }
        audio.play().catch(() => {});
        if ('mediaSession' in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.artistName ?? 'Unknown artist',
            album: track.albumTitle ?? undefined,
            artwork: track.artUrl ? [{ src: client.artUrl(track.artUrl, 640) }] : [],
          });
        }
      })();
    },
    [client],
  );

  const skipTo = useCallback(
    (direction: 1 | -1) => {
      const cur = currentRef.current;
      const q = queueRef.current;
      if (!cur) return;
      if (shuffleRef.current && direction === 1 && q.length > 1) {
        let pick = cur;
        while (pick.id === cur.id) {
          pick = q[Math.floor(Math.random() * q.length)]!;
        }
        playTrack(pick);
        return;
      }
      const idx = q.findIndex((t) => t.id === cur.id);
      const nextTrack = q[idx + direction];
      if (nextTrack) playTrack(nextTrack);
    },
    [playTrack],
  );

  useEffect(() => {
    const audio = audioRef.current;
    audio.volume = volume;
    audio.playbackRate = rate;
    audio.preservesPitch = preservePitch;
    const onTime = () => setPositionSec(audio.currentTime);
    const onDur = () => setDurationSec(audio.duration || 0);
    const onPlay = () => {
      ensureAnalyser();
      // Started without a click (e.g. from another device): the audio graph
      // may begin suspended, which would play silence.
      const ctx = analyserRef.current?.context as AudioContext | undefined;
      if (ctx?.state === 'suspended') void ctx.resume().catch(() => {});
      setPlaying(true);
    };
    const onPause = () => setPlaying(false);
    const onEnded = () => skipTo(1);
    // Browsers reset playbackRate on new sources and Safari defers changes made
    // while paused — re-assert our settings whenever the element (re)activates.
    const reassert = () => {
      audio.playbackRate = rateRef.current;
      audio.preservesPitch = preservePitchRef.current;
    };
    audio.addEventListener('loadedmetadata', reassert);
    audio.addEventListener('canplay', reassert);
    audio.addEventListener('seeked', reassert);
    audio.addEventListener('play', reassert);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('durationchange', onDur);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('durationchange', onDur);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('loadedmetadata', reassert);
      audio.removeEventListener('canplay', reassert);
      audio.removeEventListener('seeked', reassert);
      audio.removeEventListener('play', reassert);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skipTo, ensureAnalyser]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => audioRef.current.play());
    ms.setActionHandler('pause', () => audioRef.current.pause());
    ms.setActionHandler('previoustrack', () => skipTo(-1));
    ms.setActionHandler('nexttrack', () => skipTo(1));
    ms.setActionHandler('seekto', (d) => {
      if (d.seekTime != null) audioRef.current.currentTime = d.seekTime;
    });
  }, [skipTo]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }, []);

  const seekTo = useCallback((sec: number) => {
    audioRef.current.currentTime = sec;
    setPositionSec(sec);
  }, []);

  const setVolume = useCallback((v: number) => {
    audioRef.current.volume = v;
    setVolumeState(v);
    localStorage.setItem('baes.volume', String(v));
  }, []);

  const setRate = useCallback((r: number) => {
    rateRef.current = r;
    audioRef.current.playbackRate = r;
    setRateState(r);
    writeSetting('baes.rate', String(r));
  }, []);

  const setPreservePitch = useCallback((b: boolean) => {
    preservePitchRef.current = b;
    audioRef.current.preservesPitch = b;
    setPreservePitchState(b);
    writeSetting('baes.preservePitch', String(b));
  }, []);

  // ---- Devices: see and control your other players (like Spotify Connect) ----
  const self = useMemo(() => thisDevice(), []);
  /** null = automatic (follow another device that's playing while this one is idle). */
  const [target, setTarget] = useState<string | null>(null);
  const handOffRef = useRef<(to: string) => void>(() => {});

  const onCommand = useCallback(
    (cmd: ConnectCommand) => {
      const audio = audioRef.current;
      switch (cmd.type) {
        case 'play': {
          const t = cmd.queue[cmd.index];
          if (!t) return;
          if (cmd.preservePitch !== undefined) setPreservePitch(cmd.preservePitch);
          if (cmd.rate) setRate(cmd.rate);
          setTarget(null);
          playTrack(t, cmd.queue, cmd.positionSec);
          return;
        }
        case 'pause':
          audio.pause();
          return;
        case 'resume':
          audio.play().catch(() => {});
          return;
        case 'next':
          skipTo(1);
          return;
        case 'previous':
          skipTo(-1);
          return;
        case 'seek':
          audio.currentTime = cmd.positionSec;
          return;
        case 'rate':
          setPreservePitch(cmd.preservePitch);
          setRate(cmd.rate);
          return;
        case 'transfer':
          handOffRef.current(cmd.to);
          return;
      }
    },
    [playTrack, skipTo, setRate, setPreservePitch],
  );
  const { devices, offsetMs, report, command } = useConnect(client, self, onCommand);

  // Tell the other devices what this one is doing.
  useEffect(() => {
    const audio = audioRef.current;
    const send = () =>
      report(
        current
          ? {
              track: current,
              playing: !audio.paused,
              positionSec: audio.currentTime || 0,
              durationSec: audio.duration || current.durationMs / 1000,
              rate: audio.playbackRate,
              preservePitch: preservePitchRef.current,
            }
          : null,
      );
    send();
    const events = ['play', 'pause', 'seeked', 'ratechange', 'loadedmetadata'];
    for (const e of events) audio.addEventListener(e, send);
    // Small drift corrections while playing.
    const timer = setInterval(() => {
      if (!audio.paused) send();
    }, 30_000);
    return () => {
      for (const e of events) audio.removeEventListener(e, send);
      clearInterval(timer);
    };
  }, [current, preservePitch, report]);

  const others = devices.filter((d) => d.id !== self.id);
  const followed =
    target && target !== self.id
      ? (others.find((d) => d.id === target) ?? null)
      : target === null && !current
        ? (others.find((d) => d.state?.playing) ?? others.find((d) => d.state?.track) ?? null)
        : null;
  const remote = followed?.state ?? null;

  // The device we were controlling went away: back to automatic.
  useEffect(() => {
    if (target && target !== self.id && devices.length && !devices.some((d) => d.id === target)) {
      setTarget(null);
    }
  }, [devices, target, self.id]);

  // Remote position moves on its own; re-render twice a second while it plays.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!remote?.playing) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [remote?.playing]);

  // Picking a tuning sets pitch mode and speed back to back; send them to
  // the other device as one command so they can't arrive out of order.
  const pendingRate = useRef<{ id: string; rate: number; pp: boolean } | null>(null);
  const sendRate = useCallback(
    (id: string, change: { rate?: number; pp?: boolean }) => {
      const base = pendingRate.current ?? {
        id,
        rate: remote?.rate ?? 1,
        pp: remote?.preservePitch ?? true,
      };
      const first = !pendingRate.current;
      pendingRate.current = { ...base, ...change, id };
      if (!first) return;
      queueMicrotask(() => {
        const p = pendingRate.current!;
        pendingRate.current = null;
        void command(p.id, { type: 'rate', rate: p.rate, preservePitch: p.pp });
      });
    },
    [command, remote?.rate, remote?.preservePitch],
  );

  /** This device is the source: give its queue and spot to `to`, then stop here. */
  const handOff = useCallback(
    (to: string) => {
      if (to === self.id) return;
      const audio = audioRef.current;
      const cur = currentRef.current;
      if (cur) {
        const { queue: q, index } = queueAround(queueRef.current, cur);
        void command(to, {
          type: 'play',
          queue: q,
          index,
          positionSec: audio.currentTime || 0,
          rate: rateRef.current,
          preservePitch: preservePitchRef.current,
        });
        audio.pause();
      }
      setTarget(to);
    },
    [command, self.id],
  );
  handOffRef.current = handOff;

  const transferTo = useCallback(
    (to: string) => {
      if (followed) {
        if (to !== followed.id) void command(followed.id, { type: 'transfer', to });
        setTarget(to);
        return;
      }
      if (to === self.id) setTarget(self.id);
      else handOff(to);
    },
    [followed, command, handOff, self.id],
  );

  // AirPlay (Safari) or Cast (Chrome) from the page; the desktop app uses
  // whatever output macOS is set to.
  const proto = HTMLMediaElement.prototype as unknown as Record<string, unknown>;
  const canPickSpeaker =
    !window.baesDesktop && ('webkitShowPlaybackTargetPicker' in proto || 'remote' in proto);
  const pickSpeaker = useCallback(() => {
    const audio = audioRef.current as HTMLAudioElement & {
      webkitShowPlaybackTargetPicker?: () => void;
      remote?: { prompt: () => Promise<void> };
    };
    if (audio.webkitShowPlaybackTargetPicker) audio.webkitShowPlaybackTargetPicker();
    else audio.remote?.prompt().catch(() => {});
  }, []);
  useEffect(() => {
    audioRef.current.setAttribute('x-webkit-airplay', 'allow');
  }, []);

  // ---- Discord (desktop app only): whatever this account is playing, here
  // or on another device; cleared while nothing plays. ----
  const artLinks = useRef(new Map<string, { url: string; expiresAt: number }>());
  const elsewhere = !playing
    ? (others.find((d) => d.state?.playing && d.state.track)?.state ?? null)
    : null;
  useEffect(() => {
    const desktop = window.baesDesktop;
    if (!desktop) return;
    const audio = audioRef.current;
    const track = elsewhere ? elsewhere.track : current && !audio.paused ? current : null;
    let art: string | null = null;
    let cancelled = false;
    const report = () => {
      if (!track) return desktop.setNowPlaying(null);
      const r = elsewhere ? elsewhere.rate : audio.playbackRate;
      const pp = elsewhere ? elsewhere.preservePitch : preservePitchRef.current;
      const tuning = activeTuning(r, pp);
      desktop.setNowPlaying({
        title: track.title,
        artist: track.artistName,
        album: track.albumTitle,
        artUrl: art,
        positionSec: elsewhere
          ? devicePosition(elsewhere, Date.now() + offsetMs)
          : audio.currentTime,
        durationSec: elsewhere ? elsewhere.durationSec : audio.duration || track.durationMs / 1000,
        rate: r,
        tuning: tuning && tuning.hz !== 440 ? tuning.hz : null,
      });
    };
    report();
    // Discord fetches the cover itself, so it needs a fresh absolute link
    // (library art URLs expire after a day or two).
    const albumId = track?.artUrl ? track.albumId : null;
    if (albumId) {
      const cached = artLinks.current.get(albumId);
      if (cached && cached.expiresAt > Date.now() + 60 * 60 * 1000) {
        art = withWidth(cached.url, 640);
        report();
      } else {
        client
          .artLink(albumId)
          .then(({ url, expiresAt }) => {
            artLinks.current.set(albumId, { url, expiresAt: Date.parse(expiresAt) });
            if (cancelled) return;
            art = withWidth(url, 640);
            report();
          })
          .catch(() => {});
      }
    }
    if (elsewhere) return () => void (cancelled = true);
    // Seeks and speed changes move the end time Discord counts down to.
    audio.addEventListener('seeked', report);
    audio.addEventListener('ratechange', report);
    audio.addEventListener('durationchange', report);
    return () => {
      cancelled = true;
      audio.removeEventListener('seeked', report);
      audio.removeEventListener('ratechange', report);
      audio.removeEventListener('durationchange', report);
    };
  }, [client, current, playing, preservePitch, elsewhere, offsetMs]);

  const local = useMemo(
    () => ({
      current,
      queue,
      playing,
      positionSec,
      durationSec,
      rate,
      preservePitch,
      playTrack,
      toggle,
      next: () => skipTo(1),
      previous: () => skipTo(-1),
      seekTo,
      setRate,
      setPreservePitch,
    }),
    [
      current,
      queue,
      playing,
      positionSec,
      durationSec,
      rate,
      preservePitch,
      playTrack,
      toggle,
      skipTo,
      seekTo,
      setRate,
      setPreservePitch,
    ],
  );

  const controls = useMemo(() => {
    if (!followed) return local;
    const id = followed.id;
    const st = followed.state;
    return {
      current: st?.track ?? null,
      queue: [] as Track[],
      playing: st?.playing ?? false,
      positionSec: st ? devicePosition(st, now + offsetMs) : 0,
      durationSec: st?.durationSec ?? 0,
      rate: st?.rate ?? 1,
      preservePitch: st?.preservePitch ?? true,
      playTrack: (track: Track, newQueue?: Track[]) => {
        const around = queueAround(newQueue ?? [track], track);
        void command(id, { type: 'play', ...around, positionSec: 0 });
      },
      toggle: () => void command(id, { type: st?.playing ? 'pause' : 'resume' }),
      next: () => void command(id, { type: 'next' }),
      previous: () => void command(id, { type: 'previous' }),
      seekTo: (sec: number) => void command(id, { type: 'seek', positionSec: sec }),
      setRate: (r: number) => sendRate(id, { rate: r }),
      setPreservePitch: (b: boolean) => sendRate(id, { pp: b }),
    };
  }, [followed, local, now, offsetMs, command, sendRate]);

  const activeDevice = followed ?? devices.find((d) => d.id === self.id) ?? null;

  const value = useMemo(
    () => ({
      ...controls,
      volume,
      shuffle,
      toggleShuffle,
      setVolume,
      getLevel: followed ? () => 0 : getLevel,
      getSpectrum: followed ? () => null : getSpectrum,
      devices,
      selfId: self.id,
      activeDevice,
      transferTo,
      canPickSpeaker,
      pickSpeaker,
      bassBoost,
      setBassBoost,
    }),
    [
      controls,
      volume,
      shuffle,
      toggleShuffle,
      setVolume,
      followed,
      getLevel,
      getSpectrum,
      devices,
      self.id,
      activeDevice,
      transferTo,
      canPickSpeaker,
      pickSpeaker,
      bassBoost,
      setBassBoost,
    ],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerState {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer outside provider');
  return ctx;
}

function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage blocked; the setting just won't survive a reload
  }
}
