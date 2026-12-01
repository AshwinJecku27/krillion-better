// Tiny DOM helpers — no framework needed.

/**
 * h('div.card#id', {onclick, class, style, ...attrs}, ...children)
 * Children may be strings, nodes, arrays, null/false (skipped).
 */
export function h(tag, props, ...children) {
  if (props != null && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  const [, name = 'div', rest = ''] = tag.match(/^([a-z0-9-]*)(.*)$/i);
  const el = document.createElement(name || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'class') el.className += ' ' + v;
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) {
          if (sk.startsWith('--')) el.style.setProperty(sk, sv);
          else el.style[sk] = sv;
        }
      }
      else if (k === 'html') el.innerHTML = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);

export function mount(...nodes) {
  const app = document.getElementById('app');
  app.replaceChildren(...nodes);
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  return app;
}

export function toast(msg, ms = 2600) {
  const box = document.getElementById('toasts');
  const t = h('div.toast', msg);
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
}

export function announce(msg) {
  const live = document.getElementById('live');
  live.textContent = '';
  setTimeout(() => { live.textContent = msg; }, 30);
}

let openModal = null;
export function modal(title, body, { onClose } = {}) {
  closeModal();
  const close = () => closeModal();
  const back = h('div.modal-back', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title, onclick: (e) => { if (e.target === back) close(); } },
    h('div.modal',
      h('div.modal-head', h('h2', title), h('button.icon-btn', { 'aria-label': 'Close', onclick: close }, '✕')),
      body));
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  const prevFocus = document.activeElement;
  back.querySelector('button')?.focus();
  openModal = { back, onKey, onClose, prevFocus };
  return close;
}
export function closeModal() {
  if (!openModal) return;
  const { back, onKey, onClose, prevFocus } = openModal;
  openModal = null;
  document.removeEventListener('keydown', onKey);
  back.remove();
  prevFocus?.focus?.();
  onClose?.();
}

export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function fmtDate(key, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  return new Date(`${key}T12:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
}

/** Animate a number counting up inside `el`. */
export function countUp(el, to, ms = 900, from = 0) {
  const start = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - start) / ms);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(from + (to - from) * eased);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } }, text);
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export const GROUP_ICONS = {
  food: '🍜', animals: '🐾', geo: '🌍', science: '🔬', culture: '🎭', everyday: '🏠', words: '🔤', misc: '✨',
};
export const GROUP_NAMES = {
  food: 'Food & Drink', animals: 'Animals & Nature', geo: 'Geography', science: 'Science', culture: 'Culture', everyday: 'Everyday', words: 'Wordplay', misc: 'Misc',
};
