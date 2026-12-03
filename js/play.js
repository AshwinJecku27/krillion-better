// Single-player runs: the Daily Sky, archive replays and practice.
import { h, mount, toast, copyText, fmtClock, countUp } from './ui.js';
import { tierInfo, rankFor, MISS_EMOJI, hash32, MAX_PER_PROMPT } from './engine.js';
import { store, save, recordFind, computeStats } from './store.js';
import { puzzleNumber, msUntilNext, todayKey, addDays } from './daily.js';
import { track } from './progress.js';
import { answerView, resultView, progressDots, constellation } from './round.js';
import { sfx, music } from './audio.js';
import { confetti } from './fx.js';
import { cloudEnabled, account, submitDaily, myRank, topScores } from './cloud.js';

export const DAILY_SECONDS = 25;
const RELAXED_SECONDS = 45;

/**
 * mode: 'daily' | 'archive' | 'practice'
 * key: date key for daily/archive
 */
export function playRun(app, { mode, key = null, prompts, title }) {
  const book = mode === 'daily' ? store.daily : mode === 'archive' ? store.archive : null;
  const rec = book ? (book[key] ||= { results: [], score: 0, done: false }) : { results: [], score: 0, done: false };
  if (book) save();
  const seconds = mode !== 'daily' && store.settings.relaxed ? RELAXED_SECONDS : DAILY_SECONDS;
  let view = null;

  const hud = (i) => h('div.hud',
    progressDots(prompts.length, rec.results, i),
    h('div.score-pill', h('small', title), ' ', h('span', rec.score), h('small', 'pts')));

  const step = () => {
    view?.destroy?.();
    const i = rec.results.length;
    if (i >= prompts.length) return finish();
    const id = prompts[i];
    const prompt = app.bank.prompt(id);
    if (!rec.current || rec.current.i !== i) {
      rec.current = { i, deadline: Date.now() + seconds * 1000 };
      if (book) save();
    }
    const record = (r, input) => {
      rec.results.push(r ? { id, display: r.entry.display, input, tier: r.entry.tier, points: r.points, corrected: !!r.corrected }
        : { id, display: null, input, tier: 0, points: 0 });
      rec.score = rec.results.reduce((s, x) => s + x.points, 0);
      delete rec.current;
      if (r && mode === 'daily') recordFind(r.entry.display, prompt.prompt, r.entry.tier, key);
      if (r) track('answer', { tier: r.entry.tier, key: `${id}:${r.entry.key}`, corrected: r.corrected });
      if (book) save();
      const reveal = app.bank.reveal(id, mulberryFor(`${key || 'p'}|${id}`));
      const last = rec.results.length >= prompts.length;
      const shown = r ? { ...r.entry, corrected: r.corrected, via: r.via } : null;
      view = resultView({
        result: shown, input, reveal, hud: hud(i),
        nextLabel: last ? 'See my constellation' : 'Next prompt',
        onNext: step,
      });
      mount(view.el);
    };
    if (rec.current.deadline <= Date.now()) {
      // Resumed after the clock ran out (e.g. the page was reloaded).
      return record(null, '');
    }
    view = answerView({
      prompt,
      duration: seconds,
      deadline: rec.current.deadline,
      hud: hud(i),
      check: async (text) => app.bank.check(id, text),
      onLock: (r, input) => record(r, input),
      onTimeout: () => record(null, ''),
      onSkip: () => record(null, null),
    });
    mount(view.el);
  };

  const finish = () => {
    rec.done = true;
    if (book) save();
    if (mode === 'daily') track('daily', { score: rec.score, results: rec.results, streak: computeStats(todayKey(), addDays).streak });
    else track('practice', { score: rec.score });
    mount(summaryView(app, { mode, key, prompts, title, rec, fresh: true }));
  };

  if (rec.done) mount(summaryView(app, { mode, key, prompts, title, rec, fresh: false }));
  else step();
}

function mulberryFor(s) {
  let a = hash32(s);
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function shareText({ mode, key, rec, max }) {
  const rank = rankFor(rec.score, max);
  const dots = rec.results.map((r) => (r.tier ? tierInfo(r.tier).emoji : MISS_EMOJI)).join('');
  const head = mode === 'practice' ? 'Longshot practice' : `Longshot #${puzzleNumber(key)}${mode === 'archive' ? ' (archive)' : ''}`;
  const url = location.origin + location.pathname;
  return `${head} ✦ ${rec.score}/${max}\n${dots}\n${rank.icon} ${rank.name}\n${url}`;
}

function summaryView(app, { mode, key, prompts, title, rec, fresh }) {
  const max = prompts.length * MAX_PER_PROMPT;
  const rank = rankFor(rec.score, max);
  const scoreEl = h('span', fresh ? '0' : String(rec.score));
  const countdown = h('span.countdown', fmtClock(msUntilNext()));
  const timer = setInterval(() => {
    if (!document.body.contains(countdown)) return clearInterval(timer);
    countdown.textContent = fmtClock(msUntilNext());
    if (msUntilNext() < 1000) setTimeout(() => app.go('home'), 1200);
  }, 1000);

  const share = async () => {
    const text = shareText({ mode, key, rec, max });
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ text }); return; } catch { /* fall through to copy */ }
    }
    if (await copyText(text)) toast('Copied to clipboard ✦ paste it anywhere');
    else toast('Could not copy — your browser blocked it');
  };

  const el = h('div.screen',
    h('section.card',
      h('div.summary-head',
        h('div.eyebrow', mode === 'daily' ? `Daily Sky #${puzzleNumber(key)}` : mode === 'archive' ? `Daily Sky #${puzzleNumber(key)} · Archive` : title),
        h('div.big-score', scoreEl, h('small', ` / ${max}`)),
        h('div.rank', `${rank.icon} ${rank.name}`)),
      constellation(rec.results, hash32(key || title)),
      h('div.results-list', rec.results.map((r) => {
        const t = r.tier ? tierInfo(r.tier) : null;
        return h('div.res-row',
          h('span.res-dot', { style: { background: t ? t.color : '#2a2f4a', boxShadow: t ? `0 0 10px ${t.color}` : 'none' } }),
          h('div', h('div.res-prompt', app.bank.prompt(r.id)?.prompt || r.id), h('div.res-answer', r.display || h('span.faint', r.input === null ? 'Skipped' : 'No answer'))),
          h('div.res-pts', { style: { color: t ? t.color : 'var(--faint)' } }, t ? `${t.name} +${r.points}` : '0'));
      })),
      h('div.share-row',
        h('button.btn.primary', { onclick: share }, '✦ Share result'),
        mode === 'practice'
          ? h('button.btn', { onclick: () => app.go('practice') }, 'Practice again')
          : h('button.btn', { onclick: () => app.go('party') }, '🎉 Start a Star Party'))),
    mode === 'daily' && cloudEnabled ? globalCard(app, key, rec) : null,
    mode === 'daily' ? h('section.card.center',
      h('div.eyebrow', 'Next Daily Sky in'),
      h('div', { style: { fontFamily: 'var(--display)', fontSize: '2rem', fontWeight: 700, marginTop: '6px' } }, countdown),
      h('div.row', { style: { marginTop: '14px', justifyContent: 'center' } },
        h('button.btn.small', { onclick: () => app.go('archive') }, '📅 Play the archive'),
        h('button.btn.small', { onclick: () => app.go('practice') }, '🎯 Practice'),
        h('button.btn.small', { onclick: () => app.openStats() }, '📊 Stats'))) : null,
    h('div.center', { style: { marginTop: '16px' } }, h('button.btn.ghost', { onclick: () => app.go('home') }, '← Home')));

  music.play(fresh ? 'victory' : 'menu');
  if (fresh) {
    requestAnimationFrame(() => {
      countUp(scoreEl, rec.score, 1400);
      sfx.fanfare();
      if (rec.score / max >= 0.55) setTimeout(() => confetti(), 400);
    });
  }
  return el;
}

/** "You placed #12 of 340" plus today's top five. */
function globalCard(app, key, rec) {
  const box = h('section.card.global-card', h('div.row', { style: { justifyContent: 'space-between' } }, h('h3', '🌍 Today’s leaderboard'), h('button.btn.small', { onclick: () => app.go('leaderboard') }, 'Full board →')));
  const body = h('div.global-body', h('div.lobby-empty', h('span.spin'), 'Comparing with everyone…'));
  box.append(body);
  if (!account.username) {
    body.replaceChildren(h('div.center', h('p.muted', 'Sign in to put your score on today’s global leaderboard and see how you rank.'),
      h('button.btn.primary', { onclick: () => app.openAuth() }, '✦ Sign in or create account')));
    return box;
  }
  (async () => {
    try {
      await submitDaily(key, rec.score, rec.results.map((r) => r.tier || 0).join(''));
      const [{ rank, total }, top] = await Promise.all([myRank('daily', key, rec.score), topScores('daily', key, 5)]);
      const pct = total > 1 ? Math.max(1, Math.round((rank / total) * 100)) : 100;
      body.replaceChildren(
        h('div.global-rank', h('div.big', `#${rank}`), h('div', h('b', `of ${total.toLocaleString()} player${total === 1 ? '' : 's'} today`), h('small.muted', total > 1 ? `Top ${pct}% ✦ you beat ${Math.max(0, total - rank)} player${total - rank === 1 ? '' : 's'}` : 'You’re the first one here!'))),
        h('div.lb-mini', top.map((r, i) => h('div.lb-row', { class: r.uid === account.user.uid ? 'me' : '' },
          h('span.lb-rank', ['🥇', '🥈', '🥉'][i] || i + 1), h('span.lb-av', r.a || '🧑‍🚀'), h('span.lb-name', r.u), h('span.lb-grid', gridDots(r.g)), h('span.lb-score', r.s)))));
    } catch {
      body.replaceChildren(h('p.muted.center', 'Couldn’t reach the leaderboard right now.'));
    }
  })();
  return box;
}
export const gridDots = (g = '') => String(g).split('').map((t) => (Number(t) ? tierInfo(Number(t)).emoji : MISS_EMOJI)).join('');

export function dailyStatus(key) {
  const d = store.daily[key];
  if (!d) return 'new';
  return d.done ? 'done' : 'progress';
}
export { todayKey };
