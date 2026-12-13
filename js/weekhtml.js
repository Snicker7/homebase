// The week view's HTML, built from plain data so it is tested without a DOM.
// The rules behind it (what counts, what may move) are in rocks.js; this file
// only says them on screen.
import { esc } from './util.js';
import { addDays, weekday, timeLabel } from '../supabase/functions/_shared/recur.js';
import { needsCheckIn, checkInOpen, hasEnded } from '../supabase/functions/_shared/rocks.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const md = (day) => MONTHS[+day.slice(5, 7) - 1] + ' ' + (+day.slice(8, 10));

/** "Dec 14 – 20", or "Dec 28 – Jan 3" across a month. */
export function weekTitle(week) {
  const end = addDays(week, 6);
  return md(week) + ' – ' + (end.slice(5, 7) === week.slice(5, 7) ? +end.slice(8, 10) : md(end));
}

export const dayHeading = (day, today) =>
  WEEKDAYS[weekday(day) - 1] + ' ' + (+day.slice(8, 10)) + (day === today ? ' · today' : '');

/** names maps an email to a first name; null is both and says nothing. */
const forWho = (person, names) => (person ? ' · ' + esc(names[person] || person) : '');

/** One tile per rock, or per person for a rock each of them has. */
export function countersHtml(counts, names) {
  if (!counts.length) return '';
  return '<div class="rock-counts">' + counts.map((c) =>
    '<div class="rock-count' + (c.below ? ' below' : '') + '">' +
      '<span class="rock-count-name">' + esc((c.emoji ? c.emoji + ' ' : '') + c.name) + forWho(c.person, names) + '</span>' +
      '<b class="num">' + c.count + '</b>' +
      '<span class="muted">' + (c.minimum === c.target ? 'of ' + c.target : 'min ' + c.minimum + ' · target ' + c.target) + '</span>' +
    '</div>').join('') + '</div>';
}

/** Rule 10: a rock a miss has taken below its minimum asks for a make-up. */
export function makeupHtml(counts, names, canAdd) {
  return counts.filter((c) => c.needsMakeup).map((c) =>
    '<div class="rock-makeup"><span>' + esc(c.name) + forWho(c.person, names) + ' is at ' + c.count +
    ', below the minimum of ' + c.minimum + '.</span>' +
    (canAdd ? '<button type="button" class="ok-ghost" data-makeup="' + esc(c.rockId) + '" data-person="' + esc(c.person || '') + '">Add a make-up</button>' : '') +
    '</div>').join('');
}

const STATUS = { done: 'done', missed: 'missed' };

/** A rock on a day. now is { day, minute }. */
export function rockRowHtml(inst, now, names) {
  const waiting = needsCheckIn(inst, now);
  const label = STATUS[inst.status] || (waiting ? 'needs check-in' : '');
  return '<div class="cal-item rock' + (inst.status === 'missed' ? ' missed' : '') + (inst.status === 'done' ? ' done' : '') + (waiting ? ' waiting-on' : '') +
    '" data-rock="' + esc(inst.id) + '">' +
    '<span class="cal-when">' + esc(timeLabel(inst.time, inst.minutes)) + '</span>' +
    '<span class="cal-what"><span class="rock-mark" aria-label="Rock">◆</span> <span class="cal-title-text">' + esc(inst.title) + '</span>' + forWho(inst.person, names) + '</span>' +
    (label ? '<span class="rock-status">' + label + '</span>' : '') +
    '</div>';
}

/** The days a rock may still move to: today on, inside its week. */
export function dayOptions(week, today) {
  const out = [];
  for (let n = 0; n < 7; n++) {
    const day = addDays(week, n);
    if (day >= today) out.push({ value: day, label: dayHeading(day, today) });
  }
  return out;
}

const daySelect = (name, week, today, picked) =>
  '<select name="' + name + '">' + dayOptions(week, today).map((o) =>
    '<option value="' + o.value + '"' + (o.value === picked ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('') + '</select>';

const timeInput = (name, value) => '<input type="time" name="' + name + '" step="900" value="' + esc(value) + '" required />';

/**
 * What tapping a rock opens. ctx: { now, names, rock, canDelete }. Which
 * buttons appear is the rules made visible: a check-in once it has ended, a
 * move while it is still planned, and delete only while the minimum holds.
 */
export function sheetHtml(inst, ctx) {
  const { now, names, rock } = ctx;
  const ended = hasEnded(inst, now);
  const open = checkInOpen(inst, now.day);
  const head =
    '<h3><span class="rock-mark">◆</span> ' + esc(inst.title) + forWho(inst.person, names) + '</h3>' +
    '<p class="muted">' + esc(dayHeading(inst.day, now.day)) + ' · ' + esc(timeLabel(inst.time, inst.minutes)) +
    (inst.status !== 'scheduled' ? ' · ' + inst.status : '') + '</p>';
  let body = '';
  if (ended && open) {
    body += '<div class="row">' +
      '<button type="button" class="ok" data-checkin="done">Done</button>' +
      '<button type="button" class="ghost" data-checkin="missed">Missed</button></div>';
  } else if (ended) {
    body += '<p class="muted">This week is closed.</p>';
  }
  if (inst.status === 'scheduled') {
    const days = dayOptions(inst.week, now.day);
    if (days.length) {
      body += '<form class="rock-move row" data-move>' +
        '<span class="field-label">' + (ended ? 'Didn\'t happen yet? Move it' : 'Move it') + '</span>' +
        daySelect('day', inst.week, now.day, inst.day >= now.day ? inst.day : now.day) + timeInput('time', inst.time) +
        '<button type="submit" class="ghost">Move</button></form>';
    }
    body += ctx.canDelete
      ? '<button type="button" class="danger" data-delete>Delete</button>'
      : '<p class="rock-min">' + esc(rock.name) + ' is at its minimum of ' + rock.minimum + ' this week. Move it instead.</p>';
  }
  return head + body + '<p class="cal-error" data-sheet-error hidden></p>' +
    '<button type="button" class="link-btn" data-close>Close</button>';
}

/** The make-up form: a day and a time for one more of a rock. */
export function addSheetHtml(rock, person, week, ctx) {
  return '<h3><span class="rock-mark">◆</span> Add ' + esc(rock.name) + forWho(person, ctx.names) + '</h3>' +
    '<form class="rock-move row" data-add="' + esc(rock.id) + '" data-person="' + esc(person || '') + '">' +
    daySelect('day', week, ctx.now.day, ctx.now.day) + timeInput('time', '12:00') +
    '<button type="submit">Add</button></form>' +
    '<p class="cal-error" data-sheet-error hidden></p>' +
    '<button type="button" class="link-btn" data-close>Close</button>';
}

/**
 * Rule 8 in the event editor: each rock the event sits on, with the two ways
 * out. Under rule 9 (blocked) there are none, and the error above says why.
 */
export function conflictsHtml(conflicts, ctx) {
  if (!conflicts || !conflicts.length) return '';
  const { names, today, blocked } = ctx;
  return '<div class="rock-conflicts">' + conflicts.map((c) => {
    const week = addDays(c.day, 1 - weekday(c.day));
    const head = '<div class="rock-conflict-head"><span class="rock-mark">◆</span> ' + esc(c.title) + forWho(c.person, names) +
      ' <span class="muted">' + esc(dayHeading(c.day, today)) + ' · ' + esc(timeLabel(c.time, c.minutes)) + '</span></div>';
    if (blocked) return '<div class="rock-conflict">' + head + '</div>';
    return '<div class="rock-conflict" data-conflict="' + esc(c.id) + '">' + head +
      '<label class="rock-choice"><input type="radio" name="res-' + esc(c.id) + '" value="move" checked' + (c.hasOpenSlot ? '' : ' disabled') + ' /> Move to ' +
      daySelect('day', week, today, c.day >= today ? c.day : today) + timeInput('time', c.time) + '</label>' +
      (c.canDelete
        ? '<label class="rock-choice"><input type="radio" name="res-' + esc(c.id) + '" value="delete"' + (c.hasOpenSlot ? '' : ' checked') + ' /> Delete it this week</label>'
        : '<p class="rock-min">At its minimum this week, so it can only move.</p>') +
      '</div>';
  }).join('') + '</div>';
}
