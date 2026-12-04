// Longshot — app shell, routing and the non-game screens.
import { h, mount, modal, closeModal, toast, fmtClock, fmtDate, GROUP_ICONS, GROUP_NAMES } from './ui.js';
import { Bank, TIERS, shuffle } from './engine.js';
import { dailyPrompts, todayKey, puzzleNumber, msUntilNext, addDays, firstKey, PROMPTS_PER_DAY } from './daily.js';
import { store, save, resetAll, computeStats } from './store.js';
import { playRun, DAILY_SECONDS } from './play.js';
import { partyHome, leaveParty } from './party.js';
import { playBlitz } from './blitz.js';
import { transportKind } from './net.js';
import { profileBadge, openProfile, missionsCard } from './progress.js';
import { cloudEnabled, initCloud, account } from './cloud.js';
import { initAccountUI, openAuth, leaderboardScreen } from './account.js';
import { startSky, setReducedMotion, warp } from './fx.js';
import { sfx, setSound, soundOn, setMusic, music } from './audio.js';

const app = {
  bank: null,
  dictPromise: null,
  ensureDict() {
    if (this.bank.hasDictionary) return Promise.resolve();
    this.dictPromise ||= fetch('data/words.json').then((r) => {
      if (!r.ok) throw new Error('Could not load the dictionary');
      return r.json();
    }).then((j) => this.bank.setDictionary(j)).catch((e) => { this.dictPromise = null; throw e; });
    return this.dictPromise;
  },
  go(route) {
    const target = `#/${route === 'home' ? '' : route}`;
    if (location.hash === target) route_();
    else location.hash = target;
  },
  openStats: () => openStats(),
  openAuth: (m) => openAuth(m),
  refresh: () => route_(),
};

// ------------------------------------------------------------- routing ---
let lastRoute = null;
async function route_() {
  closeModal();
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const [name, arg] = parts;
  if (name !== 'party') leaveParty();
  document.body.classList.remove('home-wide');
  // Hyperspace between sections; the game screens pick their own music.
  if (lastRoute !== null && lastRoute !== name) { warp(); sfx.warp(); }
  lastRoute = name;
  if (!['daily', 'party', 'blitz'].includes(name) && !(name === 'archive' && arg) && !(name === 'practice' && arg)) music.play('menu');
  try {
    switch (name) {
      case 'daily': return await startDaily(todayKey());
      case 'archive': return arg ? await startDaily(arg, true) : archiveScreen();
      case 'practice': return arg ? await startPractice(arg.split(',')) : practiceScreen();
      case 'library': return libraryScreen();
      case 'leaderboard': return cloudEnabled ? leaderboardScreen(arg) : homeScreen();
      case 'blitz': loading('Fueling the thrusters…'); return await playBlitz(app);
      case 'party': return partyHome(app, arg || '');
      default: return homeScreen();
    }
  } catch (e) {
    console.error(e);
    mount(h('div.screen', h('section.card.center',
      h('h2', 'Lost in space 🛰️'), h('p.muted', e.message || 'Something went wrong.'),
      h('button.btn.primary', { onclick: () => app.go('home') }, 'Home'))));
  }
}

function loading(msg = 'Charting the stars…') {
  mount(h('div.loader', h('div.spin'), h('div', msg)));
}

// ----------------------------------------------------------------- home ---
function homeScreen() {
  const key = todayKey();
  const num = puzzleNumber(key);
  const rec = store.daily[key];
  const status = !rec ? 'new' : rec.done ? 'done' : 'progress';
  const countdown = h('span.countdown', fmtClock(msUntilNext()));
  const t = setInterval(() => {
    if (!document.body.contains(countdown)) return clearInterval(t);
    countdown.textContent = fmtClock(msUntilNext());
    if (msUntilNext() < 1000) setTimeout(homeScreen, 1500);
  }, 1000);
  const stats = computeStats(key, addDays);
  const dots = Array.from({ length: PROMPTS_PER_DAY }, (_, i) => {
    const r = rec?.results?.[i];
    const tier = r ? TIERS[r.tier - 1] : null;
    return h('span', { style: tier ? { background: tier.color, boxShadow: `0 0 10px ${tier.color}` } : r ? { background: '#2a2f4a' } : null });
  });
  const bs = app.bank.raw.stats;

  const partyCode = h('input.field.code-input', {
    placeholder: 'CODE', maxlength: 4, autocapitalize: 'characters', spellcheck: false, 'aria-label': 'Party code',
    oninput: (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); },
    onkeydown: (e) => { if (e.key === 'Enter') joinCode(); },
  });
  const joinCode = () => {
    const c = partyCode.value;
    if (c.length !== 4) { partyCode.focus(); partyCode.classList.remove('shake'); void partyCode.offsetWidth; partyCode.classList.add('shake'); sfx.error(); return; }
    app.go(`party/${c}`);
  };
  const tile = (icon, title, sub, onclick, cls = '') => h('button.tile', { class: cls, onclick },
    h('span.tile-ico', icon), h('span.tile-text', h('b', title), h('small', sub)));

  document.body.classList.add('home-wide');
  mount(h('div.screen.home',
    h('div.home-top',
      h('div.home-brand', h('h1', h('span.grad-text', 'LONGSHOT')), h('p', 'The rarer your answer, the brighter you shine.')),
      profileBadge(() => openProfile(homeScreen))),
    h('div.feature-grid',
      // ---- Daily Sky -------------------------------------------------
      h('section.card.feature.daily-card',
        h('div.feature-art', { 'aria-hidden': 'true' }, h('img.hero-logo', { src: 'assets/logo.svg', alt: '' }), h('span.orbiter'), h('span.orbiter.b')),
        h('div.kicker-row', h('div.feature-kicker', h('span.live-dot'), 'Today’s puzzle'),
          stats.streak ? h('span.chip.streak-chip', { title: 'Current streak' }, `🔥 ${stats.streak} day streak`) : null),
        h('div.daily-top',
          h('div', h('h2.feature-title', 'Daily Sky ', h('span.grad-text', `#${num}`)), h('div.eyebrow', fmtDate(key, { weekday: 'long', month: 'long', day: 'numeric' })))),
        h('p.feature-sub', 'Seven prompts. One answer each. Everyone on Earth gets the same sky — can you find what nobody else will?'),
        h('div.daily-meta',
          h('span.chip', `✦ ${PROMPTS_PER_DAY} prompts`), h('span.chip', `⏱ ${DAILY_SECONDS}s each`), h('span.chip', '🌍 Same for everyone')),
        h('div.sky-preview',
          h('div.daily-dots', dots),
          h('small.faint', status === 'new' ? 'Seven stars waiting to light up' : status === 'progress' ? `${rec.results.length} of ${PROMPTS_PER_DAY} lit — keep going` : 'Tonight’s constellation')),
        h('div.feature-foot',
          status === 'done'
            ? h('div', h('div.row.done-row',
                h('div', h('small.muted', 'You scored'), h('div.done-score', rec.score, h('span.muted', ` / ${PROMPTS_PER_DAY * 100}`))),
                h('div', { style: { textAlign: 'right' } }, h('small.muted', 'Next sky in'), h('div.done-next', countdown))),
              h('button.btn.primary.block.big-cta', { onclick: () => app.go('daily') }, 'See my constellation ✦'))
            : h('button.btn.primary.block.big-cta', { onclick: () => app.go('daily') }, status === 'progress' ? 'Continue today’s sky ✦' : 'Play today’s sky ✦'))),
      // ---- Star Party ------------------------------------------------
      h('section.card.feature.party-feature',
        h('div.party-art', { 'aria-hidden': 'true' }, h('span', '🚀'), h('span', '🪐'), h('span', '✨'), h('span', '🎉')),
        h('div.feature-kicker.party', h('span.live-dot'), 'Live multiplayer'),
        h('h2.feature-title', 'Star ', h('span.grad-text', 'Party')),
        h('p.feature-sub', 'Race up to 12 friends in real time. Rare answers score big, matching someone splits the points, and power-ups can flip the whole race.'),
        h('div.daily-meta',
          h('span.chip', '👥 Up to 12'), h('span.chip', '🚀 Power-ups'), h('span.chip', '🌍 Public lobbies')),
        h('ol.party-steps',
          h('li', h('b', '1'), h('span', 'Host a party or jump into an open one')),
          h('li', h('b', '2'), h('span', 'Everyone answers the same prompt at once')),
          h('li', h('b', '3'), h('span', 'Rarest answers race your rocket ahead'))),
        h('div.feature-foot',
          h('button.btn.primary.block.big-cta.party-cta', { onclick: () => app.go('party') }, '🎉 Host or browse parties'),
          h('div.code-join', partyCode, h('button.btn', { onclick: joinCode }, 'Join'))))),
    cloudEnabled && !account.username ? h('button.guest-banner', { onclick: () => openAuth('signup') },
      h('span.gb-ico', '☁️'),
      h('span', h('b', 'Save your progress everywhere'), h('small', 'Create an account to keep your streaks, levels and unlocks on every device — and join the global leaderboards.')),
      h('span.gb-go', 'Sign up →')) : null,
    h('div.home-lower',
      missionsCard(msUntilNext, fmtClock),
      h('section.more',
        h('h3.more-title', 'More ways to play'),
        h('div.tile-grid',
          tile('⚡', 'Blitz', store.blitzBest ? `Best ${store.blitzBest}` : '60-second combo rush', () => app.go('blitz'), 'blitz'),
          cloudEnabled ? tile('🏆', 'Leaderboards', 'Top players worldwide', () => app.go('leaderboard'), 'gold') : null,
          tile('🎯', 'Practice', 'Endless prompts', () => app.go('practice')),
          tile('📅', 'Archive', 'Replay past skies', () => app.go('archive')),
          tile('📚', 'Library', `${bs.categories + bs.wordPrompts} prompts`, () => app.go('library')),
          tile('📊', 'Stats', stats.played ? `${stats.played} played · best ${stats.best}` : 'Streaks & rare finds', () => openStats())))),
    h('div.bank-stats',
      h('span', h('b', bs.answers.toLocaleString()), ' curated answers'),
      h('span', h('b', bs.words.toLocaleString()), ' dictionary words'),
      h('span', h('b', (bs.categories + bs.wordPrompts).toLocaleString()), ' prompts')),
    footer()));
}

const footer = () => h('footer.site',
  `© ${new Date().getUTCFullYear()} Longshot · A new Daily Sky every day at midnight UTC.`);

// ----------------------------------------------------------- daily/archive -
async function startDaily(key, isArchive = false) {
  const today = todayKey();
  if (key > today || key < firstKey()) throw new Error('That sky has not formed yet.');
  if (isArchive && key === today) return app.go('daily');
  if (!app.bank.hasDictionary) { loading('Loading the dictionary…'); await app.ensureDict(); }
  if (!isArchive && !store.seenHelp) {
    store.seenHelp = true;
    openHelp(() => startDaily(key, isArchive));
    return;
  }
  playRun(app, { mode: isArchive ? 'archive' : 'daily', key, prompts: dailyPrompts(app.bank, key), title: `#${puzzleNumber(key)}` });
}

function archiveScreen() {
  const today = todayKey();
  const items = [];
  for (let k = addDays(today, -1); k >= firstKey(); k = addDays(k, -1)) items.push(k);
  let shown = 30;
  const list = h('div.list');
  const more = h('button.btn.block', { onclick: () => { shown += 30; draw(); } }, 'Show older skies');
  const draw = () => {
    list.replaceChildren(...items.slice(0, shown).map((k) => {
      const d = store.daily[k]?.done ? store.daily[k] : store.archive[k];
      const done = d?.done;
      return h('button.list-item', { onclick: () => app.go(`archive/${k}`) },
        h('span', { style: { fontSize: '1.4rem' } }, done ? '🌟' : d ? '🌗' : '🌑'),
        h('div.grow', h('div.title', `Daily Sky #${puzzleNumber(k)}`), h('div.sub', fmtDate(k, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))),
        done ? h('span.chip', `${d.score} pts`) : d ? h('span.chip', 'in progress') : h('span.faint', 'Play →'));
    }));
    more.style.display = shown >= items.length ? 'none' : '';
  };
  draw();
  mount(h('div.screen',
    h('button.btn.ghost.small.back', { onclick: () => app.go('home') }, '← Home'),
    h('div.section-title', h('h2', '📅 Archive'), h('span.faint', `${items.length} past skies`)),
    h('p.muted', { style: { margin: '0 4px 16px' } }, 'Replay any previous Daily Sky. Archive runs don’t affect your streak.'),
    items.length ? list : h('div.card.center.muted', 'No past skies yet — come back tomorrow!'),
    h('div.spacer'), more));
}

// ------------------------------------------------------------- practice ---
async function startPractice(ids) {
  const valid = ids.filter((id) => app.bank.prompt(id));
  if (!valid.length) throw new Error('Unknown prompt.');
  if (valid.some((id) => app.bank.prompt(id).type === 'word') && !app.bank.hasDictionary) { loading('Loading the dictionary…'); await app.ensureDict(); }
  playRun(app, { mode: 'practice', prompts: valid, title: 'Practice' });
}

function randomSet(n = PROMPTS_PER_DAY, mix = 'mixed') {
  const cats = shuffle(app.bank.categoryIds);
  const words = shuffle(app.bank.wordPromptIds);
  if (mix === 'categories') return cats.slice(0, n);
  if (mix === 'words') return words.slice(0, n);
  const out = cats.slice(0, n - 1);
  out.splice(Math.floor(Math.random() * n), 0, words[0]);
  return out;
}

function practiceScreen() {
  const go = (ids) => { location.hash = `#/practice/${ids.join(',')}`; };
  const groups = [...new Set(app.bank.categories.map((c) => c.group))];
  mount(h('div.screen',
    h('button.btn.ghost.small.back', { onclick: () => app.go('home') }, '← Home'),
    h('div.section-title', h('h2', '🎯 Practice')),
    h('section.card',
      h('p.muted', { style: { marginTop: 0 } }, 'Warm up with no pressure on your streak. Turn on the relaxed timer in settings for 45 seconds per prompt.'),
      h('div', { style: { display: 'grid', gap: '10px' } },
        h('button.btn.primary.block', { onclick: () => go(randomSet()) }, '✦ Random sky (7 prompts)'),
        h('div.row',
          h('button.btn', { onclick: () => go(randomSet(5, 'categories')) }, '🧠 Trivia ×5'),
          h('button.btn', { onclick: () => go(randomSet(5, 'words')) }, '🔤 Wordplay ×5')))),
    h('div.section-title', h('h3', 'Drill a topic')),
    h('div.list', groups.map((g) => {
      const ids = app.bank.categories.filter((c) => c.group === g).map((c) => c.id);
      return h('button.list-item', { onclick: () => go(shuffle(ids).slice(0, 5)) },
        h('span', { style: { fontSize: '1.5rem' } }, GROUP_ICONS[g]),
        h('div.grow', h('div.title', GROUP_NAMES[g]), h('div.sub', `${ids.length} categories · 5 random prompts`)),
        h('span.faint', '→'));
    }),
    h('button.list-item', { onclick: () => go(shuffle(app.bank.wordPromptIds).slice(0, 5)) },
      h('span', { style: { fontSize: '1.5rem' } }, GROUP_ICONS.words),
      h('div.grow', h('div.title', GROUP_NAMES.words), h('div.sub', `${app.bank.wordPromptIds.length} word puzzles · 5 random prompts`)),
      h('span.faint', '→'))),
    h('p.center.faint', { style: { marginTop: '18px' } }, 'Want one specific prompt? Find it in the ', h('a', { href: '#/library' }, 'Library'), '.')));
}

// -------------------------------------------------------------- library ---
function libraryScreen() {
  const items = [
    ...app.bank.categories.map((c) => ({ id: c.id, prompt: c.prompt, group: c.group, counts: c.tiers.map((t) => t.length) })),
    ...app.bank.wordPrompts.map((w) => ({ id: w.id, prompt: w.prompt, group: 'words', counts: null, total: w.count })),
  ];
  let filter = 'all';
  const search = h('input.field', { placeholder: 'Search prompts…', 'aria-label': 'Search prompts', oninput: () => draw() });
  const list = h('div.list');
  const tabs = h('div.tabs', ['all', 'food', 'animals', 'geo', 'science', 'culture', 'everyday', 'words'].map((g) =>
    h('button.tab', { class: g === filter ? 'on' : '', onclick: (e) => { filter = g; tabs.querySelectorAll('.tab').forEach((t) => t.classList.remove('on')); e.currentTarget.classList.add('on'); draw(); } },
      g === 'all' ? 'All' : `${GROUP_ICONS[g]} ${GROUP_NAMES[g].split(' ')[0]}`)));
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const shown = items.filter((it) => (filter === 'all' || it.group === filter) && (!q || it.prompt.toLowerCase().includes(q)));
    list.replaceChildren(...shown.slice(0, 250).map((it) => {
      const total = it.counts ? it.counts.reduce((a, b) => a + b, 0) : it.total;
      return h('button.list-item', { onclick: () => { location.hash = `#/practice/${it.id}`; } },
        h('span', { style: { fontSize: '1.3rem' } }, GROUP_ICONS[it.group]),
        h('div.grow',
          h('div.title', it.prompt),
          h('div.sub', `${total.toLocaleString()} accepted answers`),
          it.counts ? h('div.tierbar', it.counts.map((n) => h('span', { style: { width: `${(n / total) * 100}%` } }))) : null),
        h('span.faint', 'Play →'));
    }), shown.length > 250 ? h('div.center.faint', `…and ${shown.length - 250} more — try searching`) : '');
    if (!shown.length) list.replaceChildren(h('div.card.center.muted', 'No prompts match.'));
  };
  draw();
  mount(h('div.screen',
    h('button.btn.ghost.small.back', { onclick: () => app.go('home') }, '← Home'),
    h('div.section-title', h('h2', '📚 Library'), h('span.faint', `${items.length} prompts`)),
    search, h('div.spacer'), tabs, list));
}

// --------------------------------------------------------------- modals ---
function openHelp(after) {
  modal('How to play', h('div',
    h('p', 'Each Daily Sky has ', h('b', '7 prompts'), ' like “Name a fruit” or “A word that starts with QU”. You get ', h('b', `${DAILY_SECONDS} seconds`), ' and one accepted answer per prompt.'),
    h('p', 'Every answer has a rarity. ', h('b', 'The less obvious your answer, the more points it’s worth'), ' — banana is fine, but durian is better.'),
    h('div.tier-table', TIERS.map((t) => h('div.tier-row',
      h('span.dot', { style: { background: t.color, boxShadow: `0 0 10px ${t.color}` } }),
      h('div', h('b', t.name), h('div.muted', { style: { fontSize: '.85rem' } }, t.blurb)),
      h('b', { style: { color: t.color } }, `+${t.points}`)))),
    h('p', '✎ Made a typo? We’ll ask “Did you mean…?” — press Enter to accept or keep typing. Not on our list? Keep trying until the timer runs out.'),
    h('p', '🌍 Everyone gets the same sky each day (resets at midnight UTC). Share your constellation, keep your streak, and throw a ', h('b', 'Star Party'), ' to play live with friends.'),
    h('button.btn.primary.block', { onclick: () => closeModal() }, after ? 'Let’s go ✦' : 'Got it')),
  { onClose: after });
}

function openStats() {
  const s = computeStats(todayKey(), addDays);
  const maxT = Math.max(1, ...s.tiers.slice(1), s.tiers[0]);
  modal('Your stats', h('div',
    h('div.stat-grid',
      h('div', h('b', s.played), h('span', 'Played')),
      h('div', h('b', s.streak), h('span', 'Streak')),
      h('div', h('b', s.maxStreak), h('span', 'Best streak')),
      h('div', h('b', s.best), h('span', 'Best score'))),
    h('div.spacer'),
    h('h3', { style: { fontSize: '1rem' } }, `Answer rarity · avg score ${s.avg}`),
    h('div.dist', [...TIERS].reverse().map((t) => h('div.dist-row',
      h('span', { style: { color: t.color, fontWeight: 650 } }, t.name),
      h('div', h('div.dist-bar', { style: { width: `${(s.tiers[t.id] / maxT) * 100}%`, background: t.color } })),
      h('span.muted', s.tiers[t.id]))),
    h('div.dist-row', h('span.faint', 'Missed'), h('div', h('div.dist-bar', { style: { width: `${(s.tiers[0] / maxT) * 100}%`, background: '#2a2f4a' } })), h('span.muted', s.tiers[0]))),
    h('div.spacer'),
    h('h3', { style: { fontSize: '1rem', marginBottom: '10px' } }, '💎 Rarest finds'),
    store.finds.length
      ? h('div.pills', store.finds.slice(0, 16).map((f) => h('span.pill', { class: `t${f.tier}`, title: f.prompt }, f.answer)))
      : h('p', { style: { margin: 0 } }, 'Score a Nova or Supernova in a Daily Sky to fill your trophy case.')));
}

function toggleRow(label, sub, value, onChange) {
  const btn = h('button.toggle', { role: 'switch', 'aria-checked': String(value), 'aria-label': label,
    onclick: () => { const v = btn.getAttribute('aria-checked') !== 'true'; btn.setAttribute('aria-checked', String(v)); onChange(v); sfx.click(); } });
  return h('div.setting', h('div', h('div', { style: { fontWeight: 600 } }, label), sub ? h('div.muted', { style: { fontSize: '.82rem' } }, sub) : null), btn);
}

function openSettings() {
  const st = store.settings;
  const set = (k, v) => { store.settings = { ...store.settings, [k]: v }; apply(); };
  modal('Settings', h('div',
    toggleRow('Music', 'A generative space soundtrack that follows the game', st.music !== false, (v) => set('music', v)),
    toggleRow('Sound effects', 'Chimes, ticks, whooshes and fanfares', st.sound, (v) => set('sound', v)),
    toggleRow('Reduce motion', 'Calmer animations, no particles', st.reduceMotion, (v) => set('reduceMotion', v)),
    toggleRow('Ask before autocorrecting', 'Show “Did you mean…?” instead of fixing typos automatically', st.confirmCorrect !== false, (v) => set('confirmCorrect', v)),
    toggleRow('Relaxed timer', '45 seconds per prompt in practice & archive', st.relaxed, (v) => set('relaxed', v)),
    h('div.spacer'),
    h('button.btn.danger.block', { onclick: () => {
      if (confirm(account.username ? 'Erase ALL progress on your account (every device)? This can’t be undone.' : 'Erase all stats, streaks and history on this device?')) { resetAll(); apply(); closeModal(); toast('All data erased'); app.go('home'); }
    } }, 'Reset all data')));
}

const SPEAKER_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>';
const SPEAKER_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="m22 9-6 6M16 9l6 6"/></svg>';
function apply() {
  const st = store.settings;
  setSound(st.sound);
  setMusic(st.music !== false);
  setReducedMotion(st.reduceMotion);
  document.getElementById('soundBtn').innerHTML = st.sound || st.music !== false ? SPEAKER_ON : SPEAKER_OFF;
}

// ----------------------------------------------------------------- boot ---
async function boot() {
  apply();
  startSky();
  document.getElementById('brand').addEventListener('click', () => app.go('home'));
  document.querySelector('.top-actions').addEventListener('click', (e) => {
    const a = e.target.closest('[data-action]')?.dataset.action;
    if (a === 'help') openHelp();
    if (a === 'stats') openStats();
    if (a === 'settings') openSettings();
    if (a === 'sound') {
      // One-tap mute for everything; settings has separate music/sfx toggles.
      const on = !(store.settings.sound || store.settings.music !== false);
      store.settings = { ...store.settings, sound: on, music: on };
      apply(); sfx.click(); toast(on ? '🔊 Music & sound on' : '🔇 Muted', 1200);
    }
  });
  // Browsers only allow audio after a user gesture: start the music then.
  const unlock = () => { music.unlock(); removeEventListener('pointerdown', unlock); removeEventListener('keydown', unlock); };
  addEventListener('pointerdown', unlock);
  addEventListener('keydown', unlock);
  // Cards glow where the pointer is.
  document.addEventListener('pointermove', (e) => {
    const c = e.target.closest?.('.card, .mode');
    if (!c) return;
    const r = c.getBoundingClientRect();
    c.style.setProperty('--mx', `${e.clientX - r.left}px`);
    c.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });
  // Tiny hover/click blips on buttons.
  let lastHover = null;
  document.addEventListener('pointerover', (e) => {
    const b = e.target.closest?.('.btn, .mode, .suggest-btn, .swatch, .seg button, .list-item, .icon-btn');
    if (b && b !== lastHover && e.pointerType === 'mouse') sfx.hover();
    lastHover = b;
  });
  document.addEventListener('click', (e) => { if (e.target.closest?.('.btn, .mode, .seg button, .icon-btn, .list-item')) sfx.click(); }, true);
  // Legacy invite links: #party=CODE
  const legacy = location.hash.match(/^#party=([A-Za-z]{4})/);
  if (legacy) history.replaceState(null, '', `#/party/${legacy[1].toUpperCase()}`);

  initAccountUI(app);
  const cloudReady = initCloud().catch((e) => console.warn('Accounts unavailable:', e));
  const res = await fetch('data/bank.json');
  if (!res.ok) throw new Error('Could not load the answer bank');
  app.bank = new Bank(await res.json());
  addEventListener('hashchange', route_);
  // Give a signed-in session a moment to load so the first screen shows account data.
  await Promise.race([cloudReady, new Promise((r) => setTimeout(r, 1500))]);
  await route_();
  // Warm the dictionary in the background so the daily starts instantly.
  setTimeout(() => app.ensureDict().catch(() => {}), 600);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot().catch((e) => {
  console.error(e);
  mount(h('div.screen', h('section.card.center', h('h2', 'Could not start Longshot'), h('p.muted', e.message),
    h('p.faint', 'If you opened index.html directly, run a local server instead (see README).'))));
});

// Handy for debugging from the console.
if (transportKind() === 'local') window.longshot = app; // test hook only
export default app;
