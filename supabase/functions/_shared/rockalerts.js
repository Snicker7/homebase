// What each rock notification says. Pure: every function returns the
// { title, body, url } that sendPush takes, so the wording is tested without
// a phone or a database. Who gets one is decided by the caller.
import { weekday } from './recur.js';
import { weekTitle } from './rocks.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '19:15' → '7:15 PM'. */
export function clock12(time) {
  const h = +String(time).slice(0, 2);
  return ((h + 11) % 12 + 1) + ':' + String(time).slice(3, 5) + (h < 12 ? ' AM' : ' PM');
}

/** 'Sat 19, 7:15 PM'. */
export const whenLabel = (day, time) => WEEKDAYS[weekday(day) - 1] + ' ' + (+day.slice(8, 10)) + ', ' + clock12(time);

// Where a tap lands: the day a rock is on, or the record for its week.
const weekUrl = (week) => '#/calendar/week/' + week;
const dayUrl = (day) => '#/calendar/day/' + day;
const rocksUrl = (week) => '#/calendar/rocks/' + week;
const RULES_URL = '#/calendar/rules';
const MAX_TITLES = 3;

const listed = (titles) => {
  const shown = titles.slice(0, MAX_TITLES).join(', ');
  return titles.length > MAX_TITLES ? shown + ' +' + (titles.length - MAX_TITLES) + ' more' : shown;
};

const VERB = { moved: 'moved', deleted: 'deleted', added: 'added' };

/**
 * One alert for one save, however many rocks it touched: an event dropped on
 * a daily rock can move eight of them, and eight pushes is how a phone gets
 * its notifications switched off. changes: [{ kind, title, day, time }], where
 * day and time are where a moved or added rock now is and where a deleted one was.
 */
export function changeAlert(actor, changes) {
  if (!changes.length) return null;
  const first = [...changes].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))[0];
  const url = dayUrl(first.day);
  if (changes.length === 1) {
    const c = changes[0];
    return {
      title: actor + ' ' + VERB[c.kind] + ' ' + c.title,
      body: (c.kind === 'moved' ? 'Now ' : c.kind === 'deleted' ? 'Was ' : '') + whenLabel(c.day, c.time),
      url,
    };
  }
  const parts = ['moved', 'deleted', 'added']
    .map((k) => [k, changes.filter((c) => c.kind === k).length]).filter(([, n]) => n)
    .map(([k, n]) => VERB[k] + ' ' + n);
  const tally = parts.join(', ');
  return {
    title: actor + ' changed ' + changes.length + ' rocks',
    body: tally[0].toUpperCase() + tally.slice(1) + ': ' + listed(changes.map((c) => c.title)),
    url,
  };
}

/** Rule 10, said to both phones. who is the person the count belongs to, or '' for a shared rock. */
export function makeupAlert({ rock, who, count, minimum, week }) {
  return {
    title: rock + ' needs a make-up',
    body: (who ? who + ' is' : 'You are') + ' at ' + count + ', minimum ' + minimum + ', this week.',
    url: rocksUrl(week),
  };
}

const pair = (minimum, target) => 'minimum ' + minimum + ', target ' + target;
const monday = (week) => 'Monday ' + MONTHS[+week.slice(5, 7) - 1] + ' ' + (+week.slice(8, 10));

/** kind: proposed | approved | declined | withdrawn. current is the pair in force, for a withdrawal. */
export function ruleAlert(kind, { actor, rock, minimum, target, effectiveWeek, current }) {
  const what = rock + ': ' + pair(minimum, target);
  if (kind === 'proposed') return { title: actor + ' proposes ' + what, body: 'Tap to approve or decline.', url: RULES_URL };
  if (kind === 'approved') return { title: actor + ' approved ' + what, body: 'Starts ' + monday(effectiveWeek) + '.', url: RULES_URL };
  if (kind === 'declined') return { title: actor + ' declined ' + what, body: 'The rule stays as it is.', url: RULES_URL };
  return { title: actor + ' withdrew ' + what, body: 'The rule stays at ' + pair(current.minimum, current.target) + '.', url: RULES_URL };
}

/** kind: proposed | approved | declined | ended. */
export function pauseAlert(kind, { actor, week, reason }) {
  const span = weekTitle(week);
  if (kind === 'proposed') return { title: actor + ' proposes pausing ' + span, body: reason || 'Tap to approve or decline.', url: RULES_URL };
  if (kind === 'approved') return { title: actor + ' approved pausing ' + span, body: 'No minimums or reminders that week.', url: rocksUrl(week) };
  if (kind === 'declined') return { title: actor + ' declined pausing ' + span, body: 'The week stays as it is.', url: RULES_URL };
  return { title: actor + ' ended the pause for ' + span, body: 'Minimums and reminders are back on.', url: rocksUrl(week) };
}

const EVERY = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

/** kind is 'Added', 'Changed' or 'Removed'; slot is { title, weekday, time }. */
export const usualWeekAlert = (actor, kind, slot) => ({
  title: actor + ' changed the usual week',
  body: kind + ' ' + slot.title + ', ' + EVERY[slot.weekday - 1] + ' ' + clock12(slot.time),
  url: RULES_URL,
});

/** Who a shared rock is for changed: one parent has it, or both again. */
export const coverAlert = (actor, inst, name) => ({
  title: actor + ' changed who has ' + inst.title,
  body: whenLabel(inst.day, inst.time) + ': ' + (name ? name + ' has it' : 'both of you'),
  url: dayUrl(inst.day),
});

export const reminderPush = (inst) => ({
  title: inst.title,
  body: 'Starts at ' + clock12(inst.time),
  url: dayUrl(inst.day),
});

/** The evening nudge: every rock of theirs that ended without an answer. */
export function roundupPush(instances) {
  if (!instances.length) return null;
  return {
    title: instances.length === 1 ? '1 rock needs a check-in' : instances.length + ' rocks need a check-in',
    body: listed(instances.map((i) => i.title)),
    url: dayUrl(instances[instances.length - 1].day),
    // What is being asked about, for the sender that can turn a short list
    // into pushes with Done and Missed on them.
    ask: instances.map((i) => ({ id: i.id, title: i.title, day: i.day })),
  };
}

export const planningPush = (nextWeek) => ({
  title: 'Plan the week',
  body: 'Meals and the calendar for next week.',
  url: weekUrl(nextWeek),
});
