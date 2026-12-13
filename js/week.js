// Rocks in the browser: one week's instances and the rules they run under,
// the Rocks tab that keeps the record, and the sheet a rock opens. The rules
// are in rocks.js and the HTML in weekhtml.js and dayhtml.js; this file
// reads, wires and asks the api function to write.
import { sb, api, getSession } from './api.js';
import { $, esc, denverToday } from './util.js';
import { addDays } from '../supabase/functions/_shared/recur.js';
import { weekStart, rockCounts, canDelete, rulesForWeek, needsCheckIn, rocksByDay } from '../supabase/functions/_shared/rocks.js';
import { weekTitle, sheetHtml, addSheetHtml, proposalsHtml, pausedHtml } from './weekhtml.js';
import { recordHtml } from './dayhtml.js';
import { registerSheet, openSheet, sheetClosed } from './sheet.js';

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

async function readWeek(week) {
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

/**
 * Everything about one week's rocks. A week nobody has opened yet is copied
 * from the usual week on first sight; the server refuses the past and
 * anything too far ahead, and does nothing until a schedule exists.
 */
export async function loadWeek(week) {
  let st = await readWeek(week);
  if (!st.generated && week >= weekStart(denverToday()) && st.slots.length) {
    // Without a signal the week cannot be made; it shows as it was last read.
    const r = await api('rockWeek', { week }).catch(() => ({ ok: false }));
    if (r.ok && r.made) st = await readWeek(week);
  }
  return st;
}

/** A day's rocks as the entries dayhtml.js draws. now is { day, minute }. */
export const rockEntries = (st, day, now) => st.instances.filter((i) => i.day === day).map((i) => ({
  kind: 'rock', time: i.time, minutes: i.minutes, person: i.person || null, title: i.title,
  attrs: 'data-rock="' + esc(i.id) + '"',
  state: i.status === 'done' ? 'done' : i.status === 'missed' ? 'missed' : needsCheckIn(i, now) ? 'ask' : '',
}));

/** Rocks for each day from..to, as entries: what the month draws its coin bars from. */
export async function loadRockDays(from, to) {
  const [instances, weeks, slots] = await Promise.all([
    rows(sb.from('rock_instances').select('person,day,time,minutes,title,status').gte('day', from).lte('day', to).neq('status', 'deleted')),
    rows(sb.from('rock_weeks').select('week').gte('week', weekStart(from)).lte('week', to)),
    rows(sb.from('rock_slots').select('person,weekday,time,minutes,title')),
  ]);
  const days = rocksByDay({ instances, madeWeeks: weeks.map((w) => w.week), slots, from, to, thisWeek: weekStart(denverToday()) });
  const out = {};
  for (const day of Object.keys(days)) {
    out[day] = days[day].map((r) => ({
      kind: 'rock', time: String(r.time).slice(0, 5), minutes: r.minutes, person: r.person, title: r.title,
      state: r.status === 'done' ? 'done' : r.status === 'missed' ? 'missed' : '',
    }));
  }
  return out;
}

/** Which days of the week want attention: a check-in waiting, or a miss. */
export function dayMarks(st, now) {
  const marks = {};
  for (const i of st.instances) {
    if (needsCheckIn(i, now)) marks[i.day] = 'ask';
    else if (i.status === 'missed' && !marks[i.day]) marks[i.day] = 'missed';
  }
  return marks;
}

/**
 * What is waiting on the person looking, and whether the week is paused. The
 * Rocks tab shows it in full, with the buttons; the day and the week get one
 * line each that leads there, because they are for reading the calendar.
 */
export function noticesHtml(st, full) {
  const thisWeek = weekStart(denverToday());
  const pauses = st.asks.pauses.filter((p) => p.week >= thisWeek);
  if (full) return proposalsHtml(st.asks.changes, pauses, { me: st.asks.me, names: st.names, rocks: st.allRocks }) + pausedHtml(st.pause);
  const mine = st.asks.changes.concat(pauses).filter((x) => x.status === 'proposed' && x.proposedBy !== st.asks.me);
  const from = mine.length ? st.names[mine[0].proposedBy] || 'Someone' : '';
  return (mine.length
    ? '<a class="day-note ask" href="#/calendar/rocks/' + st.week + '">' + esc(from) + (mine.length === 1 ? ' proposes a change' : ' proposes ' + mine.length + ' changes') + '. Review</a>'
    : '') +
    (st.pause ? '<p class="muted day-note"><b>Paused week</b>' + (st.pause.reason ? ' · ' + esc(st.pause.reason) : '') + '</p>' : '');
}

/** The Rocks tab: where each rock stands this week. Returns the week shown. */
export async function renderRocks(body, arg) {
  const thisWeek = weekStart(denverToday());
  const week = /^\d{4}-\d{2}-\d{2}$/.test(arg || '') ? weekStart(arg) : thisWeek;
  $('calTitle').textContent = weekTitle(week);
  $('calPrev').hidden = false; $('calNext').hidden = false;
  $('calPrev').onclick = () => { location.hash = '#/calendar/rocks/' + addDays(week, -7); };
  $('calNext').onclick = () => { location.hash = '#/calendar/rocks/' + addDays(week, 7); };
  const st = await loadWeek(week);
  const counts = (st.generated || st.instances.length ? rockCounts(st.rocks, st.slots, st.instances) : []).map((c) => ({
    ...c,
    done: st.instances.filter((i) => i.rockId === c.rockId && (c.counted === 'shared' || (i.person || null) === c.person) && i.status === 'done').length,
  }));
  const canAdd = week === thisWeek || week === addDays(thisWeek, 7);
  body.innerHTML = noticesHtml(st, true) + recordHtml(counts, st.names, canAdd) +
    '<p class="rules-link"><a href="#/calendar/week/' + week + '" class="link-btn">See this week</a>' +
    '<a href="#/calendar/rules" class="link-btn">Rules and pauses</a></p>';
  return week;
}

/* ── the sheet ───────────────────────────────────────────────────────────── */
let afterChange = () => {};
/** calendar.js re-renders whichever view is showing after a rock changes. */
export const onRockChange = (fn) => { afterChange = fn; };

let open = null; // { id } for a rock, { rockId, person } for a make-up

function showSheet(html) {
  $('rockSheet').innerHTML = html;
  openSheet($('rockSheet'));
}
export function closeSheet() {
  $('rockSheet').hidden = true;
  $('rockSheet').innerHTML = '';
  open = null;
  sheetClosed();
}
registerSheet($('rockSheet'), closeSheet);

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
    showSheet(addSheetHtml(rock, person, STATE.week, { now: denverNow(), names: STATE.names }));
  }
});

$('rockSheet').addEventListener('click', async (ev) => {
  if (ev.target.closest('[data-close]')) { closeSheet(); return; }
  if (!open) return;
  const check = ev.target.closest('[data-checkin]');
  if (check) { await act('rockCheckIn', { id: open.id, status: check.dataset.checkin }); return; }
  const cover = ev.target.closest('[data-cover]');
  if (cover) { await act('rockCover', { id: open.id, person: cover.dataset.cover || null }); return; }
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
