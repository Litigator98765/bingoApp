'use strict';

const YEAR = 2027;
const FREE = 12;
const app = document.getElementById('app');
let me = null;

/* ---------- helpers ---------- */

// h('div.cls#id', {attrs}, ...children) — children are nodes or strings (always text, never HTML).
function h(tag, attrs, ...children) {
  const [, name, rest = ''] = tag.match(/^([a-z0-9]+)(.*)$/i);
  const el = document.createElement(name);
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

async function api(path, body, method) {
  const opts = { method: method || (body ? 'POST' : 'GET'), headers: {} };
  if (body) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch('/api' + path, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/login')) {
    me = null;
    if (!location.hash.startsWith('#/login')) location.hash = '#/login';
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  notePhotosFull(data.card || data);
  return data;
}

let toastTimer;
function toast(msg, party) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast' + (party ? ' party' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), party ? 3200 : 2200);
}

// replaceChildren() turns null into the text "null", so drop empty slots first.
const present = (nodes) => nodes.filter((n) => n != null && n !== false);

// The app handles scrolling itself. Left to the browser, Safari restores the old scroll
// position on Back while the previous (shorter) page is still showing and the next one is
// loading, which can leave the view scrolled past the end of the page: a blank screen.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
const scrollSpots = new Map(); // history entry key -> where you were on that page
let pageKey = null;
let nextScroll = 0;

// Called by the router on every navigation: remembers where you were on the page you're
// leaving, and picks where to land: back where you were if you've been here, else the top.
function enterPage() {
  if (pageKey) scrollSpots.set(pageKey, window.scrollY);
  if (!history.state || !history.state.key) history.replaceState({ key: Math.random().toString(36).slice(2) }, '');
  pageKey = history.state.key;
  nextScroll = scrollSpots.get(pageKey) || 0;
}

let shownCard = null; // the editable card on screen, if any

function render(...nodes) {
  shownCard = null;
  app.replaceChildren(...present(nodes));
  window.scrollTo(0, nextScroll);
  nextScroll = 0;
}

function setTabs(active) {
  const tabs = document.getElementById('tabs');
  tabs.hidden = !active;
  document.body.classList.toggle('no-tabs', !active);
  for (const a of tabs.querySelectorAll('a')) {
    a.classList.toggle('active', a.dataset.tab === active);
    if (a.dataset.tab === active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

function yearProgress() {
  const el = document.getElementById('year-progress');
  const now = new Date();
  const start = new Date(YEAR, 0, 1);
  const end = new Date(YEAR + 1, 0, 1);
  const day = 86400000;
  if (now < start) {
    const days = Math.ceil((start - now) / day);
    el.textContent = `Starts in ${days} day${days === 1 ? '' : 's'}`;
  } else if (now < end) {
    el.textContent = `Day ${Math.floor((now - start) / day) + 1} of 365`;
  } else {
    el.textContent = 'Final results';
  }
}

// Wraps a form submit: disables the button, shows errors inline.
function onSubmit(fn) {
  return async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const btn = form.querySelector('button[type=submit]');
    const err = form.querySelector('.error');
    if (err) err.textContent = '';
    if (btn) btn.disabled = true;
    try {
      await fn(Object.fromEntries(new FormData(form)), form);
    } catch (ex) {
      if (err) err.textContent = ex.message;
      else toast(ex.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------- auth screens ---------- */

function welcome(title, subtitle) {
  return h('div.welcome', h('img.logo', { src: 'icon.svg', alt: '' }), h('h1', title), h('p.sub', subtitle));
}

function afterSignIn() {
  const code = sessionStorage.getItem('joinCode');
  location.hash = code ? `#/join/${code}` : '#/card';
}

function loginView() {
  setTabs(null);
  render(
    welcome('Bingo 2027', 'Set your goals. Cheer each other on all year.'),
    h('form.card-box', { onsubmit: onSubmit(async (d) => { me = (await api('/login', d)).user; afterSignIn(); }) },
      h('label', { for: 'email' }, 'Email'),
      h('input#email', { name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', required: true, autocapitalize: 'off' }),
      h('label', { for: 'password' }, 'Password'),
      h('input#password', { name: 'password', type: 'password', autocomplete: 'current-password', required: true }),
      h('div.error'),
      h('button.btn', { type: 'submit' }, 'Sign in'),
      h('div.linkrow', h('a', { href: '#/forgot' }, 'Forgot password?'))
    ),
    h('div.linkrow', 'New here? ', h('a', { href: '#/signup' }, 'Create an account'))
  );
}

function signupView() {
  setTabs(null);
  render(
    welcome('Join Bingo 2027', 'Make a card of 24 goals for the year.'),
    h('form.card-box', { onsubmit: onSubmit(async (d) => { me = (await api('/signup', d)).user; afterSignIn(); }) },
      h('label', { for: 'name' }, 'Your name'),
      h('input#name', { name: 'displayName', autocomplete: 'given-name', maxlength: 40, required: true, placeholder: 'What friends call you' }),
      h('label', { for: 'email' }, 'Email'),
      h('input#email', { name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', required: true, autocapitalize: 'off' }),
      h('label', { for: 'password' }, 'Password'),
      h('input#password', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 8, required: true }),
      h('div.hint', 'At least 8 characters.'),
      h('div.error'),
      h('button.btn', { type: 'submit' }, 'Create account')
    ),
    h('div.linkrow', 'Already have an account? ', h('a', { href: '#/login' }, 'Sign in'))
  );
}

function forgotView() {
  setTabs(null);
  const done = h('div');
  render(
    welcome('Forgot password', "Enter your email and we'll send you a link to reset it."),
    h('form.card-box', { onsubmit: onSubmit(async (d) => {
        const res = await api('/forgot-password', d);
        done.replaceChildren(h('div.banner', res.message));
      }) },
      h('label', { for: 'email' }, 'Email'),
      h('input#email', { name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', required: true, autocapitalize: 'off' }),
      h('div.error'),
      h('button.btn', { type: 'submit' }, 'Send reset link')
    ),
    done,
    h('div.linkrow', h('a', { href: '#/login' }, 'Back to sign in'))
  );
}

function resetView(params) {
  setTabs(null);
  const token = params.get('token') || '';
  render(
    welcome('Choose a new password', 'You’ll be signed in right after.'),
    h('form.card-box', { onsubmit: onSubmit(async (d) => {
        me = (await api('/reset-password', { token, password: d.password })).user;
        toast('Password updated');
        afterSignIn();
      }) },
      h('label', { for: 'password' }, 'New password'),
      h('input#password', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 8, required: true }),
      h('div.hint', 'At least 8 characters.'),
      h('div.error'),
      h('button.btn', { type: 'submit' }, 'Save password')
    ),
    h('div.linkrow', h('a', { href: '#/forgot' }, 'Need a new link?'))
  );
}

/* ---------- card ---------- */

function cellFor(card, pos, inLine, onTap) {
  if (pos === FREE) {
    return h('div.cell.free', { 'aria-label': 'Free space' }, h('span', 'FREE'));
  }
  const sq = card.squares.find((s) => s.position === pos);
  const done = sq.progress >= sq.target;
  // On someone else's card a private goal arrives with its text removed.
  const hidden = sq.private && !sq.text;
  const cls = ['cell'];
  if (!sq.text && !hidden) cls.push('empty');
  if (sq.private) cls.push('private');
  if (done) cls.push('done');
  if (inLine) cls.push('inline');
  const status = done ? 'Done' : sq.target > 1 ? `${sq.progress} of ${sq.target}` : 'Not done yet';
  const label = hidden ? `Private goal. ${status}`
    : sq.text ? `${sq.text}${sq.private ? ' (private)' : ''}. ${status}`
    : 'Empty square';
  return h(`button.${cls.join('.')}`, { type: 'button', 'aria-label': label, onclick: () => onTap(sq) },
    !done && sq.target > 1 && sq.progress > 0 ? h('div.fill', { style: `height:${(sq.progress / sq.target) * 100}%` }) : null,
    sq.private && sq.text ? h('span.lock', { 'aria-hidden': 'true' }, 'private') : null,
    photoIcon(sq),
    h('span.txt', hidden ? 'Private' : sq.text || (onTap.editable ? '+ Add goal' : '')),
    sq.target > 1 && !done ? h('span.count', `${sq.progress}/${sq.target}`) : null
  );
}

function gridFor(card, onTap) {
  const inLine = new Set(card.stats.lines.flat());
  return h('div',
    h('div.bingo-letters', ...'BINGO'.split('').map((l) => h('span', l))),
    h('div.grid', ...Array.from({ length: 25 }, (_, pos) => cellFor(card, pos, inLine.has(pos), onTap)))
  );
}

function cardHeader(card, title, extra) {
  return h('div.card-head',
    h('div', h('h1', title), extra),
    h('div.stats', h('b', `${card.stats.completed}`), ' / 24 goals completed', h('br'), plural(card.stats.bingos, 'bingo'))
  );
}

async function myCardView() {
  setTabs('card');
  const { card } = await api('/cards/me');
  drawMyCard(card);
}

// Only shown to people who run cards for family members: Me · Leo · …
function cardSwitcher(card) {
  const profiles = (me && me.profiles) || [];
  if (!profiles.length) return null;
  const choices = [{ id: me.id, name: 'Me', href: '#/card' },
    ...profiles.map((p) => ({ id: p.id, name: p.displayName, href: `#/card/${p.id}` }))];
  return h('nav.card-switch', { 'aria-label': 'Choose a card' }, ...choices.map((c) =>
    h(`a${c.id === card.userId ? '.active' : ''}`, { href: c.href, 'aria-current': c.id === card.userId ? 'page' : null }, c.name)));
}

// The editable view, for your own card or a family card you manage.
function drawMyCard(card, previous) {
  const onTap = (sq) => openSquareSheet(sq, card);
  onTap.editable = true;
  const mine = card.userId === me.id;
  const goalsSet = card.squares.filter((s) => s.text).length;
  render(
    cardSwitcher(card),
    cardHeader(card, mine ? 'My card' : `${card.displayName}’s card`, new Date() < new Date(YEAR, 0, 1) ? shuffleButton(card, goalsSet) : null),
    h('div.bar.big', { style: 'margin-bottom:14px' }, h('div', { style: `width:${(card.stats.completed / 24) * 100}%` })),
    goalsSet < 24
      ? h('div.banner', goalsSet === 0
          ? `Tap any square to add ${mine ? 'your' : `${card.displayName}’s`} first goal. Use a counter for goals like “Read 12 books”.`
          : `${goalsSet} of 24 goals set. Tap an empty square to add more.`)
      : null,
    gridFor(card, onTap),
    h('div.legend',
      h('span', h('i', { style: 'background:var(--green-soft);border:1px solid #9fd2b3' }), 'Done'),
      h('span', h('i', { style: 'background:var(--gold-soft)' }), 'In progress'),
      h('span', h('i', { style: 'border:2px solid var(--gold)' }), 'Bingo line'))
  );
  shownCard = card;
  if (previous && card.stats.bingos > previous.stats.bingos) toast('🎉 BINGO! 🎉', true);
}

// Photos were added to or removed from a goal. Uploads carry on while you use the rest of the app,
// so this only touches the card on screen, and only redraws it when the square's photo icon changes.
function photosChanged(card, position, ids) {
  if (!shownCard || shownCard.userId !== card.userId) return;
  const sq = shownCard.squares.find((s) => s.position === position);
  const iconChanged = !(sq.photos || []).length !== !ids.length;
  sq.photos = ids;
  if (iconChanged) { nextScroll = window.scrollY; drawMyCard(shownCard); }
}

function shuffleButton(card, goalsSet) {
  return h('button.btn.secondary.small.shuffle', { type: 'button', onclick: async (e) => {
    if (goalsSet < 2) { toast('Add at least 2 goals, then you can randomize them.'); return; }
    if (photosUploading(card)) { toast('Your photos are still uploading. Randomize when they’re done.'); return; }
    if (card.stats.completed > 0 && !confirm('Shuffle the goals into new squares? Progress stays with each goal, but your bingo lines may change.')) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const { card: next } = await api(`/cards/${card.userId}/shuffle`, {});
      drawMyCard(next, card);
      toast('Card randomized');
    } catch (err) { toast(err.message); btn.disabled = false; }
  } }, 'Randomize card');
}

function closeSheet() {
  document.getElementById('sheet').hidden = true;
  document.getElementById('sheet-backdrop').hidden = true;
}
function openSheet(...children) {
  const sheet = document.getElementById('sheet');
  const close = h('button.sheet-close', { type: 'button', 'aria-label': 'Close', onclick: closeSheet }, '×');
  sheet.replaceChildren(h('div.sheet-top', close), ...present(children));
  sheet.hidden = false;
  document.getElementById('sheet-backdrop').hidden = false;
}
document.getElementById('sheet-backdrop').addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

async function updateProgress(sq, card, body) {
  try {
    const { card: next } = await api(`/cards/${card.userId}/squares/${sq.position}/progress`, body);
    const nsq = next.squares.find((s) => s.position === sq.position);
    if (nsq.progress >= nsq.target && sq.progress < sq.target) toast('Goal complete! ✓');
    drawMyCard(next, card);
    if (nsq.target > 1 && !document.getElementById('sheet').hidden) openSquareSheet(nsq, next);
    else closeSheet();
  } catch (e) {
    toast(e.message);
  }
}

function openSquareSheet(sq, card) {
  const done = sq.progress >= sq.target;
  const counter = h('input', { type: 'checkbox', checked: sq.target > 1, 'aria-label': 'Counter goal' });
  const targetInput = h('input', { name: 'target', type: 'number', inputmode: 'numeric', min: 2, max: 1000, value: sq.target > 1 ? sq.target : 10 });
  const targetRow = h('div', { hidden: sq.target <= 1 },
    h('label', 'How many?'),
    h('div.target-row', targetInput, h('span.hint', 'e.g. 12 books, 50 workouts')));
  counter.addEventListener('change', () => { targetRow.hidden = !counter.checked; });
  const privateBox = h('input', { type: 'checkbox', checked: !!sq.private, 'aria-label': 'Private goal' });

  const editForm = h('form', { onsubmit: onSubmit(async (d) => {
      if (!d.text.trim()) throw new Error('Please type a goal.');
      const target = counter.checked ? Number(targetInput.value) : 1;
      const { card: next } = await api(`/cards/${card.userId}/squares/${sq.position}`, { text: d.text, target, private: privateBox.checked }, 'PUT');
      drawMyCard(next, card);
      closeSheet();
      toast('Goal saved');
    }) },
    h('label', { for: 'goal' }, 'Goal'),
    h('textarea#goal', { name: 'text', maxlength: 80, required: true, placeholder: 'e.g. Run a 5K', enterkeyhint: 'done' }, sq.text),
    h('label.toggle-row', h('span', 'Track a number', h('div.hint', 'For goals you count up to')), counter),
    targetRow,
    h('label.toggle-row', h('span', 'Private goal', h('div.hint', 'Others see that it’s there and whether it’s done, but not what it says')), privateBox),
    h('div.error'),
    h('button.btn', { type: 'submit' }, 'Save goal')
  );

  let progressPart = null;
  if (sq.text) {
    if (sq.target > 1) {
      progressPart = h('div',
        h('div.stepper',
          h('button', { type: 'button', 'aria-label': 'Minus one', disabled: sq.progress <= 0, onclick: () => updateProgress(sq, card, { delta: -1 }) }, '−'),
          h('div.val', `${sq.progress}`, h('small', `of ${sq.target}`)),
          h('button.plus', { type: 'button', 'aria-label': 'Plus one', disabled: done, onclick: () => updateProgress(sq, card, { delta: 1 }) }, '+')
        ),
        h('div.bar.big', h('div', { style: `width:${(sq.progress / sq.target) * 100}%` })),
        done ? h('p.center', '✓ Done! Nice work.') : null
      );
    } else {
      progressPart = done
        ? h('button.btn.secondary', { type: 'button', onclick: () => updateProgress(sq, card, { done: false }) }, 'Mark as not done')
        : h('button.btn.green', { type: 'button', onclick: () => updateProgress(sq, card, { done: true }) }, '✓ Mark done');
    }
  }

  openSheet(
    sq.text ? h('div.goal-text', sq.text) : h('h3', 'Add a goal'),
    sq.private && sq.text ? h('p.hint', { style: 'margin-top:-8px' }, 'Private: only you can see what this says') : null,
    progressPart,
    sq.text ? photoSection(sq, card, { editable: true, onChange: (ids) => photosChanged(card, sq.position, ids) }) : null,
    sq.text ? h('div.divider') : null,
    sq.text ? h('details', h('summary', { style: 'min-height:44px;display:flex;align-items:center;font-weight:600;cursor:pointer' }, 'Edit goal'), editForm) : editForm
  );
  if (!sq.text) setTimeout(() => document.getElementById('goal')?.focus(), 50);
}

async function memberCardView(userId) {
  setTabs('groups');
  // replace, not a new history entry, so Back from your card doesn't land here and bounce again
  if (me && Number(userId) === me.id) { location.replace('#/card'); return; }
  const { card } = await api(`/cards/${encodeURIComponent(userId)}`);
  if (card.editable) { setTabs('card'); drawMyCard(card); return; } // a family card you manage
  const onTap = (sq) => {
    const hidden = sq.private && !sq.text;
    if (!sq.text && !hidden) return;
    const done = sq.progress >= sq.target;
    openSheet(
      h('div.goal-text', hidden ? 'Private goal' : sq.text),
      hidden ? h('p.hint', { style: 'margin-top:-8px' }, `${card.displayName} is keeping this one to themselves.`) : null,
      sq.target > 1
        ? h('div', h('p', `${sq.progress} of ${sq.target}`), h('div.bar.big', h('div', { style: `width:${(sq.progress / sq.target) * 100}%` })))
        : null,
      h('p', done ? `✓ ${card.displayName} did it!` : 'Not done yet'),
      hidden ? null : photoSection(sq, card),
      h('button.btn.secondary', { type: 'button', onclick: closeSheet }, 'Close')
    );
  };
  render(
    h('a.back', { href: '#/groups', onclick: (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } } }, '‹ Back'),
    cardHeader(card, `${card.displayName}’s card`),
    h('div.bar.big', { style: 'margin-bottom:14px' }, h('div', { style: `width:${(card.stats.completed / 24) * 100}%` })),
    h('div.readonly', gridFor(card, onTap))
  );
}

/* ---------- groups ---------- */

async function groupsView() {
  setTabs('groups');
  const { everyone, groups } = await api('/groups');
  render(
    h('h1', 'Groups'),
    h('p.sub', 'Make a group for family, another for friends. You use the same card in all of them.'),
    h('a.item.everyone', { href: `#/group/${everyone.id}` },
      h('span.globe', { 'aria-hidden': 'true' }, '🌍'),
      h('div.grow', h('div.name', everyone.name), h('div.meta', { style: 'margin-bottom:0' }, `All of Bingo ${YEAR} · ${plural(everyone.memberCount, 'member')}`)),
      h('span.chev', '›')),
    groups.length
      ? h('div.list', ...groups.map((g) =>
          h('a.item', { href: `#/group/${g.id}` },
            h('div.grow', h('div.name', g.name), h('div.meta', { style: 'margin-bottom:0' }, plural(g.memberCount, 'member'))),
            h('span.chev', '›'))))
      : h('div.banner', 'You’re not in any groups yet. Create one below, or join with a code someone sent you.'),
    h('h2', 'Create a group'),
    h('form.card-box', { onsubmit: onSubmit(async (d) => {
        const { group } = await api('/groups', d);
        location.hash = `#/group/${group.id}`;
      }) },
      h('label', { for: 'gname' }, 'Group name'),
      h('input#gname', { name: 'name', maxlength: 50, required: true, placeholder: 'e.g. The Millers' }),
      h('div.error'),
      h('button.btn', { type: 'submit' }, 'Create group')
    ),
    h('h2', 'Join a group'),
    h('form.card-box', { onsubmit: onSubmit(async (d) => {
        const { group } = await api('/groups/join', d);
        toast(`You joined ${group.name}!`);
        location.hash = `#/group/${group.id}`;
      }) },
      h('label', { for: 'gcode' }, 'Invite code'),
      h('input#gcode', { name: 'code', required: true, maxlength: 6, autocapitalize: 'characters', autocomplete: 'off', placeholder: 'ABC234', style: 'text-transform:uppercase;letter-spacing:.15em' }),
      h('div.error'),
      h('button.btn.secondary', { type: 'submit' }, 'Join')
    )
  );
}

function miniCard(stats) {
  const done = new Set(stats.donePositions);
  const lines = new Set(stats.lines.flat());
  return h('div.mini', { 'aria-hidden': 'true' }, ...Array.from({ length: 25 }, (_, p) =>
    h(p === FREE ? 'i.free' : lines.has(p) ? 'i.line' : done.has(p) ? 'i.on' : 'i')));
}

async function groupView(id) {
  setTabs('groups');
  const { group } = await api(`/groups/${encodeURIComponent(id)}`);
  const link = `${location.origin}/#/join/${group.inviteCode}`;
  const share = async () => {
    const text = `Join my ${YEAR} goal bingo group "${group.name}"!`;
    if (navigator.share) {
      try { await navigator.share({ title: `Bingo ${YEAR}`, text, url: link }); } catch { /* cancelled */ }
    } else {
      await navigator.clipboard.writeText(`${text} ${link}`);
      toast('Invite link copied');
    }
  };
  const medals = ['🥇', '🥈', '🥉'];
  render(
    h('a.back', { href: '#/groups' }, '‹ Groups'),
    h('h1', group.global ? `🌍 ${group.name}` : group.name),
    group.global ? h('p.sub', 'Everyone playing this year is here. Tap anyone to see their card. Private goals stay hidden.') : h('div.invite',
      h('div', h('small', 'Invite code'), h('div.code', group.inviteCode)),
      h('button.btn.gold.small', { type: 'button', onclick: share }, 'Invite')),
    h('div.list', ...group.members.map((m) => {
      const s = m.stats;
      return h(`a.item${me && m.userId === me.id ? '.mine' : ''}`, { href: `#/card/${m.userId}` },
        h(`div.rank${m.rank > 3 ? '.num' : ''}`, m.rank <= 3 && s.completed > 0 ? medals[m.rank - 1] : String(m.rank)),
        h('div.grow',
          h('div.name', m.displayName, me && m.userId === me.id ? h('span.me-tag', 'you') : null),
          h('div.meta', `${s.completed} / 24 goals completed`, s.bingos ? ` · ${plural(s.bingos, 'bingo')}` : ''),
          h('div.bar', h('div', { style: `width:${(s.completed / 24) * 100}%` }))),
        miniCard(s));
    })),
    !group.global && group.members.length === 1 ? h('div.banner', { style: 'margin-top:14px' }, 'It’s just you so far. Tap Invite to send the link to family or friends.') : null,
    group.global ? null : h('button.btn.danger', { type: 'button', style: 'margin-top:28px', onclick: async () => {
      if (!confirm(`Leave ${group.name}? Your card stays, but you won’t be in this group’s rankings anymore.`)) return;
      await api(`/groups/${group.id}/leave`, {});
      location.hash = '#/groups';
    } }, 'Leave group')
  );
}

async function joinView(code) {
  if (!me) {
    sessionStorage.setItem('joinCode', code);
    setTabs(null);
    render(
      welcome('You’re invited!', `Sign up or sign in to join the group and share your ${YEAR} bingo card.`),
      h('a.btn', { href: '#/signup' }, 'Create an account'),
      h('a.btn.secondary', { href: '#/login' }, 'I already have an account')
    );
    return;
  }
  sessionStorage.removeItem('joinCode');
  try {
    const { group } = await api('/groups/join', { code });
    toast(`You joined ${group.name}!`);
    location.replace(`#/group/${group.id}`);
  } catch (e) {
    toast(e.message);
    location.replace('#/groups');
  }
}

/* ---------- account ---------- */

// Cards for people without their own login (e.g. a child). You fill them in; they're in all your groups.
function familySection() {
  const profiles = me.profiles || [];
  const refresh = (list) => { me.profiles = list; accountView(); };
  return h('div.card-box',
    h('strong', 'Cards for family'),
    h('p.hint', 'Run a card for someone without their own login, like a child. You fill it in, and they’re in all your groups, including Everyone.'),
    profiles.length
      ? h('div.family-list', ...profiles.map((p) =>
          h('div.family-row',
            h('a.family-name', { href: `#/card/${p.id}` }, p.displayName),
            h('button.btn.secondary.small', { type: 'button', onclick: async () => {
              const name = prompt('New name', p.displayName);
              if (name == null || !name.trim() || name.trim() === p.displayName) return;
              try { refresh((await api(`/profiles/${p.id}`, { displayName: name }, 'PUT')).profiles); toast('Name updated'); }
              catch (e) { toast(e.message); }
            } }, 'Rename'),
            h('button.btn.danger.small', { type: 'button', onclick: async () => {
              if (!confirm(`Remove ${p.displayName}’s card? Their goals and progress will be deleted for good.`)) return;
              try { refresh((await api(`/profiles/${p.id}`, {}, 'DELETE')).profiles); toast('Card removed'); }
              catch (e) { toast(e.message); }
            } }, 'Remove'))))
      : null,
    h('form', { onsubmit: onSubmit(async (d, form) => {
        const res = await api('/profiles', d);
        me.profiles = res.profiles;
        form.reset();
        toast(`Added ${res.profile.displayName}’s card`);
        location.hash = `#/card/${res.profile.id}`;
      }) },
      h('label', { for: 'pname' }, 'Add a card for someone'),
      h('div.row',
        h('input#pname', { name: 'displayName', maxlength: 40, required: true, placeholder: 'Their name', autocomplete: 'off' }),
        h('button.btn.small', { type: 'submit', style: 'flex:none;min-height:48px' }, 'Add')),
      h('div.error'))
  );
}

function accountView() {
  setTabs('account');
  render(
    h('h1', 'Account'),
    h('p.sub', me.email),
    h('form.card-box', { onsubmit: onSubmit(async (d) => {
        me = (await api('/me', d, 'PUT')).user;
        toast('Name updated');
      }) },
      h('label', { for: 'name' }, 'Your name'),
      h('input#name', { name: 'displayName', maxlength: 40, required: true, value: me.displayName }),
      h('div.error'),
      h('button.btn', { type: 'submit' }, 'Save')
    ),
    familySection(),
    h('div.card-box',
      h('strong', 'Add to your home screen'),
      h('p.hint', 'iPhone: tap Share, then “Add to Home Screen”. Android: tap ⋮, then “Add to Home screen”. It opens like an app.')),
    h('button.btn.danger', { type: 'button', onclick: async () => {
      await api('/logout', {});
      me = null;
      location.hash = '#/login';
    } }, 'Sign out')
  );
}

/* ---------- router ---------- */

const publicRoutes = ['login', 'signup', 'forgot', 'reset', 'join'];

async function route() {
  closeSheet();
  enterPage();
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [page, arg] = path.split('/');
  const params = new URLSearchParams(query || '');

  if (!me && !publicRoutes.includes(page)) { location.replace('#/login'); return; }
  if (me && ['login', 'signup'].includes(page)) { location.replace('#/card'); return; }

  try {
    switch (page) {
      case 'login': return loginView();
      case 'signup': return signupView();
      case 'forgot': return forgotView();
      case 'reset': return resetView(params);
      case 'join': return await joinView(arg);
      case 'groups': return await groupsView();
      case 'group': return await groupView(arg);
      case 'card': return arg ? await memberCardView(arg) : await myCardView();
      case 'account': return accountView();
      default: location.replace('#/card');
    }
  } catch (e) {
    render(h('div.banner', e.message), h('a.btn.secondary', { href: '#/card' }, 'Go to my card'));
  }
}

(async function start() {
  yearProgress();
  try { me = (await api('/me')).user; } catch { me = null; }
  window.addEventListener('hashchange', route);
  route();
})();
