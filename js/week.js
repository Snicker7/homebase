// The Week tab: every rock and every event for one Monday-to-Sunday, the
// counters that say where each rock stands, and the sheet a rock opens. The
// rules are in rocks.js and the HTML in weekhtml.js; this file reads, wires
// and asks the api function to write.
import { sb, api, getSession } from './api.js';
import { $, esc, denverToday } from './util.js';
import { addDays } from '../supabase/functions/_shared/recur.js';
import { weekStart, rockCounts, canDelete, rulesForWeek } from '../supabase/functions/_shared/rocks.js';
import { weekTitle, dayHeading, countersHtml, makeupHtml, rockRowHtml, sheetHtml, addSheetHtml, proposalsHtml, pausedHtml } from './weekhtml.js';

// Denver's day and minutes past midnight, whatever zone the phone is in.
export function denverNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { day: denverToday(), minute: (parseInt(parts.hour, 10) % 24) * 60 + parseInt(parts.minute, 10) };
}

const rows = async (query) => {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
};

let namesOnce = null;
/** email → first name, for both parents. Read once; the household does not change mid-session. */
export function loadNames() {
  if (!namesOnce) {
    namesOnce = rows(sb.from('people').select('email,name').order('name'))
      .then((list) => Object.fromEntries(list.map((p) => [p.email, p.name])))
      .catch((e) => { namesOnce = null; throw e; });
  }
  return namesOnce;
}

/** Every rule change and pause still in play: proposed, or approved and not yet history. */
export async function loadProposals() {
  const [changes, pauses, session] = await Promise.all([
    rows(sb.from('rule_changes').select('id,rock_id,minimum,target,status,proposed_by,effective_week').in('status', ['proposed', 'approved'])),
    rows(sb.from('week_pauses').select('id,week,reason,status,proposed_by,decided_by').in('status', ['proposed', 'approved'])),
    getSession(),
  ]);
  return {
    me: ((session && session.user && session.user.email) || '').toLowerCase(),
    changes: changes.map((c) => ({ id: c.id, rockId: c.rock_id, minimum: c.minimum, target: c.target, status: c.status, proposedBy: c.proposed_by, effectiveWeek: c.effective_week })),
    pauses: pauses.map((p) => ({ id: p.id, week: p.week, reason: p.reason, status: p.status, proposedBy: p.proposed_by, decidedBy: p.decided_by })),
  };
}

// The week the screen last loaded. A tap on a rock is answered from this
// rather than a second read.
let STATE = null;

/** Everything about one week's rocks. Deleted instances never reach the screen. */
export async function loadWeek(week) {
  const [rocks, slots, generated, instances, names, asks] = await Promise.all([
    rows(sb.from('rocks').select('*').order('sort')),
    rows(sb.from('rock_slots').select('rock_id,person')),
    rows(sb.from('rock_weeks').select('week').eq('week', week)),
    rows(sb.from('rock_instances').select('id,rock_id,person,week,day,time,minutes,title,status').eq('week', week).neq('status', 'deleted')),
    loadNames(),
    loadProposals(),
  ]);
  STATE = {
    // The rocks as this week sees them: an approved change already governs
    // its weeks, and a paused week has no minimums.
    week, names, asks, allRocks: rocks,
    rocks: rulesForWeek(rocks, asks.changes, asks.pauses, week),
    pause: asks.pauses.find((p) => p.week === week && p.status === 'approved') || null,
    slots: slots.map((s) => ({ rockId: s.rock_id, person: s.person })),
    generated: generated.length > 0,
    instances: instances.map((i) => ({
      id: i.id, rockId: i.rock_id, person: i.person, week: i.week, day: i.day,
      time: String(i.time).slice(0, 5), minutes: i.minutes, title: i.title, status: i.status,
    })),
  };
  return STATE;
}

/** A day's rows in reading order: all-day first, then by the clock, a rock ahead of an event at the same minute. */
export function dayRowsHtml(day, st, events, itemRow, now) {
  const list = st.instances.filter((i) => i.day === day).map((i) => ({ time: i.time, rock: 0, html: rockRowHtml(i, now, st.names) }))
    .concat(events.filter((o) => o.day === day).map((o) => ({ time: o.time || '', rock: 1, html: itemRow(o) })));
  list.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.rock - b.rock));
  return list.map((r) => r.html).join('');
}

/** cal: { loadWindow, itemRow } from calendar.js, which owns events. */
export async function renderWeek(body, arg, cal) {
  const today = denverToday();
  const thisWeek = weekStart(today);
  const week = /^\d{4}-\d{2}-\d{2}$/.test(arg || '') ? weekStart(arg) : thisWeek;
  $('calTitle').textContent = weekTitle(week);
  $('calPrev').hidden = false; $('calNext').hidden = false;
  $('calPrev').onclick = () => { location.hash = '#/calendar/week/' + addDays(week, -7); };
  $('calNext').onclick = () => { location.hash = '#/calendar/week/' + addDays(week, 7); };

  let [st, win] = await Promise.all([loadWeek(week), cal.loadWindow(week, addDays(week, 6))]);
  // A week nobody has opened yet is copied from the usual week on first sight.
  // The server refuses the past and anything too far ahead, and does nothing
  // until a schedule exists.
  if (!st.generated && week >= thisWeek && st.slots.length) {
    const r = await api('rockWeek', { week });
    if (r.ok && r.made) st = await loadWeek(week);
  }
  const now = denverNow();
  const counts = st.generated || st.instances.length ? rockCounts(st.rocks, st.slots, st.instances) : [];
  const canAdd = week === thisWeek || week === addDays(thisWeek, 7);
  let days = '';
  for (let n = 0; n < 7; n++) {
    const day = addDays(week, n);
    const inner = dayRowsHtml(day, st, win.items, cal.itemRow, now);
    days += '<section class="agenda-day' + (day === today ? ' is-today' : '') + '"><h3>' + esc(dayHeading(day, today)) + '</h3>' +
      (inner || '<p class="muted week-empty">Nothing planned.</p>') + '</section>';
  }
  body.innerHTML =
    proposalsHtml(st.asks.changes, st.asks.pauses.filter((p) => p.week >= thisWeek), { me: st.asks.me, names: st.names, rocks: st.allRocks }) +
    pausedHtml(st.pause) +
    countersHtml(counts, st.names) + makeupHtml(counts, st.names, canAdd) +
    '<p class="rules-link"><a href="#/calendar/rules" class="link-btn">Rules and pauses</a></p>' +
    '<div class="agenda">' + days + '</div>';
}

/* ── the sheet ───────────────────────────────────────────────────────────── */
let afterChange = () => {};
/** calendar.js re-renders whichever view is showing after a rock changes. */
export const onRockChange = (fn) => { afterChange = fn; };

let open = null; // { id } for a rock, { rockId, person } for a make-up

function showSheet(html) {
  $('rockSheet').innerHTML = html;
  $('rockSheet').hidden = false;
  $('rockSheet').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
export function closeSheet() { $('rockSheet').hidden = true; $('rockSheet').innerHTML = ''; open = null; }

function sheetError(message) {
  const el = $('rockSheet').querySelector('[data-sheet-error]');
  if (el) { el.hidden = false; el.textContent = message; }
}

async function act(action, payload) {
  const res = await api(action, payload);
  if (!res.ok) { sheetError(res.error || 'That did not save.'); return; }
  closeSheet();
  await afterChange();
}

$('calBody').addEventListener('click', (ev) => {
  if (!STATE) return;
  const row = ev.target.closest('[data-rock]');
  if (row) {
    const inst = STATE.instances.find((i) => i.id === row.dataset.rock);
    if (!inst) return;
    const rock = STATE.rocks.find((r) => r.id === inst.rockId);
    open = { id: inst.id };
    showSheet(sheetHtml(inst, { now: denverNow(), names: STATE.names, rock, canDelete: canDelete(rock, STATE.instances, inst) }));
    return;
  }
  const makeup = ev.target.closest('[data-makeup]');
  if (makeup) {
    const rock = STATE.rocks.find((r) => r.id === makeup.dataset.makeup);
    const person = makeup.dataset.person || null;
    open = { rockId: rock.id, person };
    // The make-up goes in the week on screen, or this week if that one is next week's.
    showSheet(addSheetHtml(rock, person, STATE.week, { now: denverNow(), names: STATE.names }));
  }
});

$('rockSheet').addEventListener('click', async (ev) => {
  if (ev.target.closest('[data-close]')) { closeSheet(); return; }
  if (!open) return;
  const check = ev.target.closest('[data-checkin]');
  if (check) { await act('rockCheckIn', { id: open.id, status: check.dataset.checkin }); return; }
  if (ev.target.closest('[data-delete]')) await act('rockDelete', { id: open.id });
});

$('rockSheet').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!open) return;
  const form = ev.target;
  const slot = { day: form.elements.day.value, time: form.elements.time.value };
  if (form.matches('[data-move]')) await act('rockMove', { id: open.id, ...slot });
  else if (form.matches('[data-add]')) await act('rockAdd', { rockId: open.rockId, person: open.person, ...slot });
});
