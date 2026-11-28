/** A track's lyrics: `synced` is LRC ("[mm:ss.xx] line"), `plain` is unsynced. */
export interface Lyrics {
  synced: string | null;
  plain: string | null;
  /** lrclib = looked up; manual = pasted by the owner; none = nothing found. */
  source: 'lrclib' | 'manual' | 'none';
}

export interface LyricLine {
  /** Seconds into the song. */
  time: number;
  text: string;
}

const STAMP = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

/** LRC text → lines sorted by time. Lines with several stamps repeat. */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(STAMP)];
    if (!stamps.length) continue;
    const text = raw.replace(STAMP, '').trim();
    for (const m of stamps) {
      const frac = m[3] ? Number(m[3]) / Math.pow(10, m[3].length) : 0;
      out.push({ time: Number(m[1]) * 60 + Number(m[2]) + frac, text });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Index of the line being sung at `sec` (-1 before the first). */
export function activeLine(lines: LyricLine[], sec: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.time <= sec) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
