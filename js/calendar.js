// The family calendar. It opens on today: the day, in two lanes when each
// parent has things of their own, with the week across the top to pick
// another. Week is seven days without the routine, Month the overview, Rocks
// the record. Every view renders the same sorted occurrence list, so a change
// to the data layer cannot make two views disagree.
import { sb, api } from './api.js';
import { $, esc, denverToday } from './util.js';
import { expandAll, officeOccurrence, sortOccurrences, addDays, weekday, timeLabel, fetchWindow, PAD_DAYS } from '../supabase/functions/_shared/recur.js';
import { monthMatrix, monthBounds, monthTitle, shiftMonth, dayLabel, WEEKDAY_INITIALS } from './calgrid.js';
import { weekStart } from '../supabase/functions/_shared/rocks.js';
import { renderRocks, loadWeek, loadNames, loadRockDays, rockEntries, dayMarks, noticesHtml, denverNow, onRockChange, closeSheet } from './week.js';
import { conflictsHtml, weekTitle } from './weekhtml.js';
import { dayHtml, weekListHtml, weekStripHtml, dayTitle, monthBarsHtml, upcomingItems, upcomingHtml } from './dayhtml.js';
import { registerSheet, openSheet, sheetClosed } from './sheet.js';
import { renderRules, onRulesChange } from './rules.js';

// Bars a month cell holds before it counts the rest: five still read as
// separate marks in a phone-width cell.
const MONTH_BARS = 5;
let CATS = {};
// The day the calendar is looking at. Switching tabs keeps it: Week shows
// the week it is in, Month its month, and a new event starts on it.
let FOCUS = denverToday();
// email → first name, for the Who picker and the rocks an event runs into.
let NAMES = {};

// The list the screen last drew, so a click can find the occurrence behind a
// row without re-reading.
let LAST_ITEMS = [];

// What the form needs about a series that an occurrence alone cannot say: the
// stored row. An occurrence carries whatever the rule produced and an exception
// then overrode — a different day, title, time, category — and none of that is
// what an edit of the whole series acts on.
const SERIES = new Map();

async function loadCategories() {
  const { data, error } = await sb.from('event_categories').select('*').order('sort');
  if (error) throw new Error(error.message);
  CATS = Object.fromEntries(data.map((c) => [c.id, c]));
  return data;
}

// One read path for every view: series, their exceptions, and the office cache.
async function loadWindow(from, to) {
  SERIES.clear();
  // Series are selected over a wider window than they are drawn over, for the
  // reason fetchWindow gives. Office rows are one occurrence each with nothing
  // that can move them, so they are read over the window as asked.
  const fetch = fetchWindow(from, to);
  const [series, office] = await Promise.all([
    sb.from('events').select('id,title,notes,category_id,day,time,minutes,repeat,repeat_until,who,remind')
      .lte('day', fetch.to),
    sb.from('office_items').select('*').gte('day', from).lte('day', to),
  ]);
  if (series.error) throw new Error(series.error.message);
  if (office.error) throw new Error(office.error.message);

  // The overlap test is more than a column filter can say, so it is applied
  // here: a repeating series that started years ago still counts, a one-off
  // that happened years ago does not.
  const rows = series.data.filter((r) => (r.repeat ? !r.repeat_until || r.repeat_until >= fetch.from : r.day >= fetch.from));
  const ids = rows.map((r) => r.id);
  let exceptions = [];
  if (ids.length) {
    const { data, error } = await sb.from('event_exceptions').select('*').in('event_id', ids);
    if (error) throw new Error(error.message);
    exceptions = data.map((e) => ({ eventId: e.event_id, day: e.day, skipped: e.skipped, override: e.override }));
  }
  const mine = rows.map((r) => ({
    id: r.id, title: r.title, notes: r.notes, categoryId: r.category_id,
    day: r.day, time: r.time, minutes: r.minutes, repeat: r.repeat, repeatUntil: r.repeat_until, who: r.who || null, remind: r.remind,
  }));
  for (const s of mine) SERIES.set(s.id, s);
  const items = sortOccurrences(expandAll(mine, exceptions, from, to).concat(office.data.map(officeOccurrence)));
  LAST_ITEMS = items;
  return { items, office: office.data };
}

const color = (id) => (CATS[id] && CATS[id].color) || '#8d9bb5';
// A quiet category is the daily routine. Every view shows it; the month
// draws it last, so what is particular to a day gets the bars first.
const quiet = (o) => !!(CATS[o.categoryId] && CATS[o.categoryId].quiet);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const VIEWS = ['day', 'week', 'month', 'rocks', 'rules', 'upcoming'];
// As far ahead as the expander will go in one window: five years.
const UPCOMING_DAYS = 1825;

export async function renderCalendar(asked, arg) {
  // An old link to the agenda lands on the week, which took over its job.
  const view = VIEWS.includes(asked) ? asked : asked === 'agenda' ? 'week' : 'day';
  const body = $('calBody');
  for (const [id, v] of [['calTabDay', 'day'], ['calTabWeek', 'week'], ['calTabMonth', 'month'], ['calTabRocks', 'rocks']]) {
    $(id).className = view === v ? 'seg-on' : 'ghost';
  }
  closeSheet();
  closeEditor();
  $('calMenu').open = false;
  $('calStrip').hidden = view !== 'day';
  $('calAdd').hidden = view === 'rocks' || view === 'rules' || view === 'upcoming';
  body.innerHTML = '<p class="muted">Loading…</p>';
  try {
    [, NAMES] = await Promise.all([loadCategories(), loadNames()]);
    renderCatList();
    if (view === 'month') await renderMonth(body, /^\d{4}-\d{2}$/.test(arg || '') ? arg : FOCUS.slice(0, 7));
    else if (view === 'week') await renderWeekList(body, isDay(arg) ? arg : FOCUS);
    else if (view === 'rocks') keepFocusIn(await renderRocks(body, isDay(arg) ? arg : FOCUS));
    else if (view === 'rules') await renderRules(body);
    else if (view === 'upcoming') await renderUpcoming(body);
    else await renderDay(body, isDay(arg) ? arg : denverToday());
  } catch (err) {
    body.innerHTML = '<p class="cal-error">' + esc(err.message) + '</p>';
  }
}

// Stepping to another week moves the day in view with it: to today when the
// week is this one, to its Monday otherwise.
function keepFocusIn(week) {
  if (weekStart(FOCUS) === week) return;
  const today = denverToday();
  FOCUS = weekStart(today) === week ? today : week;
}

function officeAge(rows) {
  const el = $('calOfficeAge');
  if (!rows.length) { el.hidden = true; return; }
  const newest = rows.reduce((a, r) => (r.fetched_at > a ? r.fetched_at : a), rows[0].fetched_at);
  const mins = Math.round((Date.now() - new Date(newest).getTime()) / 60000);
  el.hidden = false;
  el.textContent = 'Office items synced ' + (mins < 2 ? 'just now' : mins < 60 ? mins + ' minutes ago' : Math.round(mins / 60) + ' hours ago') + '.';
}

/** An occurrence as the entry dayhtml.js draws. */
function eventEntry(o) {
  return {
    kind: 'event', time: o.time ? String(o.time).slice(0, 5) : '', minutes: o.minutes, person: o.who || null,
    title: o.title, sub: o.business || '', color: color(o.categoryId),
    state: o.done ? 'done' : o.waitsOnClient ? 'waiting' : '',
    quiet: quiet(o),
    // Office items are edited in the office; family events open the editor.
    href: o.readOnly && o.url ? o.url : '',
    attrs: 'data-event="' + esc(o.eventId) + '" data-day="' + esc(o.seriesDay) + '"',
  };
}

async function renderWeekList(body, anyDay) {
  const today = denverToday();
  const week = weekStart(anyDay);
  keepFocusIn(week);
  const [{ items, office }, st] = await Promise.all([loadWindow(week, addDays(week, 6)), loadWeek(week)]);
  officeAge(office);
  $('calTitle').textContent = weekTitle(week);
  $('calPrev').hidden = false; $('calNext').hidden = false;
  $('calPrev').onclick = () => { location.hash = '#/calendar/week/' + addDays(week, -7); };
  $('calNext').onclick = () => { location.hash = '#/calendar/week/' + addDays(week, 7); };
  const now = denverNow();
  const days = [];
  for (let n = 0; n < 7; n++) {
    const day = addDays(week, n);
    days.push({ day, entries: rockEntries(st, day, now).concat(items.filter((o) => o.day === day).map(eventEntry)), quiet: 0 });
  }
  body.innerHTML = noticesHtml(st, false) + weekListHtml(days, { names: NAMES, today });
}

// Everything ahead that is not routine, for finding an appointment made
// months ago. The routine and rocks are the same every week; they are not
// what anyone looks for here.
async function renderUpcoming(body) {
  const today = denverToday();
  const { items } = await loadWindow(today, addDays(today, UPCOMING_DAYS));
  $('calTitle').textContent = 'Upcoming';
  $('calPrev').hidden = true; $('calNext').hidden = true;
  const list = upcomingItems(items.filter((o) => !quiet(o) && !o.readOnly));
  body.innerHTML = '<input id="upSearch" type="search" placeholder="Search events" aria-label="Search events" autocomplete="off" />' +
    '<div id="upList">' + upcomingHtml(list, NAMES) + '</div><p id="upNone" class="muted" hidden>No event matches.</p>';
  $('upSearch').addEventListener('input', () => {
    const q = $('upSearch').value.trim().toLowerCase();
    let shown = 0;
    for (const row of body.querySelectorAll('.up-row')) {
      row.hidden = !!q && !row.dataset.text.includes(q);
      if (!row.hidden) shown++;
    }
    // A month with nothing left under it is only noise.
    for (const h of body.querySelectorAll('.up-month')) {
      let el = h.nextElementSibling;
      let any = false;
      while (el && !el.classList.contains('up-month')) { if (!el.hidden) any = true; el = el.nextElementSibling; }
      h.hidden = !any;
    }
    $('upNone').hidden = shown > 0 || !list.length;
  });
}

async function renderMonth(body, ym) {
  const today = denverToday();
  const { from, to } = monthBounds(ym);
  const [{ items, office }, rocks] = await Promise.all([loadWindow(from, to), loadRockDays(from, to)]);
  officeAge(office);
  $('calTitle').textContent = monthTitle(ym);
  $('calPrev').hidden = false; $('calNext').hidden = false;
  $('calPrev').onclick = () => { location.hash = '#/calendar/month/' + shiftMonth(ym, -1); };
  $('calNext').onclick = () => { location.hash = '#/calendar/month/' + shiftMonth(ym, 1); };

  // Everything on each day: how full it is.
  const byDay = {};
  for (const o of items) (byDay[o.day] ||= []).push(eventEntry(o));
  const cells = monthMatrix(ym).map((week) => week.map((day) => {
    const list = (rocks[day] || []).concat(byDay[day] || []);
    return '<a class="cal-cell' + (day.slice(0, 7) === ym ? '' : ' outside') + (day === today ? ' today' : '') +
      '" href="#/calendar/day/' + day + '" aria-label="' + esc(dayTitle(day) + ', ' + list.length + (list.length === 1 ? ' item' : ' items')) + '">' +
      '<span class="cal-dom">' + (+day.slice(8, 10)) + '</span>' +
      '<span class="cal-bars">' + monthBarsHtml(list, MONTH_BARS) + '</span></a>';
  }).join('')).join('');

  body.innerHTML =
    '<div class="cal-grid-head">' + WEEKDAY_INITIALS.map((d) => '<span>' + d + '</span>').join('') + '</div>' +
    '<div class="cal-grid">' + cells + '</div>';
}

async function renderDay(body, day) {
  const today = denverToday();
  const week = weekStart(day);
  FOCUS = day;
  const [{ items, office }, st] = await Promise.all([loadWindow(day, day), loadWeek(week)]);
  officeAge(office);
  $('calTitle').textContent = dayTitle(day);
  $('calPrev').hidden = false; $('calNext').hidden = false;
  // The strip picks the day; the arrows turn the week under it.
  $('calPrev').onclick = () => { location.hash = '#/calendar/day/' + addDays(day, -7); };
  $('calNext').onclick = () => { location.hash = '#/calendar/day/' + addDays(day, 7); };
  const now = denverNow();
  $('calStrip').innerHTML = weekStripHtml(week, day, today, dayMarks(st, now));
  const entries = rockEntries(st, day, now).concat(items.filter((o) => o.day === day).map(eventEntry));
  body.innerHTML = noticesHtml(st, false) +
    dayHtml(entries, { names: NAMES, people: Object.keys(NAMES), nowMinute: day === today ? now.minute : null });
}

const go = (hash) => { location.hash = hash; };
$('calTabDay').addEventListener('click', () => go(FOCUS === denverToday() ? '#/calendar' : '#/calendar/day/' + FOCUS));
$('calTabWeek').addEventListener('click', () => go('#/calendar/week/' + weekStart(FOCUS)));
$('calTabMonth').addEventListener('click', () => go('#/calendar/month/' + FOCUS.slice(0, 7)));
$('calTabRocks').addEventListener('click', () => go('#/calendar/rocks/' + weekStart(FOCUS)));
$('calToday').addEventListener('click', () => {
  // Already there: the hash will not change, so draw it again by hand.
  if (location.hash === '#/calendar') renderCalendar('day'); else go('#/calendar');
});
// A row is a div so it can hold two lines; give it a button's keys.
$('calBody').addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('.ent[role="button"]')) { ev.preventDefault(); ev.target.click(); }
});

/* ── the editor ───────────────────────────────────────────────────────────── */
// What the open form is editing: a new event, a whole series, or one occurrence.
let editing = null; // { id, seriesDay, scope: 'series' | 'occurrence' }

function openEditor(occurrence) {
  const e = occurrence;
  // The form opens on the series as it is stored. An occurrence edit substitutes
  // the fields an exception may override below, once the scope is known; a
  // series edit must never carry one occurrence's override back onto the rest.
  const series = e ? SERIES.get(e.eventId) || e : null;
  editing = e ? { id: e.eventId, seriesDay: e.seriesDay, title: series.title, scope: 'series' } : null;
  $('calFormError').hidden = true;
  showConflicts(null);
  endBad = false;
  deleteArmed = false;
  $('calDelete').textContent = 'Delete';
  $('calScopeAsk').hidden = true;
  $('calForm').hidden = false;
  $('calWho').innerHTML = '<option value="">Both</option>' + Object.entries(NAMES)
    .map(([email, name]) => '<option value="' + esc(email) + '">' + esc(name) + '</option>').join('');
  $('calWho').value = (series && series.who) || '';
  $('calRemind').value = String(series && series.remind != null ? series.remind : 60);
  // One occurrence is for the same people as the rest of its series.
  $('calWho').disabled = false;
  $('calId').value = e ? e.eventId : '';
  $('calTitleInput').value = e ? series.title : '';
  $('calNotes').value = e ? series.notes || '' : '';
  $('calDay').value = e ? series.day : FOCUS;
  // A new event is at a time more often than not; all day is one tap away.
  $('calAllDay').checked = !!e && !series.time;
  $('calTime').value = e && series.time ? String(series.time).slice(0, 5) : nextHour(FOCUS);
  $('calMinutes').value = e && series.minutes ? series.minutes : 60;
  // A retired category leaves the picker but keeps its events, so an edit that
  // never touched the category needs an option to round-trip through — the
  // series' own, and the one an occurrence edit may substitute for it.
  const options = Object.values(CATS).filter((c) => c.active && !c.system);
  for (const id of e ? [series.categoryId, e.categoryId] : []) {
    if (CATS[id] && !options.some((c) => c.id === id)) options.push(CATS[id]);
  }
  $('calCategory').innerHTML = options
    .map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('');
  if (e) $('calCategory').value = series.categoryId;
  $('calRepeat').value = series && series.repeat ? series.repeat.freq : '';
  $('calUntil').value = series && series.repeatUntil ? series.repeatUntil : '';
  $('calDelete').hidden = !e;
  // Only an occurrence edit is bounded, and the click handler sets that bound
  // once it knows the scope; every other open must clear it again.
  $('calDay').min = ''; $('calDay').max = '';
  // An occurrence edit hides this below; every other open must show it again,
  // since nothing else resets it.
  $('calRepeat').closest('label').hidden = false;
  // Only a stored weekly rule seeds these; anything else leaves them empty so
  // the first switch to weekly picks up whatever date is in the form by then.
  // A rule with no day list is one recur.js refuses to expand, guarded here
  // for the same reason it is guarded there.
  const stored = series && series.repeat && series.repeat.freq === 'weekly' && Array.isArray(series.repeat.days)
    ? series.repeat.days : null;
  setWeekdays(stored || []);
  // A stored rule is somebody's choice already; only a set this module seeded
  // is allowed to follow the date around.
  weekdaysPicked = !!stored;
  // Repeat and notes stay folded unless this event already has them.
  $('calMore').open = !!(series && (series.repeat || series.notes));
  showScope(e, 'series');
  syncFormBits();
  openSheet($('calEditor'));
  // A new event starts with its name; an edit is usually about something else,
  // and focusing the name would cover half the sheet with the keyboard.
  if (!e) $('calTitleInput').focus();
}

// The start a new event is offered: the next whole hour today, 9:00 any other day.
function nextHour(day) {
  if (day !== denverToday()) return '09:00';
  const h = Math.min(Math.floor(denverNow().minute / 60) + 1, 21);
  return ('0' + h).slice(-2) + ':00';
}

/* The pickers a thumb can use, drawn over the selects that hold the value. */
function paintPickers() {
  const who = $('calWho');
  $('calWhoSeg').innerHTML = [...who.options].map((o) =>
    '<button type="button" class="' + (o.value === who.value ? 'seg-on' : 'ghost') + '" data-who="' + esc(o.value) + '"' +
    ' aria-pressed="' + (o.value === who.value) + '"' + (who.disabled ? ' disabled' : '') + '>' + esc(o.textContent) + '</button>').join('');
  const cat = $('calCategory');
  $('calCatChips').innerHTML = [...cat.options].map((o) =>
    '<button type="button" class="cat-chip' + (o.value === cat.value ? ' on' : '') + '" style="--cat:' + esc(color(o.value)) + '" data-cat="' + esc(o.value) + '"' +
    ' aria-pressed="' + (o.value === cat.value) + '">' + esc(o.textContent) + '</button>').join('');
}
$('calWhoSeg').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-who]');
  if (b) { $('calWho').value = b.dataset.who; paintPickers(); }
});
$('calCatChips').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-cat]');
  if (b) { $('calCategory').value = b.dataset.cat; paintPickers(); }
});

/* An end time is how people say how long; the form still stores minutes. */
const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const toTime = (m) => ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2);
// Set while the end time typed is not after the start, so Save can say so.
let endBad = false;
function paintEnd() {
  const minutes = Number($('calMinutes').value) || 60;
  $('calEnd').value = toTime((toMin($('calTime').value || '09:00') + minutes) % 1440);
  for (const b of $('calDurs').querySelectorAll('[data-dur]')) b.classList.toggle('on', +b.dataset.dur === minutes);
}
$('calTime').addEventListener('change', () => { endBad = false; paintEnd(); });
$('calEnd').addEventListener('change', () => {
  const length = toMin($('calEnd').value || '00:00') - toMin($('calTime').value || '00:00');
  endBad = !(length > 0);
  if (endBad) return formError('the end has to be after the start');
  $('calFormError').hidden = true;
  $('calMinutes').value = length;
  paintEnd();
});
$('calDurs').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-dur]');
  if (!b) return;
  endBad = false;
  $('calFormError').hidden = true;
  $('calMinutes').value = b.dataset.dur;
  paintEnd();
});

// Whether the weekday ticks are somebody's choice or this module's default.
let weekdaysPicked = false;

function syncFormBits() {
  $('calTimed').hidden = $('calAllDay').checked;
  $('calUntilWrap').hidden = !$('calRepeat').value;
  const weekly = $('calRepeat').value === 'weekly';
  $('calWeekdays').hidden = !weekly;
  // The start weekday is the one day a weekly rule must contain, so it is the
  // default — and it follows the date until somebody ticks a box themselves,
  // after which their set stands and the validator speaks if it has to.
  if (weekly && !weekdaysPicked) setWeekdays([weekday($('calDay').value)]);
  paintEnd();
  paintPickers();
}

const weekdayBoxes = () => [...$('calWeekdays').querySelectorAll('[data-weekday]')];
const weekdaysFromForm = () => weekdayBoxes().filter((b) => b.checked).map((b) => +b.dataset.weekday);
const setWeekdays = (days) => { for (const b of weekdayBoxes()) b.checked = days.includes(+b.dataset.weekday); };

// Which of the two edits is open, said rather than inferred from whether the
// Repeat control happens to be showing. A one-off has only one meaning.
function showScope(occurrence, scope) {
  const el = $('calScope');
  el.hidden = !occurrence || !occurrence.repeating;
  if (el.hidden) return;
  el.textContent = scope === 'occurrence'
    ? 'Editing this occurrence · ' + dayLabel(occurrence.day, denverToday())
    : 'Editing the whole series';
}

function repeatFromForm(day, prev) {
  const freq = $('calRepeat').value;
  if (!freq) return null;
  // An imported series can repeat on several weekdays; re-deriving from the
  // start day alone would silently drop the others. An empty set never reaches
  // here from the picker — submitEvent refuses it — so the fallbacks only stand
  // in for a picker that was never shown, as in an occurrence edit.
  if (freq === 'weekly') {
    const chosen = weekdaysFromForm();
    if (chosen.length) return { freq, days: chosen };
    return prev && prev.freq === 'weekly' && prev.days.includes(weekday(day))
      ? { freq, days: prev.days }
      : { freq, days: [weekday(day)] };
  }
  if (freq === 'monthly') return { freq, day: +day.slice(8, 10) };
  return { freq };
}

function formError(message) {
  $('calFormError').hidden = false;
  $('calFormError').textContent = message;
}

// A save refused for sitting on a rock comes back with the rocks in question.
// They are listed under the form with a move or a delete each, and the next
// Save sends those decisions along with the event.
function showConflicts(res) {
  const list = (res && res.conflicts) || [];
  $('calConflicts').innerHTML = conflictsHtml(list, { names: NAMES, today: denverToday(), blocked: !!(res && res.blocked) });
  $('calConflicts').hidden = !list.length;
}

function resolutionsFromForm() {
  return [...$('calConflicts').querySelectorAll('[data-conflict]')].map((el) => {
    const picked = el.querySelector('input[type="radio"]:checked');
    return picked && picked.value === 'delete'
      ? { id: el.dataset.conflict, delete: true }
      : { id: el.dataset.conflict, day: el.querySelector('select[name="day"]').value, time: el.querySelector('input[name="time"]').value };
  });
}

async function submitEvent(ev) {
  ev.preventDefault();
  const day = $('calDay').value;
  // Unticking every box is a choice, not a slip; filling one back in would save
  // a rule nobody picked. Said here rather than at the far end of a round trip.
  if (!$('calWeekdays').hidden && !weekdaysFromForm().length) {
    return formError('a weekly repeat needs at least one weekday');
  }
  const allDay = $('calAllDay').checked;
  if (!allDay && endBad) return formError('the end has to be after the start');
  const prevRule = editing && SERIES.get(editing.id) ? SERIES.get(editing.id).repeat : null;
  const payload = {
    id: $('calId').value || undefined,
    title: $('calTitleInput').value,
    notes: $('calNotes').value,
    categoryId: $('calCategory').value,
    day,
    time: allDay ? null : $('calTime').value,
    minutes: allDay ? null : Number($('calMinutes').value),
    repeat: repeatFromForm(day, prevRule),
    repeatUntil: $('calUntil').value || null,
    who: $('calWho').value || null,
    remind: Number($('calRemind').value),
    resolutions: resolutionsFromForm(),
  };
  const res = editing && editing.scope === 'occurrence'
    ? await api('occurrenceSave', {
        eventId: editing.id, day: editing.seriesDay,
        override: { title: payload.title, notes: payload.notes, categoryId: payload.categoryId,
                    day: payload.day, time: payload.time, minutes: payload.minutes },
        resolutions: payload.resolutions,
      })
    : await api('eventSave', payload);
  if (!res.ok) { showConflicts(res); return formError(res.error); }
  closeEditor();
  await renderCalendar(currentView(), currentArg());
}

async function deleteEvent() {
  if (!editing) return;
  // Deleting a series takes every occurrence and every exception row with it,
  // and there is no undo anywhere in this app, so it takes a second tap.
  const series = SERIES.get(editing.id);
  if (editing.scope !== 'occurrence' && series && series.repeat && !deleteArmed) {
    deleteArmed = true;
    $('calDelete').textContent = 'Delete every occurrence?';
    return;
  }
  const res = editing.scope === 'occurrence'
    ? await api('occurrenceSkip', { eventId: editing.id, day: editing.seriesDay })
    : await api('eventDelete', { id: editing.id });
  if (!res.ok) return formError(res.error);
  closeEditor();
  await renderCalendar(currentView(), currentArg());
}

let deleteArmed = false;

function closeEditor() {
  $('calEditor').hidden = true;
  editing = null;
  showConflicts(null);
  // Closed while it was still asking which one: nobody chose.
  answerScope(null);
  sheetClosed();
}
registerSheet($('calEditor'), closeEditor);

// The hash is the source of truth for which view to re-render after a write.
const currentView = () => location.hash.slice(11).split('/')[0] || 'day';
const currentArg = () => location.hash.slice(11).split('/')[1];

onRockChange(() => renderCalendar(currentView(), currentArg()));
onRulesChange(() => renderCalendar(currentView(), currentArg()));

// A repeating event asks which it means, in the sheet the answer will fill;
// a one-off has only one answer. Resolves to null if the sheet is closed.
let scopeAsked = null;
function askScope(occurrence) {
  if (!occurrence.repeating) return Promise.resolve('series');
  return new Promise((resolve) => {
    scopeAsked = resolve;
    $('calScopeTitle').textContent = occurrence.title;
    $('calForm').hidden = true;
    $('calScopeAsk').hidden = false;
    openSheet($('calEditor'));
  });
}
function answerScope(scope) {
  const resolve = scopeAsked;
  scopeAsked = null;
  if (resolve) resolve(scope);
}
$('calScopeOne').addEventListener('click', () => answerScope('occurrence'));
$('calScopeAll').addEventListener('click', () => answerScope('series'));

$('calBody').addEventListener('click', async (ev) => {
  const row = ev.target.closest('[data-event]');
  if (!row) return;
  const found = LAST_ITEMS.find((o) => o.eventId === row.dataset.event && o.seriesDay === row.dataset.day);
  // Office items are edited in the office; a url-less one still renders as a div.
  if (!found || found.readOnly) return;
  const scope = await askScope(found);
  if (!scope) return;
  openEditor(found);
  editing.scope = scope;
  // A whole-series edit keeps the stored values openEditor seeded; an occurrence
  // edit is about this one date, so everything an exception may override comes
  // from the occurrence instead. These are OVERRIDABLE, in one place.
  if (scope === 'occurrence') {
    $('calTitleInput').value = found.title;
    $('calNotes').value = found.notes || '';
    $('calCategory').value = found.categoryId;
    $('calDay').value = found.day;
    $('calAllDay').checked = !found.time;
    $('calTime').value = found.time ? String(found.time).slice(0, 5) : '09:00';
    $('calMinutes').value = found.minutes || 60;
    // The all-day tick moved with them, so the timed fields have to follow it.
    syncFormBits();
    // The expander only reaches PAD_DAYS past a view's edge, so a longer move
    // would leave the occurrence in no view at all. Say so in the picker rather
    // than at the far end of a round trip.
    $('calDay').min = addDays(found.seriesDay, -PAD_DAYS);
    $('calDay').max = addDays(found.seriesDay, PAD_DAYS);
  }
  $('calWho').disabled = scope === 'occurrence';
  paintPickers();
  // Editing one occurrence cannot change the rule, so the rule controls go away.
  $('calRepeat').closest('label').hidden = scope === 'occurrence';
  $('calUntilWrap').hidden = scope === 'occurrence' || !$('calRepeat').value;
  $('calWeekdays').hidden = scope === 'occurrence' || $('calRepeat').value !== 'weekly';
  showScope(found, scope);
});

$('calAdd').addEventListener('click', () => openEditor(null));
$('calCancel').addEventListener('click', closeEditor);
$('calDelete').addEventListener('click', deleteEvent);
$('calForm').addEventListener('submit', submitEvent);
$('calAllDay').addEventListener('change', syncFormBits);
$('calRepeat').addEventListener('change', syncFormBits);
$('calDay').addEventListener('change', syncFormBits);
$('calWeekdays').addEventListener('change', () => { weekdaysPicked = true; });

// Months and years ahead are a lot of taps on the arrows; a date goes straight there.
$('calGoto').addEventListener('change', () => {
  const day = $('calGoto').value;
  if (!isDay(day)) return;
  $('calMenu').open = false;
  $('calGoto').value = '';
  location.hash = '#/calendar/day/' + day;
});

$('calCatsOpen').addEventListener('click', () => {
  $('calMenu').open = false;
  $('calCats').hidden = false;
  $('calCats').open = true;
  $('calCats').scrollIntoView({ block: 'start', behavior: 'smooth' });
});
// A tap anywhere else puts the menu away.
document.addEventListener('click', (ev) => { if (!ev.target.closest('#calMenu')) $('calMenu').open = false; });

$('calSync').addEventListener('click', async () => {
  $('calMenu').open = false;
  $('calSync').disabled = true;
  const res = await api('officeRefresh', {});
  $('calSync').disabled = false;
  if (!res.ok) { $('calOfficeAge').hidden = false; $('calOfficeAge').textContent = res.error; return; }
  await renderCalendar(currentView(), currentArg());
});

/* ── categories ───────────────────────────────────────────────────────────── */
// The three system rows are the importer's and cannot be retired, but their
// colors are as editable as any other: they appear on the same calendar.
function renderCatList() {
  $('calCatList').innerHTML = Object.values(CATS).filter((c) => c.active).map((c) =>
    '<div class="cal-cat" data-id="' + esc(c.id) + '">' +
    '<input type="color" value="' + esc(c.color) + '" data-color />' +
    '<input type="text" value="' + esc(c.name) + '" maxlength="40" data-name />' +
    (c.system ? '<span class="muted cal-cat-tag">office</span>' : '<button type="button" class="ghost" data-retire>Retire</button>') +
    '</div>').join('');
}

async function saveCat(id, name, color) {
  const res = await api('calCategorySave', { id, name, color });
  $('calCatError').hidden = res.ok;
  if (!res.ok) { $('calCatError').textContent = res.error; return false; }
  await renderCalendar(currentView(), currentArg());
  return true;
}

$('calCatList').addEventListener('change', async (ev) => {
  const row = ev.target.closest('.cal-cat');
  if (!row) return;
  await saveCat(row.dataset.id, row.querySelector('[data-name]').value, row.querySelector('[data-color]').value);
});

$('calCatList').addEventListener('click', async (ev) => {
  if (!ev.target.matches('[data-retire]')) return;
  const row = ev.target.closest('.cal-cat');
  if (!window.confirm('Retire this category? Events already using it keep it.')) return;
  const res = await api('calCategoryRetire', { id: row.dataset.id });
  $('calCatError').hidden = res.ok;
  if (!res.ok) { $('calCatError').textContent = res.error; return; }
  await renderCalendar(currentView(), currentArg());
});

// The picker keeps whatever was chosen last, which reads as the next category's
// colour already being decided.
const NEW_CAT_COLOR = $('calCatColor').value;

$('calCatForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (await saveCat(null, $('calCatName').value, $('calCatColor').value)) {
    $('calCatName').value = '';
    $('calCatColor').value = NEW_CAT_COLOR;
  }
});
