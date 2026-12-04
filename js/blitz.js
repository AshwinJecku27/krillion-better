// Blitz: 60 seconds, as many prompts as you can. Every answer builds a combo
// multiplier; skipping breaks it. Pure arcade.
import { h, mount, toast, copyText, countUp } from './ui.js';
import { tierInfo, shuffle } from './engine.js';
import { store, save } from './store.js';
import { answerView } from './round.js';
import { sfx, music } from './audio.js';
import { burst, confetti } from './fx.js';
import { track } from './progress.js';
import { helpDot } from './guide.js';

const SECONDS = 60;
const LAUNCH = 3000;
const multFor = (combo) => 1 + 0.5 * Math.min(4, Math.max(0, combo - 1)); // ×1 … ×3

export async function playBlitz(app) {
  await app.ensureDict();
  const cats = shuffle(app.bank.categoryIds);
  const words = shuffle(app.bank.wordPromptIds);
  const pool = [];
  for (let i = 0; i < 80; i++) pool.push(i % 5 === 3 ? words[i] : cats[i]);
  const startAt = Date.now() + LAUNCH;
  const end = startAt + SECONDS * 1000;
  const run = { score: 0, combo: 0, maxCombo: 0, answers: [], skips: 0 };
  let view = null;
  let first = true;

  const hud = () => h('div.hud.blitz-hud',
    h('div.row', { style: { gap: '8px' } }, h('span.chip.blitz-chip', '⚡ BLITZ'), h('span.chip', `${run.answers.length} found`)),
    h('div.combo-ladder', { class: run.combo >= 2 ? 'hot' : '', title: 'Each answer in a row raises your multiplier. Skipping resets it.' },
      h('div.cl-top', h('small', 'combo'), h('b', `×${multFor(run.combo).toFixed(1)}`)),
      h('div.cl-pips', [1, 2, 3, 4, 5].map((n) => h('i', { class: run.combo >= n ? 'on' : run.combo + 1 === n ? 'next' : '' }))),
      h('small.cl-next', run.combo >= 5 ? 'MAX combo!' : `next answer ×${multFor(run.combo + 1).toFixed(1)}`)),
    h('div.score-pill', h('span', run.score), h('small', 'pts')));

  const pop = (text, color) => {
    const el = h('div.blitz-pop', { style: { color } }, text);
    document.body.append(el);
    setTimeout(() => el.remove(), 1100);
  };

  const next = () => {
    view?.destroy?.();
    if (Date.now() >= end) return finish();
    const id = pool.shift() || shuffle(app.bank.categoryIds)[0];
    const prompt = app.bank.prompt(id);
    view = answerView({
      prompt,
      duration: SECONDS,
      deadline: end,
      startAt: first ? startAt : null,
      launchLabel: '60 seconds · go fast',
      hud: hud(),
      footNote: h('span.faint', { style: { fontSize: '.85rem' } }, run.combo ? `⚠️ Skipping resets your ×${multFor(run.combo).toFixed(1)} combo` : 'Answer in a row to build a combo (up to ×3)', ' ', helpDot('blitz', 'How Blitz works')),
      check: async (text) => app.bank.check(id, text),
      onLock: (r, input) => {
        run.combo++;
        run.maxCombo = Math.max(run.maxCombo, run.combo);
        const mult = multFor(run.combo);
        const pts = Math.round(tierInfo(r.entry.tier).points * mult);
        run.score += pts;
        run.answers.push({ prompt: prompt.prompt, display: r.entry.display, tier: r.entry.tier, pts, mult });
        track('answer', { tier: r.entry.tier, key: `${id}:${r.entry.key}`, corrected: r.corrected });
        const t = tierInfo(r.entry.tier);
        sfx.tier(r.entry.tier);
        if (run.combo >= 2) setTimeout(() => sfx.combo(run.combo), 120);
        pop(`+${pts} ${t.name}${mult > 1 ? ` ×${mult.toFixed(1)}` : ''}`, t.color);
        if (r.entry.tier >= 4) burst(null, [t.color, '#fff'], 40);
        next();
      },
      onSkip: () => { run.skips++; if (run.combo) sfx.miss(); run.combo = 0; next(); },
      onTimeout: () => finish(),
    });
    first = false;
    mount(view.el);
  };

  const finish = () => {
    view?.destroy?.();
    const best = store.blitzBest || 0;
    const record = run.score > best;
    if (record) { store.blitzBest = run.score; save(); }
    track('blitz', { score: run.score, count: run.answers.length, maxCombo: run.maxCombo });
    music.play('victory');
    sfx.fanfare();
    if (record && run.score > 0) setTimeout(() => confetti(180), 300);
    const scoreEl = h('span', '0');
    const share = async () => {
      const text = `Longshot ⚡ Blitz: ${run.score} pts · ${run.answers.length} answers · best combo ×${multFor(run.maxCombo).toFixed(1)}\n${run.answers.map((a) => tierInfo(a.tier).emoji).join('')}\n${location.origin + location.pathname}`;
      if (await copyText(text)) toast('Copied ✦ challenge your friends');
    };
    mount(h('div.screen',
      h('section.card.center.blitz-end',
        h('div.eyebrow', '⚡ Blitz complete'),
        h('div.big-score', scoreEl, h('small', ' pts')),
        record && run.score > 0 ? h('div.record', '🏆 New personal best!') : h('div.muted', `Personal best: ${Math.max(best, run.score)}`),
        h('div.blitz-stats',
          h('div', h('b', run.answers.length), h('small', 'answers')),
          h('div', h('b', `×${multFor(run.maxCombo).toFixed(1)}`), h('small', 'best combo')),
          h('div', h('b', run.answers.filter((a) => a.tier >= 4).length), h('small', 'Nova+ finds'))),
        h('div.results-list', run.answers.map((a) => {
          const t = tierInfo(a.tier);
          return h('div.res-row',
            h('span.res-dot', { style: { background: t.color, boxShadow: `0 0 10px ${t.color}` } }),
            h('div', h('div.res-prompt', a.prompt), h('div.res-answer', a.display)),
            h('div.res-pts', { style: { color: t.color } }, `+${a.pts}`));
        })),
        h('div.share-row',
          h('button.btn.primary', { onclick: () => app.go('blitz') }, '↻ Blitz again'),
          h('button.btn', { onclick: share }, '✦ Share'))),
      h('div.center', { style: { marginTop: '16px' } }, h('button.btn.ghost', { onclick: () => app.go('home') }, '← Home'))));
    requestAnimationFrame(() => countUp(scoreEl, run.score, 1400));
  };

  next();
}
