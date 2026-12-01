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
    if (rowMin > max) return max + 1;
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
