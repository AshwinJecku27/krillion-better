// Persistent player data in localStorage.
const KEY = 'longshot:v1';

const blank = () => ({
  settings: { sound: true, music: true, reduceMotion: false, relaxed: false, confirmCorrect: true },
  profile: { name: '', color: 0, avatar: '', xp: 0 },
  ach: {},       // achievement id -> unlocked timestamp
  counters: null, // lifetime tallies for achievements
  blitzBest: 0,
  daily: {},     // dateKey -> { results: [], score, done, startedAt }
  archive: {},   // dateKey -> { results, score, done }
  finds: [],     // brightest answers ever: { answer, prompt, tier, date }
  seenHelp: false,
  missions: null, // { date, done: { id: true }, progress: { id: n }, bonus }
});

let data = load();
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (!raw) return blank();
    const b = blank();
    return { ...b, ...raw, settings: { ...b.settings, ...raw.settings }, profile: { ...b.profile, ...raw.profile } };
  } catch {
    return blank();
  }
}
const saveListeners = new Set();
/** Called after every save (cloud sync hooks in here). */
export const onSave = (fn) => saveListeners.add(fn);
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* private mode / quota */ }
  for (const fn of saveListeners) fn();
}
export const exportData = () => JSON.parse(JSON.stringify(data));
/** Replace everything (used when loading an account). */
export function importData(obj, { silent = false } = {}) {
  const b = blank();
  data = obj ? { ...b, ...obj, settings: { ...b.settings, ...obj.settings }, profile: { ...b.profile, ...obj.profile } } : b;
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* ignore */ }
  if (!silent) for (const fn of saveListeners) fn();
}

/** Combine two saves without losing progress from either (device + account). */
export function mergeData(a, b) {
  if (!a) return b; if (!b) return a;
  const bl = blank();
  a = { ...bl, ...a }; b = { ...bl, ...b };
  const day = (x, y) => {
    if (!x) return y; if (!y) return x;
    if (x.done !== y.done) return x.done ? x : y;
    return (y.results?.length || 0) > (x.results?.length || 0) ? y : x;
  };
  const days = (x = {}, y = {}) => Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y)])].map((k) => [k, day(x[k], y[k])]));
  const ach = { ...a.ach };
  for (const [k, t] of Object.entries(b.ach || {})) ach[k] = ach[k] ? Math.min(ach[k], t) : t;
  let counters = a.counters || b.counters;
  if (a.counters && b.counters) {
    counters = { ...a.counters };
    for (const [k, v] of Object.entries(b.counters)) {
      if (Array.isArray(v)) counters[k] = [...new Set([...(a.counters[k] || []), ...v])].slice(0, 5000);
      else if (typeof v === 'number') counters[k] = Math.max(a.counters[k] || 0, v);
    }
  }
  const seen = new Set();
  const finds = [...(a.finds || []), ...(b.finds || [])].filter((f) => { const k = `${f.answer}|${f.date}|${f.prompt}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((x, y) => y.tier - x.tier || String(y.date).localeCompare(String(x.date))).slice(0, 30);
  const missions = !a.missions ? b.missions : !b.missions ? a.missions : a.missions.date !== b.missions.date ? (a.missions.date > b.missions.date ? a.missions : b.missions)
    : { ...a.missions, done: { ...a.missions.done, ...b.missions.done }, progress: Object.fromEntries(Object.keys({ ...a.missions.progress, ...b.missions.progress }).map((k) => [k, Math.max(a.missions.progress?.[k] || 0, b.missions.progress?.[k] || 0)])), bonus: a.missions.bonus || b.missions.bonus };
  return {
    ...a,
    settings: { ...a.settings, ...b.settings },
    profile: { ...a.profile, ...b.profile, name: b.profile.name || a.profile.name, avatar: b.profile.avatar || a.profile.avatar, xp: Math.max(a.profile.xp || 0, b.profile.xp || 0) },
    ach, counters, finds, missions,
    blitzBest: Math.max(a.blitzBest || 0, b.blitzBest || 0),
    daily: days(a.daily, b.daily),
    archive: days(a.archive, b.archive),
    seenHelp: a.seenHelp || b.seenHelp,
  };
}
export const store = new Proxy({}, { get: (_, k) => data[k], set: (_, k, v) => { data[k] = v; save(); return true; } });
export function resetAll() { data = blank(); save(); }
export const blankData = blank;

export function recordFind(answer, prompt, tier, date) {
  if (tier < 4) return;
  data.finds.unshift({ answer, prompt, tier, date });
  data.finds = data.finds.slice(0, 30);
  save();
}

/** Aggregate daily stats (archive plays don't count toward streaks). */
export function computeStats(todayKeyStr, addDays) {
  const days = Object.entries(data.daily).filter(([, d]) => d.done);
  const played = days.length;
  const scores = days.map(([, d]) => d.score);
  const best = scores.length ? Math.max(...scores) : 0;
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
  const tiers = [0, 0, 0, 0, 0, 0];
  for (const [, d] of days) for (const r of d.results) tiers[r.tier || 0]++;
  // Current streak: consecutive completed days ending today or yesterday.
  const doneSet = new Set(days.map(([k]) => k));
  let streak = 0;
  let cursor = doneSet.has(todayKeyStr) ? todayKeyStr : addDays(todayKeyStr, -1);
  while (doneSet.has(cursor)) { streak++; cursor = addDays(cursor, -1); }
  let maxStreak = 0, run = 0, prev = null;
  for (const k of [...doneSet].sort()) {
    run = prev && addDays(prev, 1) === k ? run + 1 : 1;
    maxStreak = Math.max(maxStreak, run);
    prev = k;
  }
  return { played, best, avg, streak, maxStreak, tiers };
}
