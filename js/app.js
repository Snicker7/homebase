// ES module: the browser loads this with <script type="module">.
import { api, checkup, requestLogin, verifyLoginCode, getSession, signOut, onAuthChange, configured } from './api.js';
import { $, esc, money, banner, storageWritable, denverToday } from './util.js';
import { renderInbox, refreshInboxCount, wireInboxTabs } from './inbox.js';
import { renderAccounts } from './bank.js';
import { renderNotifications, registerWorker } from './push.js';
import { renderBudget } from './reports.js';
import { renderCalendar } from './calendar.js';

/* ── tiny helpers ───────────────────────────────────────────────────────── */
// Mirrors the backend's slugify so the UI can detect duplicate category ids.
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/* Mirrors of backend period helpers (engine.js) — keep in sync. */
const shiftDays = (dateStr, n) => {
  const p = String(dateStr).split('-');
  const d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
  d.setUTCDate(d.getUTCDate() + n);
  // Bare "Invalid time value" in a banner names neither the value nor the walk.
  if (isNaN(d.getTime())) throw new Error('shiftDays("' + dateStr + '", ' + n + '): expected a YYYY-MM-DD date');
  return d.toISOString().slice(0, 10);
};
const isoWeek = (dateStr) => {
  const p = dateStr.split('-');
  const d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return d.getUTCFullYear() + '-W' + ('0' + weekNo).slice(-2);
};
const weekKeyMonday = (weekKey) => {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!m) return weekKey;
  const jan4 = m[1] + '-01-04';
  const dow = new Date(jan4 + 'T00:00:00Z').getUTCDay() || 7;
  return shiftDays(shiftDays(jan4, -(dow - 1)), (Number(m[2]) - 1) * 7);
};
// Shown when a category call returns ok but no categories array — the tell-tale
// of the frontend talking to an old/wrong backend deployment.
const STALE_BACKEND_MSG =
  '⚠️ The backend didn\'t return category data — the app may be pointed at an old deployment. Check SUPABASE_URL in js/config.js and redeploy.';

// A second tap while a save is in flight double-records the period, or surfaces
// the backend's raw "already recorded" error over a save that actually worked.
let inFlight = false;
const setBusy = (busy) => {
  inFlight = busy;
  document.querySelectorAll('#catCards button, #choreCards button, #ledger button').forEach((b) => { b.disabled = busy; });
};

// The wallet counts to its new value rather than jumping, so a payout reads
// as money arriving.
let walletShown = null; // null until the first render, which snaps
let walletAnim = 0;
function setWallet(n) {
  const el = $('wallet');
  const to = Number(n) || 0;
  $('stripMe').classList.toggle('negative', to < 0);
  const from = walletShown;
  cancelAnimationFrame(walletAnim);
  if (from === null || Math.abs(to - from) < 0.005 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    walletShown = to; el.textContent = money(to); return;
  }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 450);
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = money(from + (to - from) * eased);
    if (k < 1) walletAnim = requestAnimationFrame(step); else walletShown = to;
  };
  walletAnim = requestAnimationFrame(step);
}
// Cached state is on screen while the fresh copy loads: dim the wallet a touch.
function setUpdating(on) {
  $('stripMe').classList.toggle('updating', !!on);
}

function setView(name) {
  ['loginView', 'checkinView', 'dashView', 'adminView', 'inboxView', 'accountsView', 'notifyView', 'budgetView', 'calendarView'].forEach((v) => ($(v).hidden = true));
  $({ login: 'loginView', checkin: 'checkinView', dash: 'dashView', admin: 'adminView', inbox: 'inboxView', accounts: 'accountsView', notify: 'notifyView', budget: 'budgetView', calendar: 'calendarView' }[name]).hidden = false;
  $('loginBrand').hidden = name !== 'login';
  // The strip and the tabs are the shell: present on every signed-in screen.
  $('navMenu').hidden = !SIGNED_IN;
  $('strip').hidden = !SIGNED_IN;
  $('moreMenu').open = false;
  const tab = { dash: 'navDash', admin: null, inbox: 'navInbox', accounts: null, notify: null, budget: 'navBudget', calendar: 'navCalendar' }[name];
  ['navDash', 'navInbox', 'navBudget', 'navCalendar'].forEach((id) => {
    if (id === tab) $(id).setAttribute('aria-current', 'page'); else $(id).removeAttribute('aria-current');
  });
  if (SIGNED_IN && walletShown === null) paintStripFromCache();
}

// The strip paints from the last dashboard fetch until this screen's own
// state call lands, so a deep link to the Inbox still shows the wallets.
function paintStripFromCache() {
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem('hb_state') || 'null'); } catch { /* ignore */ }
  if (cached && cached.ok) { renderStrip(cached); return; }
  // Nothing fetched yet on this browser: say so rather than show a zero balance.
  $('wallet').textContent = '—';
  $('tally').textContent = 'Open Home to load your wallet.';
}

// #/inbox, #/accounts, #/budget(/history|/months) and #/calendar(/week|/agenda|/month|/day|/rules) are screens; anything else is the dashboard.
async function route() {
  if (!SIGNED_IN) { setView('login'); return; }
  const h = location.hash;
  if (h === '#/inbox') { setView('inbox'); await renderInbox(); return; }
  if (h === '#/accounts') { setView('accounts'); await renderAccounts(); return; }
  if (h === '#/notifications') { setView('notify'); await renderNotifications(); return; }
  if (h === '#/budget') { setView('budget'); await renderBudget('month'); return; }
  if (h === '#/budget/history') { setView('budget'); await renderBudget('history'); return; }
  if (h === '#/budget/months') { setView('budget'); await renderBudget('months'); return; }
  if (h === '#/calendar') { setView('calendar'); await renderCalendar('week'); return; }
  if (h.startsWith('#/calendar/week/')) { setView('calendar'); await renderCalendar('week', h.slice(16)); return; }
  if (h === '#/calendar/rules') { setView('calendar'); await renderCalendar('rules'); return; }
  if (h === '#/calendar/agenda') { setView('calendar'); await renderCalendar('agenda'); return; }
  if (h.startsWith('#/calendar/month')) { setView('calendar'); await renderCalendar('month', h.slice(17)); return; }
  if (h.startsWith('#/calendar/day/')) { setView('calendar'); await renderCalendar('day', h.slice(15)); return; }
  await showDashboard();
}

// Last-rendered category list, so the admin form can guard against duplicate ids.
let CAT_LIST = [];
// Named in the joint-claim banner.
let PARTNER_NAME = 'your partner';
// Mirrors the Supabase session so setView can show/hide the logout button
// without an await.
let SIGNED_IN = false;

/* ── rendering ──────────────────────────────────────────────────────────────*/
function render(r) {
  renderStrip(r);
  renderCatCards(r.cats || []);
  PARTNER_NAME = (r.partner && r.partner.name) || 'your partner';
  renderChoreCards(r.chores || [], r.pauseUntil || '', r.user);
  renderLedger(r.ledger || []);
  refreshInboxCount().catch(() => {});
}

function renderStrip(r) {
  $('whoami').textContent = r.name || r.user || '';
  $('moreWho').textContent = r.user || '';
  setWallet(r.wallet);
  renderPartner(r.partner);
  renderTally(r.ledger || []);
}

function renderPartner(p) {
  const card = $('partnerCard');
  $('giveBlock').hidden = !p;
  if (!p) { card.hidden = true; return; }
  card.hidden = false;
  $('giveTo').textContent = p.name || 'your partner';
  $('partnerName').textContent = p.name || 'Partner';
  $('partnerWallet').textContent = money(p.wallet);
}

// Today's movement under the balance: what came in and what went out, from
// the recent lines the state call already carries.
function renderTally(rows) {
  const today = denverToday();
  let inn = 0, out = 0;
  rows.forEach((e) => {
    if (rowDay(e) !== today) return;
    const v = signedAmount(e);
    if (v > 0) inn += v; else out -= v;
  });
  const el = $('tally');
  if (!inn && !out) { el.textContent = 'Nothing has moved yet today.'; return; }
  el.innerHTML = 'Today ' +
    (inn ? '<span class="num plus">+' + money(inn) + '</span>' : '') +
    (inn && out ? ' <span class="dim">·</span> ' : '') +
    (out ? '<span class="num minus">−' + money(out) + '</span>' : '');
}

// Which day a ledger line belongs to: the day it happened, in Denver.
function rowDay(e) {
  if (e.timestamp) {
    const d = new Date(e.timestamp);
    if (!isNaN(d.getTime())) return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(d);
  }
  return String(e.periodKey || '');
}
// A line's effect on the wallet, signed. Spends and card rows carry the amount
// that left as a positive number.
function signedAmount(e) {
  const n = Number(e.amount) || 0;
  return (e.type === 'spend' || e.type === 'card') ? -n : n;
}

/* ── habit cards ────────────────────────────────────────────────────────── */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const localToday = () => {
  const d = new Date();
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
};
// "2026-09-08" → "Mon, Sep 8"; "2026-W37" → "Week 37"; anything else unchanged.
function periodLabel(key) {
  const k = String(key || '');
  const w = /^(\d{4})-W(\d{2})$/.exec(k);
  if (w) return 'Week ' + Number(w[2]);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k);
  if (!m) return k;
  if (k === localToday()) return 'Today';
  if (k === shiftDays(localToday(), -1)) return 'Yesterday';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return DAYS[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate();
}

// One in-place question per card or feed row: the action row hides, the
// question shows, and Cancel puts things back. No browser dialogs.
function askInline(host, text, yesLabel, danger, onYes) {
  const ask = host.querySelector('.ask');
  const rows = host.querySelectorAll('.actions, .status');
  ask.querySelector('.ask-text').textContent = text;
  const yes = ask.querySelector('[data-yes]');
  yes.textContent = yesLabel;
  yes.className = danger ? 'danger' : 'ok';
  const close = () => { ask.hidden = true; rows.forEach((r) => { r.hidden = r.dataset.wasHidden === '1'; }); };
  rows.forEach((r) => { r.dataset.wasHidden = r.hidden ? '1' : '0'; r.hidden = true; });
  ask.hidden = false;
  yes.onclick = () => { close(); onYes(yes); };
  ask.querySelector('[data-no]').onclick = close;
}

// Surfaces a failure where the tap happened rather than at the top of the page.
function cardError(host, msg) {
  const el = host.querySelector('.inline-err');
  if (!el) { banner(msg, true); return; }
  el.textContent = msg;
  el.hidden = !msg;
}

function renderCatCards(cats) {
  const wrap = $('catCards');
  wrap.innerHTML = '';
  if (!cats.length) {
    wrap.innerHTML = '<p class="muted block-empty">No habits yet. Add one under More → Categories.</p>';
    return;
  }
  cats.forEach((c) => {
    const card = document.createElement('article');
    card.className = 'entry habit';
    const label = (c.emoji ? c.emoji + ' ' : '') + c.name;
    // A nightly habit is answered the morning after, keyed by the date the
    // night began, so "yesterday" reads as "last night" on the card.
    const nightly = c.cadence !== 'weekly';
    const rawPeriod = periodLabel(c.nextPeriodKey);
    const period = nightly && rawPeriod === 'Yesterday' ? 'last night' : rawPeriod;
    const freezes = Number(c.freezeAvailable) || 0;
    const recorded = c.recordedResult;
    // The stake sentence answers both taps: what a yes pays, what a no costs.
    const miss = freezes ? 'a miss uses a freeze' : 'a miss resets the streak';
    card.innerHTML =
      '<div class="entry-head">' +
      '<span class="entry-glyph">' + esc(c.emoji || '✦') + '</span>' +
      '<div class="entry-main"><span class="entry-name">' + esc(c.name) + '</span>' +
      '<span class="entry-sub">' + (nightly ? 'Nightly' : 'Weekly') + ' · ' + esc(period) +
      (freezes ? ' · ❄️ ' + freezes + ' left' : ' · <span class="dim">no freezes left</span>') + '</span></div>' +
      '<span class="streak" title="Current streak"><span class="flame">🔥</span>' + Number(c.streak || 0) + '</span>' +
      '</div>' +
      '<p class="stake"><b class="num">' + money(c.potential) + '</b> if you did it <span class="dim">·</span> ' +
      '<span class="' + (freezes ? 'dim' : 'risk') + '">' + miss + '</span></p>' +
      '<div class="actions" data-mode="record"' + (recorded ? ' hidden' : '') + '>' +
      '<button class="ok" data-result="on_time">Did it</button>' +
      '<button class="danger" data-result="missed">Missed</button>' +
      '</div>' +
      '<div class="status ' + (recorded === 'on_time' ? 'good' : 'bad') + '"' + (recorded ? '' : ' hidden') + '>' +
      '<span class="status-text">' + (recorded === 'on_time' ? '✅ Done' : '❌ Missed') + ' · ' + esc(period) + '</span>' +
      '<button class="link-btn" data-change>Change</button>' +
      '</div>' +
      '<div class="ask" hidden><p class="ask-text"></p>' +
      '<div class="ask-btns"><button class="ghost" data-no>Cancel</button><button data-yes>Yes</button></div></div>' +
      '<p class="inline-err" hidden></p>' +
      (recorded ? '<p class="hmeta">Next opens ' + (nightly ? 'at midnight' : 'Monday') + '</p>' : '') +
      '<details class="more"><summary>More</summary>' +
      (c.notes ? '<p class="notes-text">' + esc(c.notes) + '</p>' : '') +
      '<div class="fix-past">' +
      '<p class="fix-title">Fix a past ' + (c.cadence === 'weekly' ? 'week' : 'night') + '</p>' +
      '<div class="row fix-row">' +
      (c.cadence === 'weekly'
        ? '<select class="fix-picker"></select>'
        : '<input class="fix-picker" type="date" value="' + esc(c.nextPeriodKey || '') +
          '" max="' + esc(c.nextPeriodKey || '') + '" />') +
      '</div>' +
      '<div class="row fix-btns">' +
      '<button class="ok" data-fix="on_time">Did it</button>' +
      '<button class="danger" data-fix="missed">Missed</button>' +
      '</div>' +
      '<p class="muted fix-current"></p>' +
      '</div>' +
      '</details>';
    wrap.appendChild(card);

    card.querySelectorAll('.actions button[data-result]').forEach((b) =>
      b.addEventListener('click', () => onRecordClick(card, c, b.getAttribute('data-result'), label, b)));
    // "Change" reopens the buttons; a tap on the other answer then amends.
    card.querySelector('[data-change]').addEventListener('click', () => {
      card.querySelector('.status').hidden = true;
      card.querySelector('.actions').hidden = false;
      card.querySelector('.actions').dataset.mode = 'amend';
    });
    wireFixPast(card, c, label);
  });
}

// Marks the tapped button as working and freezes the rest of the page's
// actions until the round trip lands.
function startWork(btn) {
  setBusy(true);
  if (btn) btn.classList.add('is-loading');
}
function endWork(btn) {
  if (btn) btn.classList.remove('is-loading');
  setBusy(false);
}

function onRecordClick(card, c, result, label, btn) {
  cardError(card, '');
  if (!c.recordedResult) {
    if (result === 'missed') {
      const why = Number(c.freezeAvailable) > 0 ? 'A freeze covers it.' : 'Your streak resets.';
      askInline(card, 'Record a miss for ' + label + '? ' + why, 'Yes, missed', true, (b) => recordCat(card, c.id, result, label, b));
      return;
    }
    recordCat(card, c.id, result, label, btn);
    return;
  }
  if (c.recordedResult === result) {
    card.querySelector('.actions').hidden = true;
    card.querySelector('.status').hidden = false;
    return;
  }
  askInline(card, 'Change ' + periodLabel(c.nextPeriodKey) + ' to ' + prettyResult(result) + '? Later entries adjust.',
    'Change it', result === 'missed', (b) => amend(card, c.id, c.nextPeriodKey, result, b));
}

const DUE_DAY_NAMES = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
// The period a chore card is working in, in words: "today", "this week",
// "Sep 7 – Sep 20", "September".
function chorePeriodLabel(c) {
  const key = String(c.claimablePeriodKey || '');
  const md = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d); return m ? MONTHS[+m[2] - 1] + ' ' + Number(m[3]) : d; };
  if (c.cadence === 'daily') return 'today';
  if (c.cadence === 'weekly') return 'this week';
  if (c.cadence === 'biweekly') { const mon = weekKeyMonday(key); return md(mon) + ' – ' + md(shiftDays(mon, 13)); }
  if (c.cadence === 'monthly') { const m = /^(\d{4})-(\d{2})$/.exec(key); return m ? MONTHS[+m[2] - 1] : key; }
  return key;
}


// Which chore groups the person left open on this phone.
const CHORE_GROUP_KEY = 'hb_chore_groups';
function readGroupState() {
  try { return JSON.parse(localStorage.getItem(CHORE_GROUP_KEY) || '{}'); } catch { return {}; }
}
function saveGroupState(key, open) {
  try {
    const st = readGroupState();
    st[key] = open;
    localStorage.setItem(CHORE_GROUP_KEY, JSON.stringify(st));
  } catch { /* ignore */ }
}

const CHORE_GROUPS = [
  { key: 'today', title: '☀️ Today', open: true },
  { key: 'week', title: '📅 Coming up', open: false },
  { key: 'month', title: '🗓️ Any day this month', open: false },
  { key: 'anytime', title: '♾️ Anytime', open: false },
  { key: 'once', title: '📌 One-time', open: false },
];

function renderChoreCards(chores, pauseUntil, me) {
  const wrap = $('choreCards');
  wrap.innerHTML = '';
  if (!chores.length && !pauseUntil) {
    wrap.innerHTML = '<p class="muted block-empty">No chores yet. Add one under More → Categories.</p>';
    return;
  }
  if (pauseUntil) renderChorePause(wrap, pauseUntil);
  // Every group collapses. Today opens by default since it wants action;
  // the rest open only if this phone left them open last time.
  const groups = { today: [], week: [], month: [], anytime: [], once: [] };
  chores.forEach((c) => {
    const key = c.cadence === 'once' ? 'once' : (groups[c.group] ? c.group : 'today');
    groups[key].push(c);
  });
  const remembered = readGroupState();
  CHORE_GROUPS.forEach((g) => {
    const list = groups[g.key];
    if (!list.length) return;
    const det = document.createElement('details');
    det.className = 'chore-group';
    det.open = g.key in remembered ? !!remembered[g.key] : g.open;
    det.innerHTML = '<summary>' + g.title + ' <span class="count">' + list.length + '</span></summary>';
    list.forEach((c) => det.appendChild(choreCard(c, me)));
    det.addEventListener('toggle', () => saveGroupState(g.key, det.open));
    wrap.appendChild(det);
  });
  if (!pauseUntil) renderChorePause(wrap, '');
}

function choreCard(c, me) {
  const label = (c.emoji ? c.emoji + ' ' : '') + c.name;
  // The partner's chore is theirs to claim; this card only shows what it pays.
  const mine = !c.assignee || String(c.assignee).toLowerCase() === String(me || '').toLowerCase();
  // The frontend ships before the backend (see README), so a card may arrive
  // from a deployment that predates these fields. Missing ones read as empty
  // rather than throwing and blanking every card on the page.
  const outstanding = Array.isArray(c.outstanding) ? c.outstanding : [];
  const who = c.assignee ? esc(c.assigneeName) : 'Shared';
  const cadence = { daily: 'Daily', weekly: 'Weekly', biweekly: 'Every two weeks', monthly: 'Monthly', once: 'One-time', anytime: 'Anytime' }[c.cadence] || c.cadence;
  // An anytime chore is never finished, so it keeps its button and tallies the
  // day instead of showing who closed it out.
  const doneToday = Number(c.doneToday) || 0;
  // A daily chore's missed days roll into today's claim, which pays them back;
  // so does a once-chore drained before one-time chores lost their due date.
  const pot = Number(c.pot) || 0;
  const payout = c.value + pot;
  const sub = [
    who,
    cadence.toLowerCase(),
    (c.cadence === 'weekly' || c.cadence === 'biweekly') && c.dueDay ? 'due ' + (DUE_DAY_NAMES[c.dueDay] || esc(c.dueDay)) : '',
    c.cadence === 'once' || c.cadence === 'anytime' || c.cadence === 'daily' ? '' : esc(chorePeriodLabel(c)),
  ].filter(Boolean).join(' · ');
  const card = document.createElement('article');
  card.className = 'entry chore';
  card.innerHTML =
    '<div class="entry-head">' +
    '<span class="entry-glyph">' + esc(c.emoji || '🧹') + '</span>' +
    '<div class="entry-main"><span class="entry-name">' + esc(c.name) + '</span>' +
    '<span class="entry-sub">' + sub + '</span></div>' +
    '<span class="worth' + (pot ? ' pot-on' : '') + '">' + money(payout) + '</span>' +
    '</div>' +
    (pot
      ? '<p class="stake"><span class="num">' + money(c.value) + '</span> <span class="dim">+</span> <span class="num pot">' + money(pot) + '</span> <span class="dim">pot from missed days</span></p>'
      : '') +
    (c.claimedBy
      ? '<p class="chore-done">✓ ' + esc(c.claimedBy) + (c.cadence === 'daily' ? ' <span class="dim">today</span>' : '') + '</p>'
      : mine
        ? '<div class="actions"><button class="ok" data-claim>Did it</button>' +
          (c.assignee ? '' : '<button class="ok-ghost" data-claim-together>Together</button>') + '</div>'
        : '<p class="hmeta">' + esc(c.assigneeName) + '\u2019s to claim</p>') +
    (doneToday ? '<p class="chore-done">✓ done ' + doneToday + '× today</p>' : '') +
    '<div class="ask" hidden><p class="ask-text"></p>' +
    '<div class="ask-btns"><button class="ghost" data-no>Cancel</button><button data-yes>Yes</button></div></div>' +
    '<p class="inline-err" hidden></p>' +
    (c.notes
      ? '<details class="notes"><summary>Notes</summary><p class="notes-text">' + esc(c.notes) + '</p></details>'
      : '') +
    // At most one period is ever catchable — older ones are gone for good.
    (outstanding.length && mine
      ? outstanding.map((o) =>
          '<div class="catchup">' +
          '<p class="catchup-text">' + esc(periodLabel(o.periodKey)) + ' is still open' +
          ' <span class="dim">·</span> <span class="num">' + money(c.value + o.pot) + '</span> with the pot' +
          '. Lost when the next one comes due.</p>' +
          '<div class="catch-btns"><button class="ok" data-claim-past="' + esc(o.periodKey) + '">Did it<span class="amt">' +
          money(c.value + o.pot) + '</span></button>' +
          (c.assignee ? '' : '<button class="ok-ghost" data-claim-past-together="' + esc(o.periodKey) + '">Together</button>') +
          '</div></div>').join('')
      : '');
  const claim = async (periodKey, together, btn) => {
    if (inFlight) return;
    startWork(btn);
    try {
      const body = { categoryId: c.id };
      if (periodKey) body.periodKey = periodKey;
      if (together) body.together = true;
      const r = await api('claim', body);
      if (!r.ok) { cardError(card, r.error || 'Could not claim'); return; }
      if (typeof r.wallet === 'number') setWallet(r.wallet);
      const e = r.event;
      banner('🧹 ' + label + (e.together
        ? ', together — +' + money(e.amount) + ' for you, +' + money(e.partnerAmount) + ' for ' + PARTNER_NAME
        : ' — +' + money(e.amount)) +
        (e.pot > 0 ? ' (includes the ' + money(e.pot) + ' pot)' : '') + '.', false);
      await showDashboard(true);
    } catch (err) { cardError(card, err.message); } finally { endWork(btn); }
  };
  const wire = (sel, attr, together) => card.querySelectorAll(sel).forEach((b) =>
    b.addEventListener('click', () => claim(attr ? b.getAttribute(attr) : null, together, b)));
  wire('button[data-claim]', null, false);
  wire('button[data-claim-together]', null, true);
  wire('button[data-claim-past]', 'data-claim-past', false);
  wire('button[data-claim-past-together]', 'data-claim-past-together', true);
  return card;
}

// The vacation hold: one card that pauses every chore (no penalties, no
// reminder emails) until a chosen date, with an early-resume escape hatch.
function renderChorePause(wrap, pauseUntil) {
  const card = document.createElement('div');
  if (pauseUntil) {
    card.className = 'paused';
    card.innerHTML =
      '<h2>Chores are paused until ' + esc(pauseUntil) + '</h2>' +
      '<p class="muted">Nothing drains and nobody is emailed. Whatever comes due while you\'re away is forgiven. Claims still pay if you do one anyway.</p>' +
      '<div class="row"><button class="ghost" data-resume>Resume now</button></div>';
  } else {
    card.innerHTML =
      '<details class="pause-chores"><summary>Going out of town? Pause the chores ›</summary>' +
      '<p class="muted">No penalties, no emails, until the day you\'re back. They restart that morning on their own.</p>' +
      '<div class="row"><input type="date" data-pause-until aria-label="Back on" /> <button class="ghost" data-pause>Pause</button></div>' +
      '</details>';
  }
  wrap.appendChild(card);
  const act = async (action, extra, doneMsg) => {
    if (inFlight) return;
    setBusy(true);
    banner('Saving…', false);
    try {
      const r = await api(action, extra);
      if (!r.ok) { banner(r.error || 'Could not update', true); return; }
      banner(doneMsg, false);
      await showDashboard(true);
    } catch (err) { banner(err.message, true); } finally { setBusy(false); }
  };
  const resume = card.querySelector('[data-resume]');
  if (resume) resume.addEventListener('click', () =>
    act('resumeChores', {}, '▶️ Chores are back on.'));
  const pause = card.querySelector('[data-pause]');
  if (pause) pause.addEventListener('click', () => {
    const until = card.querySelector('[data-pause-until]').value;
    if (!until) { banner('Pick the date you\'re back first.', true); return; }
    act('pauseChores', { until }, '⏸️ Chores paused until ' + until + '.');
  });
}


/* ── activity feed ──────────────────────────────────────────────────────── */
// A gift is a spend on one wallet and a deposit on the other, sharing this key.
function isGift(e) { return String(e.periodKey || '').indexOf('gift:') === 0; }
function describe(e) {
  const cat = e.categoryName || e.category;
  if (isGift(e)) return { icon: '💝', text: e.note || 'Gift', sub: '' };
  if (e.type === 'spend') return { icon: '🛒', text: e.note || 'Spent', sub: '' };
  // A card transaction filed to this person's wallet. Undone by re-filing it
  // in the inbox, which is why the row carries no remove button.
  if (e.type === 'card') return { icon: '💳', text: e.merchant || 'Card purchase', sub: 'from your card' };
  if (e.type === 'deposit') return { icon: '💵', text: e.note || 'Added money', sub: '' };
  if (e.type === 'bonus') return { icon: '🎁', text: e.note || 'Bonus', sub: cat || '' };
  if (e.type === 'claim') return { icon: '🧹', text: 'Did it', sub: cat || '' };
  if (e.type === 'penalty') return { icon: '⚠️', text: (cat ? cat + ' ' : '') + 'not done', sub: 'drained' };
  if (e.type === 'entry') {
    if (e.result === 'on_time') return { icon: '✅', text: 'Done', sub: cat || '' };
    if (e.freezeUsed) return { icon: '❄️', text: 'Freeze used', sub: cat || '' };
    return { icon: '❌', text: 'Missed', sub: cat || '' };
  }
  return { icon: '•', text: e.type, sub: '' };
}
function amountCell(e) {
  const n = Number(e.amount) || 0;
  // A spend and a card row both carry a positive amount that leaves the wallet,
  // so flip them: a negative card amount is a refund and reads as a credit.
  const v = (e.type === 'spend' || e.type === 'card') ? -n : n;
  if (v > 0) return { text: '+' + money(v), cls: 'plus' };
  if (v < 0) return { text: '−' + money(-v), cls: 'minus' };
  return { text: '', cls: 'zero' };
}
function renderLedger(rows) {
  const feed = $('ledger');
  feed.innerHTML = '';
  $('ledgerEmpty').hidden = rows.length > 0;
  let lastDay = null;
  rows.forEach((e) => {
    // Lines group by the day they happened; the period they are about, when
    // it differs, rides in the sub-line ("Bedtime · last night").
    const when = rowDay(e);
    if (when !== lastDay) {
      const h = document.createElement('p');
      h.className = 'feed-day';
      h.textContent = periodLabel(when);
      feed.appendChild(h);
      lastDay = when;
    }
    const d = describe(e);
    const pk = String(e.periodKey || '');
    if (pk && pk !== when && e.type !== 'spend' && e.type !== 'card' && e.type !== 'deposit') {
      const about = periodLabel(pk);
      d.sub = (d.sub ? d.sub + ' · ' : '') + (about === 'Yesterday' && e.type === 'entry' ? 'last night' : about);
    }
    const a = amountCell(e);
    const canDelete = e.canDelete !== undefined ? e.canDelete : (e.type === 'spend' || e.type === 'deposit');
    const isEntry = e.type === 'entry';
    const item = document.createElement('div');
    item.className = 'fe';
    item.innerHTML =
      '<div class="actions fe-row">' +
      '<span class="fe-ico">' + d.icon + '</span>' +
      '<div class="fe-main"><span class="fe-text">' + esc(d.text) + '</span>' +
      (d.sub ? '<span class="fe-sub">' + esc(d.sub) + '</span>' : '') + '</div>' +
      '<div class="fe-right"><span class="fe-amt ' + a.cls + '">' + a.text + '</span>' +
      '<span class="fe-bal">' + money(e.balanceAfter) + '</span></div>' +
      (canDelete && e.id
        ? '<button class="fe-del" data-del aria-label="' + (isEntry ? 'Remove this answer' : 'Remove this entry') + '">✕</button>'
        : '') +
      '</div>' +
      '<div class="ask" hidden><p class="ask-text"></p>' +
      '<div class="ask-btns"><button class="ghost" data-no>Cancel</button><button data-yes>Remove</button></div></div>' +
      '<p class="inline-err" hidden></p>';
    feed.appendChild(item);
    const del = item.querySelector('[data-del]');
    if (del) del.addEventListener('click', () => {
      if (inFlight) return;
      askInline(item,
        isEntry ? 'Remove this answer? The night reopens and streaks and payouts recompute.'
          : isGift(e) ? 'Take this gift back? Both wallets update.'
          : 'Remove this entry? Your wallet updates.',
        'Remove', true, (b) => deleteEntry(item, e.id, b));
    });
  });
}

async function deleteEntry(item, id, btn) {
  if (inFlight) return;
  startWork(btn);
  cardError(item, '');
  try {
    const r = await api('deleteEntry', { id });
    if (!r.ok) { cardError(item, r.error || 'Could not remove'); return; }
    if (typeof r.wallet === 'number') setWallet(r.wallet);
    banner('Entry removed.', false);
    // Awaited inside the try so the in-flight lock outlives the re-render: the
    // buttons must not re-enable against stale card data.
    await showDashboard(true);
  } catch (err) {
    cardError(item, err.message);
  } finally { endWork(btn); }
}

async function showDashboard(keepBanner) {
  setView('dash');
  if (!keepBanner) banner('', false);
  // A dashboard that paints on the previous visit's data beats an empty card
  // while the round-trip runs.
  try {
    const cached = JSON.parse(localStorage.getItem('hb_state') || 'null');
    if (cached && !keepBanner) { render(cached); setUpdating(true); }
  } catch { /* ignore */ }
  try {
    const r = await api('state');
    if (!r.ok) {
      if (/authoriz/i.test(r.error || '')) {
        await signOut();
        // Otherwise the next person on a shared browser sees this person's
        // name, wallet, and ledger notes until the first round trip lands.
        try { localStorage.removeItem('hb_state'); } catch { /* ignore */ }
        SIGNED_IN = false;
        setView('login');
        banner('Your session expired — please log in again.', true);
        return;
      }
      banner(r.error || 'Could not load data', true);
      return;
    }
    try { localStorage.setItem('hb_state', JSON.stringify(r)); } catch { /* ignore */ }
    render(r);
    // The admin views already flag an old deployment; the dashboard used to show
    // a friendly "No categories yet" instead. An empty list is a real [] — only
    // a missing one means the backend is older than this page.
    if (!Array.isArray(r.cats)) banner(STALE_BACKEND_MSG, true);
  } catch (err) {
    banner(err.message, true);
  } finally { setUpdating(false); }
}

async function recordCat(card, categoryId, result, label, btn) {
  if (inFlight) return;
  startWork(btn);
  try {
    const r = await api('record', { categoryId, result });
    if (!r.ok) { cardError(card, r.error || 'Could not save'); return; }
    if (typeof r.wallet === 'number') setWallet(r.wallet);
    const e = r.event;
    if (e.result === 'on_time') banner('🎉 ' + (label || 'Done') + ' — earned ' + money(e.amount) + '.', false);
    else if (e.freezeUsed) banner('❄️ Freeze used — streak protected.', false);
    else banner('Streak reset. Fresh start 💪', false);
    // Awaited inside the try so the in-flight lock outlives the re-render:
    // otherwise a double-tap hits the backend's "already recorded" rejection.
    await showDashboard(true);
  } catch (err) {
    cardError(card, err.message);
  } finally { endWork(btn); }
}

const prettyResult = (r) => (r === 'on_time' ? 'Did it' : 'Missed');

async function amend(card, categoryId, periodKey, result, btn) {
  if (inFlight) return;
  startWork(btn);
  try {
    const r = await api('amend', { categoryId, periodKey, result });
    if (!r.ok) { cardError(card, r.error || 'Could not save'); return; }
    if (r.unchanged) { banner('Already recorded — nothing changed.', false); await showDashboard(true); return; }
    if (typeof r.wallet === 'number') setWallet(r.wallet);
    const n = (r.ripple && r.ripple.entriesChanged) || 0;
    banner('Changed ' + periodLabel(periodKey) + ' to ' + prettyResult(result) +
      (n ? ' — ' + n + ' later ' + (n === 1 ? 'entry' : 'entries') + ' adjusted.' : '.'), false);
    // Awaited inside the try so the in-flight lock outlives the re-render: the
    // buttons must not re-enable against stale card data.
    await showDashboard(true);
  } catch (err) {
    cardError(card, err.message);
  } finally { endWork(btn); }
}

function wireFixPast(card, c, label) {
  const det = card.querySelector('details.more');
  const picker = card.querySelector('.fix-picker');
  const cur = card.querySelector('.fix-current');
  let history = null; // periodKey -> 'on_time' | 'missed'; null until first open

  if (c.cadence === 'weekly' && c.nextPeriodKey) {
    // "2026-W33" alone is unreadable; pair it with the dates it covers.
    const md = (dateStr) =>
      new Date(dateStr + 'T00:00:00Z').toLocaleDateString('en-US',
        { month: 'short', day: 'numeric', timeZone: 'UTC' });
    let monday = weekKeyMonday(c.nextPeriodKey);
    for (let i = 0; i < 12; i++) {
      const key = isoWeek(monday);
      const sunday = shiftDays(monday, 6);
      // Drop the repeated month only when the week stays inside one.
      const span = md(monday) + '–' +
        (monday.slice(0, 7) === sunday.slice(0, 7) ? String(Number(sunday.slice(8, 10))) : md(sunday));
      picker.innerHTML +=
        '<option value="' + esc(key) + '">' + esc(key) + ' · ' + esc(span) + '</option>';
      monday = shiftDays(monday, -7);
    }
  }

  const refreshCurrent = () => {
    const k = picker.value;
    if (!k || history === null) { cur.textContent = ''; return; }
    const r = history[k];
    cur.textContent = r ? 'Recorded: ' + prettyResult(r) : 'Not recorded yet.';
  };

  det.addEventListener('toggle', async () => {
    if (!det.open || history !== null) return;
    try {
      const r = await api('catHistory', { categoryId: c.id });
      if (!r.ok) { cardError(card, r.error || 'Could not load history'); return; }
      history = {};
      (r.entries || []).forEach((e) => { history[e.periodKey] = e.result; });
      refreshCurrent();
    } catch (err) { cardError(card, err.message); }
  });
  picker.addEventListener('change', refreshCurrent);

  card.querySelectorAll('button[data-fix]').forEach((b) =>
    b.addEventListener('click', () => {
      const key = picker.value;
      const result = b.getAttribute('data-fix');
      cardError(card, '');
      if (!key) { cardError(card, 'Pick a ' + (c.cadence === 'weekly' ? 'week' : 'date') + ' first.'); return; }
      const existing = history && history[key];
      if (existing === result) { cur.textContent = periodLabel(key) + ' is already ' + prettyResult(result) + '.'; return; }
      const go = (btn) => amend(card, c.id, key, result, btn);
      if (existing) {
        askInline(card, 'Change ' + periodLabel(key) + ' from ' + prettyResult(existing) + ' to ' + prettyResult(result) + '? Later entries adjust.',
          'Change it', result === 'missed', go);
        return;
      }
      if (result === 'missed') {
        askInline(card, 'Record a miss for ' + label + ', ' + periodLabel(key) + '? A freeze is used if one was available.',
          'Yes, missed', true, go);
        return;
      }
      go(b);
    }));
}

async function checkinFlow(t) {
  setView('checkin');
  $('checkinTitle').textContent = 'Check-in';
  $('checkinBody').textContent = 'Recording your answer…';
  $('checkinResult').hidden = false;
  $('checkinResult').textContent = 'Saving…';
  try {
    const r = await checkup(t);
    const res = $('checkinResult');
    if (!r.ok) {
      res.textContent = /already recorded/i.test(r.error || '') ? '✅ Already recorded.' : '⚠️ ' + (r.error || 'Could not save');
    } else {
      const e = r.event;
      $('checkinTitle').textContent = 'Check-in: ' + e.periodKey;
      if (e.result === 'on_time') res.textContent = '🎉 Recorded! Earned ' + money(e.amount) + '. Wallet: ' + money(r.wallet) + '.';
      else if (e.freezeUsed) res.textContent = '❄️ Freeze used — streak protected.';
      else res.textContent = 'Streak reset. Fresh start 💪 Wallet: ' + money(r.wallet) + '.';
    }
  } catch (err) {
    $('checkinResult').textContent = '⚠️ ' + err.message;
  }
  $('checkinDoneBtn').hidden = false;
}

/* ── admin ──────────────────────────────────────────────────────────────────*/
function fillHourOptions(sel) {
  sel.innerHTML = '<option value="">off</option>';
  for (let h = 0; h < 24; h++) {
    const hh = ('0' + h).slice(-2) + ':00';
    sel.innerHTML += '<option value="' + hh + '">' + hh + '</option>';
  }
}

async function showAdmin() {
  setView('admin');
  fillHourOptions($('catReminder'));
  fillHourOptions($('catCheckup'));
  resetCatForm();
  try {
    const r = await api('listCategories');
    if (!r.ok) { banner(r.error || 'Could not load categories', true); return; }
    if (!Array.isArray(r.categories)) { banner(STALE_BACKEND_MSG, true); return; }
    renderCatList(r.categories);
    const asel = $('catAssignee');
    asel.innerHTML = '<option value="">Either of you</option>';
    (r.people || []).forEach((p) => {
      asel.innerHTML += '<option value="' + esc(p.email) + '">' + esc(p.name) + '</option>';
    });
  } catch (err) { banner(err.message, true); }
}

// The existing categories live in one dropdown so the add form sits right
// under the heading instead of below a table that keeps growing.
function renderCatList(cats) {
  CAT_LIST = cats;
  const pick = $('catPick');
  const current = pick.value;
  const label = (c) => (c.emoji ? c.emoji + ' ' : '') + c.name + ' · ' +
    ({ biweekly: 'every 2 weeks', once: 'one-time', anytime: 'anytime' }[c.cadence] || c.cadence);
  const options = (list) => list.map((c) =>
    '<option value="' + esc(c.id) + '">' + esc(label(c)) + '</option>').join('');
  const active = cats.filter((c) => c.active);
  const archived = cats.filter((c) => !c.active);
  pick.innerHTML = '<option value="">Choose…</option>' +
    (active.length ? '<optgroup label="Active">' + options(active) + '</optgroup>' : '') +
    (archived.length ? '<optgroup label="Archived">' + options(archived) + '</optgroup>' : '');
  pick.value = cats.some((c) => c.id === current) ? current : '';
  syncArchiveBtn();
}

// Archive or unarchive follows whichever category the dropdown shows.
function syncArchiveBtn() {
  const btn = $('catArchiveBtn');
  const c = CAT_LIST.find((x) => x.id === $('catPick').value);
  btn.hidden = !c;
  if (c) btn.textContent = c.active ? 'Archive' : 'Unarchive';
}

function wireCatPick() {
  $('catPick').addEventListener('change', () => {
    const c = CAT_LIST.find((x) => x.id === $('catPick').value);
    syncArchiveBtn();
    if (c) editCat(c); else resetCatForm();
  });
  $('catArchiveBtn').addEventListener('click', () => {
    const c = CAT_LIST.find((x) => x.id === $('catPick').value);
    if (c) setCatActive(c.id, c.active ? 'archiveCategory' : 'unarchiveCategory');
  });
}

function editCat(c) {
  $('catId').value = c.id; $('catName').value = c.name; $('catEmoji').value = c.emoji || '';
  $('catKind').value = c.kind === 'chore' ? 'chore' : 'habit';
  applyKindToForm($('catKind').value);
  $('catCadence').value = c.cadence;
  if (c.kind !== 'chore') {
    $('catRefresh').value = c.freezeRefresh;
    $('catIncrement').value = c.rewardIncrement; $('catMax').value = c.maxPerInstance;
    $('catFreezes').value = c.freezesPerPeriod; $('catBonus').value = c.unusedFreezeBonus;
    $('catMinPayout').value = c.minPayout || '';
    $('catMissPenalty').value = c.missPenaltyPercent == null ? '' : c.missPenaltyPercent;
    $('catCheckup').value = c.checkupTime || '';
  } else {
    $('catValue').value = c.value; $('catAssignee').value = c.assignee || '';
    $('catDueDay').value = c.dueDay || '';
  }
  $('catNotes').value = c.notes || '';
  $('catReminder').value = c.reminderTime || '';
  $('catFormMsg').hidden = true;
  $('catFormTitle').textContent = 'Editing: ' + c.name;
  $('cancelEditBtn').hidden = false;
  $('catForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Toggle habit/chore field groups so submit only validates the fields the
// picked kind actually uses; hidden habit inputs must not block a chore submit.
function applyKindToForm(kind) {
  const chore = kind === 'chore';
  $('habitFields').hidden = chore;
  $('choreFields').hidden = !chore;
  document.querySelectorAll('#catCadence option.chore-cadence').forEach((o) => { o.hidden = !chore; });
  // Chores are covered by the morning digest, not a per-chore reminder hour.
  $('reminderField').hidden = chore;
  if (!chore && ['biweekly', 'monthly', 'once', 'anytime'].includes($('catCadence').value)) {
    $('catCadence').value = 'daily';
  }
  document.querySelectorAll('#habitFields input').forEach((i) => { i.required = !chore && i.dataset.req === '1'; });
}

// Return the form to "add a new category" mode.
function resetCatForm() {
  $('catForm').reset();
  $('catId').value = '';
  $('catPick').value = '';
  syncArchiveBtn();
  $('catFormTitle').textContent = 'Add a category';
  $('cancelEditBtn').hidden = true;
  $('catFormMsg').hidden = true;
  applyKindToForm($('catKind').value = 'habit');
}

async function setCatActive(id, action) { // 'archiveCategory' | 'unarchiveCategory'
  try {
    const r = await api(action, { categoryId: id });
    if (!r.ok) { banner(r.error || 'Could not update', true); return; }
    if (!Array.isArray(r.categories)) { banner(STALE_BACKEND_MSG, true); return; }
    renderCatList(r.categories);
  } catch (err) { banner(err.message, true); }
}

/* ── wiring ─────────────────────────────────────────────────────────────────*/
function wire() {
  $('loginForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const email = $('loginEmail').value.trim();
    if (!email) return;
    try {
      await requestLogin(email);
      $('loginMsg').hidden = false;
      $('loginMsg').textContent =
        'If that email is on the list, a link and a code are on their way. Tap the link, or type the code here 📬';
      $('loginCodeForm').hidden = false;
      $('loginCode').value = '';
      $('loginCode').focus();
    } catch (err) {
      banner(err.message, true);
    }
  });
  $('loginCodeForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const email = $('loginEmail').value.trim();
    const code = $('loginCode').value.replace(/\D/g, '');
    if (!email || !code) return;
    try {
      // Success fires onAuthChange, which routes to the dashboard.
      await verifyLoginCode(email, code);
      banner('');
      $('loginCodeForm').hidden = true;
      $('loginMsg').hidden = true;
    } catch (err) {
      banner(err.message, true);
      $('loginCode').select();
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    await signOut();
    try { localStorage.removeItem('hb_state'); } catch { /* ignore */ }
    SIGNED_IN = false;
    setView('login');
    banner('Logged out.', false);
  });

  $('spendForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const amount = $('spendAmount').value, note = $('spendNote').value;
    banner('Saving…', false);
    try {
      const r = await api('spend', { amount, note });
      if (!r.ok) { banner(r.error || 'Could not save', true); return; }
      if (typeof r.wallet === 'number') setWallet(r.wallet);
      $('spendAmount').value = ''; $('spendNote').value = '';
      // The backend floors a spend at the wallet balance, so report what
      // actually left rather than what was typed.
      const spent = r.event && typeof r.event.amount === 'number' ? r.event.amount : Number(amount);
      banner(spent < Number(amount)
        ? 'Spent ' + money(spent) + ' — that was everything in the wallet.'
        : 'Spent ' + money(spent) + '.', false);
      showDashboard(true);
    } catch (err) { banner(err.message, true); }
  });

  $('giveForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const amount = $('giveAmount').value, note = $('giveNote').value;
    banner('Saving…', false);
    try {
      const r = await api('give', { amount, note });
      // The frontend ships before the backend (see README): a deployment that
      // predates gifts answers ok with no event and has moved nothing.
      if (!r.ok || !r.event) { banner(r.error || 'Could not give — the backend does not know gifts yet.', true); return; }
      if (typeof r.wallet === 'number') setWallet(r.wallet);
      $('giveAmount').value = ''; $('giveNote').value = '';
      banner('Gave ' + money(r.event.amount) + ' to ' + PARTNER_NAME + '.', false);
      showDashboard(true);
    } catch (err) { banner(err.message, true); }
  });

  // The check-in path returns from boot before it looks at the session, so ask
  // for it here rather than trusting SIGNED_IN.
  $('checkinDoneBtn').addEventListener('click', async () => {
    SIGNED_IN = !!(await getSession());
    if (SIGNED_IN) showDashboard();
    else setView('login');
  });

  // A <details> stays open after a link inside it is followed, and the next
  // screen would render behind an open sheet.
  $('moreMenu').addEventListener('click', (e) => {
    if (e.target.closest('.more-sheet')) $('moreMenu').open = false;
  });
  document.addEventListener('click', (e) => {
    if ($('moreMenu').open && !e.target.closest('#moreMenu')) $('moreMenu').open = false;
  });
  // Every screen leaves through this one link now. The admin screen is not a
  // route — it is reached by a button while the hash still reads '#/' — and
  // assigning the hash it already holds fires no hashchange, so Dashboard has
  // to route itself rather than wait for an event that will not come.
  $('navDash').addEventListener('click', (e) => {
    if (location.hash && location.hash !== '#/') return;
    e.preventDefault();
    showDashboard();
  });

  $('manageBtn').addEventListener('click', showAdmin);
  wireCatPick();
  $('cancelEditBtn').addEventListener('click', resetCatForm);

  // Remember which habit inputs are required today so applyKindToForm can
  // restore that state after a chore selection clears it.
  document.querySelectorAll('#habitFields input[required]').forEach((i) => { i.dataset.req = '1'; });
  $('catKind').addEventListener('change', () => applyKindToForm($('catKind').value));

  $('catForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const kind = $('catKind').value;
    const category = kind === 'chore'
      ? {
          id: $('catId').value || undefined, kind: 'chore',
          name: $('catName').value, emoji: $('catEmoji').value,
          cadence: $('catCadence').value, value: $('catValue').value,
          assignee: $('catAssignee').value,
          dueDay: $('catDueDay').value, notes: $('catNotes').value,
          reminderTime: '',
        }
      : {
          id: $('catId').value || undefined,
          name: $('catName').value, emoji: $('catEmoji').value,
          cadence: $('catCadence').value, freezeRefresh: $('catRefresh').value,
          rewardIncrement: $('catIncrement').value, maxPerInstance: $('catMax').value,
          freezesPerPeriod: $('catFreezes').value, unusedFreezeBonus: $('catBonus').value,
          minPayout: $('catMinPayout').value, missPenaltyPercent: $('catMissPenalty').value,
          notes: $('catNotes').value,
          reminderTime: $('catReminder').value, checkupTime: $('catCheckup').value,
          // `active` is deliberately absent: archive/unarchive owns that flag, and
          // sending it here un-archived every category you edited.
        };
    $('catFormMsg').hidden = true;
    // Adding (no id) but a category with this name already exists → would silently
    // overwrite it. Stop and tell the user to edit it instead.
    if (!category.id && CAT_LIST.some((c) => c.id === slugify(category.name))) {
      $('catFormMsg').hidden = false;
      $('catFormMsg').textContent =
        '⚠️ A category named "' + category.name + '" already exists. Tap “edit” on it in the list above, or pick a different name.';
      return;
    }
    try {
      const r = await api('saveCategory', { category: JSON.stringify(category) });
      if (!r.ok) { $('catFormMsg').hidden = false; $('catFormMsg').textContent = '⚠️ ' + r.error; return; }
      if (!Array.isArray(r.categories)) { $('catFormMsg').hidden = false; $('catFormMsg').textContent = STALE_BACKEND_MSG; return; }
      renderCatList(r.categories);
      resetCatForm();
      banner('Category saved.', false);
    } catch (err) { banner(err.message, true); }
  });

  wireInboxTabs();
  window.addEventListener('hashchange', route);
}

/* ── boot ───────────────────────────────────────────────────────────────────*/
async function boot() {
  wire();
  registerWorker();
  if (!configured()) {
    banner('⚠️ Backend not set up yet — add SUPABASE_URL and SUPABASE_ANON_KEY to js/config.js.', true);
  // A browser that won't keep site storage sends supabase-js to an in-memory
  // session that dies with the tab, so every new tab asks for a login again.
  // Nothing here can fix it, but leaving it unexplained is worse. The warning
  // rides on the login screen, which is where a blocked browser always lands.
  } else if (!storageWritable(globalThis.localStorage)) {
    banner('This browser is blocking site storage, so you\'ll be signed out when the tab closes. In Safari: leave Private Browsing, or turn off Settings → Safari → Block All Cookies.', true);
  }
  const qp = new URLSearchParams(location.search);
  const t = qp.get('t');
  if (t) {
    history.replaceState({}, '', location.origin + location.pathname);
    checkinFlow(t);
    return;
  }
  // Show the login form before the session check: getSession() refreshes an
  // expired token over the network, and the page should not sit blank meanwhile.
  setView('login');
  // Supabase puts the magic-link session in the URL hash; the client
  // consumes it and fires onAuthChange.
  const session = await getSession();
  SIGNED_IN = !!session;
  // supabase-js consumes the hash during getSession() and leaves a bare '#'
  // behind, so test the whole href rather than location.hash. Leave an app
  // route (#/inbox, #/accounts) alone so a deep link survives the reload.
  if (location.href.includes('#') && !location.hash.startsWith('#/')) history.replaceState({}, '', location.origin + location.pathname);
  await route();
  onAuthChange((s) => {
    const was = SIGNED_IN;
    SIGNED_IN = !!s;
    if (SIGNED_IN && !was) route();
  });
}

document.addEventListener('DOMContentLoaded', boot);
