import { prefersReducedMotion } from './count-up';

/** Brand navy, a lighter navy, two golds and white: the platform's colours, not a rainbow. */
const COLORS = ['#00356B', '#1D6FD8', '#F59E0B', '#FBBF24', '#FFFFFF'];

interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  spin: number;
  angle: number;
  wobble: number;
  color: string;
}

/**
 * One burst of confetti from two points low on the screen, drawn on a throwaway canvas over
 * the page. It takes no clicks, removes itself when the last piece has fallen off-screen, and
 * does nothing under prefers-reduced-motion.
 */
export function burstConfetti(count = 160): void {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, {
    position: 'fixed',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    zIndex: '9999',
  });
  document.body.appendChild(canvas);
  ctx.scale(dpr, dpr);

  const pieces: Piece[] = [];
  for (let i = 0; i < count; i++) {
    const fromLeft = i % 2 === 0;
    // Each side fires up and inwards, fanned over about 50 degrees.
    const angle = (fromLeft ? -60 : -120) + (Math.random() - 0.5) * 50;
    const speed = 11 + Math.random() * 9;
    pieces.push({
      x: fromLeft ? width * 0.12 : width * 0.88,
      y: height * 0.75,
      vx: Math.cos((angle * Math.PI) / 180) * speed,
      vy: Math.sin((angle * Math.PI) / 180) * speed,
      w: 6 + Math.random() * 6,
      h: 4 + Math.random() * 4,
      spin: (Math.random() - 0.5) * 0.3,
      angle: Math.random() * Math.PI,
      wobble: Math.random() * Math.PI * 2,
      color: COLORS[i % COLORS.length]!,
    });
  }

  let last = performance.now();
  const frame = (now: number) => {
    // Normalised to 60fps, and capped so a backgrounded tab does not teleport the pieces.
    const dt = Math.min(3, (now - last) / 16.67);
    last = now;
    ctx.clearRect(0, 0, width, height);
    let alive = 0;
    for (const p of pieces) {
      p.vy += 0.32 * dt;
      p.vx *= Math.pow(0.985, dt);
      p.vy *= Math.pow(0.985, dt);
      p.wobble += 0.12 * dt;
      p.x += (p.vx + Math.sin(p.wobble) * 0.8) * dt;
      p.y += p.vy * dt;
      p.angle += p.spin * dt;
      if (p.y > height + 20) continue;
      alive++;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      // Flipping through its own axis: the scale on y is what makes a flat piece flutter.
      ctx.scale(1, Math.cos(p.wobble));
      ctx.fillStyle = p.color;
      ctx.strokeStyle = 'rgba(0, 53, 107, 0.25)';
      ctx.lineWidth = 0.5;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      if (p.color === '#FFFFFF') ctx.strokeRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (alive > 0) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
