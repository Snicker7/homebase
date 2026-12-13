// The rocks rules that need no database: what overlaps, what counts, where a
// rock may move, and whether a set of resolutions clears an event to be saved.
// Plain ES with no imports beyond recur.js, so the api function and the week
// view in the browser decide from the same code. The one rule not here is the
// minimum on delete, which a trigger enforces; canDelete mirrors it so the
// screen can say "move it instead" before anyone taps.
import { addDays, weekday } from './recur.js';

// A rock may be moved to a slot inside these hours and on this grid.
export const DAY_START = 6 * 60;
export const DAY_END = 22 * 60;
export const STEP = 15;

/** The Monday of the week `day` falls in. */
export const weekStart = (day) => addDays(day, 1 - weekday(day));

/** 'HH:MM' (or 'HH:MM:SS') as minutes past midnight. */
export const minuteOf = (time) => +String(time).slice(0, 2) * 60 + +String(time).slice(3, 5);

export const timeOf = (minute) => ('0' + Math.floor(minute / 60)).slice(-2) + ':' + ('0' + (minute % 60)).slice(-2);

/** Strict: something ending at 5:50 does not overlap something starting at 5:50. */
export function overlaps(a, b) {
  if (a.day !== b.day || !a.time || !b.time) return false;
  const a0 = minuteOf(a.time), b0 = minuteOf(b.time);
  return a0 < b0 + Number(b.minutes) && b0 < a0 + Number(a.minutes);
}

/** Null means both parents, so two entries miss each other only when each names a different one. */
export const sharesPerson = (a, b) => !a || !b || a === b;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthDay = (day) => MONTHS[+day.slice(5, 7) - 1] + ' ' + (+day.slice(8, 10));

/** "Dec 14 – 20", or "Dec 28 – Jan 3" across a month. */
export function weekTitle(week) {
  const end = addDays(week, 6);
  return monthDay(week) + ' – ' + (end.slice(5, 7) === week.slice(5, 7) ? +end.slice(8, 10) : monthDay(end));
}

/**
 * The rocks as one week sees them. A paused week has no minimums; otherwise
 * an approved change governs every week from its effective week on, from the
 * moment it is approved. rock_minimum in SQL gives the delete guard the same
 * answer. changes: [{ rockId, minimum, target, status, effectiveWeek }];
 * pauses: [{ week, status }].
 */
export function rulesForWeek(rocks, changes, pauses, week) {
  const paused = (pauses || []).some((p) => p.week === week && p.status === 'approved');
  return rocks.map((rock) => {
    const c = (changes || []).find((x) => x.rockId === rock.id && x.status === 'approved' && x.effectiveWeek <= week);
    const rule = c ? { ...rock, minimum: Number(c.minimum), target: Number(c.target) } : { ...rock };
    return paused ? { ...rule, minimum: 0, paused: true } : rule;
  });
}

/** `rocks` is one week's list, or a (rockId, week) lookup when instances span weeks. */
export const ruleOf = (rocks, inst) =>
  (typeof rocks === 'function' ? rocks(inst.rockId, inst.week) : rocks.find((r) => r.id === inst.rockId));

/** An instance counts toward its week while it is planned or happened. */
export const counted = (inst) => inst.status === 'scheduled' || inst.status === 'done';

/**
 * Whether two instances count together. A shared rock has one count for the
 * household, whoever each instance is for (one parent can cover it); an
 * `each` rock has a count per person.
 */
export const sameCount = (rock, a, b) => a.rockId === b.rockId && a.week === b.week &&
  ((rock && rock.counted === 'shared') || (a.person || null) === (b.person || null));

/**
 * One line per rock, or per person for an `each` rock: its count against the
 * minimum and target for the instances given (one week's worth). `missed` is
 * what turns a shortfall into a make-up prompt: a partial first week is below
 * minimum without anybody having missed anything.
 */
export function rockCounts(rocks, slots, instances) {
  const out = [];
  for (const rock of [...rocks].sort((a, b) => a.sort - b.sort)) {
    const mine = instances.filter((i) => i.rockId === rock.id);
    const people = rock.counted === 'each'
      ? [...new Set(slots.filter((s) => s.rockId === rock.id).map((s) => s.person).concat(mine.map((i) => i.person)).filter(Boolean))].sort()
      : [null];
    for (const person of people) {
      const rows = rock.counted === 'each' ? mine.filter((i) => (i.person || null) === person) : mine;
      const count = rows.filter(counted).length;
      const missed = rows.filter((i) => i.status === 'missed').length;
      out.push({
        rockId: rock.id, name: rock.name, emoji: rock.emoji, person, counted: rock.counted,
        count, missed, minimum: rock.minimum, target: rock.target,
        paused: !!rock.paused,
        below: count < rock.minimum,
        needsMakeup: count < rock.minimum && missed > 0,
      });
    }
  }
  return out;
}

/** Rule 6, as the trigger computes it. */
export function canDelete(rock, instances, inst) {
  const others = instances.filter((i) => i.id !== inst.id && sameCount(rock, i, inst) && counted(i)).length;
  return others >= rock.minimum;
}

/** now is { day, minute } in Denver. */
export const hasEnded = (inst, now) =>
  inst.day < now.day || (inst.day === now.day && minuteOf(inst.time) + Number(inst.minutes) <= now.minute);

export const needsCheckIn = (inst, now) => inst.status === 'scheduled' && hasEnded(inst, now);

/** Answers are taken through the Sunday after the instance's own week. */
export const checkInOpen = (inst, today) => today <= addDays(inst.week, 13);

/**
 * May `inst` start at `day` `time`? ctx.now bounds it to the future; ctx.block
 * is the event being saved, which a rock displaced by it must not land back
 * under. Returns '' when it may, or the reason it may not.
 */
export function slotProblem(inst, day, time, instances, ctx) {
  const start = minuteOf(time);
  const minutes = Number(inst.minutes);
  if (weekStart(day) !== inst.week) return 'a rock can only move within its own week';
  if (start % STEP) return 'pick a time on the quarter hour';
  if (start < DAY_START || start + minutes > DAY_END) return 'a rock has to fit between 6:00 AM and 10:00 PM';
  const now = ctx.now;
  if (day < now.day || (day === now.day && start < now.minute)) return 'that time has already passed';
  const at = { day, time, minutes };
  const clash = instances.find((i) => i.id !== inst.id && counted(i) && sharesPerson(i.person, inst.person) && overlaps(i, at));
  if (clash) return 'that overlaps ' + clash.title;
  for (const b of ctx.block || []) {
    if (sharesPerson(b.who, inst.person) && overlaps(b, at)) return 'that is still under the event you are saving';
  }
  return '';
}

export const isOpenSlot = (inst, day, time, instances, ctx) => !slotProblem(inst, day, time, instances, ctx);

/** Rule 9's question: is there anywhere left this week for it to go? */
export function hasOpenSlot(inst, instances, ctx) {
  const last = addDays(inst.week, 6);
  for (let day = ctx.now.day > inst.week ? ctx.now.day : inst.week; day <= last; day = addDays(day, 1)) {
    for (let m = DAY_START; m + Number(inst.minutes) <= DAY_END; m += STEP) {
      if (isOpenSlot(inst, day, timeOf(m), instances, ctx)) return true;
    }
  }
  return false;
}

/** Timed occurrences from today on, as blocks carrying who they are for. */
export const blocksOf = (occurrences, who, now) =>
  occurrences.filter((o) => o.time && o.minutes && o.day >= now.day)
    .map((o) => ({ day: o.day, time: o.time, minutes: Number(o.minutes), who: who || null }));

/**
 * Rule 8: the scheduled rock instances an event's occurrences sit on top of.
 * An instance that has already ended is history, not a conflict.
 */
export function findConflicts(blocks, instances, now) {
  return instances.filter((i) =>
    i.status === 'scheduled' && !hasEnded(i, now) &&
    blocks.some((b) => sharesPerson(b.who, i.person) && overlaps(b, i)));
}

/** What the browser needs to offer the right buttons for each conflict. */
export function describeConflicts(conflicts, rocks, instances, ctx) {
  return conflicts.map((i) => ({
    id: i.id, rockId: i.rockId, title: i.title, person: i.person || null,
    day: i.day, time: i.time, minutes: Number(i.minutes),
    canDelete: canDelete(ruleOf(rocks, i), instances, i),
    hasOpenSlot: hasOpenSlot(i, instances, ctx),
  }));
}

/**
 * Check resolutions against the rules and play them forward, each seeing the
 * ones before it: two dinners cannot both be "the one spare", and two rocks
 * cannot both move to the same hour. Returns the writes to make, or the first
 * reason the set does not hold. Nothing is partly accepted.
 */
export function applyResolutions({ rocks, instances, conflicts, resolutions, block, now }) {
  let state = instances.map((i) => ({ ...i }));
  const ops = [];
  for (const c of conflicts) {
    const res = (resolutions || []).find((r) => r.id === c.id);
    if (!res) return { ok: false, error: c.title + ' still needs a decision' };
    const inst = state.find((i) => i.id === c.id);
    if (res.delete) {
      const rule = ruleOf(rocks, inst);
      if (!canDelete(rule, state, inst)) {
        return { ok: false, error: rule.name + ' is at its minimum of ' + rule.minimum + ' this week. Move it instead.' };
      }
      inst.status = 'deleted';
      ops.push({ id: inst.id, delete: true });
    } else {
      const problem = slotProblem(inst, res.day, res.time, state, { now, block });
      if (problem) return { ok: false, error: inst.title + ': ' + problem };
      inst.day = res.day;
      inst.time = res.time;
      ops.push({ id: inst.id, day: res.day, time: res.time });
    }
  }
  // A move can only land clear of the event, so this holds by construction;
  // it is checked anyway because it is the promise the save makes.
  const left = findConflicts(block, state, now);
  if (left.length) return { ok: false, error: left[0].title + ' is still under this event' };
  return { ok: true, ops };
}

/** Did an edit change when the event happens or who it is for? A new title is not that. */
export function eventTimingChanged(prev, next) {
  if (!prev) return true;
  const t = (v) => (v ? String(v).slice(0, 5) : null);
  return prev.day !== next.day || t(prev.time) !== t(next.time) ||
    (prev.minutes == null ? null : Number(prev.minutes)) !== (next.minutes == null ? null : Number(next.minutes)) ||
    JSON.stringify(prev.repeat || null) !== JSON.stringify(next.repeat || null) ||
    (prev.repeatUntil || null) !== (next.repeatUntil || null) ||
    (prev.who || null) !== (next.who || null);
}

/**
 * The rocks on each day from..to, for a view that shows more than one week.
 * A week nobody has opened has no instances yet, so from this week on it is
 * drawn from the usual week: that is what it will be generated as. A past
 * week that was never made stays empty. Returns { [day]: [{ time, minutes,
 * person, title, status }] }.
 */
export function rocksByDay({ instances, madeWeeks, slots, from, to, thisWeek }) {
  const out = {};
  const put = (day, r) => { (out[day] ||= []).push(r); };
  for (const i of instances) {
    if (i.status !== 'deleted' && i.day >= from && i.day <= to) put(i.day, { time: i.time, minutes: i.minutes, person: i.person || null, title: i.title, status: i.status });
  }
  for (let week = weekStart(from); week <= to; week = addDays(week, 7)) {
    if (week < thisWeek || madeWeeks.includes(week)) continue;
    for (const s of slots) {
      const day = addDays(week, s.weekday - 1);
      if (day >= from && day <= to) put(day, { time: s.time, minutes: s.minutes, person: s.person || null, title: s.title, status: 'scheduled' });
    }
  }
  return out;
}
