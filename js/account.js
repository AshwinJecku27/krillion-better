// Account UI: sign in / create account, username picker, account menu, and
// the global leaderboards screen.
import { h, mount, modal, closeModal, toast } from './ui.js';
import { store } from './store.js';
import { sfx } from './audio.js';
import { confetti } from './fx.js';
import { levelInfo, myAvatar, openProfile, titleFor } from './progress.js';
import { todayKey, puzzleNumber } from './daily.js';
import {
  cloudEnabled, account, onAccount, signIn, signUp, signInGoogle, claimUsername, signOut,
  checkUsername, usernameProblem, USERNAME_RULE, topScores, myRank, publicProfile,
} from './cloud.js';
import { gridDots } from './play.js';

const GOOGLE_G = '<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

let app = null;
export function initAccountUI(theApp) {
  app = theApp;
  const btn = document.getElementById('accountBtn');
  if (!cloudEnabled) { btn?.remove(); return; }
  btn.hidden = false;
  btn.addEventListener('click', () => (account.username ? openAccount() : account.needsName ? openUsernamePicker() : openAuth()));
  let wasIn = !!account.username;
  onAccount(() => {
    renderButton();
    document.body.dataset.account = account.username ? 'in' : 'out';
    if (account.needsName && !account.busy && !document.querySelector('.username-picker')) openUsernamePicker();
    const isIn = !!account.username;
    if (isIn !== wasIn) {
      wasIn = isIn;
      // Re-render whatever screen we're on with the account's data.
      if (!/^#\/(daily|party\/|blitz|practice\/|archive\/)/.test(location.hash)) app.refresh();
    }
  });
  renderButton();
}

function renderButton() {
  const btn = document.getElementById('accountBtn');
  if (!btn) return;
  btn.classList.toggle('signed-in', !!account.username);
  btn.replaceChildren(...(account.username
    ? [h('span.acct-av', myAvatar()), h('span.acct-name', account.username)]
    : [h('span.acct-av', '👤'), h('span.acct-name', account.needsName ? 'Finish setup' : 'Sign in')]));
  btn.setAttribute('aria-label', account.username ? `Account: ${account.username}` : 'Sign in');
}

// ------------------------------------------------------------- sign in ---
export function openAuth(startMode = 'signin') {
  if (!cloudEnabled) return;
  let mode = startMode;
  const user = h('input.field', { placeholder: 'Username', maxlength: 16, autocomplete: 'username', autocapitalize: 'off', spellcheck: false, 'aria-label': 'Username' });
  const pw = h('input.field', { type: 'password', placeholder: 'Password', autocomplete: 'current-password', 'aria-label': 'Password' });
  const pw2 = h('input.field', { type: 'password', placeholder: 'Confirm password', autocomplete: 'new-password', 'aria-label': 'Confirm password' });
  const avail = h('div.avail');
  const err = h('div.answer-help', { role: 'alert' });
  const submit = h('button.btn.primary.block', { type: 'submit' });
  const google = h('button.btn.block.google-btn', { type: 'button', onclick: () => run(() => signInGoogle(), google) });
  google.innerHTML = `${GOOGLE_G}<span>Continue with Google</span>`;
  const tabs = h('div.seg.auth-tabs', { role: 'tablist' },
    h('button', { type: 'button', role: 'tab', onclick: () => setMode('signin') }, 'Sign in'),
    h('button', { type: 'button', role: 'tab', onclick: () => setMode('signup') }, 'Create account'));
  const perks = h('div.perks',
    h('span', '☁️ Progress saved everywhere'), h('span', '🏆 Global leaderboards'), h('span', '🎯 Levels & missions follow you'));
  const pw2Wrap = h('div', pw2);
  const form = h('form.auth-form', { onsubmit: (e) => { e.preventDefault(); go(); } },
    h('label.lbl', 'Username'), user, avail,
    h('label.lbl', { style: { marginTop: '12px' } }, 'Password'), pw,
    pw2Wrap, err, submit);

  let checkT = null;
  user.addEventListener('input', () => {
    err.textContent = '';
    if (mode !== 'signup') return;
    clearTimeout(checkT);
    const v = user.value.trim();
    if (!v) { avail.textContent = ''; avail.className = 'avail'; return; }
    const local = usernameProblem(v);
    if (local) { avail.className = 'avail bad'; avail.textContent = `✕ ${local}`; return; }
    avail.className = 'avail'; avail.textContent = 'Checking…';
    checkT = setTimeout(async () => {
      try {
        const p = await checkUsername(v);
        if (user.value.trim() !== v) return;
        avail.className = p ? 'avail bad' : 'avail ok';
        avail.textContent = p ? `✕ ${p}` : `✓ ${v} is available`;
      } catch { avail.textContent = ''; }
    }, 350);
  });

  function setMode(m) {
    mode = m;
    tabs.children[0].classList.toggle('on', m === 'signin');
    tabs.children[1].classList.toggle('on', m === 'signup');
    pw2Wrap.hidden = m !== 'signup';
    perks.hidden = m !== 'signup';
    pw.autocomplete = m === 'signup' ? 'new-password' : 'current-password';
    submit.textContent = m === 'signup' ? '✦ Create account' : 'Sign in';
    avail.textContent = m === 'signup' ? USERNAME_RULE : '';
    avail.className = 'avail hint';
    err.textContent = '';
    user.dispatchEvent(new Event('input'));
  }

  async function run(fn, btn) {
    err.className = 'answer-help';
    err.textContent = '';
    const all = [submit, google];
    all.forEach((b) => { b.disabled = true; });
    const label = btn.innerHTML;
    btn.innerHTML = '';
    btn.append(h('span.waiting-dots', 'Working'));
    try {
      await fn();
      if (account.username) welcome();
      else if (account.needsName) openUsernamePicker();
    } catch (e) {
      err.className = 'answer-help err';
      err.textContent = e.message;
      sfx.error();
    } finally {
      btn.innerHTML = label;
      all.forEach((b) => { b.disabled = false; });
    }
  }
  function go() {
    const u = user.value.trim();
    if (mode === 'signup') {
      const p = usernameProblem(u);
      if (p) { err.className = 'answer-help err'; err.textContent = p; return; }
      if (pw.value.length < 6) { err.className = 'answer-help err'; err.textContent = 'Password must be at least 6 characters.'; return; }
      if (pw.value !== pw2.value) { err.className = 'answer-help err'; err.textContent = 'Passwords don’t match.'; return; }
      return run(() => signUp(u, pw.value), submit);
    }
    return run(() => signIn(u, pw.value), submit);
  }

  modal('', h('div.auth',
    h('div.auth-head', h('img', { src: 'assets/logo.svg', alt: '' }), h('h2', 'Your Longshot account'), h('p.muted', 'Play anywhere. Your stats, streaks, levels and unlocks travel with you.')),
    tabs, perks, google,
    h('div.or', h('span', 'or')),
    form));
  setMode(mode);
  setTimeout(() => user.focus(), 50);
}

function welcome() {
  closeModal();
  sfx.levelup();
  confetti(120);
  toast(`✦ Welcome, ${account.username}! Your progress is saved to your account.`, 3600);
}

// ------------------------------------------------------- username picker ---
export function openUsernamePicker() {
  const input = h('input.field', { placeholder: 'Choose a username', maxlength: 16, autocapitalize: 'off', spellcheck: false, 'aria-label': 'Username', value: suggestName() });
  const avail = h('div.avail.hint', USERNAME_RULE);
  const err = h('div.answer-help', { role: 'alert' });
  const btn = h('button.btn.primary.block', { type: 'submit' }, '✦ Claim username');
  let t = null;
  const check = () => {
    clearTimeout(t);
    const v = input.value.trim();
    const local = usernameProblem(v);
    if (local) { avail.className = 'avail bad'; avail.textContent = `✕ ${local}`; return; }
    avail.className = 'avail'; avail.textContent = 'Checking…';
    t = setTimeout(async () => {
      const p = await checkUsername(v).catch(() => '');
      if (input.value.trim() !== v) return;
      avail.className = p ? 'avail bad' : 'avail ok';
      avail.textContent = p ? `✕ ${p}` : `✓ ${v} is available`;
    }, 350);
  };
  input.addEventListener('input', check);
  const form = h('form.username-picker', {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      err.className = 'answer-help'; err.textContent = '';
      try { await claimUsername(input.value.trim()); welcome(); } catch (ex) { err.className = 'answer-help err'; err.textContent = ex.message; sfx.error(); }
      btn.disabled = false;
    },
  },
    h('p.muted', 'This is how everyone will see you — on leaderboards and in Star Parties. It can’t be changed later, and no two players can share one.'),
    input, avail, err, btn,
    h('button.link-btn', { type: 'button', style: { marginTop: '12px' }, onclick: async () => { closeModal(); await signOut(); app.refresh(); } }, 'Cancel and sign out'));
  modal('Pick your username', form);
  if (input.value) check();
  setTimeout(() => input.focus(), 50);
}
const suggestName = () => {
  const n = String(store.profile.name || '').replace(/[^A-Za-z0-9_]/g, '');
  return usernameProblem(n) ? '' : n;
};

// --------------------------------------------------------- account menu ---
export function openAccount() {
  const li = levelInfo();
  const via = account.user?.provider === 'google.com' ? 'Google' : 'username & password';
  modal('Account', h('div.account',
    h('div.profile-head',
      h('span.profile-avatar', myAvatar()),
      h('div', { style: { flex: 1 } },
        h('div.profile-title', account.username),
        h('div.muted', `Level ${li.level} · ${li.title}`),
        h('div.xpbar.big', h('i', { style: { width: `${Math.round(li.pct * 100)}%` } })),
        h('small.faint', `Signed in with ${via}`))),
    h('div.sync-line', account.error ? h('span.bad', `⚠️ ${account.error}`) : h('span', '☁️ All progress is saved to your account')),
    h('div.account-actions',
      h('button.btn.block', { onclick: () => { closeModal(); openProfile(() => renderButton()); } }, '🧑‍🚀 Avatar & achievements'),
      h('button.btn.block', { onclick: () => { closeModal(); app.go('leaderboard'); } }, '🏆 Leaderboards'),
      h('button.btn.block.ghost', {
        onclick: async () => { closeModal(); await signOut(); toast('Signed out. See you soon ✦'); app.go('home'); app.refresh(); },
      }, 'Sign out'))));
}

// --------------------------------------------------------- leaderboards ---
const BOARDS = [
  { id: 'daily', icon: '🌌', name: 'Today’s Sky', field: 's', unit: 'pts' },
  { id: 'xp', icon: '✦', name: 'All-time XP', field: 'xp', unit: 'XP' },
  { id: 'blitz', icon: '⚡', name: 'Blitz best', field: 'blitz', unit: 'pts' },
];

export function leaderboardScreen(tab = 'daily') {
  const board = BOARDS.find((b) => b.id === tab) || BOARDS[0];
  const day = todayKey();
  const list = h('div.lb-list', h('div.lobby-empty', h('span.spin'), 'Loading the galaxy’s best…'));
  const mine = h('div.lb-mine');
  mount(h('div.screen.lb-screen',
    h('button.btn.ghost.small.back', { onclick: () => app.go('home') }, '← Home'),
    h('section.card.center.lb-hero',
      h('div.lb-trophy', '🏆'),
      h('h2', 'Leader', h('span.grad-text', 'boards')),
      h('p.muted', board.id === 'daily' ? `Daily Sky #${puzzleNumber(day)} · resets at midnight UTC` : 'The brightest stars of all time')),
    h('div.seg.lb-tabs', { role: 'tablist' }, BOARDS.map((b) => h('button', { role: 'tab', class: b.id === board.id ? 'on' : '', onclick: () => app.go(`leaderboard/${b.id}`) }, `${b.icon} ${b.name}`))),
    h('section.card', list, mine),
    !account.username ? h('section.card.center',
      h('p.muted', 'Create an account to get on the board — it takes ten seconds.'),
      h('button.btn.primary', { onclick: () => openAuth('signup') }, '✦ Create account')) : null));

  (async () => {
    let rows;
    try { rows = await topScores(board.id, day, 50); } catch { list.replaceChildren(h('p.muted.center', 'Couldn’t reach the leaderboard. Check your connection.')); return; }
    if (!rows.length) {
      list.replaceChildren(h('div.lobby-empty', h('span.big', '🔭'), h('b', 'Nobody here yet'), h('small', board.id === 'daily' ? 'Play today’s sky and claim the top spot.' : 'Play to claim the top spot.')));
    } else {
      list.replaceChildren(...rows.map((r, i) => h('button.lb-row', {
        type: 'button', class: `${r.uid === account.user?.uid ? 'me' : ''} ${i < 3 ? `top top${i + 1}` : ''}`, onclick: () => showPlayer(r.uid),
      },
        h('span.lb-rank', ['🥇', '🥈', '🥉'][i] || i + 1),
        h('span.lb-av', r.a || '🧑‍🚀'),
        h('span.lb-name', r.u, board.id === 'xp' ? h('small', ` Lv ${r.lvl || 1}`) : null),
        board.id === 'daily' ? h('span.lb-grid', gridDots(r.g)) : h('span'),
        h('span.lb-score', (r[board.field] || 0).toLocaleString(), h('small', ` ${board.unit}`)))));
    }
    if (account.username && !rows.some((r) => r.uid === account.user.uid)) {
      const score = board.id === 'daily' ? store.daily[day]?.done ? store.daily[day].score : null : board.id === 'xp' ? store.profile.xp || 0 : store.blitzBest || 0;
      if (score == null) { mine.replaceChildren(h('div.lb-you', 'You haven’t played today’s sky yet. ', h('button.link-btn', { onclick: () => app.go('daily') }, 'Play now →'))); return; }
      try {
        const { rank, total } = await myRank(board.id, day, score);
        mine.replaceChildren(h('div.lb-row.me', h('span.lb-rank', rank), h('span.lb-av', myAvatar()), h('span.lb-name', account.username, h('small', ` of ${total}`)), h('span'), h('span.lb-score', score.toLocaleString(), h('small', ` ${board.unit}`))));
      } catch { /* ignore */ }
    }
  })();
}

async function showPlayer(uid) {
  sfx.click();
  const p = await publicProfile(uid).catch(() => null);
  if (!p) { toast('Couldn’t load that player'); return; }
  modal('', h('div.player-card',
    h('span.profile-avatar', p.a || '🧑‍🚀'),
    h('h2', p.u),
    h('div.muted', `Level ${p.lvl || 1} · ${titleFor(p.lvl || 1)}`),
    h('div.blitz-stats',
      h('div', h('b', (p.xp || 0).toLocaleString()), h('small', 'XP')),
      h('div', h('b', p.blitz || 0), h('small', 'Blitz best')),
      h('div', h('b', p.wins || 0), h('small', 'Party wins'))),
    h('div.muted', `🏅 ${p.ach || 0} achievements`),
    h('button.btn.block', { style: { marginTop: '14px' }, onclick: closeModal }, 'Close')));
}
