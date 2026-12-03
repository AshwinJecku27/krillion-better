// Networking for Star Party. The host's browser is the authoritative game
// server; other players connect to it peer-to-peer over WebRTC using PeerJS
// (the free public PeerJS broker only brokers the handshake — game traffic is
// direct between browsers). No backend of our own is required, so the whole
// game can live on GitHub Pages.
//
// Reliability features:
//  • STUN + TURN relays, so players behind strict NATs / mobile carriers can
//    still connect (TURN relays traffic when a direct path is impossible).
//  • JSON serialization over a reliable, ordered data channel.
//  • Heartbeats in both directions — silent connection deaths (sleeping
//    phones, Wi-Fi switches) are detected within seconds instead of never.
//  • Guests automatically reconnect with backoff; the host automatically
//    re-registers with the broker if that link drops, so new players can
//    still join. Game identity lives above this layer, so a reconnecting
//    player keeps their seat and score.
//
// A BroadcastChannel transport ("?net=local") lets you test parties across
// tabs of one browser with zero network.

const PREFIX = 'longshot-party-v1-';
const OPEN_TIMEOUT = 12000; // reaching the broker
const CONNECT_TIMEOUT = 10000; // one attempt at reaching the host
const PING_EVERY = 2000;
const HOST_STALE = 15000; // host drops a guest it hasn't heard from in this long
const GUEST_STALE = 9000; // guest assumes the host link died after this long
const RECONNECT_FOR = 90000; // guests keep trying to get back in for this long

export const transportKind = () => (new URLSearchParams(location.search).get('net') === 'local' ? 'local' : 'peer');

const ICE = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
    {
      urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
      username: 'peerjs', credential: 'peerjsp',
    },
    {
      urls: ['turn:openrelay.metered.ca:443?transport=tcp', 'turn:openrelay.metered.ca:80'],
      username: 'openrelayproject', credential: 'openrelayproject',
    },
  ],
  sdpSemantics: 'unified-plan',
};
const PEER_OPTS = { debug: 0, config: ICE, pingInterval: 4000 };

let peerLib = null;
function loadPeer() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (peerLib) return peerLib;
  peerLib = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/peerjs.min.js';
    s.onload = () => (window.Peer ? resolve(window.Peer) : reject(new Error('PeerJS failed to load')));
    s.onerror = () => { peerLib = null; reject(new Error('Could not load the multiplayer library. Check your connection.')); };
    document.head.append(s);
  });
  return peerLib;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, msg) => {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(msg), { type: 'timeout' })), ms); })])
    .finally(() => clearTimeout(t));
};

function friendly(err) {
  const t = err?.type;
  if (t === 'peer-unavailable') return 'No party found with that code. Check it, or ask the host to keep their screen open.';
  if (t === 'unavailable-id') return 'That party code is taken.';
  if (t === 'browser-incompatible') return 'Your browser does not support peer-to-peer connections. Try Chrome, Firefox or Safari.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return 'Could not reach the matchmaking server. Check your connection and try again.';
  if (t === 'webrtc' || t === 'negotiation-failed') return 'Could not open a connection to the host — your network may be blocking it.';
  return err?.message || 'Connection problem.';
}
const fail = (e) => Object.assign(new Error(friendly(e)), { type: e?.type });

/** Open a Peer with the broker, rejecting on the first error. */
async function openPeer(id) {
  const Peer = await loadPeer();
  const peer = id ? new Peer(id, PEER_OPTS) : new Peer(PEER_OPTS);
  try {
    await withTimeout(new Promise((resolve, reject) => {
      peer.once('open', resolve);
      peer.once('error', reject);
    }), OPEN_TIMEOUT, 'Timed out reaching the matchmaking server.');
  } catch (e) {
    peer.destroy();
    throw fail(e);
  }
  return peer;
}

/** Bring a peer whose broker link dropped back online. */
function reviveBroker(peer) {
  if (peer.destroyed || !peer.disconnected) return Promise.resolve(!peer.destroyed);
  return withTimeout(new Promise((resolve) => {
    peer.once('open', () => resolve(true));
    try { peer.reconnect(); } catch { resolve(false); }
  }), OPEN_TIMEOUT, 'timeout').catch(() => false);
}

// ------------------------------------------------------------- public ----
export async function hostParty(code, handlers) {
  return transportKind() === 'local' ? localHost(code, handlers) : peerHost(code, handlers);
}
export async function joinParty(code, handlers) {
  return transportKind() === 'local' ? localJoin(code, handlers) : peerJoin(code, handlers);
}

// --------------------------------------------------------------- host ----
async function peerHost(code, { onJoin, onMessage, onLeave, onError }) {
  const peer = await openPeer(PREFIX + code);
  const conns = new Map(); // connectionId -> { conn, seen }
  let closed = false;

  peer.on('connection', (conn) => {
    const cid = conn.connectionId;
    const drop = () => {
      if (!conns.has(cid)) return;
      conns.delete(cid);
      try { conn.close(); } catch { /* already gone */ }
      onLeave(cid);
    };
    conn.on('open', () => { conns.set(cid, { conn, seen: Date.now() }); onJoin(cid); });
    conn.on('data', (d) => {
      const c = conns.get(cid);
      if (c) c.seen = Date.now();
      if (d && d.__ === 'ping') { safeSend(conn, { __: 'pong' }); return; }
      if (d && d.__) return;
      onMessage(cid, d);
    });
    conn.on('close', drop);
    conn.on('error', drop);
    conn.on('iceStateChanged', (s) => { if (s === 'failed' || s === 'closed') drop(); });
  });

  // Keep the broker link alive so new players can still find the party.
  let reviving = false;
  const revive = async () => {
    if (closed || reviving || !peer.disconnected) return;
    reviving = true;
    for (let i = 0; !closed && peer.disconnected && !peer.destroyed; i++) {
      if (await reviveBroker(peer)) break;
      await sleep(Math.min(8000, 1000 * 2 ** i));
    }
    reviving = false;
  };
  peer.on('disconnected', revive);
  peer.on('error', (e) => {
    if (e.type === 'peer-unavailable') return; // irrelevant for the host
    if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error' || e.type === 'socket-closed') { revive(); return; }
    onError?.(friendly(e));
  });
  const onVisible = () => { if (document.visibilityState === 'visible') revive(); };
  document.addEventListener('visibilitychange', onVisible);
  addEventListener('online', revive);

  const beat = setInterval(() => {
    const now = Date.now();
    for (const [cid, c] of conns) {
      if (now - c.seen > HOST_STALE) {
        conns.delete(cid);
        try { c.conn.close(); } catch { /* ignore */ }
        onLeave(cid);
      } else safeSend(c.conn, { __: 'ping' });
    }
  }, PING_EVERY);

  return {
    send: (cid, msg) => { const c = conns.get(cid); if (c) safeSend(c.conn, msg); },
    broadcast: (msg) => { for (const c of conns.values()) safeSend(c.conn, msg); },
    kick: (cid) => { const c = conns.get(cid); if (c) { conns.delete(cid); setTimeout(() => { try { c.conn.close(); } catch { /* ignore */ } }, 300); } },
    close: () => {
      closed = true;
      clearInterval(beat);
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('online', revive);
      for (const c of conns.values()) try { c.conn.close(); } catch { /* ignore */ }
      peer.destroy();
    },
  };
}

function safeSend(conn, msg) {
  if (!conn?.open) return false;
  try { conn.send(msg); return true; } catch { return false; }
}

// -------------------------------------------------------------- guest ----
/**
 * Join a party. Resolves once connected. Afterwards the link heals itself:
 * onStatus('reconnecting') when it drops, onStatus('connected') after a
 * successful reconnect (send your hello again), onStatus('lost') when we give up.
 */
async function peerJoin(code, { onMessage, onStatus }) {
  let peer = null;
  let conn = null;
  let seen = Date.now();
  let closed = false;
  let healing = false;
  let beat = null;

  const getPeer = async () => {
    if (peer && !peer.destroyed && !peer.disconnected) return peer;
    if (peer && !peer.destroyed && await reviveBroker(peer)) return peer;
    peer?.destroy();
    peer = await openPeer();
    peer.on('error', () => { /* handled per attempt */ });
    return peer;
  };

  const attempt = async () => {
    const p = await getPeer();
    const c = p.connect(PREFIX + code, { reliable: true, serialization: 'json' });
    try {
      await withTimeout(new Promise((resolve, reject) => {
        c.once('open', resolve);
        c.once('error', reject);
        const onErr = (e) => { if (e.type === 'peer-unavailable' || e.type === 'webrtc' || e.type === 'negotiation-failed') reject(e); };
        p.on('error', onErr);
        c.once('open', () => p.off('error', onErr));
      }), CONNECT_TIMEOUT, 'Could not reach that party. It may be behind a strict network — try again.');
    } catch (e) {
      try { c.close(); } catch { /* ignore */ }
      throw e;
    }
    return c;
  };

  const wire = (c) => {
    conn = c;
    seen = Date.now();
    c.on('data', (d) => {
      if (c !== conn) return;
      seen = Date.now();
      if (d && d.__ === 'ping') { safeSend(c, { __: 'pong' }); return; }
      if (d && d.__) return;
      onMessage(d);
    });
    const lost = () => { if (c === conn) heal(); };
    c.on('close', lost);
    c.on('error', lost);
    c.on('iceStateChanged', (s) => { if (s === 'failed' || s === 'closed') lost(); });
  };

  const heal = async () => {
    if (closed || healing) return;
    healing = true;
    const old = conn;
    conn = null;
    try { old?.close(); } catch { /* ignore */ }
    onStatus?.('reconnecting');
    const until = Date.now() + RECONNECT_FOR;
    for (let i = 0; !closed && Date.now() < until; i++) {
      try {
        const c = await attempt();
        if (closed) { c.close(); break; }
        wire(c);
        healing = false;
        onStatus?.('connected');
        return;
      } catch (e) {
        await sleep(Math.min(6000, 800 * 1.6 ** i));
      }
    }
    healing = false;
    if (!closed) onStatus?.('lost');
  };

  // First connection: a few quick retries (the host may be mid re-register).
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    try { wire(await attempt()); lastErr = null; break; } catch (e) {
      lastErr = e;
      if (e?.type === 'browser-incompatible') break;
      await sleep(900 * (i + 1));
    }
  }
  if (lastErr) { peer?.destroy(); throw fail(lastErr); }

  beat = setInterval(() => {
    if (closed || healing) return;
    if (Date.now() - seen > GUEST_STALE) heal();
    else safeSend(conn, { __: 'ping' });
  }, PING_EVERY);
  const onVisible = () => {
    if (document.visibilityState !== 'visible' || closed || healing) return;
    // Phones freeze background tabs; check the link the moment we're back.
    if (!conn?.open || Date.now() - seen > PING_EVERY * 2) { safeSend(conn, { __: 'ping' }); setTimeout(() => { if (Date.now() - seen > PING_EVERY * 2) heal(); }, 1500); }
  };
  document.addEventListener('visibilitychange', onVisible);
  addEventListener('online', onVisible);

  return {
    send: (msg) => safeSend(conn, msg),
    get connected() { return !!conn?.open && !healing; },
    retry: () => { if (!healing) heal(); },
    close: () => {
      closed = true;
      clearInterval(beat);
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('online', onVisible);
      try { conn?.close(); } catch { /* ignore */ }
      setTimeout(() => peer?.destroy(), 200);
    },
  };
}

// --------------------------------------------------- local (testing) -----
// Same contract as the PeerJS transport, over BroadcastChannel. Supports
// "?net=local&drop=1" style testing via window.__longshotDrop() which
// simulates a connection loss on a guest.
function localHost(code, { onJoin, onMessage, onLeave }) {
  const ch = new BroadcastChannel(PREFIX + code);
  const members = new Set();
  ch.onmessage = ({ data }) => {
    if (data.to !== 'host') return;
    if (data.type === 'hello') { members.add(data.from); ch.postMessage({ to: data.from, type: 'welcome' }); onJoin(data.from); }
    else if (data.type === 'bye') { if (members.delete(data.from)) onLeave(data.from); }
    else if (data.type === 'data' && members.has(data.from)) onMessage(data.from, data.msg);
  };
  const bye = () => ch.postMessage({ to: '*', type: 'bye' });
  addEventListener('pagehide', bye);
  return {
    send: (id, msg) => ch.postMessage({ to: id, type: 'data', msg }),
    broadcast: (msg) => ch.postMessage({ to: '*', type: 'data', msg }),
    kick: (id) => { members.delete(id); },
    close: () => { bye(); removeEventListener('pagehide', bye); ch.close(); },
  };
}

function localJoin(code, { onMessage, onStatus }) {
  const ch = new BroadcastChannel(PREFIX + code);
  let id = null;
  let closed = false;
  let live = false;
  const bye = () => id && ch.postMessage({ to: 'host', from: id, type: 'bye' });
  addEventListener('pagehide', bye);

  const connect = () => withTimeout(new Promise((resolve) => {
    const myId = 'local-' + Math.random().toString(36).slice(2, 9);
    ch.onmessage = ({ data }) => {
      if (data.to !== myId && data.to !== '*') return;
      if (data.type === 'welcome') {
        id = myId;
        live = true;
        ch.onmessage = ({ data: d }) => {
          if (!live || (d.to !== id && d.to !== '*')) return;
          if (d.type === 'data') onMessage(d.msg);
          if (d.type === 'bye') { live = false; heal(); }
        };
        resolve();
      }
    };
    ch.postMessage({ to: 'host', from: myId, type: 'hello' });
  }), 2500, 'No party found with that code.');

  const heal = async () => {
    if (closed) return;
    onStatus?.('reconnecting');
    for (let i = 0; i < 8 && !closed; i++) {
      await sleep(700);
      try { await connect(); onStatus?.('connected'); return; } catch { /* keep trying */ }
    }
    if (!closed) onStatus?.('lost');
  };
  // Test hook: simulate the link dropping and healing.
  window.__longshotDrop = () => { bye(); live = false; heal(); };

  return connect().then(() => ({
    send: (msg) => { if (live) ch.postMessage({ to: 'host', from: id, type: 'data', msg }); return live; },
    get connected() { return live; },
    retry: () => { live = false; heal(); },
    close: () => { closed = true; bye(); removeEventListener('pagehide', bye); ch.close(); },
  }));
}

// ------------------------------------------------------ lobby directory ----
// Public parties are discoverable without a server: a public host also claims
// one of DIR_SLOTS well-known "listing" ids on the broker. The lobby browser
// knocks on every slot at once; occupied slots answer with a short lobby card
// and hang up, empty ones fail fast with "peer-unavailable".
const DIR_PREFIX = 'longshot-pub-v1-';
const DIR_SLOTS = 30;
const DIR_CHANNEL = 'longshot-directory-v1';

/** Host side: advertise a lobby. `getInfo()` is called for every visitor. */
export async function publishLobby(getInfo) {
  if (transportKind() === 'local') {
    const ch = new BroadcastChannel(DIR_CHANNEL);
    ch.onmessage = ({ data }) => { if (data?.q) ch.postMessage({ a: data.q, info: getInfo() }); };
    return { close: () => ch.close() };
  }
  const Peer = await loadPeer();
  let peer = null;
  let closed = false;
  const order = [...Array(DIR_SLOTS).keys()].sort(() => Math.random() - 0.5);
  for (const slot of order) {
    if (closed) break;
    try {
      peer = await new Promise((resolve, reject) => {
        const p = new Peer(DIR_PREFIX + slot, PEER_OPTS);
        const t = setTimeout(() => { p.destroy(); reject(new Error('timeout')); }, OPEN_TIMEOUT);
        p.once('open', () => { clearTimeout(t); resolve(p); });
        p.once('error', (e) => { clearTimeout(t); p.destroy(); reject(e); });
      });
      break;
    } catch (e) {
      if (e?.type !== 'unavailable-id') throw fail(e); // broker trouble: give up quietly
    }
  }
  if (!peer) throw new Error('The public party list is full right now — your party is still joinable by code.');
  peer.on('connection', (conn) => {
    conn.on('open', () => { safeSend(conn, { t: 'lobbyinfo', info: getInfo() }); setTimeout(() => conn.close(), 1500); });
    conn.on('error', () => {});
  });
  peer.on('disconnected', () => { if (!closed) reviveBroker(peer); });
  peer.on('error', () => {});
  return { close: () => { closed = true; peer.destroy(); } };
}

let browser = null; // one broker connection reused while the lobby list is open
/** Guest side: list public lobbies. Resolves within ~4s with whatever answered. */
export async function listLobbies() {
  if (transportKind() === 'local') {
    const ch = new BroadcastChannel(DIR_CHANNEL);
    const q = Math.random().toString(36).slice(2);
    const found = [];
    ch.onmessage = ({ data }) => { if (data?.a === q && data.info) found.push(data.info); };
    ch.postMessage({ q });
    await sleep(350);
    ch.close();
    return found;
  }
  if (!browser || browser.destroyed || browser.disconnected) { browser?.destroy(); browser = await openPeer(); }
  const peer = browser;
  const found = [];
  const pending = new Map();
  const onErr = (e) => {
    if (e.type !== 'peer-unavailable') return;
    const m = String(e.message || '').match(/longshot-pub-v1-(\d+)/);
    if (m) pending.get(Number(m[1]))?.();
  };
  peer.on('error', onErr);
  await Promise.all([...Array(DIR_SLOTS).keys()].map((slot) => new Promise((resolve) => {
    let conn = null;
    const done = () => { if (!pending.has(slot)) return; pending.delete(slot); clearTimeout(t); try { conn?.close(); } catch { /* ignore */ } resolve(); };
    pending.set(slot, done);
    const t = setTimeout(done, 4500);
    conn = peer.connect(DIR_PREFIX + slot, { reliable: true, serialization: 'json' });
    conn.on('data', (d) => { if (d?.t === 'lobbyinfo' && d.info) found.push(d.info); done(); });
    conn.on('error', done);
    conn.on('close', done);
  })));
  peer.off('error', onErr);
  return found;
}
export function stopBrowsing() { browser?.destroy(); browser = null; }

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';
export const makeCode = () => Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
export const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
