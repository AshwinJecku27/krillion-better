// Progression: XP, levels, unlockable avatars and achievements.
import { h, toast, modal, closeModal } from './ui.js';
import { store, save } from './store.js';
import { sfx } from './audio.js';
import { confetti } from './fx.js';

// ------------------------------------------------------------- levels ----
/** Total XP needed to reach `level` (level 1 = 0 XP). Gentle quadratic curve. */
export const xpForLevel = (level) => 60 * (level - 1) * level;
export function levelInfo(xp = store.profile.xp || 0) {
  let level = 1;
  while (xp >= xpForLevel(level + 1)) level++;
  const base = xpForLevel(level), next = xpForLevel(level + 1);
  return { level, xp, into: xp - base, need: next - base, pct: (xp - base) / (next - base), title: titleFor(level) };
}
const TITLES = [[1, 'Stargazer'], [3, 'Skywatcher'], [5, 'Navigator'], [8, 'Astronomer'], [12, 'Pathfinder'], [16, 'Comet Rider'], [20, 'Nova Hunter'], [25, 'Supernova'], [32, 'Galaxy Brain'], [40, 'Cosmic Legend']];
export const titleFor = (level) => TITLES.filter(([l]) => level >= l).pop()[1];

// ------------------------------------------------------------ avatars ----
export const AVATARS = [
  ['🧑‍🚀', 1], ['👽', 1], ['🤖', 1], ['🐙', 1], ['🦊', 2], ['🐱', 3], ['🐸', 4], ['🌙', 5], ['🐼', 6], ['☄️', 7],
  ['🦉', 8], ['🛸', 9], ['🐲', 10], ['🦄', 12], ['🪐', 14], ['🐳', 16], ['🔮', 18], ['👑', 20], ['🌌', 25], ['💎', 30],
];
export const ACH_AVATARS = { supernova_25: '🌟', party_win_5: '🏆', streak_30: '🔥', blitz_2000: '⚡', collector_250: '📚' };
export function unlockedAvatars() {
  const { level } = levelInfo();
  const out = AVATARS.filter(([, l]) => level >= l).map(([a]) => a);
  for (const [id, a] of Object.entries(ACH_AVATARS)) if (store.ach?.[id]) out.push(a);
  return out;
}
export const myAvatar = () => store.profile.avatar || '🧑‍🚀';

// ------------------------------------------------------- achievements ----
export const ACHIEVEMENTS = [
  { id: 'liftoff', icon: '🚀', name: 'Liftoff', desc: 'Score your first answer', xp: 25 },
  { id: 'first_supernova', icon: '🌟', name: 'Supernova!', desc: 'Find a one-in-a-million answer', xp: 75 },
  { id: 'supernova_5', icon: '✨', name: 'Star Collector', desc: 'Find 5 Supernova answers', xp: 150 },
  { id: 'supernova_25', icon: '💫', name: 'Constellation Maker', desc: 'Find 25 Supernova answers (unlocks 🌟)', xp: 400 },
  { id: 'daily_first', icon: '🌍', name: 'Sky Watcher', desc: 'Finish your first Daily Sky', xp: 50 },
  { id: 'daily_400', icon: '🎯', name: 'Sharpshooter', desc: 'Score 400+ on a Daily Sky', xp: 150 },
  { id: 'daily_550', icon: '🔭', name: 'Deep Space', desc: 'Score 550+ on a Daily Sky', xp: 300 },
  { id: 'all_rare', icon: '🌈', name: 'Off the Charts', desc: 'Every Daily Sky answer Flare or rarer', xp: 400 },
  { id: 'streak_3', icon: '🔥', name: 'Warming Up', desc: 'Play 3 Daily Skies in a row', xp: 75 },
  { id: 'streak_7', icon: '☀️', name: 'Week of Stars', desc: 'Play 7 Daily Skies in a row', xp: 200 },
  { id: 'streak_30', icon: '🌞', name: 'Eternal Flame', desc: '30-day streak (unlocks 🔥)', xp: 800 },
  { id: 'party_first', icon: '🎉', name: 'Party Animal', desc: 'Finish a Star Party', xp: 50 },
  { id: 'party_win', icon: '🥇', name: 'Brightest Star', desc: 'Win a Star Party', xp: 120 },
  { id: 'party_win_5', icon: '🏆', name: 'Champion', desc: 'Win 5 Star Parties (unlocks 🏆)', xp: 400 },
  { id: 'mind_meld', icon: '🤝', name: 'Mind Meld', desc: 'Give the same answer as someone else', xp: 30 },
  { id: 'power_play', icon: '⚡', name: 'Power Play', desc: 'Win a round with a Boost active', xp: 60 },
  { id: 'blitz_first', icon: '⏱️', name: 'Blitzed', desc: 'Finish a Blitz run', xp: 40 },
  { id: 'blitz_10', icon: '💨', name: 'Rapid Fire', desc: 'Get 10 answers in one Blitz', xp: 120 },
  { id: 'blitz_2000', icon: '🌪️', name: 'Hyperdrive', desc: 'Score 2,000+ in Blitz (unlocks ⚡)', xp: 350 },
  { id: 'combo_5', icon: '🔗', name: 'Chain Reaction', desc: 'Reach a ×5 combo in Blitz', xp: 150 },
  { id: 'collector_100', icon: '📖', name: 'Bookworm', desc: 'Find 100 different answers', xp: 150 },
  { id: 'collector_250', icon: '📚', name: 'Encyclopedia', desc: 'Find 250 different answers (unlocks 📚)', xp: 400 },
  { id: 'night_owl', icon: '🦉', name: 'Night Owl', desc: 'Play between midnight and 4am', xp: 40 },
  { id: 'typo_tamer', icon: '✎', name: 'Typo Tamer', desc: 'Accept 10 autocorrect suggestions', xp: 50 },
];
const byId = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));

function counters() { return (store.counters ||= { answers: 0, supernovas: 0, partiesWon: 0, parties: 0, blitz: 0, corrections: 0, found: [] }); }

/** Unlock an achievement once; returns true if it was new. */
export function unlock(id) {
  const a = byId.get(id);
  if (!a || store.ach?.[id]) return false;
  store.ach = { ...(store.ach || {}), [id]: Date.now() };
  save();
  queue.push(() => {
    sfx.achievement();
    toast(h('span.ach-toast', h('span.ach-ico', a.icon), h('span', h('small', 'Achievement unlocked'), h('b', a.name))), 3800);
  });
  flush();
  addXP(a.xp, true);
  return true;
}

/** Award XP; shows a level-up celebration when you cross a level. */
export function addXP(amount, quiet = false) {
  amount = Math.round(amount);
  if (!amount) return;
  const before = levelInfo().level;
  store.profile = { ...store.profile, xp: (store.profile.xp || 0) + amount };
  save();
  const after = levelInfo().level;
  if (!quiet) queue.push(() => toast(`✦ +${amount} XP`, 1600));
  if (after > before) {
    const unlocks = AVATARS.filter(([, l]) => l > before && l <= after).map(([a]) => a);
    queue.push(() => levelUp(after, unlocks));
  }
  flush();
}

// Celebrations are queued so they don't trample each other or the reveal.
const queue = [];
let flushing = false;
function flush() {
  if (flushing) return;
  flushing = true;
  const step = () => {
    const fn = queue.shift();
    if (!fn) { flushing = false; return; }
    fn();
    setTimeout(step, 1100);
  };
  setTimeout(step, 900);
}

function levelUp(level, unlocks) {
  sfx.levelup();
  confetti(160);
  const el = h('div.levelup', { role: 'status' },
    h('div.levelup-ring', h('span', level)),
    h('div.levelup-text', h('small', 'LEVEL UP'), h('b', titleFor(level)),
      unlocks.length ? h('div.levelup-unlock', 'New avatar: ', unlocks.join(' ')) : null));
  document.body.append(el);
  setTimeout(() => el.classList.add('out'), 3200);
  setTimeout(() => el.remove(), 3700);
}

/** Feed game events in; this handles counters, XP and achievements. */
export function track(event, data = {}) {
  const c = counters();
  const hour = new Date().getHours();
  if (hour < 4) unlock('night_owl');
  switch (event) {
    case 'answer': {
      c.answers++;
      unlock('liftoff');
      if (data.tier === 5) { c.supernovas++; unlock('first_supernova'); if (c.supernovas >= 5) unlock('supernova_5'); if (c.supernovas >= 25) unlock('supernova_25'); }
      if (data.corrected) { c.corrections++; if (c.corrections >= 10) unlock('typo_tamer'); }
      if (data.key) {
        const set = new Set(c.found);
        if (!set.has(data.key) && c.found.length < 5000) c.found.push(data.key);
        if (c.found.length >= 100) unlock('collector_100');
        if (c.found.length >= 250) unlock('collector_250');
      }
      break;
    }
    case 'daily': {
      unlock('daily_first');
      if (data.score >= 400) unlock('daily_400');
      if (data.score >= 550) unlock('daily_550');
      if (data.results?.length && data.results.every((r) => r.tier >= 3)) unlock('all_rare');
      if (data.streak >= 3) unlock('streak_3');
      if (data.streak >= 7) unlock('streak_7');
      if (data.streak >= 30) unlock('streak_30');
      addXP(data.score + 50);
      break;
    }
    case 'practice': addXP(Math.round(data.score / 2)); break;
    case 'party': {
      c.parties++;
      unlock('party_first');
      if (data.won) { c.partiesWon++; unlock('party_win'); if (c.partiesWon >= 5) unlock('party_win_5'); }
      addXP(Math.round(data.score / 2) + (data.won ? 150 : 50));
      break;
    }
    case 'collision': unlock('mind_meld'); break;
    case 'boostwin': unlock('power_play'); break;
    case 'blitz': {
      c.blitz++;
      unlock('blitz_first');
      if (data.count >= 10) unlock('blitz_10');
      if (data.score >= 2000) unlock('blitz_2000');
      if (data.maxCombo >= 5) unlock('combo_5');
      addXP(Math.round(data.score / 4) + 20);
      break;
    }
    default:
  }
  save();
}

// ------------------------------------------------------------ profile ----
export function profileBadge(onClick) {
  const li = levelInfo();
  return h('button.profile-badge', { onclick: onClick, 'aria-label': `Level ${li.level} ${li.title}. Open profile` },
    h('span.pb-avatar', myAvatar()),
    h('span.pb-text',
      h('b', store.profile.name || 'Space Cadet'),
      h('small', `Lv ${li.level} · ${li.title}`),
      h('span.xpbar', h('i', { style: { width: `${Math.round(li.pct * 100)}%` } }))),
    h('span.pb-lvl', li.level));
}

export function openProfile(onChange) {
  const li = levelInfo();
  const unlocked = new Set(unlockedAvatars());
  const all = [...AVATARS, ...Object.entries(ACH_AVATARS).map(([id, a]) => [a, id])];
  const name = h('input.field', { value: store.profile.name || '', maxlength: 16, placeholder: 'Your name', 'aria-label': 'Your name' });
  name.addEventListener('change', () => { store.profile = { ...store.profile, name: name.value.trim().slice(0, 16) }; save(); onChange?.(); });
  const got = ACHIEVEMENTS.filter((a) => store.ach?.[a.id]).length;
  modal('Your profile', h('div.profile',
    h('div.profile-head',
      h('span.profile-avatar', myAvatar()),
      h('div', { style: { flex: 1 } },
        h('div.eyebrow', `Level ${li.level}`),
        h('div.profile-title', li.title),
        h('div.xpbar.big', h('i', { style: { width: `${Math.round(li.pct * 100)}%` } })),
        h('small.muted', `${li.into.toLocaleString()} / ${li.need.toLocaleString()} XP to level ${li.level + 1}`))),
    h('label.lbl', { style: { marginTop: '16px' } }, 'Name'), name,
    h('label.lbl', { style: { marginTop: '16px' } }, 'Avatar'),
    h('div.avatar-grid', all.map(([a, req]) => {
      const ok = unlocked.has(a);
      return h('button.avatar-pick', {
        class: `${ok ? '' : 'locked'} ${myAvatar() === a ? 'on' : ''}`,
        title: ok ? 'Use this avatar' : typeof req === 'number' ? `Unlocks at level ${req}` : `Unlock: ${byId.get(req)?.name}`,
        onclick: (e) => {
          if (!ok) { sfx.error(); return; }
          store.profile = { ...store.profile, avatar: a }; save();
          e.currentTarget.parentElement.querySelectorAll('.on').forEach((x) => x.classList.remove('on'));
          e.currentTarget.classList.add('on');
          document.querySelector('.profile-avatar').textContent = a;
          sfx.pop(); onChange?.();
        },
      }, ok ? a : h('span', h('i', a), h('small', typeof req === 'number' ? `Lv${req}` : '🏅')));
    })),
    h('div.row', { style: { justifyContent: 'space-between', margin: '18px 0 8px' } }, h('h3', 'Achievements'), h('span.chip', `${got} / ${ACHIEVEMENTS.length}`)),
    h('div.ach-grid', ACHIEVEMENTS.map((a) => h('div.ach', { class: store.ach?.[a.id] ? 'got' : '' },
      h('span.ach-ico', a.icon), h('div', h('b', a.name), h('small', a.desc)), h('span.ach-xp', `+${a.xp}`)))),
    h('button.btn.block', { style: { marginTop: '16px' }, onclick: closeModal }, 'Done')));
}
