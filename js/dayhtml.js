// The calendar's phone views as HTML, built from plain entries so they are
// tested without a DOM: the two-lane day, the week strip above it, the week
// list, and the rock record. An entry is a rock instance or an event reduced
// to what a row needs:
//   { time, minutes, person, title, attrs, kind, state, sub, color, href }
// time is 'HH:MM', or '' for all day. person is an email, or null for both.
// attrs is the data-* string a tap is found by. state is '', 'ask', 'done',
// 'missed' or 'waiting'.
import { esc } from './util.js';
import { addDays, weekday } from '../supabase/functions/_shared/recur.js';

const minuteOf = (time) => +time.slice(0, 2) * 60 + +time.slice(3, 5);
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const INITIALS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '06:00' → '6a', '15:15' → '3:15p'. The gutter is 3rem wide; this is what fits. */
export function clockShort(time) {
  const h = +String(time).slice(0, 2);
  const m = String(time).slice(3, 5);
  return ((h + 11) % 12 + 1) + (m === '00' ? '' : ':' + m) + (h < 12 ? 'a' : 'p');
}

/** 'Sun, Dec 13'. */
export const dayTitle = (day) => WEEKDAYS[weekday(day) - 1] + ', ' + MONTHS[+day.slice(5, 7) - 1] + ' ' + (+day.slice(8, 10));

/**
 * Seven days to tap. marks: { [day]: 'ask' | 'missed' } puts a dot under a
 * day with a check-in waiting or a miss.
 */
export function weekStripHtml(week, focus, today, marks) {
  let out = '<nav class="wk-strip" aria-label="Days of this week">';
  for (let n = 0; n < 7; n++) {
    const day = addDays(week, n);
    const mark = (marks || {})[day] || '';
    out += '<a href="#/calendar/day/' + day + '" class="wk-chip' + (day === focus ? ' on' : '') + (day === today ? ' today' : '') + '"' +
      (day === focus ? ' aria-current="date"' : '') + '>' +
      '<span class="wk-init">' + INITIALS[n] + '</span><span class="wk-dom num">' + (+day.slice(8, 10)) + '</span>' +
      '<span class="wk-dot' + (mark ? ' ' + mark : '') + '"></span></a>';
  }
  return out + '</nav>';
}

const byClock = (a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : (a.kind === 'rock' ? 0 : 1) - (b.kind === 'rock' ? 0 : 1));

/**
 * Lay a day out as rows. With two lane people, an entry for one of them goes
 * in that person's column, paired with the other's entry at the same start;
 * an entry for both spans the row. Lanes are used only when both people have
 * an entry of their own that day: one busy parent does not need half a screen
 * of nothing beside them. Returns { lanes: [email, email] | null, rows }, a
 * row being { time, first, span } or { time, first, cells: [a, b] }.
 */
export function laneRows(entries, people) {
  const timed = entries.filter((e) => e.time).sort(byClock);
  const own = (people || []).filter((p) => timed.some((e) => e.person === p));
  const lanes = own.length === 2 ? own : null;
  const rows = [];
  for (const e of entries.filter((x) => !x.time)) rows.push({ time: '', first: false, span: e });
  for (let i = 0; i < timed.length;) {
    const time = timed[i].time;
    const group = [];
    while (i < timed.length && timed[i].time === time) group.push(timed[i++]);
    const at = rows.length;
    if (!lanes) {
      for (const e of group) rows.push({ time, first: false, span: e });
    } else {
      const a = group.filter((e) => e.person === lanes[0]);
      const b = group.filter((e) => e.person === lanes[1]);
      for (const e of group.filter((x) => !lanes.includes(x.person))) rows.push({ time, first: false, span: e });
      for (let n = 0; n < Math.max(a.length, b.length); n++) rows.push({ time, first: false, cells: [a[n] || null, b[n] || null] });
    }
    rows[at].first = true;
  }
  return { lanes, rows };
}

const STATE_TEXT = { ask: 'needs check-in', done: 'done', missed: 'missed' };

// The gutter says when a row starts; each entry says when it ends, because
// two entries on one row can end at different times.
const endText = (e) => (e.time && e.minutes
  ? 'to ' + clockShort(('0' + Math.floor(((minuteOf(e.time) + e.minutes) % 1440) / 60)).slice(-2) + ':' + ('0' + ((minuteOf(e.time) + e.minutes) % 60)).slice(-2))
  : '');

/** One entry. named says whose it is in the sub-line, for a row with no lane to say it. */
export function entryHtml(e, names, named) {
  const sub = [endText(e), e.sub, STATE_TEXT[e.state], named && e.person ? (names[e.person] || '') : ''].filter(Boolean).join(' · ');
  const cls = 'ent' + (e.kind === 'rock' ? ' rock' : '') + (e.state ? ' ' + e.state : '') + (e.href ? ' link' : '');
  const inner = '<span class="ent-title">' + (e.kind === 'rock' ? '<span class="rock-mark" aria-label="Rock">◆</span> ' : '') + esc(e.title) + '</span>' +
    (sub ? '<span class="ent-sub">' + esc(sub) + '</span>' : '');
  const style = e.color ? ' style="--cat:' + esc(e.color) + '"' : '';
  return e.href
    ? '<a class="' + cls + '"' + style + ' href="' + esc(e.href) + '" target="_blank" rel="noopener">' + inner + '</a>'
    : '<div class="' + cls + '"' + style + ' ' + (e.attrs || '') + ' role="button" tabindex="0">' + inner + '</div>';
}

const gutter = (row) => '<span class="day-time num">' + (row.first && row.time ? clockShort(row.time) : row.time ? '' : 'all day') + '</span>';

/**
 * The day. ctx: { names, people: [email, email], nowMinute } — nowMinute only
 * for today, where a rule marks the line between what has started and what
 * has not.
 */
export function dayHtml(entries, ctx) {
  if (!entries.length) return '<p class="muted day-empty">Nothing on this day.</p>';
  const { lanes, rows } = laneRows(entries, ctx.people);
  let out = '<div class="day' + (lanes ? ' lanes' : '') + '">';
  if (lanes) {
    out += '<div class="day-row day-head"><span></span><span>' + esc(ctx.names[lanes[0]] || '') + '</span><span>' + esc(ctx.names[lanes[1]] || '') + '</span></div>';
  }
  let marked = ctx.nowMinute == null;
  let started = false;
  rows.forEach((row) => {
    if (!marked && row.time && minuteOf(row.time) > ctx.nowMinute) {
      marked = true;
      // Only between two timed things: a rule above the day's first says nothing.
      if (started) out += '<div class="now-rule" aria-label="Now"></div>';
    }
    if (row.time) started = true;
    out += '<div class="day-row' + (row.first ? ' first' : '') + '">' + gutter(row) +
      (row.span
        ? '<div class="day-span">' + entryHtml(row.span, ctx.names, true) + '</div>'
        : row.cells.map((c) => (c ? entryHtml(c, ctx.names, false) : '<span class="ent-gap"></span>')).join('')) +
      '</div>';
  });
  return out + '</div>';
}

/**
 * Seven days at a glance: rocks and events, with the routine folded to a
 * count. days: [{ day, entries, quiet }].
 */
export function weekListHtml(days, ctx) {
  return '<div class="wk-list">' + days.map((d) => {
    const rows = laneRows(d.entries, []).rows.map((row) =>
      '<div class="day-row' + (row.first ? ' first' : '') + '">' + gutter(row) + '<div class="day-span">' + entryHtml(row.span, ctx.names, true) + '</div></div>').join('');
    const quiet = d.quiet
      ? '<a class="wk-quiet" href="#/calendar/day/' + d.day + '">+ ' + d.quiet + ' routine</a>'
      : (d.entries.length ? '' : '<span class="wk-quiet">Nothing planned.</span>');
    return '<section class="wk-day' + (d.day === ctx.today ? ' is-today' : '') + '">' +
      '<a class="wk-head" href="#/calendar/day/' + d.day + '">' + esc(WEEKDAYS[weekday(d.day) - 1] + ' ' + (+d.day.slice(8, 10))) + (d.day === ctx.today ? ' · today' : '') + '</a>' +
      (rows ? '<div class="day">' + rows + '</div>' : '') + quiet + '</section>';
  }).join('') + '</div>';
}

/**
 * The rock record: a ledger row per count, a pip per instance that counts
 * (done filled, planned outlined), empty places up to the target, and a tick
 * where the minimum falls. counts is rockCounts' output with done added.
 */
export function recordHtml(counts, names, canAdd) {
  if (!counts.length) return '<p class="muted">No rocks this week.</p>';
  return '<div class="rec">' + counts.map((c) => {
    const places = Math.max(c.target, c.count);
    let pips = '';
    for (let n = 0; n < places; n++) {
      pips += '<span class="pip' + (n < c.done ? ' done' : n < c.count ? ' planned' : '') + '"></span>';
      if (!c.paused && n + 1 === c.minimum && n + 1 < places) pips += '<span class="pip-min" title="Minimum"></span>';
    }
    const who = c.person ? ' · ' + esc(names[c.person] || c.person) : '';
    const sub = c.paused ? 'paused'
      : ['minimum ' + c.minimum, c.missed ? c.missed + ' missed' : '', c.below ? 'below minimum' : ''].filter(Boolean).join(' · ');
    return '<div class="rec-row' + (c.below ? ' below' : '') + '">' +
      '<div class="rec-head"><span>' + esc((c.emoji ? c.emoji + ' ' : '') + c.name) + who + '</span>' +
      '<span class="num">' + c.count + ' of ' + c.target + '</span></div>' +
      '<div class="pips" role="img" aria-label="' + c.done + ' done, ' + (c.count - c.done) + ' planned, target ' + c.target + '">' + pips + '</div>' +
      '<div class="rec-sub"><span class="muted">' + sub + '</span>' +
      (c.needsMakeup && canAdd ? '<button type="button" class="ok-ghost" data-makeup="' + esc(c.rockId) + '" data-person="' + esc(c.person || '') + '">Add a make-up</button>' : '') +
      '</div></div>';
  }).join('') + '</div>';
}

/**
 * A month cell's marks: one bar per entry, then a count of what did not fit.
 * What is particular to the day leads (an appointment, a birthday), then
 * rocks in coin, then the routine, so a day that differs from its
 * neighbours looks different. The day itself is one tap away.
 */
export function monthBarsHtml(entries, max) {
  const rank = (e) => (e.kind === 'rock' ? 1 : e.quiet ? 2 : 0);
  const sorted = entries.slice().sort((a, b) => rank(a) - rank(b));
  const bars = sorted.slice(0, max).map((e) =>
    '<span class="cal-bar' + (e.kind === 'rock' ? ' rock' : '') + (e.quiet ? ' quiet' : '') + (e.state ? ' ' + e.state : '') + '"' +
    (e.color ? ' style="--cat:' + esc(e.color) + '"' : '') + ' title="' + esc(e.title) + '"></span>').join('');
  return bars + (sorted.length > max ? '<span class="cal-more">+' + (sorted.length - max) + '</span>' : '');
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const UPCOMING_MAX = 200;

/**
 * What is ahead, for the list that looks years out: every one-off event, and
 * only the next occurrence of anything that repeats, so a weekly event is one
 * line and not two hundred. occurrences are sorted by day and time already.
 */
export function upcomingItems(occurrences) {
  const seen = new Set();
  const out = [];
  for (const o of occurrences) {
    if (o.repeating) {
      if (seen.has(o.eventId)) continue;
      seen.add(o.eventId);
    }
    out.push(o);
    if (out.length === UPCOMING_MAX) break;
  }
  return out;
}

/** The list itself, under a heading per month. Each row carries its words lower-cased for the search box. */
export function upcomingHtml(items, names) {
  if (!items.length) return '<p class="muted">Nothing ahead on the calendar.</p>';
  let month = '';
  let html = '';
  for (const o of items) {
    const ym = o.day.slice(0, 7);
    if (ym !== month) {
      month = ym;
      html += '<h3 class="up-month">' + MONTH_NAMES[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4) + '</h3>';
    }
    const who = o.who && names[o.who] ? names[o.who] : '';
    const sub = [o.time ? clockShort(o.time) : 'all day', o.repeating ? 'repeats' : '', who].filter(Boolean).join(' · ');
    html += '<a class="up-row" href="#/calendar/day/' + o.day + '" data-text="' + esc((o.title + ' ' + (o.notes || '')).toLowerCase()) + '">' +
      '<span class="up-day num">' + esc(dayTitle(o.day)) + '</span>' +
      '<span class="up-what"><b>' + esc(o.title) + '</b><span class="muted">' + esc(sub) + '</span></span></a>';
  }
  return html;
}
