// The week view's HTML, built from plain data so it is tested without a DOM.
// The rules behind it (what counts, what may move) are in rocks.js; this file
// only says them on screen.
import { esc } from './util.js';
import { addDays, weekday, timeLabel } from '../supabase/functions/_shared/recur.js';
import { checkInOpen, hasEnded, weekTitle } from '../supabase/functions/_shared/rocks.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export { weekTitle };

export const dayHeading = (day, today) =>
  WEEKDAYS[weekday(day) - 1] + ' ' + (+day.slice(8, 10)) + (day === today ? ' · today' : '');

/** names maps an email to a first name; null is both and says nothing. */
const forWho = (person, names) => (person ? ' · ' + esc(names[person] || person) : '');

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

/** The same days as chips: one tap each, and all of them visible, where a select hides six. */
const dayChips = (week, today, picked) => {
  const days = dayOptions(week, today);
  const on = days.some((o) => o.value === picked) ? picked : (days[0] || {}).value;
  return '<div class="day-chips" role="radiogroup" aria-label="Day">' + days.map((o) =>
    '<label class="day-chip"><input type="radio" name="day" value="' + o.value + '"' + (o.value === on ? ' checked' : '') + ' required />' +
    '<span>' + esc(o.label.replace(' · today', '')) + (o.value === today ? '<small>today</small>' : '') + '</span></label>').join('') + '</div>';
};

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
    body += '<div class="row sheet-main">' +
      '<button type="button" class="ok" data-checkin="done">Done</button>' +
      '<button type="button" class="danger" data-checkin="missed">Missed</button></div>';
  } else if (ended) {
    body += '<p class="muted">This week is closed.</p>';
  }
  if (inst.status === 'scheduled') {
    const days = dayOptions(inst.week, now.day);
    if (days.length) {
      body += '<form class="rock-move" data-move>' +
        '<span class="field-label">' + (ended ? 'Didn\'t happen yet? Move it' : 'Move it') + '</span>' +
        dayChips(inst.week, now.day, inst.day) +
        '<div class="row">' + timeInput('time', inst.time) + '<button type="submit" class="ghost">Move</button></div></form>';
    }
    // A shared rock can be one parent's for a day: it leaves the other's lane
    // and still counts for the household.
    if (rock.counted === 'shared') {
      const who = [['', 'Both']].concat(Object.entries(names));
      body += '<span class="field-label">Who has it</span><div class="row seg">' + who.map(([email, name]) =>
        '<button type="button" class="' + ((inst.person || '') === email ? 'seg-on' : 'ghost') + '" data-cover="' + esc(email) + '"' +
        ' aria-pressed="' + ((inst.person || '') === email) + '">' + esc(name) + '</button>').join('') + '</div>';
    }
    body += ctx.canDelete
      ? '<button type="button" class="link-btn sheet-delete" data-delete>Delete this one</button>'
      : '<p class="rock-min">' + esc(rock.name) + ' is at its minimum of ' + rock.minimum + ' this week. Move it instead.</p>';
  }
  return '<button type="button" class="sheet-x" data-close aria-label="Close">×</button>' + head + body +
    '<p class="cal-error" data-sheet-error hidden></p>';
}

/** The make-up form: a day and a time for one more of a rock. */
export function addSheetHtml(rock, person, week, ctx) {
  return '<button type="button" class="sheet-x" data-close aria-label="Close">×</button>' +
    '<h3><span class="rock-mark">◆</span> Add ' + esc(rock.name) + forWho(person, ctx.names) + '</h3>' +
    '<form class="rock-move" data-add="' + esc(rock.id) + '" data-person="' + esc(person || '') + '">' +
    dayChips(week, ctx.now.day, ctx.now.day) +
    '<div class="row">' + timeInput('time', '12:00') + '<button type="submit" class="ok">Add</button></div></form>' +
    '<p class="cal-error" data-sheet-error hidden></p>';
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

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * The usual week on the Rules screen: what every new week is copied from,
 * a day at a time, and the form that adds to it or changes a line.
 * slots: rock_slots rows; editing: the slot in the form, or null for a new one.
 */
export function usualWeekHtml(slots, rocks, names, editing) {
  const rockOf = (id) => rocks.find((r) => r.id === id) || { name: id, emoji: '' };
  const days = DAY_NAMES.map((name, n) => {
    const rows = slots.filter((s) => s.weekday === n + 1).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).map((s) =>
      '<div class="slot-row"><span class="num">' + esc(timeLabel(String(s.time).slice(0, 5), s.minutes)) + '</span>' +
      '<span class="slot-what">' + esc(s.title) + '<span class="muted">' + esc(rockOf(s.rock_id).name) + (s.person ? ' · ' + esc(names[s.person] || s.person) : '') + '</span></span>' +
      '<button type="button" class="ghost" data-slot-edit="' + s.id + '">Edit</button></div>').join('');
    return rows ? '<h4 class="slot-day">' + name + '</h4>' + rows : '';
  }).join('');
  const e = editing || {};
  const opt = (value, label, picked) => '<option value="' + esc(value) + '"' + (String(value) === String(picked == null ? '' : picked) ? ' selected' : '') + '>' + esc(label) + '</option>';
  const form =
    '<form class="slot-form" data-slot-form="' + (e.id || '') + '">' +
    '<h4>' + (e.id ? 'Change ' + esc(e.title) : 'Add to the usual week') + '</h4>' +
    '<label>Rock <select name="rockId"' + (e.id ? ' disabled' : '') + '>' + rocks.map((r) => opt(r.id, (r.emoji ? r.emoji + ' ' : '') + r.name, e.rock_id)).join('') + '</select></label>' +
    '<label>Called <input type="text" name="title" maxlength="200" value="' + esc(e.title || '') + '" placeholder="Game night" required /></label>' +
    '<label>Who <select name="person">' + opt('', 'Both', e.person) + Object.entries(names).map(([email, name]) => opt(email, name, e.person)).join('') + '</select></label>' +
    '<label>Day <select name="weekday">' + DAY_NAMES.map((d, n) => opt(n + 1, d, e.weekday || 1)).join('') + '</select></label>' +
    '<div class="row"><label>Starts ' + timeInput('time', e.time ? String(e.time).slice(0, 5) : '18:00') + '</label>' +
    '<label>Minutes <input type="number" name="minutes" min="5" max="1440" step="5" value="' + (e.minutes || 60) + '" required /></label></div>' +
    '<div class="row"><button type="submit">' + (e.id ? 'Save' : 'Add') + '</button>' +
    (e.id ? '<button type="button" class="ghost" data-slot-cancel>Cancel</button><button type="button" class="danger" data-slot-delete="' + e.id + '">Remove</button>' : '') + '</div></form>';
  return '<h3 class="rules-h">The usual week</h3>' +
    '<p class="muted">Every new week starts as a copy of this. A change here also reaches the weeks already on the calendar, from tomorrow on, and tells the other parent.</p>' +
    (days || '<p class="muted">Nothing yet.</p>') + form;
}
