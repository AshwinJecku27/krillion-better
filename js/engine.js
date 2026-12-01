// Core game logic: answer matching (with autocorrect), rarity scoring and
// prompt bookkeeping. No DOM access here so it can be unit-tested in Node.
import { clean, keyOf, singular, editDistance, typoBudget } from './normalize.js';

export const TIERS = [
  { id: 1, name: 'Spark', points: 10, emoji: '⚪', color: '#9fb4ff', blurb: 'What most people say' },
  { id: 2, name: 'Glow', points: 30, emoji: '🟢', color: '#4be3b0', blurb: 'A solid, popular answer' },
  { id: 3, name: 'Flare', points: 60, emoji: '🟡', color: '#ffd166', blurb: 'Off the beaten path' },
  { id: 4, name: 'Nova', points: 85, emoji: '🟣', color: '#c77dff', blurb: 'Only a few would think of it' },
  { id: 5, name: 'Supernova', points: 100, emoji: '🌟', color: '#ff7ad9', blurb: 'One in a million' },
];
export const MISS_EMOJI = '⬛';
export const tierInfo = (t) => TIERS[t - 1];
export const MAX_PER_PROMPT = 100;

// SCOWL size → rarity tier for dictionary-word prompts.
const LEVEL_TIER = { 10: 1, 20: 2, 35: 3, 40: 4, 50: 4, 55: 5, 60: 5, 70: 5 };

// Words we never *show* in reveals (they are still accepted if typed).
const HIDE = /(fuck|shit|cunt|nigg|fag|slut|whore|bitch|rape|dick|cock|pussy|twat|wank|spic|kike|chink|retard|tits|porn|anal|anus|penis|vagin|semen|bastard|nazi|jizz|crap|bollock|bugger|piss|dyke|homo|tranny|negro|coon|gook|wetback|paki)/;
export const isPresentable = (w) => !HIDE.test(w);

// ---------------------------------------------------------------- utils ---
export function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rand = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Rank fuzzy candidates: fewest edits, then same first letter, then similar
// length, then the more common answer (a typo most likely meant that one).
const fuzzyScore = (d, a, b, tier) => d * 100 + (a[0] === b[0] ? 0 : 40) + Math.abs(a.length - b.length) * 5 + tier;

const titleCase = (s) => s.replace(/(^|[\s\-(])([a-z])/g, (m, a, b) => a + b.toUpperCase());

// ------------------------------------------------------- category index ---
class CategoryIndex {
  constructor(cat) {
    this.cat = cat;
    this.entries = [];
    this.exact = new Map();
    this.sing = new Map();
    this.surname = new Map();
    this.fuzzyPool = [];
    cat.tiers.forEach((list, ti) => {
      for (const raw of list) {
        const forms = raw.split('|');
        const entry = { display: titleCase(forms[0]), tier: ti + 1, key: keyOf(forms[0]) };
        this.entries.push(entry);
        for (const f of forms) {
          const k = keyOf(f);
          if (!k) continue;
          if (!this.exact.has(k)) this.exact.set(k, entry);
          const s = singular(k);
          if (!this.sing.has(s)) this.sing.set(s, entry);
          this.fuzzyPool.push([s, entry]);
          if (cat.people) {
            const words = clean(f).split(' ');
            if (words.length > 1) {
              const last = singular(words[words.length - 1]);
              if (last.length >= 4) {
                const prev = this.surname.get(last);
                this.surname.set(last, prev && prev !== entry ? 'AMBIGUOUS' : entry);
              }
            }
          }
        }
      }
    });
  }

  match(input) {
    const k = keyOf(input);
    if (!k) return { ok: false, reason: 'empty' };
    const s = singular(k);
    const direct = this.exact.get(k) || this.sing.get(s);
    if (direct) return { ok: true, entry: direct, corrected: false };
    if (this.cat.people) {
      const sur = this.surname.get(s);
      if (sur && sur !== 'AMBIGUOUS') return { ok: true, entry: sur, corrected: false, via: 'surname' };
    }
    // Autocorrect: closest bank entry within the typo budget. Ties go to the
    // more common answer (lower tier), which is what a typo most likely meant.
    const budget = typoBudget(s.length);
    if (budget > 0) {
      let best = null, bestScore = Infinity;
      for (const [cand, entry] of this.fuzzyPool) {
        const lim = Math.min(budget, typoBudget(cand.length));
        if (lim === 0 || Math.abs(cand.length - s.length) > lim) continue;
        const d = editDistance(s, cand, lim);
        if (d > lim) continue;
        const score = fuzzyScore(d, s, cand, entry.tier);
        if (score < bestScore) { best = entry; bestScore = score; }
      }
      if (best) return { ok: true, entry: best, corrected: true };
    }
    return { ok: false, reason: 'unknown' };
  }

  get size() { return this.entries.length; }
  tierCounts() { return this.cat.tiers.map((t) => t.length); }

  reveal(rand = Math.random) {
    const top = this.entries.filter((e) => e.tier === 1).slice(0, 5).map((e) => e.display);
    const deep = shuffle(this.entries.filter((e) => e.tier >= 4), rand).slice(0, 5).map((e) => e.display);
    return { top, deep, total: this.entries.length };
  }
}

// ----------------------------------------------------------- word index ---
export function wordPredicate(wp) {
  const p = wp.pattern;
  switch (wp.kind) {
    case 'start': return (w) => w.startsWith(p) && w.length > p.length;
    case 'end': return (w) => w.endsWith(p) && w.length > p.length;
    case 'contain': return (w) => w.includes(p) && w !== p;
    case 'palindrome': return (w) => w.length >= 3 && w === [...w].reverse().join('');
    case 'alldiff': return (w) => w.length >= 8 && new Set(w).size === w.length;
    case 'novowel': return (w) => !/[aeiou]/.test(w) && w.includes('y');
    case 'vowels': return (w) => /a/.test(w) && /e/.test(w) && /i/.test(w) && /o/.test(w) && /u/.test(w);
    case 'double2': { return (w) => { const d = w.match(/(.)\1/g) || []; return new Set(d).size >= 2; }; }
    case 'length': return (w) => w.length === 3;
    default: return () => false;
  }
}

function patternHint(wp) {
  const P = wp.pattern.toUpperCase();
  switch (wp.kind) {
    case 'start': return `It has to start with “${P}”.`;
    case 'end': return `It has to end with “${P}”.`;
    case 'contain': return `It has to contain “${P}”.`;
    case 'palindrome': return 'It has to read the same backwards.';
    case 'alldiff': return 'Needs 8+ letters, none repeated.';
    case 'novowel': return 'No A, E, I, O or U allowed — and it needs a Y.';
    case 'vowels': return 'It needs A, E, I, O and U.';
    case 'double2': return 'It needs two different double letters.';
    case 'length': return 'Exactly three letters, please.';
    default: return '';
  }
}

class WordPromptIndex {
  constructor(wp, dict) {
    this.wp = wp;
    this.dict = dict;
    this.pred = wordPredicate(wp);
    this._pool = null;
  }
  get pool() {
    if (!this._pool) {
      this._pool = [];
      for (const [w, lv] of this.dict) if (this.pred(w)) this._pool.push([w, lv]);
    }
    return this._pool;
  }
  get size() { return this.pool.length; }
  tierCounts() {
    const c = [0, 0, 0, 0, 0];
    for (const [, lv] of this.pool) c[LEVEL_TIER[lv] - 1]++;
    return c;
  }
  match(input) {
    const w = clean(input).replace(/ /g, '');
    if (!w) return { ok: false, reason: 'empty' };
    if (!/^[a-z]+$/.test(w)) return { ok: false, reason: 'unknown' };
    const fits = this.pred(w);
    if (fits && this.dict.has(w)) return { ok: true, entry: this.entryFor(w, this.dict.get(w)), corrected: false };
    // Autocorrect only toward words that satisfy the rule.
    const budget = Math.min(1, typoBudget(w.length)) + (w.length >= 9 ? 1 : 0);
    if (budget > 0) {
      let best = null, bestScore = Infinity;
      for (const [cand, lv] of this.pool) {
        if (Math.abs(cand.length - w.length) > budget) continue;
        const d = editDistance(w, cand, budget);
        if (d > budget) continue;
        const score = fuzzyScore(d, w, cand, LEVEL_TIER[lv]);
        if (score < bestScore) { best = [cand, lv]; bestScore = score; }
      }
      if (best) return { ok: true, entry: this.entryFor(best[0], best[1]), corrected: true };
    }
    if (!fits) return { ok: false, reason: 'pattern', hint: patternHint(this.wp) };
    return { ok: false, reason: 'unknown' };
  }
  entryFor(w, lv) { return { display: titleCase(w), tier: LEVEL_TIER[lv], key: w }; }
  reveal(rand = Math.random) {
    const top = this.pool.filter(([w]) => isPresentable(w))
      .sort((a, b) => a[1] - b[1] || a[0].length - b[0].length || (a[0] < b[0] ? -1 : 1))
      .slice(0, 5).map(([w]) => titleCase(w));
    const deep = shuffle(this.pool.filter(([w, lv]) => lv >= 50 && lv <= 60 && isPresentable(w)), rand).slice(0, 5).map(([w]) => titleCase(w));
    return { top, deep, total: this.pool.length };
  }
}

// ----------------------------------------------------------------- bank ---
export class Bank {
  constructor(bankJson) {
    this.raw = bankJson;
    this.categories = bankJson.categories;
    this.wordPrompts = bankJson.wordPrompts;
    this.byId = new Map();
    for (const c of this.categories) this.byId.set(c.id, { type: 'cat', id: c.id, prompt: c.prompt, group: c.group, data: c });
    for (const w of this.wordPrompts) this.byId.set(w.id, { type: 'word', id: w.id, prompt: w.prompt, group: 'words', data: w });
    this.dict = null;
    this.cache = new Map();
  }

  setDictionary(wordsJson) {
    const dict = new Map();
    for (const [lv, str] of Object.entries(wordsJson.levels)) {
      for (const w of str.split(' ')) if (w) dict.set(w, Number(lv));
    }
    this.dict = dict;
  }

  get hasDictionary() { return !!this.dict; }
  prompt(id) { return this.byId.get(id); }
  get categoryIds() { return this.categories.map((c) => c.id); }
  get wordPromptIds() { return this.wordPrompts.map((w) => w.id); }

  index(id) {
    if (this.cache.has(id)) return this.cache.get(id);
    const p = this.byId.get(id);
    if (!p) throw new Error(`Unknown prompt ${id}`);
    if (p.type === 'word' && !this.dict) throw new Error('Dictionary not loaded');
    const idx = p.type === 'cat' ? new CategoryIndex(p.data) : new WordPromptIndex(p.data, this.dict);
    this.cache.set(id, idx);
    return idx;
  }

  /** Check an answer. Returns { ok, entry:{display,tier,key}, corrected, points } or { ok:false, reason, hint }. */
  check(promptId, input) {
    const r = this.index(promptId).match(input);
    if (r.ok) r.points = tierInfo(r.entry.tier).points;
    return r;
  }

  reveal(promptId, rand) { return this.index(promptId).reveal(rand); }
}

// ------------------------------------------------------------- scoring ----
export function rankFor(score, max = 700) {
  const pct = score / max;
  if (pct >= 0.86) return { name: 'Cosmic Legend', icon: '🌌' };
  if (pct >= 0.7) return { name: 'Supernova Hunter', icon: '💫' };
  if (pct >= 0.55) return { name: 'Pathfinder', icon: '🧭' };
  if (pct >= 0.4) return { name: 'Astronomer', icon: '🔭' };
  if (pct >= 0.22) return { name: 'Navigator', icon: '🛰️' };
  return { name: 'Stargazer', icon: '✨' };
}

/** Party-mode scoring: identical answers between players are halved. */
export function scoreRound(answers) {
  const counts = new Map();
  for (const a of Object.values(answers)) if (a && a.key) counts.set(a.key, (counts.get(a.key) || 0) + 1);
  const out = {};
  for (const [pid, a] of Object.entries(answers)) {
    if (!a || !a.key) { out[pid] = { ...a, points: 0, shared: 0 }; continue; }
    const shared = counts.get(a.key) - 1;
    const base = tierInfo(a.tier).points;
    out[pid] = { ...a, base, shared, points: shared > 0 ? Math.round(base / 2) : base };
  }
  return out;
}
