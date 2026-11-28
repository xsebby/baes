import { useEffect, useRef, useState } from 'react';

// ---- Accent color picker: presets, a saturation/brightness square, a hue
// slider and a hex field. ----

interface Hsv {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

function hexToHsv(hex: string): Hsv | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return (
    '#' +
    [f(5), f(3), f(1)]
      .map((x) =>
        Math.round(x * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

/** Calls `onMove` with the pointer's 0..1 position inside `el` while dragging. */
function useDrag(onMove: (x: number, y: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const move = useRef(onMove);
  move.current = onMove;
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    const at = (ev: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      move.current(
        Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)),
        Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)),
      );
    };
    at(e);
    const onMoveEv = (ev: PointerEvent) => at(ev);
    const up = () => {
      el.removeEventListener('pointermove', onMoveEv);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', onMoveEv);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return { ref, onPointerDown };
}

export function ColorPicker({
  value,
  presets,
  onChange,
}: {
  value: string;
  presets: { name: string; value: string }[];
  onChange: (hex: string) => void;
}) {
  // Kept separately so hue survives dragging to grey/black (where hex loses it).
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value) ?? { h: 220, s: 0.45, v: 1 });
  const [hex, setHex] = useState(value);
  const lastSent = useRef(value);

  // Follow outside changes (preset clicks).
  useEffect(() => {
    if (value.toLowerCase() === lastSent.current.toLowerCase()) return;
    const next = hexToHsv(value);
    if (next) setHsv(next);
    setHex(value);
    lastSent.current = value;
  }, [value]);

  const commit = (next: Hsv) => {
    setHsv(next);
    const out = hsvToHex(next);
    setHex(out);
    lastSent.current = out;
    onChange(out);
  };

  const square = useDrag((x, y) => commit({ ...hsv, s: x, v: 1 - y }));
  const hue = useDrag((x) => commit({ ...hsv, h: x * 360 }));
  const isPreset = presets.some((p) => p.value.toLowerCase() === value.toLowerCase());

  return (
    <div className="cpick">
      <div className="cpick-presets">
        {presets.map((p) => (
          <button
            key={p.value}
            className={`cpick-swatch${p.value.toLowerCase() === value.toLowerCase() ? ' active' : ''}`}
            style={{ '--c': p.value } as React.CSSProperties}
            title={p.name}
            aria-label={p.name}
            onClick={() => onChange(p.value)}
          />
        ))}
      </div>

      <div
        className="cpick-square"
        ref={square.ref}
        onPointerDown={square.onPointerDown}
        style={{ '--hue': `hsl(${hsv.h} 100% 50%)` } as React.CSSProperties}
      >
        <div
          className="cpick-thumb"
          style={{
            left: `${hsv.s * 100}%`,
            top: `${(1 - hsv.v) * 100}%`,
            background: hsvToHex(hsv),
          }}
        />
      </div>

      <div className="cpick-hue" ref={hue.ref} onPointerDown={hue.onPointerDown}>
        <div
          className="cpick-thumb"
          style={{
            left: `${(hsv.h / 360) * 100}%`,
            top: '50%',
            background: `hsl(${hsv.h} 100% 50%)`,
          }}
        />
      </div>

      <div className="cpick-row">
        <span
          className={`cpick-preview${isPreset ? '' : ' custom'}`}
          style={{ background: value }}
        />
        <input
          className="cpick-hex"
          value={hex}
          spellCheck={false}
          maxLength={7}
          onChange={(e) => {
            const t = e.target.value;
            setHex(t);
            const next = hexToHsv(t);
            if (next) {
              setHsv(next);
              const out = hsvToHex(next);
              lastSent.current = out;
              onChange(out);
            }
          }}
          onBlur={() => setHex(value)}
        />
      </div>
    </div>
  );
}
