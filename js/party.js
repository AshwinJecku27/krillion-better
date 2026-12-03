// Star Party: real-time multiplayer. One browser hosts (and plays); everyone
// answers the same prompt at once. Rarer answers score more — and if two
// players give the same answer, both get only half points.
import { h, mount, toast, copyText, modal, closeModal, GROUP_ICONS, GROUP_NAMES } from './ui.js';
import { tierInfo, scoreRound, shuffle } from './engine.js';
import { hostParty, joinParty, makeCode, cleanCode, randomToken, transportKind } from './net.js';
import { answerView, resultView } from './round.js';
import { store, save } from './store.js';
import { sfx, music } from './audio.js';
import { burst, confetti } from './fx.js';

export const COLORS = ['#8b6cff', '#ff7ad9', '#ffd166', '#4be3b0', '#5cc8ff', '#ff8f5c', '#c3f25c', '#ff5c7a', '#b8a6ff', '#7af0ff'];
const REACTIONS = ['🔥', '😂', '🤯', '👏', '😭', '🌟'];
const REVEAL_SECONDS = 15;
const VOTE_SECONDS = 30;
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
    this.players = new Map(); // public player id -> player
    this.secrets = new Map(); // private rejoin token -> player id
    this.pidOf = new Map(); // connection id -> player id
    this.connOf = new Map(); // player id -> connection id
    this.seq = 0;
    this.votes = new Map(); // target player id -> { voters: Set, endsAt, timer }
    this.banned = new Set(); // rejoin tokens of kicked players
    this.settings = { ...DEFAULTS };
    this.phase = 'lobby';
    this.round = 0;
    this.prompts = [];
    this.answers = {};
    this.revealData = null;
    this.timer = null;
    this.localListeners = new Set();
  }

  // -- membership -----------------------------------------------------------
  join(cid, { secret, name, color }) {
    name = String(name || 'Player').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Player';
    secret = String(secret || cid).slice(0, 40);
    if (this.banned.has(secret)) {
      this.sendCid(cid, { t: 'kicked', reason: 'You were removed from this party.' });
      setTimeout(() => this.t.kick?.(cid), 300);
      return;
    }
    // Everyone gets their own colour so the race track is readable.
    const used = new Set([...this.players.values()].filter((x) => x.connected && this.secrets.get(secret) !== x.id).map((x) => x.color));
    color = Number(color) % COLORS.length || 0;
    if (used.has(color)) color = COLORS.findIndex((_, i) => !used.has(i)) ?? color;
    if (color < 0) color = 0;
    let pid = this.secrets.get(secret);
    let p = pid && this.players.get(pid);
    if (p) {
      // A known player coming back (refresh, flaky Wi-Fi, phone woke up).
      const old = this.connOf.get(pid);
      if (old && old !== cid) { this.pidOf.delete(old); this.t.kick?.(old); }
      clearTimeout(p.dropTimer);
      const wasAway = !p.connected;
      p.connected = true;
      p.color = color;
      if (wasAway) this.emitLocal({ t: 'back', name: p.name });
    } else {
      pid = cid === 'host' ? 'host' : `p${++this.seq}`;
      const taken = new Set([...this.players.values()].map((x) => x.name.toLowerCase()));
      let n = name, k = 2;
      while (taken.has(n.toLowerCase())) n = `${name.slice(0, 13)} ${k++}`;
      p = { id: pid, name: n, color, score: 0, last: 0, connected: true, host: cid === 'host' };
      this.players.set(pid, p);
      this.secrets.set(secret, pid);
      if (cid !== 'host') { this.emitLocal({ t: 'joined', name: n }); sfx.join(); }
    }
    this.pidOf.set(cid, pid);
    this.connOf.set(pid, cid);
    const mine = this.answers[pid];
    this.sendCid(cid, { t: 'welcome', id: pid, round: this.round, locked: this.phase === 'round' && mine ? mine.verdict : null });
    this.push();
  }

  /** The transport noticed a connection died. Keep the seat warm. */
  dropConn(cid) {
    const pid = this.pidOf.get(cid);
    if (!pid) return;
    this.pidOf.delete(cid);
    if (this.connOf.get(pid) !== cid) return; // already replaced by a newer connection
    this.connOf.delete(pid);
    const p = this.players.get(pid);
    if (!p) return;
    p.connected = false;
    this.emitLocal({ t: 'away', name: p.name });
    // In the lobby, forget players who don't come back within a little while.
    if (this.phase === 'lobby') p.dropTimer = setTimeout(() => { if (!p.connected && this.phase === 'lobby') this.forget(pid); }, 30000);
    this.push();
    if (this.phase === 'round') this.maybeEndEarly();
  }

  /** A player chose to leave. */
  leave(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    const cid = this.connOf.get(pid);
    if (cid) { this.pidOf.delete(cid); this.connOf.delete(pid); }
    p.connected = false;
    if (this.phase === 'lobby') this.forget(pid);
    this.emitLocal({ t: 'left', name: p.name });
    this.push();
    if (this.phase === 'round') this.maybeEndEarly();
  }

  forget(pid) {
    this.players.delete(pid);
    const v = this.votes.get(pid);
    if (v) { clearTimeout(v.timer); this.votes.delete(pid); }
    for (const other of this.votes.values()) other.voters.delete(pid);
    for (const [sec, id] of this.secrets) if (id === pid) this.secrets.delete(sec);
    this.push();
  }

  handle(cid, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'hello') return this.join(cid, msg);
    const pid = this.pidOf.get(cid);
    if (!pid) return;
    const p = this.players.get(pid);
    switch (msg.t) {
      case 'submit': this.submit(pid, msg); break;
      case 'bye': this.leave(pid); break;
      case 'votekick': this.voteKick(pid, String(msg.target)); break;
      case 'unvote': { const v = this.votes.get(String(msg.target)); if (v) { v.voters.delete(pid); if (!v.voters.size) this.endVote(String(msg.target)); else this.push(); } break; }
      case 'react':
        if (p && REACTIONS.includes(msg.emoji)) this.broadcast({ t: 'react', emoji: msg.emoji, name: p.name, color: p.color });
        break;
      default:
        if (cid !== 'host') return; // only the host can drive the game
        if (msg.t === 'settings' && this.phase === 'lobby') { this.applySettings(msg.settings); this.push(); }
        if (msg.t === 'start' && (this.phase === 'lobby' || this.phase === 'final')) this.start();
        if (msg.t === 'next' && this.phase === 'reveal') this.next();
        if (msg.t === 'lobby') {
          this.phase = 'lobby';
          clearTimeout(this.timer);
          for (const [id, pl] of this.players) if (!pl.connected) this.forget(id);
          this.push();
        }
    }
  }

  // -- vote kicking -----------------------------------------------------------
  /** Players eligible to vote on kicking `target`: everyone else who's here. */
  voters(target) { return [...this.players.values()].filter((p) => p.connected && p.id !== target); }
  needed(target) { return Math.max(2, Math.floor(this.voters(target).length / 2) + 1); }

  voteKick(voter, target) {
    const t = this.players.get(target);
    if (!t || target === 'host' || target === voter || !this.players.has(voter)) return;
    if (voter === 'host') return this.kickPlayer(target, 'by the host');
    let v = this.votes.get(target);
    if (!v) {
      v = { voters: new Set(), endsAt: Date.now() + VOTE_SECONDS * 1000 };
      v.timer = setTimeout(() => {
        if (this.votes.get(target) !== v) return;
        this.endVote(target);
        this.broadcast({ t: 'sys', text: `🗳️ The vote to remove ${t.name} didn’t pass`, sound: 'leave' });
      }, VOTE_SECONDS * 1000);
      this.votes.set(target, v);
      this.broadcast({ t: 'vote', name: t.name, by: this.players.get(voter).name, target });
    }
    v.voters.add(voter);
    const yes = this.voters(target).filter((p) => v.voters.has(p.id)).length;
    // With only two players there's no majority to be had: the host decides.
    if (this.voters(target).length >= 2 && yes >= this.needed(target)) this.kickPlayer(target, 'by vote');
    else this.push();
  }

  endVote(target) {
    const v = this.votes.get(target);
    if (v) clearTimeout(v.timer);
    this.votes.delete(target);
    this.push();
  }

  kickPlayer(pid, how) {
    const p = this.players.get(pid);
    if (!p || pid === 'host') return;
    for (const [sec, id] of this.secrets) if (id === pid) this.banned.add(sec);
    this.send(pid, { t: 'kicked', reason: how === 'by vote' ? 'The other players voted to remove you.' : 'The host removed you from the party.' });
    const cid = this.connOf.get(pid);
    if (cid) { this.pidOf.delete(cid); this.connOf.delete(pid); setTimeout(() => this.t.kick?.(cid), 400); }
    delete this.answers[pid];
    this.forget(pid);
    this.broadcast({ t: 'sys', text: `🚫 ${p.name} was removed ${how}`, sound: 'kick' });
    if (this.phase === 'round') this.maybeEndEarly();
  }

  applySettings(next = {}) {
    const ok = { rounds: [5, 7, 10, 15], seconds: [15, 25, 40, 60], mix: ['mixed', 'categories', 'words'] };
    for (const [k, allowed] of Object.entries(ok)) if (allowed.includes(next[k])) this.settings[k] = next[k];
  }

  // -- game flow ------------------------------------------------------------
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
    for (const [id, p] of this.players) if (!p.connected) this.forget(id);
    for (const p of this.players.values()) { p.score = 0; p.last = 0; }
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

  submit(pid, msg) {
    const reply = (m) => this.send(pid, { t: 'verdict', req: msg.req, ...m });
    if (this.phase !== 'round' || msg.round !== this.round) return reply({ ok: false, reason: 'error', hint: 'That round is over.' });
    const prev = this.answers[pid];
    if (prev) return reply(prev.req === msg.req ? prev.verdict : { ok: false, reason: 'error', hint: 'You already locked in.' });
    const promptId = this.prompts[this.round];
    const text = String(msg.text || '').slice(0, 60);
    const r = this.app.bank.check(promptId, text);
    if (!r.ok) return reply({ ok: false, reason: r.reason, hint: r.hint });
    let entry = r.entry;
    if (r.corrected) {
      // Autocorrections must be confirmed by the player before they count.
      if (!msg.accept) return reply({ ok: true, corrected: true, entry: r.entry, alternatives: r.alternatives, points: r.points });
      entry = (r.alternatives || [r.entry]).find((e) => e.key === msg.accept);
      if (!entry) return reply({ ok: false, reason: 'error', hint: 'That suggestion expired — try again.' });
    }
    const verdict = { ok: true, entry, corrected: r.corrected, via: r.via, points: tierInfo(entry.tier).points };
    this.answers[pid] = { key: entry.key, display: entry.display, tier: entry.tier, corrected: !!r.corrected, input: text, req: msg.req, verdict };
    reply(verdict);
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
    for (const p of this.players.values()) {
      const a = this.answers[p.id];
      all[p.id] = a ? { key: a.key, display: a.display, tier: a.tier, corrected: a.corrected } : null;
    }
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
      votes: [...this.votes].map(([target, v]) => ({ target, voters: [...v.voters], needed: this.needed(target), msLeft: v.endsAt - Date.now() })),
    };
  }

  push() { const s = this.snapshot(); this.broadcast({ t: 'state', s }); }
  broadcast(msg) { this.t.broadcast(msg); this.emitLocal(msg); }
  send(pid, msg) { const cid = this.connOf.get(pid); if (cid) this.sendCid(cid, msg); }
  sendCid(cid, msg) { if (cid === 'host') this.emitLocal(msg); else this.t.send(cid, msg); }
  emitLocal(msg) { for (const fn of this.localListeners) fn(msg); }
  destroy() {
    clearTimeout(this.timer);
    for (const v of this.votes.values()) clearTimeout(v.timer);
    this.t.broadcast({ t: 'end' });
    // Give the goodbye a moment to leave before tearing the connections down.
    setTimeout(() => this.t.close(), 250);
  }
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
    let host = null;
    const early = []; // events that arrive before the host object exists
    try {
      const transport = await hostParty(code, {
        onJoin: () => {},
        onMessage: (cid, msg) => (host ? host.handle(cid, msg) : early.push([cid, msg])),
        onLeave: (cid) => host?.dropConn(cid),
        onError: (m) => toast(m),
      });
      host = new PartyHost(app, code, transport);
      if (transportKind() === 'local') window.__partyHost = host; // test hook
      for (const [cid, msg] of early) host.handle(cid, msg);
      const conn = {
        isHost: true,
        send: (msg) => { host.handle('host', msg); return true; },
        listen: (fn) => host.localListeners.add(fn),
        onStatus: () => {},
        close: () => host.destroy(),
      };
      runClient(app, conn, { ...me, secret: 'host' }, code);
      return;
    } catch (e) {
      lastErr = e;
      if (!/taken/.test(e.message)) break;
    }
  }
  throw lastErr;
}

/** Each tab keeps a private token per party so a refresh rejoins the same seat. */
function seatToken(code) {
  const k = `longshot:seat:${code}`;
  let t = null;
  try { t = sessionStorage.getItem(k); } catch { /* storage blocked */ }
  if (!t) { t = randomToken(); try { sessionStorage.setItem(k, t); } catch { /* ignore */ } }
  return t;
}

async function startJoining(app, me, code) {
  let onMsg = () => {};
  let onStatus = () => {};
  const t = await joinParty(code, { onMessage: (m) => onMsg(m), onStatus: (s) => onStatus(s) });
  const conn = {
    isHost: false,
    send: (msg) => t.send(msg),
    listen: (fn) => { onMsg = fn; },
    onStatus: (fn) => { onStatus = fn; },
    get connected() { return t.connected; },
    close: () => { t.send({ t: 'bye' }); setTimeout(() => t.close(), 120); },
  };
  runClient(app, conn, { ...me, secret: seatToken(code) }, code);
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

  let myId = conn.isHost ? 'host' : null;
  let myLock = null; // { round, verdict } restored after a reconnect
  let banner = null;
  let wake = null;

  // Keep the screen awake: a sleeping phone drops the connection (and if it's
  // the host's phone, the whole party).
  const grabWake = async () => {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch { /* not allowed */ }
  };
  const onVis = () => { if (document.visibilityState === 'visible') grabWake(); };
  document.addEventListener('visibilitychange', onVis);
  grabWake();
  // Tell everyone when the host closes the tab, instead of leaving them hanging.
  const onHide = () => { if (conn.isHost) conn.close(); else conn.send({ t: 'bye' }); };
  addEventListener('pagehide', onHide);
  // The host's tab *is* the server: ask before an accidental refresh/close.
  const onUnload = (e) => { if (conn.isHost && state?.players.some((p) => !p.host && p.connected)) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', onUnload);

  session = {
    destroy: () => {
      clearInterval(tick);
      clearInterval(voteTick);
      roundView?.destroy?.();
      removeEventListener('pagehide', onHide);
      removeEventListener('beforeunload', onUnload);
      document.removeEventListener('visibilitychange', onVis);
      wake?.release?.().catch(() => {});
      conn.close();
      reactBar.remove();
      voteBox.remove();
      banner?.remove();
      document.body.classList.remove('in-party');
      closeModal();
    },
  };
  history.replaceState(null, '', `#/party/${code}`);

  const send = (msg) => conn.send(msg);
  const meP = () => state?.players.find((p) => p.id === myId);
  const hello = () => send({ t: 'hello', secret: me.secret, name: me.name, color: me.color });

  const showBanner = (kind) => {
    banner?.remove();
    banner = null;
    if (kind === 'reconnecting') banner = h('div.net-banner', { role: 'status' }, h('span.spin'), 'Connection lost — reconnecting…');
    if (kind === 'ok') {
      banner = h('div.net-banner.ok', { role: 'status' }, '✓ Back in the party');
      const b = banner;
      setTimeout(() => { b.remove(); if (banner === b) banner = null; }, 1800);
    }
    if (banner) document.body.append(banner);
  };

  const ended = (title, text, retry, icon = '🌘') => {
    if (session === null) return;
    leaveParty();
    music.play('menu');
    mount(h('div.screen', h('section.card.center',
      h('div', { style: { fontSize: '2.6rem' } }, icon),
      h('h2', title),
      h('p.muted', text),
      h('div.row', { style: { justifyContent: 'center', marginTop: '10px' } },
        retry ? h('button.btn.primary', { onclick: () => app.go(`party/${code}`) }, '↻ Try to rejoin') : null,
        h('button.btn', { class: retry ? '' : 'primary', onclick: () => app.go('party') }, 'Back to Star Party'),
        h('button.btn', { onclick: () => app.go('home') }, 'Home')))));
  };

  conn.onStatus((st) => {
    if (session === null) return;
    if (st === 'reconnecting') showBanner('reconnecting');
    else if (st === 'connected') { hello(); showBanner('ok'); }
    else if (st === 'lost') ended('Connection lost', 'We couldn’t get back into the party. The host may have left, or your network is blocking the connection.', true);
  });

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
    if (session === null) return;
    if (msg.t === 'state') { state = msg.s; stateAt = Date.now(); render(); }
    else if (msg.t === 'welcome') {
      myId = msg.id;
      if (msg.locked && !myResult) {
        // We had locked in before the connection blipped: show that, not the input.
        myLock = { round: msg.round, verdict: msg.locked };
        if (state && rendered.phase === 'round' && rendered.round === msg.round) { rendered = { phase: null, round: -1 }; render(); }
      }
    }
    else if (msg.t === 'verdict') { pending.get(msg.req)?.(msg); pending.delete(msg.req); }
    else if (msg.t === 'react') floaty(msg);
    else if (msg.t === 'joined') toast(`✦ ${msg.name} joined`);
    else if (msg.t === 'left') toast(`${msg.name} left`);
    else if (msg.t === 'away') toast(`📡 ${msg.name} lost connection — holding their seat`);
    else if (msg.t === 'back') toast(`✦ ${msg.name} is back`);
    else if (msg.t === 'end' && !conn.isHost) ended('The party ended', 'The host closed the party.', false);
    else if (msg.t === 'kicked') { sfx.kick(); ended('You were removed', msg.reason || 'You were removed from the party.', false, '🚫'); }
    else if (msg.t === 'vote') {
      sfx.vote();
      if (msg.target !== myId) toast(`🗳️ ${msg.by} started a vote to remove ${msg.name}`);
    }
    else if (msg.t === 'sys') { toast(msg.text, 3200); if (sfx[msg.sound]) sfx[msg.sound](); }
  });

  // -- helpers --------------------------------------------------------------
  const avatar = (p, size) => h('span.avatar', { style: { background: COLORS[p.color], color: COLORS[p.color], ...(size ? { width: size, height: size } : {}) } },
    h('span', { style: { color: '#0b0d1c' } }, p.name[0]?.toUpperCase() || '?'));
  const ranked = () => [...state.players].sort((a, b) => b.score - a.score);
  const header = (title, right) => h('div.hud',
    h('div.row', { style: { gap: '8px' } }, h('span.chip', `Party ${state.code}`), h('span.chip', title)),
    right || h('div.score-pill', h('small', 'You'), ' ', meP()?.score ?? 0));

  const canKick = (p) => p.id !== myId && !p.host && myId;
  const kickBtn = (p) => canKick(p) ? h('button.kick-btn', {
    type: 'button', title: conn.isHost ? `Remove ${p.name}` : `Vote to remove ${p.name}`, 'aria-label': conn.isHost ? `Remove ${p.name}` : `Vote to remove ${p.name}`,
    onclick: (e) => { e.stopPropagation(); askKick(p); },
  }, '🚫') : null;

  const playerChips = () => h('div.players', state.players.map((p) => h('div.player', { class: `${p.locked ? 'locked' : ''} ${p.connected ? '' : 'off'}`, style: { '--pc': COLORS[p.color] } },
    avatar(p),
    h('div', { style: { minWidth: 0, flex: 1 } },
      h('div.name', p.name, p.id === myId ? ' (you)' : ''),
      h('div.sub', !p.connected ? h('span.offline', '📡 reconnecting…') : state.phase === 'round' ? (p.locked ? '✓ locked in' : 'thinking…') : p.host ? '★ host' : `${p.score} pts`)),
    kickBtn(p))));

  function askKick(p) {
    const voting = state.votes?.find((v) => v.target === p.id);
    const others = state.players.filter((x) => x.connected && x.id !== p.id).length;
    modal(conn.isHost ? `Remove ${p.name}?` : `Vote to remove ${p.name}?`, h('div',
      h('p.muted', conn.isHost
        ? 'They’ll be removed from the party right away and can’t rejoin with this code.'
        : voting ? `A vote is already running — add yours. It needs ${voting.needed} of ${others} players.`
          : `This starts a 30-second vote. It passes if a majority of the other players (${Math.max(2, Math.floor(others / 2) + 1)} of ${others}) agree.`),
      h('div.row', { style: { marginTop: '14px' } },
        h('button.btn.danger', { onclick: () => { closeModal(); send({ t: 'votekick', target: p.id }); } }, conn.isHost ? '🚫 Remove' : '🗳️ Vote to remove'),
        h('button.btn', { onclick: closeModal }, 'Cancel'))));
  }

  // Live kick votes float above the reaction bar.
  const voteBox = h('div.vote-box', { role: 'status', 'aria-live': 'polite' });
  document.body.append(voteBox);
  let stateAt = Date.now();
  const voteTick = setInterval(() => { if (state?.votes?.length) renderVotes(); }, 1000);
  function renderVotes() {
    const votes = (state?.votes || []).filter((v) => state.players.some((p) => p.id === v.target));
    voteBox.replaceChildren(...votes.map((v) => {
      const target = state.players.find((p) => p.id === v.target);
      const mine = v.voters.includes(myId);
      const pct = Math.min(100, (v.voters.length / v.needed) * 100);
      if (v.target === myId) {
        return h('div.vote-card.me', h('div.vote-title', `⚠️ Players are voting to remove you`), h('div.vote-bar', h('i', { style: { width: `${pct}%` } })), h('div.vote-sub', `${v.voters.length}/${v.needed} votes`));
      }
      return h('div.vote-card',
        h('div.vote-title', '🗳️ Remove ', h('b', { style: { color: COLORS[target.color] } }, target.name), '?'),
        h('div.vote-bar', h('i', { style: { width: `${pct}%` } })),
        h('div.vote-row',
          h('span.vote-sub', `${v.voters.length}/${v.needed} votes · ${Math.max(0, Math.ceil((v.msLeft - (Date.now() - stateAt)) / 1000))}s`),
          mine
            ? h('button.btn.small', { onclick: () => send({ t: 'unvote', target: v.target }) }, '✓ Voted · undo')
            : h('button.btn.small.danger', { onclick: () => send({ t: 'votekick', target: v.target }) }, conn.isHost ? 'Remove' : 'Vote yes')));
    }));
  }

  // ---------------------------------------------------------------- race ---
  // The Star Race: every player is a rocket flying toward the planet. The
  // leader sits nearest the planet; everyone's gap to the leader is shown.
  let lastPositions = new Map(); // pid -> score shown last time (for animation)
  const ROCKET = (c) => `<svg viewBox="0 0 64 32" aria-hidden="true"><defs><linearGradient id="fl" x1="0" x2="1"><stop offset="0" stop-color="#ff7ad9" stop-opacity="0"/><stop offset=".6" stop-color="#ffd166"/><stop offset="1" stop-color="#fff"/></linearGradient></defs><path class="flame" d="M2 16 Q12 9 20 13 L20 19 Q12 23 2 16Z" fill="url(#fl)"/><path d="M20 10 L44 10 Q58 12 62 16 Q58 20 44 22 L20 22 Z" fill="${c}"/><path d="M26 10 L20 2 L34 10Z M26 22 L20 30 L34 22Z" fill="${c}" opacity=".75"/><circle cx="46" cy="16" r="3.6" fill="#0b0d1c" stroke="#fff" stroke-width="1.4"/></svg>`;

  function raceBoard({ animate = false, compact = false } = {}) {
    const ps = ranked();
    const lead = ps[0]?.score || 0;
    const second = ps[1]?.score ?? 0;
    const max = Math.max(lead, 1);
    const pos = (score) => (lead === 0 ? 4 : 4 + (score / max) * 80);
    const rows = ps.map((p, i) => {
      const from = animate ? (lastPositions.get(p.id) ?? p.score - (p.last || 0)) : p.score;
      const gap = i === 0 ? (ps.length > 1 && lead > second ? `👑 +${lead - second} ahead` : ps.length > 1 && lead > 0 ? '👑 tied for first' : '') : lead - p.score > 0 ? `−${lead - p.score}` : lead > 0 ? 'tied' : '';
      const rocket = h('div.rocket', { class: `${p.locked ? 'locked' : ''}`, style: { left: `${pos(from)}%` } });
      rocket.innerHTML = ROCKET(COLORS[p.color]);
      const row = h('div.lane', { class: `${p.id === myId ? 'me' : ''} ${p.connected ? '' : 'off'} ${i === 0 && lead > 0 ? 'leader' : ''}`, style: { '--pc': COLORS[p.color] } },
        h('div.lane-info',
          h('span.lane-rank', i + 1),
          h('span.lane-name', p.name, p.id === myId ? h('small', ' you') : ''),
          state.phase === 'round' ? h('span.lane-status', !p.connected ? '📡' : p.locked ? '✓ locked' : h('span.waiting-dots', '')) : null,
          h('span.lane-gap', { class: i === 0 ? 'lead' : '' }, gap),
          h('span.lane-score', p.score, animate && p.last ? h('small.lane-plus', `+${p.last}`) : null)),
        h('div.track', h('div.trail', { style: { width: `${pos(from)}%` } }), rocket));
      if (animate) requestAnimationFrame(() => requestAnimationFrame(() => {
        rocket.style.left = `${pos(p.score)}%`;
        row.querySelector('.trail').style.width = `${pos(p.score)}%`;
      }));
      return row;
    });
    lastPositions = new Map(ps.map((p) => [p.id, p.score]));
    return h('section.card.race', { class: compact ? 'compact' : '' },
      h('div.race-head', h('h3', '🚀 Star Race'), h('span.planet-goal', { 'aria-hidden': 'true' }, '🪐')),
      h('div.lanes', rows));
  }

  // -- rendering ------------------------------------------------------------
  function render() {
    const key = { phase: state.phase, round: state.round };
    const same = key.phase === rendered.phase && key.round === rendered.round;
    renderVotes();
    if (same) {
      // Only refresh the live parts so typed text and animations survive.
      if (chipsBox) chipsBox.replaceChildren(chipsBox.dataset.race ? raceBoard({ compact: true }) : playerChips());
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
    music.play('lobby');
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
          : h('div.card.center.muted', h('span.waiting-dots', 'Waiting for the host to start')),
        conn.isHost ? h('p.host-note', '📡 You’re the host — your browser runs the game. Keep this tab open and your screen on.') : null),
      h('p.center.faint', { style: { fontSize: '.82rem', marginTop: '16px', marginBottom: '60px' } }, 'Rules: rarer answers score more. If two players give the same answer, they both get half.')));
  }

  /** Send a request to the host and wait for its verdict, re-sending through hiccups. */
  function ask(msg) {
    return new Promise((resolve) => {
      const req = ++reqId;
      let tries = 0;
      let again = null; // declared first: the host's own verdicts arrive synchronously
      const finish = (v) => { clearInterval(again); pending.delete(req); resolve(v); };
      pending.set(req, finish);
      const fire = () => send({ ...msg, req });
      fire();
      if (!pending.has(req)) return;
      again = setInterval(() => {
        if (!pending.has(req)) return clearInterval(again);
        if (++tries >= 6) finish({ ok: false, reason: 'error', hint: 'No response from the host — try again.' });
        else fire(); // the host answers duplicates idempotently
      }, 2000);
    });
  }

  function renderRound() {
    myResult = null;
    if (myLock && myLock.round === state.round) {
      // We'd already locked in before reconnecting: go straight to waiting.
      const v = myLock.verdict;
      myLock = null;
      chipsBox = raceBox();
      myResult = { ...v.entry, corrected: v.corrected, via: v.via };
      mount(resultView({ result: myResult, input: '', hud: header(`Round ${state.round + 1}/${state.total}`), celebrate: false, keepMusic: true,
        extra: h('div.muted', { style: { fontSize: '.9rem', marginTop: '14px' } }, h('span.waiting-dots', 'Locked in! Waiting for the others')) }).el);
      document.querySelector('#app .screen').append(chipsBox);
      return;
    }
    myLock = null;
    const p = state.prompt;
    const deadline = Date.now() + state.msLeft;
    const roundNo = state.round;
    const hud = header(`Round ${state.round + 1}/${state.total}`);
    chipsBox = raceBox();
    if (state.msLeft > state.seconds * 1000 - 1500) sfx.start();
    roundView = answerView({
      prompt: p,
      duration: state.seconds,
      deadline,
      hud,
      footNote: h('span.faint', { style: { fontSize: '.85rem' } }, 'Matching someone splits the points!'),
      check: (text) => ask({ t: 'submit', text, round: roundNo }),
      confirm: (text, entry) => ask({ t: 'submit', text, round: roundNo, accept: entry.key }),
      onLock: (res, input) => {
        myResult = { ...res.entry, corrected: res.corrected, via: res.via };
        const v = resultView({ result: myResult, input, hud: header(`Round ${state.round + 1}/${state.total}`), celebrate: true, keepMusic: true,
          extra: h('div.muted', { style: { fontSize: '.9rem', marginTop: '14px' } }, h('span.waiting-dots', 'Locked in! Waiting for the others')) });
        v.el.append(chipsBox);
        mount(v.el);
      },
      onTimeout: () => {
        mount(h('div.screen', hud, h('section.card.center', h('h2', '⏰ Time!'), h('p.muted', 'Tallying the answers…')), chipsBox));
      },
    });
    roundView.el.append(chipsBox);
    mount(roundView.el);
  }

  function raceBox() {
    const box = h('div.race-box', raceBoard({ compact: true }));
    box.dataset.race = '1';
    return box;
  }

  function renderReveal() {
    music.play('reveal');
    // Did I overtake anyone this round?
    const before = [...state.players].sort((a, b) => (b.score - b.last) - (a.score - a.last)).findIndex((p) => p.id === myId);
    const after = ranked().findIndex((p) => p.id === myId);
    const { reveal, answers } = state.reveal;
    const byId = new Map(state.players.map((p) => [p.id, p]));
    const rows = [...answers].sort((a, b) => b.points - a.points || (b.tier || 0) - (a.tier || 0));
    const nextLbl = h('span');
    const updateCountdown = () => { nextLbl.textContent = ` (${Math.max(0, Math.ceil((autoAt - Date.now()) / 1000))})`; };
    const autoAt = Date.now() + state.msLeft;
    tick = setInterval(updateCountdown, 250);
    updateCountdown();
    const last = state.round + 1 >= state.total;
    const mine = answers.find((a) => a.pid === myId);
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
      raceBoard({ animate: true }),
      h('div', { style: { margin: '16px 0 70px' } }, conn.isHost
        ? h('button.btn.primary.block', { onclick: () => send({ t: 'next' }) }, last ? 'Final results' : 'Next round', nextLbl)
        : h('div.card.center.muted', last ? 'Final results' : 'Next round', nextLbl))));
    if (mine?.tier >= 4) burst(null, [tierInfo(mine.tier).color, '#fff'], 50);
    if (before >= 0 && after >= 0 && after < before) setTimeout(() => { sfx.overtake(); toast(after === 0 ? '👑 You took the lead!' : `🚀 You moved up to #${after + 1}!`); }, 900);
  }

  function renderFinal() {
    const r = ranked();
    const place = (p, cls, n) => p ? h('div.place', { class: cls },
      avatar(p, '46px'), h('div', { style: { fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis' } }, p.name),
      h('div.muted', { style: { fontSize: '.85rem' } }, `${p.score} pts`), h('div.block', n)) : h('div');
    const won = r[0]?.id === myId;
    mount(h('div.screen',
      header('Final results', h('span')),
      h('section.card.center',
        h('div.eyebrow', 'The brightest star is'),
        h('h2', { style: { fontSize: '2rem', margin: '6px 0 0' } }, h('span.grad-text', r[0]?.name || '—')),
        h('div.podium', place(r[1], 'p2', 2), place(r[0], 'p1', 1), place(r[2], 'p3', 3))),
      raceBoard(),
      h('div.row', { style: { margin: '16px 0 70px' } },
        conn.isHost
          ? [h('button.btn.primary', { onclick: () => send({ t: 'start' }) }, '↻ Play again'), h('button.btn', { onclick: () => send({ t: 'lobby' }) }, 'Back to lobby')]
          : h('div.card.center.muted', { style: { flex: 1 } }, h('span.waiting-dots', 'Waiting for the host')),
        h('button.btn.ghost', { onclick: () => confirmLeave() }, 'Leave'))));
    music.play('victory');
    sfx.fanfare();
    confetti(won ? 220 : 120);
  }

  // Say hello last: for the host this renders synchronously.
  hello();

  function confirmLeave() {
    if (!conn.isHost) { app.go('home'); return; }
    modal('End the party?', h('div',
      h('p', 'You are the host — leaving ends the party for everyone.'),
      h('div.row', h('button.btn.danger', { onclick: () => { closeModal(); app.go('home'); } }, 'End party'), h('button.btn', { onclick: closeModal }, 'Stay'))));
  }
}
