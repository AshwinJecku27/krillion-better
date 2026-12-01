// Networking for Star Party. The host's browser is the authoritative game
// server; other players connect to it peer-to-peer over WebRTC using PeerJS
// (the free public PeerJS broker only brokers the handshake — game traffic is
// direct between browsers). No backend of our own is required, so the whole
// game can live on GitHub Pages.
//
// A BroadcastChannel transport ("?net=local") lets you test parties across
// tabs of one browser with zero network.

const PREFIX = 'longshot-party-v1-';
const TIMEOUT = 15000;

export const transportKind = () => (new URLSearchParams(location.search).get('net') === 'local' ? 'local' : 'peer');

let peerLib = null;
function loadPeer() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (peerLib) return peerLib;
  peerLib = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/peerjs.min.js';
    s.onload = () => (window.Peer ? resolve(window.Peer) : reject(new Error('PeerJS failed to load')));
    s.onerror = () => reject(new Error('Could not load the multiplayer library'));
    document.head.append(s);
  });
  return peerLib;
}

const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

function friendlyError(err) {
  const t = err?.type;
  if (t === 'peer-unavailable') return 'No party found with that code.';
  if (t === 'unavailable-id') return 'That party code is taken.';
  if (t === 'browser-incompatible') return 'Your browser does not support peer-to-peer connections.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error') return 'Could not reach the matchmaking server. Check your connection.';
  return err?.message || 'Connection problem.';
}

// --------------------------------------------------------------- host ----
export async function hostParty(code, handlers) {
  return transportKind() === 'local' ? localHost(code, handlers) : peerHost(code, handlers);
}
export async function joinParty(code, handlers) {
  return transportKind() === 'local' ? localJoin(code, handlers) : peerJoin(code, handlers);
}

async function peerHost(code, { onJoin, onMessage, onLeave, onError }) {
  const Peer = await loadPeer();
  const peer = new Peer(PREFIX + code, { debug: 0 });
  const conns = new Map();
  await withTimeout(new Promise((resolve, reject) => {
    peer.once('open', resolve);
    peer.once('error', (e) => reject(new Error(friendlyError(e))));
  }), TIMEOUT, 'Timed out creating the party.');
  peer.on('connection', (conn) => {
    conn.on('open', () => { conns.set(conn.peer, conn); onJoin(conn.peer); });
    conn.on('data', (d) => onMessage(conn.peer, d));
    const gone = () => { if (conns.delete(conn.peer)) onLeave(conn.peer); };
    conn.on('close', gone);
    conn.on('error', gone);
  });
  peer.on('disconnected', () => { try { peer.reconnect(); } catch { /* ignore */ } });
  peer.on('error', (e) => onError?.(friendlyError(e)));
  return {
    send: (id, msg) => { const c = conns.get(id); if (c?.open) c.send(msg); },
    broadcast: (msg) => { for (const c of conns.values()) if (c.open) c.send(msg); },
    close: () => { for (const c of conns.values()) c.close(); peer.destroy(); },
  };
}

async function peerJoin(code, { onMessage, onClose }) {
  const Peer = await loadPeer();
  const peer = new Peer({ debug: 0 });
  await withTimeout(new Promise((resolve, reject) => {
    peer.once('open', resolve);
    peer.once('error', (e) => reject(new Error(friendlyError(e))));
  }), TIMEOUT, 'Timed out reaching the matchmaking server.');
  const conn = peer.connect(PREFIX + code, { reliable: true });
  await withTimeout(new Promise((resolve, reject) => {
    conn.once('open', resolve);
    peer.once('error', (e) => reject(new Error(friendlyError(e))));
  }), TIMEOUT, 'Could not reach that party. Double-check the code.').catch((e) => { peer.destroy(); throw e; });
  let closed = false;
  const close = () => { if (!closed) { closed = true; onClose?.(); } };
  conn.on('data', onMessage);
  conn.on('close', close);
  conn.on('error', close);
  return {
    id: peer.id,
    send: (msg) => { if (conn.open) conn.send(msg); },
    close: () => { closed = true; conn.close(); peer.destroy(); },
  };
}

// --------------------------------------------------- local (testing) -----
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
    close: () => { bye(); removeEventListener('pagehide', bye); ch.close(); },
  };
}

function localJoin(code, { onMessage, onClose }) {
  const ch = new BroadcastChannel(PREFIX + code);
  const id = 'local-' + Math.random().toString(36).slice(2, 9);
  return withTimeout(new Promise((resolve) => {
    ch.onmessage = ({ data }) => {
      if (data.to !== id && data.to !== '*') return;
      if (data.type === 'welcome') {
        const bye = () => ch.postMessage({ to: 'host', from: id, type: 'bye' });
        addEventListener('pagehide', bye);
        ch.onmessage = ({ data: d }) => {
          if (d.to !== id && d.to !== '*') return;
          if (d.type === 'data') onMessage(d.msg);
          if (d.type === 'bye') onClose?.();
        };
        resolve({ id, send: (msg) => ch.postMessage({ to: 'host', from: id, type: 'data', msg }), close: () => { bye(); ch.close(); } });
      }
    };
    ch.postMessage({ to: 'host', from: id, type: 'hello' });
  }), 2500, 'No party found with that code.');
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';
export const makeCode = () => Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
