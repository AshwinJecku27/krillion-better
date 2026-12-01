// Visual effects: an animated starfield background and particle bursts.
let reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
export function setReducedMotion(v) {
  reduced = v || matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.body.classList.toggle('reduce-motion', !!v);
}

// ------------------------------------------------------------ starfield ---
export function startSky() {
  const c = document.getElementById('sky');
  const ctx = c.getContext('2d');
  let stars = [], shooting = null, w = 0, h = 0, dpr = 1;
  const resize = () => {
    dpr = Math.min(2, devicePixelRatio || 1);
    w = c.width = innerWidth * dpr;
    h = c.height = innerHeight * dpr;
    const n = Math.round((innerWidth * innerHeight) / 2600);
    stars = Array.from({ length: n }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      r: (Math.random() ** 3 * 1.6 + 0.3) * dpr,
      tw: Math.random() * Math.PI * 2, sp: 0.4 + Math.random() * 1.6,
      z: Math.random() * 0.6 + 0.2,
      hue: Math.random() < 0.15 ? 300 : Math.random() < 0.3 ? 220 : 45,
    }));
  };
  resize();
  addEventListener('resize', resize);
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min(64, now - last) / 1000;
    last = now;
    ctx.clearRect(0, 0, w, h);
    for (const s of stars) {
      if (!reduced) { s.tw += dt * s.sp; s.y += dt * 4 * s.z * dpr; if (s.y > h) s.y = 0; }
      const a = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(s.tw));
      ctx.globalAlpha = a * (0.4 + s.z);
      ctx.fillStyle = `hsl(${s.hue} 80% 90%)`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!reduced) {
      if (!shooting && Math.random() < dt * 0.08) {
        shooting = { x: Math.random() * w * 0.8, y: Math.random() * h * 0.4, vx: (500 + Math.random() * 400) * dpr, vy: (180 + Math.random() * 120) * dpr, life: 1 };
      }
      if (shooting) {
        const s = shooting;
        s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt * 1.2;
        const g = ctx.createLinearGradient(s.x, s.y, s.x - s.vx * 0.12, s.y - s.vy * 0.12);
        g.addColorStop(0, `rgba(255,255,255,${s.life})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.globalAlpha = 1;
        ctx.strokeStyle = g; ctx.lineWidth = 1.6 * dpr;
        ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x - s.vx * 0.12, s.y - s.vy * 0.12); ctx.stroke();
        if (s.life <= 0) shooting = null;
      }
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------ particles ---
const fx = { ctx: null, parts: [], running: false, w: 0, h: 0, dpr: 1 };
function ensureFx() {
  if (fx.ctx) return;
  const c = document.getElementById('fx');
  fx.ctx = c.getContext('2d');
  const resize = () => {
    fx.dpr = Math.min(2, devicePixelRatio || 1);
    fx.w = c.width = innerWidth * fx.dpr;
    fx.h = c.height = innerHeight * fx.dpr;
  };
  resize();
  addEventListener('resize', resize);
}
function loop() {
  const { ctx } = fx;
  ctx.clearRect(0, 0, fx.w, fx.h);
  fx.parts = fx.parts.filter((p) => p.life > 0);
  for (const p of fx.parts) {
    p.vy += p.g; p.vx *= p.drag; p.vy *= p.drag;
    p.x += p.vx; p.y += p.vy; p.life -= p.decay; p.rot += p.vr;
    ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
    ctx.fillStyle = p.color;
    if (p.shape === 'rect') {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    } else if (p.shape === 'star') {
      drawStar(ctx, p.x, p.y, p.size, p.rot);
    } else {
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  if (fx.parts.length) requestAnimationFrame(loop);
  else fx.running = false;
}
function drawStar(ctx, x, y, r, rot) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rr = i % 2 ? r * 0.35 : r;
    const a = (i * Math.PI) / 4;
    ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  ctx.closePath(); ctx.fill(); ctx.restore();
}
function kick() { if (!fx.running) { fx.running = true; requestAnimationFrame(loop); } }

/** Radial burst of glowing sparks at an element (or the screen centre). */
export function burst(target, color = '#fff', count = 60, power = 1) {
  if (reduced) return;
  ensureFx();
  let x = innerWidth / 2, y = innerHeight / 2;
  if (target?.getBoundingClientRect) {
    const r = target.getBoundingClientRect();
    x = r.left + r.width / 2; y = r.top + r.height / 2;
  }
  x *= fx.dpr; y *= fx.dpr;
  const colors = Array.isArray(color) ? color : [color, '#ffffff'];
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = (2 + Math.random() * 7) * power * fx.dpr;
    fx.parts.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 0.06 * fx.dpr, drag: 0.965,
      size: (1.2 + Math.random() * 3.2) * fx.dpr, life: 1, decay: 0.012 + Math.random() * 0.016,
      color: colors[i % colors.length], shape: Math.random() < 0.35 ? 'star' : 'dot', rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.2,
    });
  }
  kick();
}

/** Confetti shower from the top of the screen. */
export function confetti(count = 160) {
  if (reduced) return;
  ensureFx();
  const colors = ['#8b6cff', '#ff7ad9', '#ffd166', '#4be3b0', '#9fb4ff', '#ffffff'];
  for (let i = 0; i < count; i++) {
    fx.parts.push({
      x: Math.random() * fx.w, y: -20 * fx.dpr - Math.random() * fx.h * 0.3,
      vx: (Math.random() - 0.5) * 3 * fx.dpr, vy: (2 + Math.random() * 3) * fx.dpr, g: 0.03 * fx.dpr, drag: 0.995,
      size: (6 + Math.random() * 6) * fx.dpr, life: 1.6, decay: 0.004 + Math.random() * 0.004,
      color: colors[i % colors.length], shape: 'rect', rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3,
    });
  }
  kick();
}
