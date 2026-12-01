// Star Party: real-time multiplayer. One browser hosts (and plays); everyone
// answers the same prompt at once. Rarer answers score more — and if two
// players give the same answer, both get only half points.
import { h, mount, toast, copyText, modal, closeModal, GROUP_ICONS, GROUP_NAMES } from './ui.js';
import { tierInfo, scoreRound, shuffle } from './engine.js';
import { hostParty, joinParty, makeCode, cleanCode } from './net.js';
import { answerView, resultView } from './round.js';
import { store, save } from './store.js';
import { sfx } from './audio.js';
import { burst, confetti } from './fx.js';

export const COLORS = ['#8b6cff', '#ff7ad9', '#ffd166', '#4be3b0', '#5cc8ff', '#ff8f5c', '#c3f25c', '#ff5c7a', '#b8a6ff', '#7af0ff'];
const REACTIONS = ['🔥', '😂', '🤯', '👏', '😭', '🌟'];
const REVEAL_SECONDS = 15;
const DEFAULTS = { rounds: 7, seconds: 25, mix: 'mixed' };

let session = null; // active connection; torn down when leaving the party screen

export function leaveParty() {
  if (!session) return;
  const s = session;
  session = null;
  s.destroy();
}

// ======================================================================
// Host logic (authoritative game state)
// ======================================================================
class PartyHost {
  constructor(app, code, transport) {
    this.app = app;
    this.code = code;
    this.t = transport;
    this.players = new Map();
    this.settings = { ...DEFAULTS };
    this.phase = 'lobby';
    this.round = 0;
    this.prompts = [];
    this.answers = {};
    this.revealData = null;
    this.timer = null;
    this.localListeners = new Set();
  }

  addPlayer(id, { name, color }, isHost = false) {
    name = String(name || 'Player').slice(0, 16).trim() || 'Player';
    // Reconnecting players (same name, currently offline) keep their score.
    const ghost = [...this.players.values()].find((p) => !p.connected && p.name.toLowerCase() === name.toLowerCase());
    if (ghost) { this.players.delete(ghost.id); ghost.id = id; ghost.connected = true; ghost.color = color; this.players.set(id, ghost); }
    else this.players.set(id, { id, name, color: Number(color) % COLORS.length, score: 0, connected: true, host: isHost, last: 0 });
    this.push();
    if (!isHost) this.emitLocal({ t: 'joined', name });
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = false;
    if (this.phase === 'lobby') this.players.delete(id);
    this.push();
    this.emitLocal({ t: 'left', name: p.name });
    if (this.phase === 'round') this.maybeEndEarly();
  }

  handle(id, msg) {
    const p = this.players.get(id);
    switch (msg?.t) {
      case 'hello': this.addPlayer(id, msg, id === 'host'); break;
      case 'submit': this.submit(id, msg); break;
      case 'react':
        if (p && REACTIONS.includes(msg.emoji)) this.broadcast({ t: 'react', emoji: msg.emoji, name: p.name, color: p.color });
        break;
      default:
        if (id !== 'host') return; // only the host can drive the game
        if (msg.t === 'settings' && this.phase === 'lobby') { Object.assign(this.settings, msg.settings); this.push(); }
        if (msg.t === 'start' && (this.phase === 'lobby' || this.phase === 'final')) this.start();
        if (msg.t === 'next' && this.phase === 'reveal') this.next();
        if (msg.t === 'lobby') { this.phase = 'lobby'; clearTimeout(this.timer); this.push(); }
    }
  }

  start() {
    const { mix, rounds } = this.settings;
    const cats = shuffle(this.app.bank.categoryIds);
    const words = shuffle(this.app.bank.wordPromptIds);
    let pool;
    if (mix === 'categories') pool = cats;
    else if (mix === 'words') pool = words;
    else {
      pool = [];
      // Roughly one wordplay prompt for every four category prompts.
      for (let i = 0; pool.length < rounds; i++) pool.push(i % 4 === 2 ? words.pop() : cats.pop());
    }
    this.prompts = pool.slice(0, rounds);
    this.round = 0;
    for (const p of this.players.values()) { p.score = 0; p.last = 0; }
    for (const [id, p] of this.players) if (!p.connected) this.players.delete(id);
    this.beginRound();
  }

  beginRound() {
    clearTimeout(this.timer);
    this.phase = 'round';
    this.answers = {};
    this.revealData = null;
    this.endsAt = Date.now() + this.settings.seconds * 1000 + 400;
    this.timer = setTimeout(() => this.endRound(), this.endsAt - Date.now() + 250);
    this.push();
  }

  submit(id, msg) {
    const reply = (m) => this.send(id, { t: 'verdict', req: msg.req, ...m });
    if (this.phase !== 'round' || msg.round !== this.round) return reply({ ok: false, reason: 'error', hint: 'That round is over.' });
    if (this.answers[id]) return reply({ ok: false, reason: 'error', hint: 'You already locked in.' });
    const promptId = this.prompts[this.round];
    const r = this.app.bank.check(promptId, String(msg.text || '').slice(0, 60));
    if (!r.ok) return reply({ ok: false, reason: r.reason, hint: r.hint });
    this.answers[id] = { key: r.entry.key, display: r.entry.display, tier: r.entry.tier, corrected: !!r.corrected, input: msg.text };
    reply({ ok: true, entry: r.entry, corrected: r.corrected, via: r.via, points: r.points });
    this.push();
    this.maybeEndEarly();
  }

  maybeEndEarly() {
    const active = [...this.players.values()].filter((p) => p.connected);
    if (active.length && active.every((p) => this.answers[p.id])) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.endRound(), 900);
    }
  }

  endRound() {
    if (this.phase !== 'round') return;
    clearTimeout(this.timer);
    const all = {};
    for (const p of this.players.values()) all[p.id] = this.answers[p.id] || null;
    const scored = scoreRound(all);
    for (const p of this.players.values()) { p.last = scored[p.id]?.points || 0; p.score += p.last; }
    const promptId = this.prompts[this.round];
    this.revealData = {
      answers: [...this.players.values()].map((p) => ({ pid: p.id, ...(scored[p.id] || {}), points: scored[p.id]?.points || 0 })),
      reveal: this.app.bank.reveal(promptId),
    };
    this.phase = 'reveal';
    this.autoAt = Date.now() + REVEAL_SECONDS * 1000;
    this.timer = setTimeout(() => this.next(), REVEAL_SECONDS * 1000);
    this.push();
  }

  next() {
    clearTimeout(this.timer);
    if (this.round + 1 >= this.prompts.length) {
      this.phase = 'final';
      this.push();
      return;
    }
    this.round++;
    this.beginRound();
  }

  snapshot() {
    const promptId = this.prompts[this.round];
    const p = promptId ? this.app.bank.prompt(promptId) : null;
    return {
      code: this.code,
      phase: this.phase,
      settings: this.settings,
      round: this.round,
      total: this.prompts.length || this.settings.rounds,
      prompt: p && this.phase !== 'lobby' ? { id: p.id, prompt: p.prompt, group: p.group } : null,
      msLeft: this.phase === 'round' ? this.endsAt - Date.now() : this.phase === 'reveal' ? this.autoAt - Date.now() : 0,
      seconds: this.settings.seconds,
      players: [...this.players.values()].map((pl) => ({
        id: pl.id, name: pl.name, color: pl.color, score: pl.score, last: pl.last, connected: pl.connected, host: pl.host,
        locked: !!this.answers[pl.id],
      })),
      reveal: this.phase === 'reveal' || this.phase === 'final' ? this.revealData : null,
    };
  }

  push() { const s = this.snapshot(); this.broadcast({ t: 'state', s }); }
  broadcast(msg) { this.t.broadcast(msg); this.emitLocal(msg); }
  send(id, msg) { if (id === 'host') this.emitLocal(msg); else this.t.send(id, msg); }
  emitLocal(msg) { for (const fn of this.localListeners) fn(msg); }
  destroy() { clearTimeout(this.timer); this.t.close(); }
}

// ======================================================================
// Entry screen
// ======================================================================
export function partyHome(app, presetCode = '') {
  leaveParty();
  const prof = store.profile;
  let color = Number(prof.color) || 0;
  const name = h('input.field', { value: prof.name || '', placeholder: 'Your name', maxlength: 16, autocomplete: 'nickname', 'aria-label': 'Your name' });
  const code = h('input.field', {
    value: presetCode, placeholder: 'CODE', maxlength: 4, autocapitalize: 'characters', 'aria-label': 'Party code',
    style: { textAlign: 'center', letterSpacing: '.3em', fontFamily: 'var(--display)', fontWeight: 700, fontSize: '1.4rem', textTransform: 'uppercase' },
    oninput: (e) => { e.target.value = cleanCode(e.target.value); },
  });
  const swatches = h('div.swatches', COLORS.map((c, i) => h('button.swatch', {
    type: 'button', 'aria-label': `Color ${i + 1}`, class: i === color ? 'on' : '', style: { background: c },
    onclick: (e) => { color = i; swatches.querySelectorAll('.swatch').forEach((s) => s.classList.remove('on')); e.currentTarget.classList.add('on'); sfx.click(); },
  })));
  const status = h('div.answer-help');
  const remember = () => {
    const n = name.value.trim();
    if (!n) { status.className = 'answer-help err'; status.textContent = 'Pick a name first ✦'; name.focus(); return null; }
    store.profile = { name: n, color };
    save();
    return { name: n, color };
  };
  const busy = (on, msg = '') => {
    hostBtn.disabled = joinBtn.disabled = on;
    status.className = 'answer-help';
    status.innerHTML = '';
    if (msg) status.append(h('span.waiting-dots', msg));
  };
  const fail = (err) => { busy(false); status.className = 'answer-help err'; status.textContent = err.message || String(err); sfx.error(); };

  const hostBtn = h('button.btn.primary.block', {
    onclick: async () => {
      const me = remember(); if (!me) return;
      busy(true, 'Opening your party');
      try {
        await app.ensureDict();
        await startHosting(app, me);
      } catch (e) { fail(e); }
    },
  }, '✦ Host a party');
  const joinBtn = h('button.btn.block', {
    onclick: async () => {
      const me = remember(); if (!me) return;
      const c = cleanCode(code.value);
      if (c.length !== 4) { status.className = 'answer-help err'; status.textContent = 'Party codes are 4 letters.'; code.focus(); return; }
      busy(true, 'Connecting');
      try { await startJoining(app, me, c); } catch (e) { fail(e); }
    },
  }, 'Join');
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinBtn.click(); });

  mount(h('div.screen',
    h('button.btn.ghost.small.back', { onclick: () => app.go('home') }, '← Home'),
    h('section.card.center',
      h('div', { style: { fontSize: '3rem' } }, '🎉'),
      h('h2', { style: { fontSize: '1.9rem' } }, 'Star ', h('span.grad-text', 'Party')),
      h('p.muted', { style: { maxWidth: '36ch', margin: '10px auto 0' } }, 'Play live with friends. Everyone answers the same prompt — rare answers score big, and matching someone else’s answer splits the points.')),
    h('section.card',
      h('label.lbl', 'Your name'), name,
      h('div.spacer'),
      h('label.lbl', 'Your color'), swatches,
      h('div.spacer'), h('div.spacer'),
      hostBtn,
      h('div.row', { style: { margin: '18px 0 10px' } }, h('span.faint', { style: { flex: 1, textAlign: 'center', fontSize: '.85rem' } }, '— or join a friend —')),
      h('div', { style: { display: 'grid', gridTemplateColumns: '1fr auto', gap: '10px' } }, code, joinBtn),
      status),
    h('p.center.faint', { style: { fontSize: '.82rem', marginTop: '18px' } }, 'Connections are peer-to-peer in your browser. No accounts, no servers storing your games.')));
  (presetCode ? name.value ? joinBtn : name : name).focus();
  if (presetCode && name.value) setTimeout(() => joinBtn.click(), 150);
}

async function startHosting(app, me) {
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = makeCode();
    let host;
    try {
      const transport = await hostParty(code, {
        onJoin: () => sfx.join(),
        onMessage: (id, msg) => host.handle(id, msg),
        onLeave: (id) => host.removePlayer(id),
        onError: (m) => toast(m),
      });
      host = new PartyHost(app, code, transport);
      const conn = {
        id: 'host',
        isHost: true,
        send: (msg) => host.handle('host', msg),
        listen: (fn) => host.localListeners.add(fn),
        close: () => host.destroy(),
      };
      runClient(app, conn, me, code);
      return;
    } catch (e) {
      lastErr = e;
      if (!/taken/.test(e.message)) break;
    }
  }
  throw lastErr;
}

async function startJoining(app, me, code) {
  let onMsg = () => {};
  let onClose = () => {};
  const t = await joinParty(code, { onMessage: (m) => onMsg(m), onClose: () => onClose() });
  const conn = {
    id: t.id,
    isHost: false,
    send: (msg) => t.send(msg),
    listen: (fn) => { onMsg = fn; },
    onClose: (fn) => { onClose = fn; },
    close: () => t.close(),
  };
  runClient(app, conn, me, code);
}

// ======================================================================
// Client UI (used by the host too, via an in-memory connection)
// ======================================================================
function runClient(app, conn, me, code) {
  let state = null;
  let rendered = { phase: null, round: -1 };
  let reqId = 0;
  const pending = new Map();
  let myResult = null;
  let roundView = null;
  let chipsBox = null;
  let tick = null;

  session = {
    destroy: () => { clearInterval(tick); roundView?.destroy?.(); conn.close(); reactBar.remove(); document.body.classList.remove('in-party'); closeModal(); },
  };
  history.replaceState(null, '', `#/party/${code}`);

  const send = (msg) => conn.send(msg);
  const meP = () => state?.players.find((p) => p.id === conn.id);

  // -- reactions ----------------------------------------------------------
  const reactBar = h('div.reactions', { role: 'toolbar', 'aria-label': 'Reactions' },
    REACTIONS.map((e) => h('button', { 'aria-label': `React ${e}`, onclick: () => send({ t: 'react', emoji: e }) }, e)));
  document.body.append(reactBar);
  document.body.classList.add('in-party');
  const floaty = ({ emoji, name, color }) => {
    const f = h('div.floaty', { style: { left: `${10 + Math.random() * 80}%` } }, emoji, h('small', { style: { color: COLORS[color] } }, name));
    document.body.append(f);
    setTimeout(() => f.remove(), 2700);
    sfx.pop();
  };

  conn.listen((msg) => {
    if (msg.t === 'state') { state = msg.s; render(); }
    else if (msg.t === 'verdict') { pending.get(msg.req)?.(msg); pending.delete(msg.req); }
    else if (msg.t === 'react') floaty(msg);
    else if (msg.t === 'joined') toast(`✦ ${msg.name} joined`);
    else if (msg.t === 'left') toast(`${msg.name} left`);
  });
  conn.onClose?.(() => {
    if (session === null) return;
    leaveParty();
    mount(h('div.screen', h('section.card.center',
      h('div', { style: { fontSize: '2.6rem' } }, '🌘'),
      h('h2', 'The party ended'),
      h('p.muted', 'The host closed the party or the connection dropped.'),
      h('div.row', { style: { justifyContent: 'center', marginTop: '10px' } },
        h('button.btn.primary', { onclick: () => app.go('party') }, 'Back to Star Party'),
        h('button.btn', { onclick: () => app.go('home') }, 'Home')))));
  });

  // -- helpers --------------------------------------------------------------
  const avatar = (p, size) => h('span.avatar', { style: { background: COLORS[p.color], color: COLORS[p.color], ...(size ? { width: size, height: size } : {}) } },
    h('span', { style: { color: '#0b0d1c' } }, p.name[0]?.toUpperCase() || '?'));
  const ranked = () => [...state.players].sort((a, b) => b.score - a.score);
  const header = (title, right) => h('div.hud',
    h('div.row', { style: { gap: '8px' } }, h('span.chip', `Party ${state.code}`), h('span.chip', title)),
    right || h('div.score-pill', h('small', 'You'), ' ', meP()?.score ?? 0));

  const playerChips = () => h('div.players', state.players.map((p) => h('div.player', { class: `${p.locked ? 'locked' : ''} ${p.connected ? '' : 'off'}` },
    avatar(p),
    h('div', { style: { minWidth: 0 } },
      h('div.name', p.name, p.id === conn.id ? ' (you)' : ''),
      h('div.sub', state.phase === 'round' ? (p.locked ? '✓ locked in' : 'thinking…') : p.host ? '★ host' : `${p.score} pts`)))));

  // -- rendering ------------------------------------------------------------
  function render() {
    const key = { phase: state.phase, round: state.round };
    const same = key.phase === rendered.phase && key.round === rendered.round;
    if (same) {
      // Only refresh the live parts so typed text and animations survive.
      if (chipsBox) chipsBox.replaceChildren(playerChips());
      if (state.phase === 'lobby') renderLobby();
      return;
    }
    rendered = key;
    clearInterval(tick);
    roundView?.destroy?.();
    roundView = null;
    chipsBox = null;
    if (state.phase === 'lobby') renderLobby();
    else if (state.phase === 'round') renderRound();
    else if (state.phase === 'reveal') renderReveal();
    else if (state.phase === 'final') renderFinal();
  }

  function renderLobby() {
    const s = state.settings;
    const link = `${location.origin}${location.pathname}#/party/${state.code}`;
    const seg = (label, field, opts) => h('div.setting',
      h('span', label),
      h('div.seg', { 'aria-disabled': conn.isHost ? 'false' : 'true', role: 'group', 'aria-label': label },
        opts.map(([v, txt]) => h('button', { class: s[field] === v ? 'on' : '', onclick: () => send({ t: 'settings', settings: { [field]: v } }) }, txt))));
    const n = state.players.filter((p) => p.connected).length;
    mount(h('div.screen',
      h('div.row', { style: { justifyContent: 'space-between', marginBottom: '14px' } },
        h('button.btn.ghost.small', { onclick: () => confirmLeave() }, '← Leave'),
        h('span.chip', `${n} player${n === 1 ? '' : 's'}`)),
      h('section.card.center',
        h('div.eyebrow', 'Party code'),
        h('div.code', state.code),
        h('div.row', { style: { justifyContent: 'center', marginTop: '8px' } },
          h('button.btn.small', { onclick: async () => { if (await copyText(link)) toast('Invite link copied ✦'); } }, '🔗 Copy invite link'),
          h('button.btn.small', { onclick: async () => { if (await copyText(state.code)) toast('Code copied'); } }, 'Copy code'))),
      h('section.card', h('h3', { style: { marginBottom: '12px' } }, 'Players'), (chipsBox = h('div', playerChips()))),
      h('section.card',
        h('h3', { style: { marginBottom: '6px' } }, 'Settings', conn.isHost ? '' : h('span.faint', { style: { fontSize: '.8rem', fontWeight: 500 } }, ' · host decides')),
        seg('Rounds', 'rounds', [[5, '5'], [7, '7'], [10, '10'], [15, '15']]),
        seg('Timer', 'seconds', [[15, '15s'], [25, '25s'], [40, '40s'], [60, '60s']]),
        seg('Prompts', 'mix', [['mixed', 'Mixed'], ['categories', 'Trivia'], ['words', 'Wordplay']])),
      h('div', { style: { marginTop: '16px' } },
        conn.isHost
          ? h('button.btn.primary.block', { onclick: () => send({ t: 'start' }) }, n < 2 ? 'Start (solo test) ✦' : `Start with ${n} players ✦`)
          : h('div.card.center.muted', h('span.waiting-dots', 'Waiting for the host to start'))),
      h('p.center.faint', { style: { fontSize: '.82rem', marginTop: '16px', marginBottom: '60px' } }, 'Rules: rarer answers score more. If two players give the same answer, they both get half.')));
  }

  function renderRound() {
    myResult = null;
    const p = state.prompt;
    const deadline = Date.now() + state.msLeft;
    const roundNo = state.round;
    const hud = header(`Round ${state.round + 1}/${state.total}`);
    chipsBox = h('div', { style: { marginTop: '14px' } }, playerChips());
    roundView = answerView({
      prompt: p,
      duration: state.seconds,
      deadline,
      hud,
      footNote: h('span.faint', { style: { fontSize: '.85rem' } }, 'Matching someone splits the points!'),
      check: (text) => new Promise((resolve) => {
        const req = ++reqId;
        pending.set(req, resolve);
        send({ t: 'submit', text, round: roundNo, req });
        setTimeout(() => { if (pending.has(req)) { pending.delete(req); resolve({ ok: false, reason: 'error', hint: 'No response from host — try again.' }); } }, 6000);
      }),
      onLock: (res, input) => {
        myResult = { ...res.entry, corrected: res.corrected, via: res.via };
        const v = resultView({ result: myResult, input, hud: header(`Round ${state.round + 1}/${state.total}`), celebrate: true,
          extra: h('div', { style: { marginTop: '18px' } }, h('div.muted', { style: { fontSize: '.9rem', marginBottom: '10px' } }, h('span.waiting-dots', 'Locked in! Waiting for the others')), chipsBox) });
        mount(v.el);
      },
      onTimeout: () => {
        mount(h('div.screen', hud, h('section.card.center', h('h2', '⏰ Time!'), h('p.muted', 'Tallying the answers…'), chipsBox)));
      },
    });
    roundView.el.querySelector('.prompt-card').append(chipsBox);
    mount(roundView.el);
  }

  function renderReveal() {
    const { reveal, answers } = state.reveal;
    const byId = new Map(state.players.map((p) => [p.id, p]));
    const rows = [...answers].sort((a, b) => b.points - a.points || (b.tier || 0) - (a.tier || 0));
    const nextLbl = h('span');
    const updateCountdown = () => { nextLbl.textContent = ` (${Math.max(0, Math.ceil((autoAt - Date.now()) / 1000))})`; };
    const autoAt = Date.now() + state.msLeft;
    tick = setInterval(updateCountdown, 250);
    updateCountdown();
    const last = state.round + 1 >= state.total;
    const mine = answers.find((a) => a.pid === conn.id);
    mount(h('div.screen',
      header(`Round ${state.round + 1}/${state.total}`),
      h('section.card',
        h('div.eyebrow', `${GROUP_ICONS[state.prompt.group] || '✨'} ${GROUP_NAMES[state.prompt.group] || ''}`),
        h('h2', { style: { margin: '6px 0 16px', fontSize: '1.5rem' } }, state.prompt.prompt),
        h('div.scoreboard', rows.map((a) => {
          const p = byId.get(a.pid);
          if (!p) return null;
          const t = a.tier ? tierInfo(a.tier) : null;
          return h('div.sb-row', { style: t ? { borderColor: `color-mix(in srgb, ${t.color} 40%, transparent)` } : null },
            avatar(p),
            h('div', h('div', { style: { fontWeight: 650 } }, p.name),
              h('div.sb-ans', a.display ? h('b', a.display) : h('span.faint', 'no answer'), a.shared ? h('span', { style: { color: 'var(--accent-3)' } }, `  ⚡ same as ${a.shared} other${a.shared > 1 ? 's' : ''} — halved`) : '')),
            h('span'),
            h('div.sb-pts', { style: { color: t ? t.color : 'var(--faint)' } }, `+${a.points}`, h('small', t ? t.name : '—')));
        })),
        h('div.reveal',
          h('div', h('h4', '🔥 Most people say'), h('div.pills', reveal.top.map((x) => h('span.pill.t1', x)))),
          reveal.deep.length ? h('div', h('h4', '💎 Deep cuts'), h('div.pills', reveal.deep.map((x) => h('span.pill.t5', x)))) : null)),
      h('section.card',
        h('h3', { style: { marginBottom: '12px' } }, 'Standings'),
        h('div.scoreboard', ranked().map((p, i) => h('div.sb-row',
          h('span.sb-rank', i + 1), avatar(p), h('div', { style: { fontWeight: 650 } }, p.name, p.id === conn.id ? h('span.faint', ' (you)') : ''),
          h('div.sb-pts', p.score, p.last ? h('small', { style: { color: 'var(--good)' } }, `+${p.last}`) : null))))),
      h('div', { style: { margin: '16px 0 70px' } }, conn.isHost
        ? h('button.btn.primary.block', { onclick: () => send({ t: 'next' }) }, last ? 'Final results' : 'Next round', nextLbl)
        : h('div.card.center.muted', last ? 'Final results' : 'Next round', nextLbl))));
    if (mine?.tier >= 4) burst(null, [tierInfo(mine.tier).color, '#fff'], 50);
  }

  function renderFinal() {
    const r = ranked();
    const place = (p, cls, n) => p ? h('div.place', { class: cls },
      avatar(p, '46px'), h('div', { style: { fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis' } }, p.name),
      h('div.muted', { style: { fontSize: '.85rem' } }, `${p.score} pts`), h('div.block', n)) : h('div');
    const won = r[0]?.id === conn.id;
    mount(h('div.screen',
      header('Final results', h('span')),
      h('section.card.center',
        h('div.eyebrow', 'The brightest star is'),
        h('h2', { style: { fontSize: '2rem', margin: '6px 0 0' } }, h('span.grad-text', r[0]?.name || '—')),
        h('div.podium', place(r[1], 'p2', 2), place(r[0], 'p1', 1), place(r[2], 'p3', 3))),
      r.length > 3 ? h('section.card', h('div.scoreboard', r.slice(3).map((p, i) => h('div.sb-row',
        h('span.sb-rank', i + 4), avatar(p), h('div', p.name), h('div.sb-pts', p.score))))) : null,
      h('div.row', { style: { margin: '16px 0 70px' } },
        conn.isHost
          ? [h('button.btn.primary', { onclick: () => send({ t: 'start' }) }, '↻ Play again'), h('button.btn', { onclick: () => send({ t: 'lobby' }) }, 'Back to lobby')]
          : h('div.card.center.muted', { style: { flex: 1 } }, h('span.waiting-dots', 'Waiting for the host')),
        h('button.btn.ghost', { onclick: () => confirmLeave() }, 'Leave'))));
    sfx.fanfare();
    confetti(won ? 220 : 120);
  }

  // Say hello last: for the host this renders synchronously.
  send({ t: 'hello', name: me.name, color: me.color });

  function confirmLeave() {
    if (!conn.isHost) { app.go('home'); return; }
    modal('End the party?', h('div',
      h('p', 'You are the host — leaving ends the party for everyone.'),
      h('div.row', h('button.btn.danger', { onclick: () => { closeModal(); app.go('home'); } }, 'End party'), h('button.btn', { onclick: closeModal }, 'Stay'))));
  }
}
