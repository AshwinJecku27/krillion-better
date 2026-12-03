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
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { /* private mode / quota */ }
}
export const store = new Proxy({}, { get: (_, k) => data[k], set: (_, k, v) => { data[k] = v; save(); return true; } });
export function resetAll() { data = blank(); save(); }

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
