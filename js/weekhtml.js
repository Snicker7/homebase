// The week view's HTML, built from plain data so it is tested without a DOM.
// The rules behind it (what counts, what may move) are in rocks.js; this file
// only says them on screen.
import { esc } from './util.js';
import { addDays, weekday, timeLabel } from '../supabase/functions/_shared/recur.js';
import { needsCheckIn, checkInOpen, hasEnded, weekTitle } from '../supabase/functions/_shared/rocks.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export { weekTitle };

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
      '<span class="muted">' + (c.paused ? 'paused' : c.minimum === c.target ? 'of ' + c.target : 'min ' + c.minimum + ' · target ' + c.target) + '</span>' +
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

/* ── rule changes and paused weeks ─────────────────────────────────────── */
const pairText = (minimum, target) => 'minimum ' + minimum + ' · target ' + target;
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const mondayText = (week) => 'Mon ' + MONTH[+week.slice(5, 7) - 1] + ' ' + (+week.slice(8, 10));
const who = (email, names) => esc(names[email] || 'Someone');

const decideButtons = (kind, id) =>
  '<span class="row proposal-actions">' +
    '<button type="button" class="ok" data-' + kind + '-decide="' + esc(id) + '" data-approve="1">Approve</button>' +
    '<button type="button" class="ghost" data-' + kind + '-decide="' + esc(id) + '" data-approve="0">Decline</button></span>';

/**
 * What is waiting on the person looking: proposals the other parent made.
 * Shown above the week so a decision is one tap from the calendar.
 * ctx: { me, names, rocks }.
 */
export function proposalsHtml(changes, pauses, ctx) {
  const { me, names, rocks } = ctx;
  const rockName = (id) => (rocks.find((r) => r.id === id) || {}).name || id;
  const rows = changes.filter((c) => c.status === 'proposed' && c.proposedBy !== me).map((c) =>
    '<div class="proposal"><span>' + who(c.proposedBy, names) + ' proposes ' + esc(rockName(c.rockId)) + ': ' +
    pairText(c.minimum, c.target) + '</span>' + decideButtons('rule', c.id) + '</div>')
    .concat(pauses.filter((p) => p.status === 'proposed' && p.proposedBy !== me).map((p) =>
      '<div class="proposal"><span>' + who(p.proposedBy, names) + ' proposes pausing ' + esc(weekTitle(p.week)) +
      (p.reason ? ': “' + esc(p.reason) + '”' : '') + '</span>' + decideButtons('pause', p.id) + '</div>'));
  return rows.join('');
}

/** The line under a paused week's title. Either parent can end it. */
export function pausedHtml(pause) {
  if (!pause || pause.status !== 'approved') return '';
  return '<div class="week-paused"><span><b>Paused</b>' + (pause.reason ? ' · ' + esc(pause.reason) : '') +
    ' <span class="muted">No minimums or reminders this week.</span></span>' +
    '<button type="button" class="ghost" data-pause-end="' + esc(pause.id) + '">End pause</button></div>';
}

/**
 * The Rules screen. ctx: { me, names, weeks }, where weeks are the Mondays
 * still open to a new pause. A rock with a change waiting shows that in place
 * of the form: one open question per rock.
 */
export function rulesHtml(rocks, changes, pauses, ctx) {
  const { me, names, weeks } = ctx;
  const rockRows = rocks.map((r) => {
    const c = changes.find((x) => x.rockId === r.id && (x.status === 'proposed' || x.status === 'approved'));
    let pending;
    if (!c) {
      pending = '<details class="rule-propose"><summary>Propose a change</summary>' +
        '<form class="row" data-rule-form="' + esc(r.id) + '">' +
        '<label>Minimum <input type="number" name="minimum" min="1" max="21" value="' + r.minimum + '" required /></label>' +
        '<label>Target <input type="number" name="target" min="1" max="21" value="' + r.target + '" required /></label>' +
        '<button type="submit">Propose</button></form></details>';
    } else if (c.status === 'approved') {
      pending = '<div class="rule-pending"><span>' + pairText(c.minimum, c.target)[0].toUpperCase() + pairText(c.minimum, c.target).slice(1) +
        ' from ' + mondayText(c.effectiveWeek) + '</span>' +
        '<button type="button" class="ghost" data-rule-withdraw="' + esc(c.id) + '">Withdraw</button></div>';
    } else {
      pending = '<div class="rule-pending"><span>' + who(c.proposedBy, names) + ' proposed ' + pairText(c.minimum, c.target) + '</span>' +
        (c.proposedBy === me
          ? '<button type="button" class="ghost" data-rule-withdraw="' + esc(c.id) + '">Withdraw</button>'
          : decideButtons('rule', c.id)) + '</div>';
    }
    return '<div class="rule-row"><div class="rule-head"><span>' + esc((r.emoji ? r.emoji + ' ' : '') + r.name) + '</span>' +
      '<span class="muted">' + pairText(r.minimum, r.target) + '</span></div>' + pending + '</div>';
  }).join('');

  const open = pauses.filter((p) => p.status === 'proposed' || p.status === 'approved')
    .sort((a, b) => (a.week < b.week ? -1 : 1));
  const pauseRows = open.map((p) => {
    const state = p.status === 'approved'
      ? 'approved by ' + who(p.decidedBy, names)
      : 'proposed by ' + who(p.proposedBy, names);
    const action = p.status === 'approved'
      ? '<button type="button" class="ghost" data-pause-end="' + esc(p.id) + '">End pause</button>'
      : p.proposedBy === me
        ? '<button type="button" class="ghost" data-pause-end="' + esc(p.id) + '">Withdraw</button>'
        : decideButtons('pause', p.id);
    return '<div class="rule-pending"><span><b>' + esc(weekTitle(p.week)) + '</b>' + (p.reason ? ' · ' + esc(p.reason) : '') +
      ' <span class="muted">' + state + '</span></span>' + action + '</div>';
  }).join('');
  const pauseForm = weeks.length
    ? '<form class="row pause-form" data-pause-form>' +
      '<select name="week">' + weeks.map((w) => '<option value="' + w + '">' + esc(weekTitle(w)) + '</option>').join('') + '</select>' +
      '<input type="text" name="reason" maxlength="200" placeholder="Reason (optional)" />' +
      '<button type="submit">Propose a pause</button></form>'
    : '';

  return '<p><a href="#/calendar" class="link-btn">‹ Back to the week</a></p>' +
    '<p class="muted">A change needs the other parent\'s approval and starts the following Monday.</p>' +
    '<div class="rules">' + rockRows + '</div>' +
    '<h3 class="rules-h">Paused weeks</h3>' +
    '<p class="muted">A paused week has no minimums and no reminders. Its rocks stay on the calendar.</p>' +
    (pauseRows || '<p class="muted">None.</p>') + pauseForm +
    '<p class="cal-error" data-rules-error hidden></p>';
}
