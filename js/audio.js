// Procedural sound effects with the Web Audio API — no audio files needed.
let ctx = null;
let enabled = true;
export const setSound = (on) => { enabled = on; };
export const soundOn = () => enabled;

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, { at = 0, dur = 0.18, type = 'sine', vol = 0.12, slide = 0, attack = 0.01 } = {}) {
  const a = ac();
  if (!a || !enabled) return;
  const t = a.currentTime + at;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

const SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5, 1567.98];

export const sfx = {
  click: () => tone(660, { dur: 0.06, type: 'triangle', vol: 0.05 }),
  type: () => tone(1200 + Math.random() * 200, { dur: 0.025, type: 'square', vol: 0.012 }),
  error: () => { tone(220, { dur: 0.16, type: 'sawtooth', vol: 0.06, slide: -60 }); tone(180, { at: 0.09, dur: 0.18, type: 'sawtooth', vol: 0.05, slide: -40 }); },
  tick: () => tone(1500, { dur: 0.04, type: 'square', vol: 0.03 }),
  miss: () => { tone(330, { dur: 0.3, type: 'triangle', vol: 0.08, slide: -150 }); },
  tier(t) {
    // Rarer tiers climb higher and sparkle more.
    const notes = SCALE.slice(0, 2 + t);
    notes.forEach((f, i) => tone(f, { at: i * 0.07, dur: 0.35 + t * 0.05, type: i % 2 ? 'triangle' : 'sine', vol: 0.09 }));
    if (t >= 4) notes.forEach((f, i) => tone(f * 2, { at: 0.35 + i * 0.05, dur: 0.25, type: 'sine', vol: 0.04 }));
  },
  fanfare: () => [0, 2, 4, 7, 4, 7, 9].forEach((n, i) => tone(SCALE[n % SCALE.length] * (n > 8 ? 2 : 1), { at: i * 0.11, dur: 0.4, type: 'triangle', vol: 0.08 })),
  join: () => { tone(784, { dur: 0.12, vol: 0.06 }); tone(1046, { at: 0.08, dur: 0.18, vol: 0.06 }); },
  pop: () => tone(900, { dur: 0.08, type: 'sine', vol: 0.06, slide: 400 }),
};
