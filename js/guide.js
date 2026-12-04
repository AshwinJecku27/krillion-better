// The Field Guide: every rule in one place, in plain words.
import { h, modal, closeModal } from './ui.js';
import { TIERS } from './engine.js';
import { xpForLevel, AVATARS, MISSION_BONUS } from './progress.js';

const TABS = [
  ['basics', '✦ Basics'],
  ['party', '🎉 Star Party'],
  ['blitz', '⚡ Blitz'],
  ['progress', '🏅 Levels'],
];

const tierTable = () => h('div.tier-table', TIERS.map((t) => h('div.tier-row',
  h('span.dot', { style: { background: t.color, boxShadow: `0 0 10px ${t.color}` } }),
  h('div', h('b', t.name), h('div.muted', { style: { fontSize: '.85rem' } }, t.blurb)),
  h('b', { style: { color: t.color } }, `+${t.points}`))));

const rule = (icon, title, text, cls = '') => h('div.rule', { class: cls }, h('span.rule-ico', icon), h('div', h('b', title), h('p', text)));

export const POWER_INFO = {
  boost: { icon: '🚀', name: 'Boost', effect: '×2 points', long: 'Doubles everything you score this round, including the final-round bonus. Best saved for a prompt you know well.' },
  shield: { icon: '🛡️', name: 'Shield', effect: 'No halving', long: 'If someone gives the same answer as you this round, you still get full points. They still get halved.' },
};

function body(tab, opts) {
  switch (tab) {
    case 'party': return h('div.guide-body',
      h('p.lead', 'Everyone answers the same prompt at the same time. Rarer answers score more — but if two of you say the same thing, you both get half.'),
      h('div.rules',
        rule('⚡', 'Matching = half points', 'Give the same answer as another player and you each get 50%. Think of what others won’t say.'),
        rule('🚀', 'Boost · 1 per game', POWER_INFO.boost.long, 'boost'),
        rule('🛡️', 'Shield · 1 per game', POWER_INFO.shield.long, 'shield'),
        rule('⏱', 'Power-up timing', 'Fire a power-up any time during a round before you lock in your answer. Only one per round.'),
        rule('🏁', 'Speed bonus · +10', 'The first player to lock in a valid answer each round gets +10 on top.'),
        rule('🌟', 'Final round · ×2', 'All points in the last round are doubled. A big comeback is always possible.'),
        rule('🗳️', 'Vote kick', 'Anyone can start a 30-second vote to remove a player. It passes with a majority of the other players.')),
      h('p.faint.small-print', 'The host can switch power-ups, the final-round double and the speed bonus on or off in the lobby. Up to 12 players per party.'));
    case 'blitz': return h('div.guide-body',
      h('p.lead', '60 seconds. Endless prompts. Every answer in a row raises your multiplier.'),
      h('div.ladder', [1, 2, 3, 4, 5].map((n) => h('div.rung', h('b', `×${(1 + 0.5 * (n - 1)).toFixed(1)}`), h('small', n === 5 ? '5+ in a row' : `${n} in a row`)))),
      h('div.rules',
        rule('🔗', 'Combo', 'Each answer you land adds to your combo. The multiplier caps at ×3.0 from your 5th answer in a row.'),
        rule('⏭️', 'Skipping', 'Stuck? Skip to a new prompt — but your combo resets to ×1.0.'),
        rule('🏆', 'Personal best', 'Your best Blitz score is saved and shown on the leaderboard.')));
    case 'progress': return h('div.guide-body',
      h('p.lead', 'Everything you play earns XP. Level up to unlock avatars and titles.'),
      h('div.rules',
        rule('🌌', 'Daily Sky', 'XP equal to your score, plus 50 for finishing.'),
        rule('🎉', 'Star Party', 'Half your score, plus 150 for a win or 50 for playing.'),
        rule('⚡', 'Blitz', 'A quarter of your score, plus 20.'),
        rule('🎯', 'Daily missions', `Three new missions every day, each worth XP. Clear all three for a +${MISSION_BONUS} bonus.`),
        rule('🏅', 'Achievements', '24 to collect. Some unlock special avatars.')),
      h('div.level-strip', [2, 5, 10, 20, 30].map((l) => h('div', h('b', `Lv ${l}`), h('small', `${xpForLevel(l).toLocaleString()} XP`), h('span', AVATARS.find(([, lv]) => lv === l)?.[0] || '✦')))));
    default: return h('div.guide-body',
      h('p.lead', h('b', 'Name something nobody else will.'), ` Each prompt (like “Name a fruit”) takes one answer. The rarer it is, the more it’s worth.`),
      tierTable(),
      h('div.rules',
        rule('🌍', 'Daily Sky', `7 prompts, ${opts.seconds || 25} seconds each. Same puzzle for everyone; a new one every day at midnight UTC. Keep your 🔥 streak going.`),
        rule('✎', 'Typos', 'We’ll ask “Did you mean…?” — press Enter to accept. Not on our list? Keep trying until time runs out.'),
        rule('⏭️', 'Skipping', 'You can skip a prompt, but it scores 0.')));
  }
}

/** Open the guide on a tab. `after` runs when it closes (first-time help). */
export function openGuide(tab = 'basics', { after, seconds } = {}) {
  const tabs = h('div.seg.guide-tabs', { role: 'tablist' });
  const holder = h('div');
  const show = (t) => {
    tabs.replaceChildren(...TABS.map(([id, label]) => h('button', { role: 'tab', type: 'button', class: id === t ? 'on' : '', 'aria-selected': String(id === t), onclick: () => show(id) }, label)));
    holder.replaceChildren(body(t, { seconds }));
  };
  show(tab);
  modal('Field Guide', h('div.guide', tabs, holder,
    h('button.btn.primary.block', { style: { marginTop: '16px' }, onclick: () => closeModal() }, after ? 'Let’s go ✦' : 'Got it')), { onClose: after });
}

/** A small round "?" that opens the guide on a tab. */
export const helpDot = (tab, label = 'How this works') => h('button.help-dot', { type: 'button', title: label, 'aria-label': label, onclick: (e) => { e.stopPropagation(); openGuide(tab); } }, '?');
