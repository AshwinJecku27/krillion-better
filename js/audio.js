// Longshot's sound: procedural sound effects AND a generative soundtrack,
// all synthesized live with the Web Audio API — no audio files to download.
//
// Signal flow:  sfx ─┐
//                    ├─> master ─> compressor ─> speakers
//   music ─> duck ───┘
//
// Music is a step sequencer with look-ahead scheduling on the audio clock, so
// it stays perfectly in time even when the page is busy.

let ctx = null;
let master, sfxBus, musicBus, duckBus, musicFilter, noiseBuf, reverbIn;
let sfxOn = true;
let musicOn = true;

export const setSound = (on) => { sfxOn = on; };
export const soundOn = () => sfxOn;
export const setMusic = (on) => { musicOn = on; if (on) music.resume(); else music.silence(); };
export const musicEnabled = () => musicOn;

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    master = ctx.createGain(); master.gain.value = 1;
    sfxBus = ctx.createGain(); sfxBus.gain.value = 1;
    musicBus = ctx.createGain(); musicBus.gain.value = 0;
    duckBus = ctx.createGain(); duckBus.gain.value = 1;
    musicFilter = ctx.createBiquadFilter(); musicFilter.type = 'lowpass'; musicFilter.frequency.value = 18000;
    musicBus.connect(musicFilter).connect(duckBus).connect(master);
    sfxBus.connect(master);
    // Make-up gain after the compressor: louder overall without harsh peaks.
    const out = ctx.createGain(); out.gain.value = 1.4;
    master.connect(comp).connect(out).connect(ctx.destination);
    // A cheap "space" reverb: a few filtered feedback delays.
    reverbIn = ctx.createGain(); reverbIn.gain.value = 0.35;
    for (const [time, fb] of [[0.23, 0.42], [0.37, 0.36], [0.53, 0.3]]) {
      const d = ctx.createDelay(1); d.delayTime.value = time;
      const g = ctx.createGain(); g.gain.value = fb;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
      reverbIn.connect(d); d.connect(lp).connect(g).connect(d); g.connect(musicBus);
    }
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) ctx.suspend(); else ctx.resume();
    });
  }
  if (ctx.state === 'suspended' && !document.hidden) ctx.resume();
  return ctx;
}

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

// ------------------------------------------------------------ voices ------
function env(g, t, { attack = 0.01, peak = 0.1, dur = 0.2, release = 0.1 }) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.setValueAtTime(Math.max(0.0002, peak), t + Math.max(attack, dur - release));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}

function osc(freq, t, { type = 'sine', dur = 0.2, vol = 0.1, attack = 0.01, release, slide = 0, detune = 0, out, filter } = {}) {
  const a = ctx;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.detune.value = detune;
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
  env(g, t, { attack, peak: vol, dur, release: release ?? dur * 0.7 });
  let node = o;
  if (filter) {
    const f = a.createBiquadFilter();
    f.type = filter.type || 'lowpass';
    f.frequency.setValueAtTime(filter.freq, t);
    if (filter.to) f.frequency.exponentialRampToValueAtTime(filter.to, t + dur);
    f.Q.value = filter.q ?? 0.7;
    node = o.connect(f);
  }
  node.connect(g).connect(out || sfxBus);
  o.start(t);
  o.stop(t + dur + 0.05);
  return g;
}

function noise(t, { dur = 0.1, vol = 0.1, type = 'highpass', freq = 6000, to, q = 0.7, out, attack = 0.002 } = {}) {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  env(g, t, { attack, peak: vol, dur, release: dur * 0.9 });
  s.connect(f).connect(g).connect(out || sfxBus);
  s.start(t, Math.random() * 0.5);
  s.stop(t + dur + 0.05);
}

// Shared instruments for the soundtrack.
const inst = {
  kick: (t, v = 1) => { osc(150, t, { dur: 0.32, vol: 0.5 * v, slide: -110, attack: 0.002, out: musicBus }); },
  snare: (t, v = 1) => { noise(t, { dur: 0.16, vol: 0.12 * v, type: 'bandpass', freq: 1900, q: 0.8, out: musicBus }); osc(190, t, { dur: 0.1, vol: 0.08 * v, out: musicBus }); },
  hat: (t, v = 1, open = false) => noise(t, { dur: open ? 0.18 : 0.045, vol: 0.05 * v, freq: 7500, out: musicBus }),
  clap: (t, v = 1) => { for (let i = 0; i < 3; i++) noise(t + i * 0.012, { dur: 0.09, vol: 0.06 * v, type: 'bandpass', freq: 1400, q: 1.2, out: musicBus }); },
  bass: (t, m, dur, v = 1, cutoff = 500) => {
    osc(mtof(m), t, { type: 'sawtooth', dur, vol: 0.09 * v, attack: 0.005, release: dur * 0.5, filter: { freq: cutoff * 2.4, to: cutoff, q: 4 }, out: musicBus });
    osc(mtof(m - 12), t, { type: 'sine', dur, vol: 0.12 * v, attack: 0.005, out: musicBus });
  },
  pluck: (t, m, v = 1, bright = 3000) => {
    const g = osc(mtof(m), t, { type: 'triangle', dur: 0.35, vol: 0.06 * v, attack: 0.004, release: 0.3, filter: { freq: bright, to: 600 }, out: musicBus });
    g.connect(reverbIn);
  },
  bell: (t, m, v = 1) => {
    const g = osc(mtof(m), t, { type: 'sine', dur: 1.6, vol: 0.045 * v, attack: 0.004, release: 1.5, out: musicBus });
    osc(mtof(m) * 2.76, t, { type: 'sine', dur: 0.5, vol: 0.012 * v, attack: 0.002, out: musicBus });
    g.connect(reverbIn);
  },
  pad: (t, notes, dur, v = 1, cutoff = 1200) => {
    for (const m of notes) for (const det of [-9, 8]) {
      const g = osc(mtof(m), t, { type: 'sawtooth', dur, vol: 0.016 * v, attack: Math.min(1.2, dur * 0.4), release: Math.min(1.4, dur * 0.5), detune: det, filter: { freq: cutoff, q: 0.4 }, out: musicBus });
      g.connect(reverbIn);
    }
  },
  lead: (t, m, dur, v = 1) => {
    const g = osc(mtof(m), t, { type: 'square', dur, vol: 0.035 * v, attack: 0.01, release: dur * 0.4, filter: { freq: 2400, q: 1 }, out: musicBus });
    g.connect(reverbIn);
  },
};

// -------------------------------------------------------------- tracks ----
// Each track: bpm, a chord loop (MIDI notes, one chord per bar) and a step()
// called on every 16th note. `st` carries per-track state; `x` = tension 0..1.
const C = (root, ...iv) => iv.map((i) => root + i);
const TRACKS = {
  // Dreamy, drifting Lydian pads for menus.
  menu: {
    bpm: 72,
    chords: [C(48, 0, 7, 11, 14, 18), C(45, 0, 7, 10, 14, 15), C(41, 0, 7, 11, 14, 16), C(43, 0, 7, 9, 14, 17)],
    step(i, t, s, ch, sp) {
      if (i % 16 === 0) { inst.pad(t, ch.slice(1), sp * 16 + 0.6, 1, 1100); inst.bass(t, ch[0] - 12, sp * 14, 0.5, 260); }
      if (i % 4 === 2 && s.rnd() < 0.55) inst.bell(t, ch[1 + Math.floor(s.rnd() * 4)] + 24, 0.8);
      if (i % 2 === 0 && s.rnd() < 0.22) inst.pluck(t, ch[2 + Math.floor(s.rnd() * 3)] + 12, 0.5, 2200);
    },
  },
  // Laid-back groove while the party gathers.
  lobby: {
    bpm: 98,
    chords: [C(45, 0, 7, 12, 15, 19), C(41, 0, 7, 12, 16, 19), C(48, 0, 7, 12, 16, 19), C(43, 0, 7, 12, 14, 19)],
    step(i, t, s, ch, sp) {
      const b = i % 16;
      if (b === 0 || b === 10) inst.kick(t, 0.8);
      if (b === 4 || b === 12) inst.clap(t, 0.8);
      if (b % 2 === 1) inst.hat(t, 0.6 + (b % 4 === 3 ? 0.3 : 0));
      if ([0, 3, 6, 10, 13].includes(b)) inst.bass(t, ch[0] - 12 + (b === 13 ? 7 : 0), sp * 1.6, 0.8, 420);
      if (b === 0) inst.pad(t, ch.slice(2), sp * 16, 0.7, 900);
      if (b % 3 === 0) inst.pluck(t, ch[1 + ((i / 3) % 4 | 0)] + 12, 0.7, 2600);
    },
  },
  // Driving, ticking tension for the answer phase.
  round: {
    bpm: 124,
    chords: [C(45, 0, 7, 12, 15), C(45, 0, 7, 12, 15), C(41, 0, 7, 12, 16), C(43, 0, 7, 12, 14)],
    step(i, t, s, ch, sp, x) {
      const b = i % 16;
      if (b % 4 === 0) inst.kick(t, 0.85);
      if (b === 4 || b === 12) inst.snare(t, 0.5 + x * 0.4);
      inst.hat(t, (b % 2 ? 0.45 : 0.8) * (0.7 + x * 0.6), b === 14);
      if (b % 2 === 0) inst.bass(t, ch[0] - 12 + (b % 8 === 6 ? 12 : 0), sp * 1.7, 0.85, 380 + x * 900);
      const arp = [ch[1], ch[2], ch[3], ch[2] + 12];
      if (x > 0.5 || b % 2 === 0) inst.pluck(t, arp[(i >> (x > 0.5 ? 0 : 1)) % 4] + 12, 0.6 + x * 0.3, 2000 + x * 3500);
      if (b === 0 && i % 64 === 0) inst.pad(t, ch.slice(1), sp * 64, 0.5, 700);
      if (x > 0.5 && b % 4 === 2) osc(2200, t, { type: 'square', dur: 0.03, vol: 0.02, out: musicBus });
    },
  },
  // Shimmering reveal bed.
  reveal: {
    bpm: 88,
    chords: [C(48, 0, 7, 11, 16, 19), C(52, 0, 7, 10, 15, 19), C(45, 0, 7, 10, 15, 19), C(50, 0, 7, 10, 14, 17)],
    step(i, t, s, ch, sp) {
      const b = i % 16;
      if (b === 0) { inst.pad(t, ch.slice(1), sp * 16 + 0.5, 0.9, 1500); inst.bass(t, ch[0] - 12, sp * 12, 0.6, 300); inst.kick(t, 0.5); }
      if (b === 8) inst.kick(t, 0.35);
      if (b % 2 === 0) inst.bell(t, ch[1 + ((b / 2) % 4)] + 24, 0.55);
      if (b % 4 === 2) inst.hat(t, 0.35);
    },
  },
  // Triumphant anthem for the podium / end of a run.
  victory: {
    bpm: 112,
    chords: [C(48, 0, 7, 12, 16, 19), C(53, 0, 7, 12, 16, 21), C(55, 0, 7, 12, 14, 19), C(48, 0, 7, 12, 16, 19)],
    melody: [72, null, 76, 79, 84, null, 83, 79, 81, null, 77, 81, 79, null, null, null,
      77, null, 81, 84, 86, null, 84, 81, 83, null, 79, 83, 84, null, null, null],
    step(i, t, s, ch, sp) {
      const b = i % 16;
      if (b % 4 === 0) inst.kick(t, 0.8);
      if (b === 4 || b === 12) inst.snare(t, 0.6);
      if (b % 2 === 1) inst.hat(t, 0.5);
      if (b % 2 === 0) inst.bass(t, ch[0] - 12 + (b % 8 === 4 ? 7 : 0), sp * 1.8, 0.8, 600);
      if (b === 0) inst.pad(t, ch.slice(1), sp * 16, 0.8, 1800);
      const m = this.melody[(i >> 1) % this.melody.length];
      if (i % 2 === 0 && m) inst.lead(t, m, sp * 2.6, 0.9);
    },
  },
};

// ------------------------------------------------------------ sequencer ---
export const music = {
  current: null,
  wanted: null,
  tension: 0,
  timer: null,
  step: 0,
  next: 0,
  st: null,
  /** Switch to a track ("menu", "lobby", "round", "reveal", "victory" or null). */
  play(name) {
    this.wanted = name;
    if (!ctx || !musicOn) return;
    if (name === this.current) return;
    const a = ac();
    const t = a.currentTime;
    musicBus.gain.cancelScheduledValues(t);
    musicBus.gain.setTargetAtTime(0, t, 0.12);
    clearInterval(this.timer);
    this.current = name;
    this.tension = 0;
    if (!name) return;
    const tr = TRACKS[name];
    let seed = 12345 + name.length * 977;
    this.st = { rnd: () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) };
    this.step = 0;
    this.next = t + 0.35;
    setTimeout(() => { if (this.current === name) musicBus.gain.setTargetAtTime(0.85, ac().currentTime, 0.4); }, 300);
    const sp = 60 / tr.bpm / 4;
    this.timer = setInterval(() => {
      if (!ctx || ctx.state !== 'running') return;
      while (this.next < ctx.currentTime + 0.15) {
        const ch = tr.chords[Math.floor(this.step / 16) % tr.chords.length];
        if (this.next > ctx.currentTime - 0.05) tr.step.call(tr, this.step, this.next, this.st, ch, sp, this.tension);
        this.step++;
        this.next += sp;
      }
    }, 30);
  },
  setTension(x) {
    this.tension = Math.max(0, Math.min(1, x));
  },
  /** Called once the browser lets us make sound (first tap/keypress). */
  unlock() {
    if (!ac()) return;
    if (this.wanted && this.wanted !== this.current) this.play(this.wanted);
  },
  silence() {
    const keep = this.wanted;
    this.play(null);
    this.wanted = keep;
  },
  resume() { if (ctx && this.wanted) { this.current = null; this.play(this.wanted); } },
};

/** Dip the music briefly so an important sound effect cuts through. */
function duck(amount = 0.35, ms = 600) {
  if (!ctx) return;
  const t = ctx.currentTime;
  duckBus.gain.cancelScheduledValues(t);
  duckBus.gain.setTargetAtTime(amount, t, 0.02);
  duckBus.gain.setTargetAtTime(1, t + ms / 1000, 0.25);
}

// --------------------------------------------------------------- sfx ------
const SCALE = [72, 74, 76, 79, 81, 84, 86, 88, 91, 93, 96];
const play = (fn) => () => { const a = ac(); if (a && sfxOn) fn(a.currentTime); };
const playArg = (fn) => (arg) => { const a = ac(); if (a && sfxOn) fn(a.currentTime, arg); };

export const sfx = {
  click: play((t) => osc(880, t, { type: 'triangle', dur: 0.05, vol: 0.05, slide: 200 })),
  hover: play((t) => osc(1320, t, { type: 'sine', dur: 0.035, vol: 0.015 })),
  type: play((t) => osc(1100 + Math.random() * 300, t, { type: 'square', dur: 0.02, vol: 0.01 })),
  error: play((t) => { osc(220, t, { type: 'sawtooth', dur: 0.16, vol: 0.06, slide: -60, filter: { freq: 1200 } }); osc(165, t + 0.09, { type: 'sawtooth', dur: 0.2, vol: 0.05, slide: -40, filter: { freq: 900 } }); }),
  tick: play((t) => { osc(1760, t, { type: 'square', dur: 0.035, vol: 0.03 }); }),
  countdown: playArg((t, n) => osc(n > 0 ? 880 : 1760, t, { type: 'square', dur: n > 0 ? 0.12 : 0.4, vol: 0.06, filter: { freq: 3000 } })),
  miss: play((t) => { osc(392, t, { type: 'triangle', dur: 0.25, vol: 0.08, slide: -120 }); osc(294, t + 0.18, { type: 'triangle', dur: 0.45, vol: 0.07, slide: -100 }); }),
  whoosh: play((t) => noise(t, { dur: 0.45, vol: 0.05, type: 'bandpass', freq: 400, to: 3500, q: 1.4, attack: 0.15 })),
  warp: play((t) => { noise(t, { dur: 0.7, vol: 0.06, type: 'bandpass', freq: 200, to: 6000, q: 2, attack: 0.3 }); osc(110, t, { type: 'sawtooth', dur: 0.7, vol: 0.03, slide: 800, filter: { freq: 900 } }); }),
  suggest: play((t) => { osc(988, t, { dur: 0.09, vol: 0.05 }); osc(1319, t + 0.07, { dur: 0.14, vol: 0.05 }); }),
  lock: play((t) => { osc(523, t, { type: 'triangle', dur: 0.12, vol: 0.07 }); osc(784, t + 0.05, { type: 'triangle', dur: 0.2, vol: 0.07 }); noise(t, { dur: 0.08, vol: 0.03, freq: 5000 }); }),
  tier: playArg((t, tier) => {
    duck(0.3, 900 + tier * 150);
    // Rarer tiers climb higher and sparkle more.
    const notes = SCALE.slice(0, 2 + tier);
    notes.forEach((m, i) => osc(mtof(m), t + i * 0.065, { type: i % 2 ? 'triangle' : 'sine', dur: 0.4 + tier * 0.06, vol: 0.085 }));
    if (tier >= 3) osc(mtof(48), t, { type: 'sine', dur: 0.8, vol: 0.12, slide: -40 });
    if (tier >= 4) notes.forEach((m, i) => osc(mtof(m + 12), t + 0.32 + i * 0.045, { dur: 0.3, vol: 0.035 }));
    if (tier === 5) { noise(t + 0.1, { dur: 1.2, vol: 0.05, type: 'highpass', freq: 5000, attack: 0.2 }); [84, 88, 91, 96].forEach((m) => osc(mtof(m), t + 0.6, { type: 'triangle', dur: 1.4, vol: 0.03, attack: 0.02 })); }
  }),
  fanfare: play((t) => {
    duck(0.25, 1800);
    [[72, 0], [76, 0.12], [79, 0.24], [84, 0.36], [79, 0.6], [84, 0.72], [88, 0.84]].forEach(([m, at]) => osc(mtof(m), t + at, { type: 'square', dur: 0.4, vol: 0.045, filter: { freq: 3000 } }));
    [60, 64, 67, 72].forEach((m) => osc(mtof(m), t + 0.84, { type: 'sawtooth', dur: 1.4, vol: 0.025, attack: 0.05, filter: { freq: 2000 } }));
  }),
  join: play((t) => { osc(784, t, { dur: 0.12, vol: 0.06 }); osc(1046, t + 0.08, { dur: 0.18, vol: 0.06 }); osc(1568, t + 0.16, { dur: 0.25, vol: 0.04 }); }),
  leave: play((t) => { osc(784, t, { dur: 0.12, vol: 0.05 }); osc(523, t + 0.09, { dur: 0.22, vol: 0.05 }); }),
  pop: play((t) => osc(700 + Math.random() * 400, t, { type: 'sine', dur: 0.09, vol: 0.06, slide: 500 })),
  vote: play((t) => { duck(0.4, 900); [0, 0.18].forEach((d) => { osc(587, t + d, { type: 'square', dur: 0.12, vol: 0.04, filter: { freq: 2000 } }); osc(880, t + d + 0.07, { type: 'square', dur: 0.12, vol: 0.04, filter: { freq: 2000 } }); }); }),
  kick: play((t) => { duck(0.2, 1200); osc(220, t, { type: 'sawtooth', dur: 0.6, vol: 0.08, slide: -170, filter: { freq: 1500, to: 200 } }); noise(t, { dur: 0.5, vol: 0.08, type: 'lowpass', freq: 1200, to: 100 }); osc(60, t, { dur: 0.5, vol: 0.2, slide: -30 }); }),
  overtake: play((t) => { osc(660, t, { type: 'triangle', dur: 0.25, vol: 0.05, slide: 900 }); noise(t, { dur: 0.25, vol: 0.03, type: 'bandpass', freq: 1500, to: 5000 }); }),
  start: play((t) => {
    duck(0.2, 1400);
    [0, 0.25, 0.5].forEach((d) => osc(660, t + d, { type: 'square', dur: 0.1, vol: 0.04, filter: { freq: 2500 } }));
    osc(1320, t + 0.75, { type: 'square', dur: 0.5, vol: 0.05, filter: { freq: 3500 } });
    noise(t + 0.75, { dur: 0.6, vol: 0.05, type: 'bandpass', freq: 600, to: 5000, q: 1, attack: 0.05 });
  }),
  achievement: play((t) => {
    duck(0.25, 1500);
    [79, 84, 88, 91].forEach((m, i) => osc(mtof(m), t + i * 0.08, { type: 'triangle', dur: 0.5, vol: 0.06 }));
    [96, 100, 103].forEach((m, i) => osc(mtof(m), t + 0.36 + i * 0.05, { type: 'sine', dur: 0.8, vol: 0.03 }));
    noise(t + 0.3, { dur: 0.9, vol: 0.03, freq: 6000, attack: 0.1 });
  }),
  levelup: play((t) => {
    duck(0.15, 2200);
    [60, 64, 67, 72, 76, 79, 84].forEach((m, i) => osc(mtof(m), t + i * 0.06, { type: 'square', dur: 0.25, vol: 0.035, filter: { freq: 3500 } }));
    [72, 76, 79, 84].forEach((m) => osc(mtof(m), t + 0.5, { type: 'sawtooth', dur: 1.6, vol: 0.022, attack: 0.04, filter: { freq: 2600 } }));
    osc(mtof(36), t + 0.5, { type: 'sine', dur: 1.2, vol: 0.18, slide: -20 });
    noise(t + 0.45, { dur: 1.4, vol: 0.05, type: 'bandpass', freq: 800, to: 8000, q: 0.8, attack: 0.05 });
  }),
  combo: playArg((t, n) => { const m = 72 + Math.min(12, n * 2); osc(mtof(m), t, { type: 'square', dur: 0.1, vol: 0.04, filter: { freq: 4000 } }); osc(mtof(m + 7), t + 0.06, { type: 'square', dur: 0.16, vol: 0.04, filter: { freq: 4000 } }); }),
  power: play((t) => { duck(0.3, 900); osc(220, t, { type: 'sawtooth', dur: 0.5, vol: 0.06, slide: 1400, filter: { freq: 3000 } }); noise(t, { dur: 0.5, vol: 0.05, type: 'bandpass', freq: 500, to: 7000, q: 2 }); osc(mtof(84), t + 0.35, { dur: 0.4, vol: 0.05 }); }),
  drum: play((t) => { for (let i = 0; i < 10; i++) noise(t + i * 0.07, { dur: 0.06, vol: 0.03 + i * 0.006, type: 'bandpass', freq: 300, q: 1 }); osc(mtof(48), t + 0.72, { type: 'sine', dur: 0.4, vol: 0.2, slide: -30 }); }),
  coin: play((t) => { osc(988, t, { type: 'square', dur: 0.07, vol: 0.035, filter: { freq: 3000 } }); osc(1319, t + 0.07, { type: 'square', dur: 0.25, vol: 0.035, filter: { freq: 3000 } }); }),
};
