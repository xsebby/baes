import type { Track } from './types.js';

/**
 * Devices ("bæs Connect"): every open player (web tab, desktop app) checks in
 * with the server, says what it's playing, and can be told what to play by
 * your other devices — like Spotify Connect.
 */
export type DeviceKind = 'web' | 'desktop' | 'phone';

export interface DeviceState {
  track: Track | null;
  playing: boolean;
  positionSec: number;
  durationSec: number;
  rate: number;
  preservePitch: boolean;
  /** Server time (ms) when positionSec was true. */
  at: number;
}

export interface ConnectDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  state: DeviceState | null;
}

export type ConnectCommand =
  | {
      type: 'play';
      queue: Track[];
      index: number;
      positionSec: number;
      rate?: number;
      preservePitch?: boolean;
    }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'seek'; positionSec: number }
  | { type: 'rate'; rate: number; preservePitch: boolean }
  /** Hand what you're playing (queue and spot) over to another device. */
  | { type: 'transfer'; to: string };

/** Sent down the event stream. */
export type ConnectEvent =
  | { type: 'devices'; devices: ConnectDevice[]; serverNow: number }
  | { type: 'command'; from: string; command: ConnectCommand };

/** Where a device's song is now, given how long ago it reported. */
export function devicePosition(state: DeviceState, serverNow: number): number {
  if (!state.playing) return state.positionSec;
  const pos = state.positionSec + ((serverNow - state.at) / 1000) * state.rate;
  return state.durationSec ? Math.min(pos, state.durationSec) : pos;
}
