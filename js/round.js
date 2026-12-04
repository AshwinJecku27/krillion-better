// Reusable views for a single prompt: the answer input with its timer, and
// the rarity reveal shown after an answer locks in.
import { h, announce, countUp, GROUP_ICONS, GROUP_NAMES } from './ui.js';
import { tierInfo } from './engine.js';
import { sfx, music } from './audio.js';
import { store } from './store.js';

const askBeforeCorrecting = () => store.settings?.confirmCorrect !== false;
import { burst, confetti } from './fx.js';

export function progressDots(total, results, current) {
  return h('div.progress', { 'aria-label': `Prompt ${current + 1} of ${total}` },
    Array.from({ length: total }, (_, i) => {
      const r = results[i];
      const cls = i === current && !r ? 'current' : r ? `t${r.tier || 0}` : '';
      return h('i', { class: cls });
    }));
}

/**
 * Input phase of a round.
 * opts: { prompt, deadline (ms epoch | null), check(text) -> Promise<result>,
 *         confirm?(text, entry) -> Promise<result> (accept an autocorrect suggestion),
 *         onLock(result, input), onTimeout(), onSkip?(), hud, footNote }
 */
export function answerView(opts) {
  const { prompt } = opts;
  let done = false;
  let raf = 0;
  let lastTick = -1;
  const input = h('input.field', {
    type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: false, enterkeyhint: 'go',
    maxlength: 60, placeholder: 'Type your answer…', 'aria-label': prompt.prompt,
  });
  const go = h('button.btn.primary', { type: 'submit', 'aria-label': 'Submit answer' }, '➜');
  const help = h('div.answer-help', { role: 'status' }, 'One answer. Rarer is better.');
  const bar = h('div');
  const timer = h('div.timer', bar);
  const label = h('span.timer-label');
  const form = h('form.answer-row', { onsubmit: (e) => { e.preventDefault(); submit(); } }, input, go);
  input.addEventListener('input', () => { sfx.type(); help.classList.remove('err'); });

  // "Did you mean…?" — autocorrections only count once the player confirms.
  const suggestBox = h('div.suggest', { hidden: true, role: 'group', 'aria-label': 'Autocorrect suggestions' });
  let suggesting = null; // { text, res }
  const clearSuggest = () => { suggesting = null; suggestBox.hidden = true; suggestBox.replaceChildren(); };
  input.addEventListener('input', () => { if (suggesting) clearSuggest(); });

  async function lock(res, text) {
    sfx.lock();
    music.setTension(0);
    done = true;
    cancelAnimationFrame(raf);
    input.disabled = true;
    opts.onLock(res, text);
  }

  async function accept(entry) {
    if (done || !suggesting) return;
    const { text, res } = suggesting;
    clearSuggest();
    go.disabled = true;
    let out;
    try {
      out = opts.confirm ? await opts.confirm(text, entry) : { ...res, ok: true, entry, corrected: true, points: tierInfo(entry.tier).points };
    } catch (err) { out = { ok: false, reason: 'error', hint: err.message }; }
    go.disabled = false;
    if (done) return;
    if (out.ok) return lock(out, text);
    showError(out, text);
  }

  function showSuggest(text, res) {
    suggesting = { text, res };
    const alts = (res.alternatives?.length ? res.alternatives : [res.entry]).slice(0, 3);
    sfx.suggest();
    suggestBox.replaceChildren(
      h('div.suggest-q', '✎ Did you mean'),
      h('div.suggest-opts', alts.map((e, i) => h('button.suggest-btn', {
        type: 'button', class: i === 0 ? 'first' : '', onclick: () => accept(e),
      }, e.display, i === 0 ? h('span.kbd', 'Enter') : null))),
      h('button.link-btn.suggest-no', { type: 'button', onclick: () => { clearSuggest(); input.select(); input.focus(); } }, 'No — let me retype ', h('span.kbd', 'Esc')));
    suggestBox.hidden = false;
    help.classList.remove('err');
    help.textContent = '';
    announce(`Did you mean ${alts.map((e) => e.display).join(', or ')}? Press Enter to accept the first.`);
  }

  function showError(res, text) {
    sfx.error();
    form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
    help.classList.add('err');
    help.textContent = res.reason === 'pattern' ? `“${text}” doesn’t fit. ${res.hint}`
      : res.reason === 'error' ? res.hint || 'Something went wrong — try again.'
      : `Hmm, “${text}” isn’t on our list. Try another!`;
    announce(help.textContent);
    input.select();
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && suggesting) { e.preventDefault(); clearSuggest(); input.select(); }
  });

  async function submit() {
    if (done) return;
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    if (suggesting && suggesting.text === text) {
      // Enter on an unchanged answer = accept the top suggestion.
      const first = suggesting.res.alternatives?.[0] || suggesting.res.entry;
      return accept(first);
    }
    clearSuggest();
    go.disabled = true;
    let res;
    try { res = await opts.check(text); } catch (err) { res = { ok: false, reason: 'error', hint: err.message }; }
    go.disabled = false;
    if (done) return;
    if (res.ok && res.corrected && askBeforeCorrecting()) return showSuggest(text, res);
    if (res.ok && res.corrected && opts.confirm) {
      // Auto-accept mode in a party still has to tell the host which one.
      suggesting = { text, res };
      return accept(res.entry);
    }
    if (res.ok) return lock(res, text);
    showError(res, text);
  }

  const tickTimer = () => {
    if (done) return;
    if (!opts.deadline) return;
    const total = opts.duration * 1000;
    const left = opts.deadline - Date.now();
    const frac = Math.max(0, Math.min(1, left / total));
    if (opts.startAt && Date.now() < opts.startAt) { raf = requestAnimationFrame(tickTimer); bar.style.transform = 'scaleX(1)'; label.textContent = opts.duration; return; }
    bar.style.transform = `scaleX(${frac})`;
    bar.style.backgroundPosition = `${(1 - frac) * 100}% 0`;
    const secs = Math.ceil(left / 1000);
    label.textContent = Math.max(0, secs);
    const warn = left < 5000;
    timer.classList.toggle('warn', warn);
    label.classList.toggle('warn', warn);
    if (secs !== lastTick) {
      lastTick = secs;
      music.setTension(left < 8000 ? 1 - left / 8000 + 0.4 : 0);
      if (secs > 0 && secs <= 3) sfx.countdown(secs);
      else if (warn && secs > 0) sfx.tick();
    }
    if (left <= 0) {
      done = true;
      input.disabled = true;
      music.setTension(0);
      sfx.countdown(0);
      opts.onTimeout();
      return;
    }
    raf = requestAnimationFrame(tickTimer);
  };

  const group = prompt.group;
  const el = h('div.screen',
    opts.hud,
    h('section.card.prompt-card',
      h('div.row', { style: { justifyContent: 'space-between' } },
        h('span.chip.prompt-tag', `${GROUP_ICONS[group] || '✨'} ${GROUP_NAMES[group] || 'Prompt'}`),
        opts.deadline ? label : h('span.chip', '∞ untimed')),
      h('h1.prompt-text', prompt.prompt),
      opts.deadline ? timer : null,
      form,
      suggestBox,
      help,
      h('div.round-foot',
        opts.footNote || h('span.faint', { style: { fontSize: '.85rem' } }, h('span.kbd', 'Enter'), ' to submit'),
        opts.onSkip ? h('button.link-btn', { type: 'button', onclick: () => { if (!done) { done = true; cancelAnimationFrame(raf); opts.onSkip(); } } }, 'Skip') : null)));

  music.play('round');
  music.setTension(0);
  // Optional "3, 2, 1, GO" launch before answering opens.
  if (opts.startAt && opts.startAt > Date.now()) {
    input.disabled = true;
    go.disabled = true;
    const num = h('div.launch-num');
    const overlay = h('div.launch', h('div.launch-label', opts.launchLabel || 'Get ready'), num);
    el.querySelector('.prompt-card').append(overlay);
    let shown = null;
    const tickLaunch = () => {
      if (done) return;
      const left = opts.startAt - Date.now();
      if (left <= 0) {
        overlay.classList.add('out');
        setTimeout(() => overlay.remove(), 400);
        input.disabled = false; go.disabled = false; input.focus();
        sfx.countdown(0);
        return;
      }
      const n = Math.ceil(left / 1000);
      if (n !== shown) { shown = n; num.textContent = n; num.classList.remove('pop'); void num.offsetWidth; num.classList.add('pop'); sfx.countdown(n); }
      setTimeout(tickLaunch, 50);
    };
    tickLaunch();
  }
  requestAnimationFrame(() => { if (!input.disabled) input.focus(); tickTimer(); });
  return {
    el,
    destroy() { done = true; cancelAnimationFrame(raf); },
    get done() { return done; },
  };
}

/** The big reveal after a lock-in (or a miss). */
export function resultView({ result, input, reveal, hud, nextLabel = 'Next prompt', onNext, extra, celebrate = true, keepMusic = false }) {
  const t = result ? tierInfo(result.tier) : null;
  const orb = h('div.tier-orb', { class: t ? '' : 'miss', style: t ? { '--c': t.color } : null });
  const pts = h('span', '0');
  const next = onNext ? h('button.btn.primary.block', { onclick: onNext }, nextLabel, ' ', h('span.kbd', { style: { borderColor: 'rgba(0,0,0,.3)', color: '#120b2b' } }, 'Enter')) : null;
  const el = h('div.screen',
    hud,
    h('section.card.result',
      orb,
      t ? h('div.tier-name', { style: { color: t.color } }, t.name) : h('div.tier-name.faint', input === null ? 'Skipped' : 'Out of time'),
      t ? h('div.tier-pts', '+', pts, ' pts') : h('div.tier-pts.faint', '+0 pts'),
      t ? h('div.muted', { style: { fontSize: '.9rem', marginTop: '4px' } }, t.blurb) : null,
      result ? h('div.your-answer', 'You said ', h('b', result.display)) : null,
      result?.corrected ? h('div.corrected', `✎ autocorrected from “${input}”`) : null,
      result?.via === 'surname' ? h('div.corrected', '✓ matched by surname') : null,
      extra || null,
      reveal ? h('div.reveal',
        h('div', h('h4', '🔥 Most people say'), h('div.pills', reveal.top.map((x) => h('span.pill.t1', x)))),
        reveal.deep.length ? h('div', h('h4', '💎 Deep cuts you could have tried'), h('div.pills', reveal.deep.map((x) => h('span.pill.t5', x)))) : null,
        h('div.faint', { style: { fontSize: '.82rem' } }, `${reveal.total.toLocaleString()} accepted answers for this prompt.`)) : null,
      next ? h('div', { style: { marginTop: '22px' } }, next) : null));

  if (!keepMusic) music.play('reveal');
  if (t) {
    countUp(pts, t.points, 700);
    announce(`${t.name}! ${result.display}, plus ${t.points} points.`);
    requestAnimationFrame(() => {
      sfx.tier(result.tier);
      if (celebrate) {
        burst(orb, [t.color, '#ffffff'], 20 + result.tier * 18, 0.7 + result.tier * 0.15);
        if (result.tier === 5) setTimeout(() => confetti(120), 250);
      }
    });
  } else {
    sfx.miss();
    announce(input === null ? 'Skipped.' : 'Out of time.');
  }

  let onKey = null;
  if (next) {
    // Small delay so the Enter that submitted the answer doesn't skip the reveal.
    setTimeout(() => {
      onKey = (e) => { if (e.key === 'Enter' && !e.repeat && document.body.contains(next)) { e.preventDefault(); cleanup(); onNext(); } };
      document.addEventListener('keydown', onKey);
      next.focus();
    }, 450);
  }
  const cleanup = () => { if (onKey) document.removeEventListener('keydown', onKey); onKey = null; };
  next?.addEventListener('click', cleanup);
  return { el, destroy: cleanup };
}

/** Constellation drawing of a run: one star per prompt, brightness = rarity. */
export function constellation(results, seed = 1) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 340, H = 150;
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const n = results.length;
  const pts = results.map((r, i) => ({
    x: 30 + (i / Math.max(1, n - 1)) * (W - 60) + (rnd() - 0.5) * 24,
    y: 25 + rnd() * (H - 50),
    r,
  }));
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'constellation');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Your constellation');
  const defs = document.createElementNS(NS, 'defs');
  defs.innerHTML = '<filter id="glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>';
  svg.append(defs);
  for (let i = 1; i < pts.length; i++) {
    const l = document.createElementNS(NS, 'line');
    Object.entries({ x1: pts[i - 1].x, y1: pts[i - 1].y, x2: pts[i].x, y2: pts[i].y }).forEach(([k, v]) => l.setAttribute(k, v));
    l.style.animationDelay = `${i * 0.12}s`;
    svg.append(l);
  }
  pts.forEach((p, i) => {
    const tier = p.r?.tier || 0;
    const color = tier ? tierInfo(tier).color : '#3a4066';
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'star');
    g.style.animationDelay = `${0.15 + i * 0.12}s`;
    const size = tier ? 3 + tier * 1.6 : 3;
    const path = document.createElementNS(NS, 'path');
    const k = size, q = size * 0.3;
    path.setAttribute('d', `M${p.x} ${p.y - k} L${p.x + q} ${p.y - q} L${p.x + k} ${p.y} L${p.x + q} ${p.y + q} L${p.x} ${p.y + k} L${p.x - q} ${p.y + q} L${p.x - k} ${p.y} L${p.x - q} ${p.y - q}Z`);
    path.setAttribute('fill', color);
    if (tier) path.setAttribute('filter', 'url(#glow)');
    if (!tier) { path.setAttribute('fill', 'none'); path.setAttribute('stroke', color); }
    g.append(path);
    svg.append(g);
  });
  return svg;
}
