import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Bank, scoreRound, tierInfo } from '../js/engine.js';
import { keyOf, singular, editDistance } from '../js/normalize.js';
import { dailyPrompts, puzzleNumber, addDays, PROMPTS_PER_DAY } from '../js/daily.js';

const bank = new Bank(JSON.parse(readFileSync(new URL('../data/bank.json', import.meta.url))));
bank.setDictionary(JSON.parse(readFileSync(new URL('../data/words.json', import.meta.url))));

test('normalization', () => {
  assert.equal(keyOf('  The Lion King! '), 'lionking');
  assert.equal(keyOf('Crème Brûlée'), 'cremebrulee');
  assert.equal(keyOf('St. Louis'), 'saintlouis');
  assert.equal(keyOf('M&Ms'), 'mandms');
  assert.equal(singular('berries'), 'berry');
  assert.equal(singular('peaches'), 'peach');
  assert.equal(singular('octopus'), 'octopus');
  assert.equal(editDistance('banana', 'banaan'), 1);
  assert.equal(editDistance('kitten', 'sitting'), 3);
});

test('exact, alias, plural and case-insensitive matches', () => {
  assert.equal(bank.check('fruit', 'Apple').entry.display, 'Apple');
  assert.equal(bank.check('fruit', 'apples').entry.display, 'Apple');
  assert.equal(bank.check('fruit', 'kiwifruit').entry.display, 'Kiwi');
  assert.equal(bank.check('country', 'USA').entry.display, 'United States');
  assert.equal(bank.check('country', 'the united states of america').entry.display, 'United States');
  assert.equal(bank.check('uscity', 'st louis').entry.display, 'St Louis');
});

test('autocorrect forgives typos but not nonsense', () => {
  const r = bank.check('fruit', 'pinaple');
  assert.ok(r.ok && r.corrected);
  assert.equal(r.entry.display, 'Pineapple');
  assert.equal(bank.check('dogbreed', 'chiuaua').entry.display, 'Chihuahua');
  assert.equal(bank.check('fruit', 'xyzzy').ok, false);
  assert.equal(bank.check('fruit', 'car').ok, false);
});

test('surnames work in people categories', () => {
  assert.equal(bank.check('scientist', 'einstein').entry.display, 'Albert Einstein');
  assert.equal(bank.check('scientist', 'Feynmann').entry.display, 'Richard Feynman');
});

test('rarity tiers', () => {
  assert.equal(bank.check('fruit', 'banana').entry.tier, 1);
  assert.equal(bank.check('fruit', 'durian').entry.tier, 4);
  assert.equal(bank.check('fruit', 'cupuacu').points, 100);
});

test('dictionary word prompts', () => {
  const id = 'w-start-qu';
  assert.ok(bank.prompt(id));
  assert.equal(bank.check(id, 'quick').entry.tier, 1);
  assert.ok(bank.check(id, 'quokka').entry.tier >= 3);
  assert.equal(bank.check(id, 'banana').reason, 'pattern');
  const typo = bank.check(id, 'qiuck');
  assert.ok(typo.ok && typo.corrected && typo.entry.display === 'Quick');
});

test('daily schedule is deterministic, varied and complete', () => {
  const key = '2026-12-01';
  const a = dailyPrompts(bank, key);
  const b = dailyPrompts(bank, key);
  assert.deepEqual(a, b);
  assert.equal(a.length, PROMPTS_PER_DAY);
  assert.equal(new Set(a).size, PROMPTS_PER_DAY);
  assert.equal(a.filter((id) => bank.prompt(id).type === 'word').length, 1);
  const tomorrow = dailyPrompts(bank, addDays(key, 1));
  assert.equal(a.filter((id) => tomorrow.includes(id)).length, 0);
  assert.equal(puzzleNumber('2026-01-01'), 1);
});

test('every prompt has a usable reveal', () => {
  for (const id of [...bank.categoryIds, ...bank.wordPromptIds.slice(0, 30)]) {
    const r = bank.reveal(id);
    assert.ok(r.top.length > 0, `${id} has no common answers`);
    assert.ok(r.total >= 15, `${id} too small`);
  }
});

test('party collisions halve points', () => {
  const out = scoreRound({
    a: { key: 'apple', tier: 1 },
    b: { key: 'apple', tier: 1 },
    c: { key: 'durian', tier: 4 },
    d: null,
  });
  assert.equal(out.a.points, Math.round(tierInfo(1).points / 2));
  assert.equal(out.c.points, tierInfo(4).points);
  assert.equal(out.d.points, 0);
});

test('autocorrect offers suggestions (confirmed by the player)', () => {
  const r = bank.check('fruit', 'pinaple');
  assert.ok(r.ok && r.corrected);
  assert.equal(r.alternatives[0].display, 'Pineapple');
  assert.ok(r.alternatives.length <= 3);
  // Exact answers are never flagged as corrections.
  assert.equal(bank.check('fruit', 'pineapple').corrected, false);
  // Short-word swaps, sound-alike spellings and doubled letters.
  assert.equal(bank.check('animal', 'dgo').entry.display, 'Dog');
  assert.equal(bank.check('country', 'fillipeens').entry.display, 'Philippines');
  assert.equal(bank.check('usstate', 'missisipi').entry.display, 'Mississippi');
  assert.equal(bank.check('fruit', 'bannana').entry.display, 'Banana');
  // Word prompts only suggest real words that fit the rule.
  const w = bank.check('w-start-qu', 'qiuet');
  assert.ok(w.ok && w.corrected && w.alternatives.every((e) => e.key.startsWith('qu')));
});

test('new categories only join the daily schedule from their start date', () => {
  const late = bank.categories.filter((c) => c.since);
  assert.ok(late.length > 0);
  for (const c of late) {
    const before = addDays(c.since, -1);
    for (let i = 0; i < 5; i++) assert.ok(!dailyPrompts(bank, addDays(before, -i)).includes(c.id), `${c.id} leaked into ${before}`);
  }
});

test('new categories have answers in every tier', () => {
  for (const c of bank.categories.filter((x) => x.since)) {
    c.tiers.forEach((t, i) => assert.ok(t.length > 0, `${c.id} tier ${i + 1} is empty`));
  }
});
