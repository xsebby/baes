import { useEffect, useRef, type RefObject } from 'react';

// ---- "Speaker" fullscreen style, after the 2010s NCS / Trap Nation videos:
// the cover is a speaker cone that thumps with the kick, a mirrored spectrum
// ring sits around it, particles fly outward with the energy, and the whole
// thing shakes a little on heavy bass. ----

const BARS = 72; // per side; mirrored left/right
const PARTICLES = 140;

interface Particle {
  angle: number;
  dist: number;
  speed: number;
  size: number;
  alpha: number;
}

function newParticle(spread = 1): Particle {
  return {
    angle: Math.random() * Math.PI * 2,
    dist: Math.random() * spread,
    speed: 0.0008 + Math.random() * 0.0022,
    size: 0.6 + Math.random() * 1.8,
    alpha: 0.25 + Math.random() * 0.6,
  };
}

/** Spectrum bins → BARS heights (0..1), spread so bass doesn't fill half the ring. */
function toBars(spectrum: Uint8Array, out: Float32Array) {
  const usable = Math.floor(spectrum.length * 0.45); // ~0–10 kHz
  for (let i = 0; i < BARS; i++) {
    // Square-ish curve: more bars for the low end, where the action is.
    const a = Math.floor(Math.pow(i / BARS, 1.6) * usable) + 1;
    const b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / BARS, 1.6) * usable) + 1);
    let peak = 0;
    for (let j = a; j < b; j++) peak = Math.max(peak, spectrum[j] ?? 0);
    // Highs are quieter in real music; lift them so the ring stays round.
    const v = (peak / 255) * (0.75 + (0.6 * i) / BARS);
    out[i] = Math.min(1, v * v * 1.15);
  }
}

export function SpeakerVisualizer({
  artSrc,
  color,
  playing,
  getSpectrum,
  getLevel,
  particlesRef,
}: {
  /** A full-screen canvas behind everything, for the particles. */
  particlesRef: RefObject<HTMLCanvasElement | null>;
  artSrc: string | null;
  color: string;
  playing: boolean;
  getSpectrum: () => Uint8Array | null;
  getLevel: () => number;
}) {
  const ringRef = useRef<HTMLCanvasElement>(null);
  const shakeRef = useRef<HTMLDivElement>(null);
  const art = useRef<HTMLImageElement | null>(null);
  const live = useRef({ color, playing });
  live.current = { color, playing };

  useEffect(() => {
    art.current = null;
    if (!artSrc) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => (art.current = img);
    img.src = artSrc;
  }, [artSrc]);

  useEffect(() => {
    const ring = ringRef.current;
    const bg = particlesRef.current;
    if (!ring || !bg) return;
    const rctx = ring.getContext('2d')!;
    const bctx = bg.getContext('2d')!;
    const bars = new Float32Array(BARS);
    const shown = new Float32Array(BARS);
    const particles = Array.from({ length: PARTICLES }, () => newParticle());
    let bass = 0;
    let level = 0;
    let raf = 0;
    let t0 = performance.now();

    const fit = (c: HTMLCanvasElement) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      return dpr;
    };

    const frame = (now: number) => {
      const dt = Math.min(50, now - t0);
      t0 = now;
      const { color: accent, playing: on } = live.current;
      const spectrum = on ? getSpectrum() : null;
      if (spectrum) {
        toBars(spectrum, bars);
        // Kick drum lives in the first few bins.
        let low = 0;
        for (let i = 1; i < 5; i++) low += spectrum[i] ?? 0;
        const target = Math.pow(low / (4 * 255), 2.2);
        bass += (target - bass) * (target > bass ? 0.55 : 0.12);
        level += (getLevel() - level) * 0.2;
      } else {
        bars.fill(0);
        bass *= 0.9;
        level *= 0.95;
      }
      for (let i = 0; i < BARS; i++) {
        // Fast attack, slow fall: bars snap up and drift down.
        const target = bars[i]!;
        const cur = shown[i]!;
        shown[i] = cur + (target - cur) * (target > cur ? 0.6 : 0.14);
      }

      // ---- background: particles streaming out from the middle ----
      const bdpr = fit(bg);
      const bw = bg.width;
      const bh = bg.height;
      bctx.clearRect(0, 0, bw, bh);
      // Stream from wherever the speaker sits on screen.
      const box = ring.getBoundingClientRect();
      const page = bg.getBoundingClientRect();
      const cx = (box.left + box.width / 2 - page.left) * bdpr;
      const cy = (box.top + box.height / 2 - page.top) * bdpr;
      const reach = Math.hypot(bw, bh) / 2;
      bctx.fillStyle = accent;
      for (const p of particles) {
        p.dist += p.speed * dt * (0.3 + level * 3 + bass * 6);
        if (p.dist > 1) Object.assign(p, newParticle(0.08));
        const r = 60 * bdpr + p.dist * reach;
        bctx.globalAlpha = p.alpha * Math.min(1, p.dist * 4) * (0.35 + level);
        bctx.beginPath();
        bctx.arc(
          cx + Math.cos(p.angle) * r,
          cy + Math.sin(p.angle) * r,
          p.size * bdpr * (1 + bass),
          0,
          Math.PI * 2,
        );
        bctx.fill();
      }
      bctx.globalAlpha = 1;

      // ---- the speaker ----
      const dpr = fit(ring);
      const w = ring.width;
      const h = ring.height;
      const mid = w / 2;
      rctx.clearRect(0, 0, w, h);
      // Sized so the cone at full thump plus the longest bar fits the canvas.
      const base = Math.min(w, h) * 0.27;
      const cone = base * (1 + bass * 0.09);

      // Spectrum ring: bars out from the rim, mirrored so it's symmetric.
      rctx.save();
      rctx.translate(mid, h / 2);
      rctx.lineCap = 'round';
      rctx.strokeStyle = accent;
      rctx.shadowColor = accent;
      rctx.shadowBlur = 18 * dpr * (0.4 + level);
      rctx.lineWidth = Math.max(2, ((Math.PI * 2 * base) / (BARS * 2)) * 0.55);
      for (let side = -1; side <= 1; side += 2) {
        for (let i = 0; i < BARS; i++) {
          const a = -Math.PI / 2 + side * ((i + 0.5) / BARS) * Math.PI;
          const len = 3 * dpr + shown[i]! * base * 0.55;
          const r0 = cone + 8 * dpr;
          rctx.beginPath();
          rctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
          rctx.lineTo(Math.cos(a) * (r0 + len), Math.sin(a) * (r0 + len));
          rctx.stroke();
        }
      }
      rctx.shadowBlur = 0;

      // Surround: the rubber ring, catching light as it moves.
      rctx.beginPath();
      rctx.arc(0, 0, cone + 4 * dpr, 0, Math.PI * 2);
      rctx.lineWidth = 7 * dpr;
      rctx.strokeStyle = '#0d0d12';
      rctx.stroke();
      rctx.lineWidth = 1.5 * dpr;
      rctx.strokeStyle = `rgba(255,255,255,${0.12 + bass * 0.5})`;
      rctx.stroke();

      // Cone: the cover, clipped round, with a little depth.
      rctx.save();
      rctx.beginPath();
      rctx.arc(0, 0, cone, 0, Math.PI * 2);
      rctx.clip();
      if (art.current) {
        rctx.drawImage(art.current, -cone, -cone, cone * 2, cone * 2);
      } else {
        rctx.fillStyle = '#1b1b22';
        rctx.fillRect(-cone, -cone, cone * 2, cone * 2);
      }
      const shade = rctx.createRadialGradient(0, 0, cone * 0.15, 0, 0, cone);
      shade.addColorStop(0, `rgba(255,255,255,${0.04 + bass * 0.12})`);
      shade.addColorStop(0.7, 'rgba(0,0,0,0)');
      shade.addColorStop(1, 'rgba(0,0,0,0.45)');
      rctx.fillStyle = shade;
      rctx.fillRect(-cone, -cone, cone * 2, cone * 2);
      rctx.restore();
      rctx.restore();

      // Camera shake on big hits.
      const kick = Math.max(0, bass - 0.45) * 14;
      if (shakeRef.current) {
        shakeRef.current.style.transform = kick
          ? `translate(${(Math.random() - 0.5) * kick}px, ${(Math.random() - 0.5) * kick}px)`
          : '';
      }

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [getSpectrum, getLevel, particlesRef]);

  return (
    <div ref={shakeRef} className="viz-speaker">
      <canvas ref={ringRef} aria-hidden />
    </div>
  );
}
