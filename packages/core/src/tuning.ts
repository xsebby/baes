/**
 * Tunings: retune a song so its notes land on a chosen frequency (432 Hz,
 * the Solfeggio "healing" frequencies, ...). Music is normally tuned to
 * A = 440 Hz; we shift the whole song so the nearest note to `hz` lands
 * exactly on it. Done like a turntable: the pitch shift also changes speed by
 * the same small amount (at most ~3%).
 */
export interface Tuning {
  hz: number;
  name: string;
  /** Playback rate that applies it (pitch follows speed). */
  rate: number;
}

function rateFor(hz: number): number {
  const semis = Math.round(12 * Math.log2(hz / 440));
  const nearest = 440 * Math.pow(2, semis / 12);
  return Number((hz / nearest).toFixed(4));
}

const t = (hz: number, name: string): Tuning => ({ hz, name, rate: rateFor(hz) });

export const TUNINGS: Tuning[] = [
  t(440, 'Standard'),
  t(432, 'Natural'),
  t(256, 'Scientific'),
  // The Solfeggio frequencies
  t(174, 'Grounding'),
  t(285, 'Renewal'),
  t(396, 'Release'),
  t(417, 'Change'),
  t(528, 'Love'),
  t(639, 'Connection'),
  t(741, 'Clarity'),
  t(852, 'Intuition'),
  t(963, 'Divine'),
];

/** The tuning the player is on, if any (440 only when nothing else is changed). */
export function activeTuning(rate: number, keepPitch: boolean): Tuning | null {
  if (Math.abs(rate - 1) < 0.0006) return TUNINGS[0]!;
  if (keepPitch) return null;
  return TUNINGS.find((x) => x.hz !== 440 && Math.abs(x.rate - rate) < 0.0006) ?? null;
}
