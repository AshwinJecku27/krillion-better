// Daily puzzle scheduling. Every player on Earth gets the same seven prompts
// for a given UTC date, with no server: the schedule is a pure function of
// the date string and the answer bank.
import { hash32 } from './engine.js';

export const PROMPTS_PER_DAY = 7;
export const EPOCH = Date.UTC(2026, 0, 1); // puzzle #1
const DAY = 86400000;

export const todayKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
export const keyToTime = (key) => Date.parse(`${key}T00:00:00Z`);
export const addDays = (key, n) => todayKey(keyToTime(key) + n * DAY);
export const puzzleNumber = (key) => Math.floor((keyToTime(key) - EPOCH) / DAY) + 1;
export const firstKey = () => todayKey(EPOCH);
export const msUntilNext = (now = Date.now()) => DAY - (now % DAY);

/** Prompt picks for a day, ignoring the "no recent repeats" rule. */
function rawPicks(bank, key, exclude = new Set()) {
  const ranked = (ids) => ids
    .filter((id) => !exclude.has(id))
    .map((id) => [hash32(`${key}|${id}`), id])
    .sort((a, b) => a[0] - b[0])
    .map(([, id]) => id);

  // Prompts added in later updates only join the schedule from their "since"
  // date, so earlier puzzles stay identical for everyone.
  const live = (id) => !(bank.prompt(id).data.since > key);
  const cats = ranked(bank.categoryIds.filter(live));
  const words = ranked(bank.wordPromptIds.filter(live));
  const picks = [];
  const perGroup = new Map();
  for (const id of cats) {
    if (picks.length >= PROMPTS_PER_DAY - 1) break;
    const g = bank.prompt(id).group;
    if ((perGroup.get(g) || 0) >= 2) continue; // keep the day varied
    perGroup.set(g, (perGroup.get(g) || 0) + 1);
    picks.push(id);
  }
  // Exactly one dictionary-word prompt per day, slotted in a date-dependent spot.
  const slot = 2 + (hash32(`${key}|slot`) % (PROMPTS_PER_DAY - 2));
  picks.splice(slot, 0, words[0]);
  return picks.slice(0, PROMPTS_PER_DAY);
}

const memo = new Map();
/** The official daily prompts for `key` (YYYY-MM-DD, UTC). */
export function dailyPrompts(bank, key) {
  const mk = `${bank.raw.version}|${key}`;
  if (memo.has(mk)) return memo.get(mk);
  const recent = new Set();
  for (let i = 1; i <= 10; i++) for (const id of rawPicks(bank, addDays(key, -i))) recent.add(id);
  const picks = rawPicks(bank, key, recent);
  memo.set(mk, picks);
  return picks;
}
