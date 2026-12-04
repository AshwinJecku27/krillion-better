// Accounts + cloud saves + leaderboards.
// Real backend: Firebase Auth (Google or username/password) and Firestore.
// Test backend: an in-browser fake (used with ?net=local) so every flow can be
// exercised without a network.
import { FIREBASE } from './config.js';
import { exportData, importData, mergeData, onSave, blankData } from './store.js';
import { levelInfo } from './progress.js';

const SDK = 'https://www.gstatic.com/firebasejs/11.0.2';
export const USERNAME_RULE = 'Usernames are 3–16 characters: letters, numbers or _, starting with a letter.';
const BLOCK = /(fuck|shit|cunt|nigg|fag|bitch|whore|slut|rape|nazi|hitler|porn|dick|cock|pussy|admin|moderator|longshot)/i;

/** Returns an error message, or '' if the name is allowed. */
export function usernameProblem(name) {
  name = String(name || '').trim();
  if (name.length < 3) return 'At least 3 characters.';
  if (name.length > 16) return 'At most 16 characters.';
  if (!/^[A-Za-z]/.test(name)) return 'Start with a letter.';
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) return 'Only letters, numbers and _.';
  if (BLOCK.test(name)) return 'Please pick a different name.';
  return '';
}
const key = (name) => String(name).trim().toLowerCase();
// Username/password accounts are Firebase email accounts under the hood; the
// address is never shown or emailed.
const emailFor = (name) => `u-${key(name)}@example.com`;
const nice = (e) => {
  const c = e?.code || '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(c)) return 'Wrong username or password.';
  if (/email-already-in-use/.test(c)) return 'That username is taken.';
  if (/weak-password/.test(c)) return 'Password must be at least 6 characters.';
  if (/too-many-requests/.test(c)) return 'Too many tries — wait a minute and try again.';
  if (/popup-closed|cancelled-popup/.test(c)) return 'Sign-in was cancelled.';
  if (/network/.test(c)) return 'Network error — check your connection.';
  if (/unauthorized-domain/.test(c)) return 'Google sign-in isn’t enabled for this site yet.';
  if (/permission-denied/.test(c)) return 'That username is taken.';
  return e?.message || 'Something went wrong.';
};

// ------------------------------------------------------------------ backends
async function firebaseBackend() {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore.js`),
  ]);
  const fb = initializeApp(FIREBASE);
  const auth = A.getAuth(fb);
  const db = F.getFirestore(fb);
  const d = (...p) => F.doc(db, ...p);
  A.getRedirectResult(auth).catch(() => {});
  return {
    onAuth: (fn) => A.onAuthStateChanged(auth, (u) => fn(u ? { uid: u.uid, provider: u.providerData[0]?.providerId || 'password' } : null)),
    async google() {
      const prov = new A.GoogleAuthProvider();
      prov.setCustomParameters({ prompt: 'select_account' });
      try { await A.signInWithPopup(auth, prov); } catch (e) {
        if (/popup-blocked|operation-not-supported/.test(e.code)) return A.signInWithRedirect(auth, prov);
        throw e;
      }
    },
    signUp: (name, pw) => A.createUserWithEmailAndPassword(auth, emailFor(name), pw),
    signIn: (name, pw) => A.signInWithEmailAndPassword(auth, emailFor(name), pw),
    signOut: () => A.signOut(auth),
    dropCurrent: () => auth.currentUser?.delete().catch(() => {}),
    async nameOwner(name) { const s = await F.getDoc(d('usernames', key(name))); return s.exists() ? s.data().uid : null; },
    async claim(uid, name) {
      await F.runTransaction(db, async (tx) => {
        const ref = d('usernames', key(name));
        if ((await tx.get(ref)).exists()) throw Object.assign(new Error('That username is taken.'), { code: 'taken' });
        tx.set(ref, { uid });
        tx.set(d('users', uid), { username: name.trim(), uname: key(name), data: JSON.stringify(blankData()), updatedAt: F.serverTimestamp() });
      });
    },
    async load(uid) { const s = await F.getDoc(d('users', uid)); return s.exists() ? s.data() : null; },
    save: (uid, rec) => F.setDoc(d('users', uid), { ...rec, updatedAt: F.serverTimestamp() }),
    setProfile: (uid, p) => F.setDoc(d('profiles', uid), p),
    getProfile: async (uid) => { const s = await F.getDoc(d('profiles', uid)); return s.exists() ? { uid, ...s.data() } : null; },
    async submitDaily(day, uid, entry) {
      const ref = d('daily', day, 'scores', uid);
      if ((await F.getDoc(ref)).exists()) return;
      await F.setDoc(ref, entry);
    },
    async top(kind, day, n) {
      const q = kind === 'daily'
        ? F.query(F.collection(db, 'daily', day, 'scores'), F.orderBy('s', 'desc'), F.limit(n))
        : F.query(F.collection(db, 'profiles'), F.orderBy(kind, 'desc'), F.limit(n));
      return (await F.getDocs(q)).docs.map((x) => ({ uid: x.id, ...x.data() }));
    },
    async rank(kind, day, score) {
      const col = kind === 'daily' ? F.collection(db, 'daily', day, 'scores') : F.collection(db, 'profiles');
      const field = kind === 'daily' ? 's' : kind;
      const [above, total] = await Promise.all([
        F.getCountFromServer(F.query(col, F.where(field, '>', score))),
        F.getCountFromServer(col),
      ]);
      return { rank: above.data().count + 1, total: total.data().count };
    },
  };
}

/** Fake server in localStorage, shared by every tab: for automated tests. */
function mockBackend() {
  const SK = 'longshot:mock-server';
  const db = () => { try { return JSON.parse(localStorage.getItem(SK)) || {}; } catch { return {}; } };
  const put = (fn) => { const x = db(); x.users ||= {}; x.names ||= {}; x.creds ||= {}; x.profiles ||= {}; x.daily ||= {}; fn(x); localStorage.setItem(SK, JSON.stringify(x)); };
  const listeners = new Set();
  let cur = null;
  try { cur = JSON.parse(sessionStorage.getItem('longshot:mock-auth')); } catch { /* none */ }
  const setCur = (u) => { cur = u; sessionStorage.setItem('longshot:mock-auth', JSON.stringify(u)); for (const fn of listeners) fn(u); };
  const wait = () => new Promise((r) => setTimeout(r, 120));
  const err = (code) => Object.assign(new Error(code), { code });
  return {
    onAuth: (fn) => { listeners.add(fn); setTimeout(() => fn(cur), 0); },
    async google() { await wait(); setCur({ uid: `g${Math.random().toString(36).slice(2, 10)}`, provider: 'google.com' }); },
    async signUp(name, pw) {
      await wait();
      if (pw.length < 6) throw err('auth/weak-password');
      let uid;
      put((x) => { if (x.creds[key(name)]) throw err('auth/email-already-in-use'); uid = `p${Math.random().toString(36).slice(2, 10)}`; x.creds[key(name)] = { uid, pw }; });
      setCur({ uid, provider: 'password' });
    },
    async signIn(name, pw) { await wait(); const c = db().creds?.[key(name)]; if (!c || c.pw !== pw) throw err('auth/invalid-credential'); setCur({ uid: c.uid, provider: 'password' }); },
    async signOut() { setCur(null); },
    async dropCurrent() { if (cur) put((x) => { for (const [k, c] of Object.entries(x.creds)) if (c.uid === cur.uid) delete x.creds[k]; }); setCur(null); },
    async nameOwner(name) { await wait(); return db().names?.[key(name)] || null; },
    async claim(uid, name) { await wait(); put((x) => { if (x.names[key(name)]) throw err('taken'); x.names[key(name)] = uid; x.users[uid] = { username: name.trim(), uname: key(name), data: JSON.stringify(blankData()) }; }); },
    async load(uid) { await wait(); return db().users?.[uid] || null; },
    async save(uid, rec) { put((x) => { x.users[uid] = rec; }); },
    async setProfile(uid, p) { put((x) => { x.profiles[uid] = p; }); },
    async getProfile(uid) { const p = db().profiles?.[uid]; return p ? { uid, ...p } : null; },
    async submitDaily(day, uid, e) { put((x) => { x.daily[day] ||= {}; x.daily[day][uid] ||= e; }); },
    async top(kind, day, n) {
      const rows = kind === 'daily' ? Object.entries(db().daily?.[day] || {}) : Object.entries(db().profiles || {});
      const f = kind === 'daily' ? 's' : kind;
      return rows.map(([uid, v]) => ({ uid, ...v })).sort((a, b) => (b[f] || 0) - (a[f] || 0)).slice(0, n);
    },
    async rank(kind, day, score) {
      const rows = kind === 'daily' ? Object.values(db().daily?.[day] || {}) : Object.values(db().profiles || {});
      const f = kind === 'daily' ? 's' : kind;
      return { rank: rows.filter((r) => (r[f] || 0) > score).length + 1, total: rows.length };
    },
  };
}

// --------------------------------------------------------------- the client
const mock = /[?&]net=local\b/.test(location.search) || /[?&]cloud=mock\b/.test(location.search);
export const cloudEnabled = !!(FIREBASE || mock);

const listeners = new Set();
let be = null;
let ready = null;
let saveTimer = null;
let suppress = false; // don't echo imports back to the server
let lastPull = 0;

export const account = { user: null, username: '', needsName: false, syncing: false, error: '', busy: false };
export const onAccount = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => { for (const fn of listeners) fn(account); };

function backend() {
  ready ||= (async () => {
    be = FIREBASE && !mock ? await firebaseBackend() : mockBackend();
    be.onAuth((u) => handleAuth(u).catch((e) => { account.error = nice(e); emit(); }));
  })();
  return ready;
}

async function handleAuth(u) {
  account.user = u;
  account.username = '';
  account.needsName = false;
  if (!u) { emit(); return; }
  const rec = await be.load(u.uid);
  if (account.user?.uid !== u.uid || account.username) return; // superseded (e.g. a sign-up already claimed a name)
  if (!rec?.uname) { account.needsName = true; emit(); return; }
  account.username = rec.username;
  await pull(rec);
  emit();
}

/** Merge the account's save with whatever is on this device, then push it back. */
async function pull(rec) {
  account.syncing = true;
  let cloudData = null;
  try { cloudData = rec.data ? JSON.parse(rec.data) : null; } catch { /* corrupt: keep local */ }
  const local = exportData();
  const deviceOwner = localStorage.getItem('longshot:owner');
  // Guest progress on this device joins the account; another account's never does.
  const merged = deviceOwner && deviceOwner !== account.user.uid ? (cloudData || blankData()) : mergeData(local, cloudData);
  merged.profile = { ...merged.profile, name: account.username };
  suppress = true;
  importData(merged);
  suppress = false;
  localStorage.setItem('longshot:owner', account.user.uid);
  lastPull = Date.now();
  account.syncing = false;
  await push();
}

async function push() {
  if (!account.user || !account.username) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  const data = exportData();
  try {
    await be.save(account.user.uid, { username: account.username, uname: key(account.username), data: JSON.stringify(data) });
    await be.setProfile(account.user.uid, {
      u: account.username, a: data.profile.avatar || '🧑‍🚀', xp: data.profile.xp || 0, lvl: levelInfo(data.profile.xp || 0).level,
      blitz: data.blitzBest || 0, wins: data.counters?.partiesWon || 0, ach: Object.keys(data.ach || {}).length,
    });
    account.error = '';
  } catch (e) { account.error = 'Couldn’t save to your account — retrying.'; saveTimer = setTimeout(push, 15000); }
}

onSave(() => {
  if (suppress || !account.username) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(push, 1500);
});
// Pick up progress made on other devices when coming back to this tab.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden' && account.username) { push(); return; }
  if (account.user && account.username && Date.now() - lastPull > 60000) {
    try { const rec = await be.load(account.user.uid); if (rec) { await pull(rec); emit(); } } catch { /* offline */ }
  }
});

export async function initCloud() { if (cloudEnabled) await backend(); }

export async function checkUsername(name) {
  const p = usernameProblem(name);
  if (p) return p;
  await backend();
  const owner = await be.nameOwner(name);
  return owner && owner !== account.user?.uid ? 'That username is taken.' : '';
}

export async function signUp(name, pw) {
  await backend();
  const p = await checkUsername(name);
  if (p) throw new Error(p);
  if (String(pw).length < 6) throw new Error('Password must be at least 6 characters.');
  account.busy = true;
  try {
    try { await be.signUp(name, pw); } catch (e) { throw new Error(nice(e)); }
    await waitFor(() => account.user);
    try { await claimUsername(name); } catch (e) { await be.dropCurrent(); throw e; }
  } finally { account.busy = false; emit(); }
}
export async function signIn(name, pw) {
  await backend();
  if (!name.trim() || !pw) throw new Error('Enter your username and password.');
  try { await be.signIn(name, pw); } catch (e) { throw new Error(nice(e)); }
  await waitFor(() => account.username || account.needsName);
}
export async function signInGoogle() {
  await backend();
  try { await be.google(); } catch (e) { throw new Error(nice(e)); }
  await waitFor(() => account.username || account.needsName, 20000);
}
export async function claimUsername(name) {
  const p = await checkUsername(name);
  if (p) throw new Error(p);
  try { await be.claim(account.user.uid, name); } catch (e) { throw new Error(e.code === 'taken' ? 'That username is taken.' : nice(e)); }
  const rec = await be.load(account.user.uid);
  account.needsName = false;
  account.username = rec.username;
  await pull(rec);
  emit();
}
export async function signOut() {
  await push().catch(() => {});
  await be?.signOut();
  // Leave a clean guest profile behind on shared devices.
  suppress = true;
  importData(null);
  suppress = false;
  localStorage.removeItem('longshot:owner');
}

function waitFor(cond, ms = 10000) {
  return new Promise((resolve, reject) => {
    if (cond()) return resolve();
    const t = setTimeout(() => { off(); account.error ? reject(new Error(account.error)) : resolve(); }, ms);
    const off = onAccount(() => { if (cond()) { clearTimeout(t); off(); resolve(); } });
  });
}

// ------------------------------------------------------------- leaderboards
export async function submitDaily(day, score, grid) {
  if (!account.username) return;
  const data = exportData();
  try { await be.submitDaily(day, account.user.uid, { u: account.username, a: data.profile.avatar || '🧑‍🚀', s: score, g: grid, at: Date.now() }); } catch { /* already submitted or offline */ }
}
/** Push any pending save now (so boards include your latest XP). */
export async function flushSave() { if (saveTimer && account.username) await push().catch(() => {}); }
export async function topScores(kind, day, n = 50) { await backend(); await flushSave(); return be.top(kind, day, n); }
export async function myRank(kind, day, score) { await backend(); return be.rank(kind, day, score); }
export async function publicProfile(uid) { await backend(); return be.getProfile(uid); }
