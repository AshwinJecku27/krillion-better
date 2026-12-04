// Text normalization shared by the build script (Node) and the game (browser).
// Turns any user input or bank entry into a comparable "key".

const TOKEN_MAP = {
  st: 'saint', mt: 'mount', ft: 'fort', dr: 'doctor', mr: 'mister', mrs: 'missus',
  jr: 'junior', sr: 'senior', n: 'and', pt: 'point', ste: 'sainte',
};

const LEADING_ARTICLES = /^(the|a|an) /;

/** Lowercase, strip accents/punctuation/articles, and expand abbreviations. */
export function clean(input) {
  let s = String(input ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/['’`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!s) return '';
  s = s.split(' ').map((t) => TOKEN_MAP[t] || t).join(' ');
  const stripped = s.replace(LEADING_ARTICLES, '');
  return stripped || s;
}

/** The compact key: cleaned text with all spaces removed. */
export function keyOf(input) {
  return clean(input).replace(/ /g, '');
}

/** Very small English singularizer applied to keys on both sides of a match. */
export function singular(k) {
  if (k.length > 4 && k.endsWith('ies')) return k.slice(0, -3) + 'y';
  if (k.length > 4 && /(ches|shes|xes|zes|sses|oes)$/.test(k)) return k.slice(0, -2);
  if (k.length > 3 && k.endsWith('s') && !k.endsWith('ss') && !k.endsWith('us') && !k.endsWith('is')) return k.slice(0, -1);
  return k;
}

/**
 * Optimal-string-alignment (Damerau–Levenshtein) distance with an early
 * exit once the distance is guaranteed to exceed `max`.
 */
export function editDistance(a, b, max = Infinity) {
  if (a === b) return 0;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  let prev2 = null;
  let prevMin = 0;
  let prev = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    const cur = new Array(lb + 1);
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max && prevMin > max) return max + 1;
    prevMin = rowMin;
    prev2 = prev;
    prev = cur;
  }
  return prev[lb];
}

/** How many typos we forgive for a word of this length. */
export function typoBudget(len) {
  if (len < 4) return 0;
  if (len < 7) return 1;
  if (len < 12) return 2;
  return 3;
}

// ------------------------------------------------------------------------
// Smarter autocorrect helpers.

// QWERTY neighbours: a slip onto an adjacent key is a "cheap" typo.
const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const KEYPOS = {};
ROWS.forEach((row, r) => [...row].forEach((ch, c) => { KEYPOS[ch] = [r, c + r * 0.5]; }));
const VOWELS = new Set('aeiouy');
const SOUNDALIKE = new Set(['ck', 'kc', 'cs', 'sc', 'sz', 'zs', 'fv', 'vf', 'ij', 'ji', 'mn', 'nm', 'dt', 'td', 'bp', 'pb', 'gj', 'jg', 'kq', 'qk', 'xz', 'zx']);

/** Cost of typing `b` where `a` was meant (0.35–1). */
export function subCost(a, b) {
  if (a === b) return 0;
  if (VOWELS.has(a) && VOWELS.has(b)) return 0.55; // vowel confusion: "seperate"
  if (SOUNDALIKE.has(a + b)) return 0.6;
  const pa = KEYPOS[a], pb = KEYPOS[b];
  if (pa && pb && Math.abs(pa[0] - pb[0]) <= 1 && Math.abs(pa[1] - pb[1]) <= 1) return 0.5; // fat finger
  if (/[0-9]/.test(a) || /[0-9]/.test(b)) return 1;
  return 1;
}

/**
 * Weighted Damerau–Levenshtein (OSA): adjacent-key slips, vowel swaps and
 * sound-alike letters cost less; doubled/undoubled letters cost little.
 */
export function weightedDistance(a, b, max = Infinity) {
  if (a === b) return 0;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) * 0.4 > max) return max + 1;
  // Three reusable rows (this runs thousands of times per lookup).
  if (BUF.length < lb + 1) { BUF.length = 0; for (let k = 0; k < 3; k++) BUF.push(new Float64Array(lb + 32)); }
  let prev2 = BUF[0], prev = BUF[1], cur = BUF[2];
  const insB = INS_B.length >= lb ? INS_B : (INS_B = new Float64Array(lb + 32));
  for (let j = 0; j < lb; j++) insB[j] = insCost(b, j);
  prev[0] = 0;
  for (let j = 1; j <= lb; j++) prev[j] = prev[j - 1] + insB[j - 1];
  let prevMin = 0;
  for (let i = 1; i <= la; i++) {
    const ai = a.charCodeAt(i - 1), ia = insCost(a, i - 1);
    const row = SUB[ai] || null;
    cur[0] = prev[0] + ia;
    let rowMin = cur[0];
    for (let j = 1; j <= lb; j++) {
      const bj = b.charCodeAt(j - 1);
      const sc = ai === bj ? 0 : row && bj < 128 ? row[bj] : 1;
      let v = prev[j] + ia;
      const w = cur[j - 1] + insB[j - 1]; if (w < v) v = w;
      const x = prev[j - 1] + sc; if (x < v) v = x;
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === bj) { const t = prev2[j - 2] + 0.6; if (t < v) v = t; }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max && prevMin > max) return max + 1;
    prevMin = rowMin;
    const t = prev2; prev2 = prev; prev = cur; cur = t;
  }
  return prev[lb];
}
const BUF = [];
let INS_B = new Float64Array(64);
// subCost as a lookup table for ASCII letters (row = intended char).
const SUB = [];
for (let x = 97; x <= 122; x++) {
  SUB[x] = new Float64Array(128).fill(1);
  for (let y = 97; y <= 122; y++) SUB[x][y] = subCost(String.fromCharCode(y), String.fromCharCode(x));
}
// Dropping or adding a letter that doubles its neighbour ("bannana") is cheap.
function insCost(s, i) {
  return (i > 0 && s[i - 1] === s[i]) || (i + 1 < s.length && s[i + 1] === s[i]) ? 0.4 : 1;
}

/**
 * A rough phonetic skeleton so spellings that *sound* right still match:
 * "fillipeens" ≈ "philippines", "nefertitty" ≈ "nefertiti", "kwinoa" ≈ "quinoa".
 */
export function soundKey(k) {
  if (!k) return '';
  let s = k
    .replace(/[0-9]/g, '')
    .replace(/ph/g, 'f').replace(/gh/g, 'g').replace(/ck/g, 'k').replace(/qu/g, 'kw').replace(/q/g, 'k')
    .replace(/x/g, 'ks').replace(/wr/g, 'r').replace(/kn/g, 'n').replace(/mb$/g, 'm')
    .replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/z/g, 's').replace(/dg/g, 'j')
    .replace(/sch/g, 'sk').replace(/sh/g, 'S').replace(/ch/g, 'C').replace(/th/g, 'T')
    .replace(/y/g, 'i').replace(/w(?=[^aeiou]|$)/g, '').replace(/h(?=[^aeiou]|$)/g, '')
    .replace(/(.)\1+/g, '$1');
  const first = s[0];
  s = first + s.slice(1).replace(/[aeiou]+/g, '');
  return s.replace(/(.)\1+/g, '$1');
}
