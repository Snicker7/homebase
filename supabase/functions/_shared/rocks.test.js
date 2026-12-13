import test from 'node:test';
import assert from 'node:assert';
import {
  weekStart, minuteOf, timeOf, overlaps, sharesPerson, rockCounts, canDelete, needsCheckIn, checkInOpen,
  slotProblem, isOpenSlot, hasOpenSlot, blocksOf, findConflicts, describeConflicts, applyResolutions, eventTimingChanged, rocksByDay,
} from './rocks.js';

const SAM = 'sam@x.com';
const SIERRA = 'sierra@x.com';
const WEEK = '2026-12-14'; // a Monday
const ROCKS = [
  { id: 'dinners', name: 'Dinners at home', emoji: '', counted: 'shared', minimum: 5, target: 7, sort: 10 },
  { id: 'workouts', name: 'Workouts', emoji: '', counted: 'each', minimum: 4, target: 6, sort: 20 },
  { id: 'date-night', name: 'Date night', emoji: '', counted: 'shared', minimum: 1, target: 1, sort: 40 },
];
const day = (n) => '2026-12-' + (14 + n);
let seq = 0;
const inst = (rockId, d, time, minutes, extra = {}) => ({
  id: 'i' + (++seq), rockId, person: null, week: WEEK, day: d, time, minutes, title: rockId, status: 'scheduled', ...extra,
});
const dinners = (n) => Array.from({ length: n }, (_, k) => inst('dinners', day(k), '16:45', 65, { title: 'Dinner' }));
// Monday morning, before anything has happened.
const MON = { day: day(0), minute: 5 * 60 };

/* ── time ──────────────────────────────────────────────────────────────── */
test('weekStart is the Monday, from any day of the week', () => {
  assert.strictEqual(weekStart('2026-12-14'), '2026-12-14');
  assert.strictEqual(weekStart('2026-12-17'), '2026-12-14');
  assert.strictEqual(weekStart('2026-12-20'), '2026-12-14');
  assert.strictEqual(weekStart('2026-12-21'), '2026-12-21');
});

test('minuteOf and timeOf round-trip, with or without seconds', () => {
  assert.strictEqual(minuteOf('07:30'), 450);
  assert.strictEqual(minuteOf('16:45:00'), 1005);
  assert.strictEqual(timeOf(450), '07:30');
});

test('overlaps is strict at the edges and needs the same day', () => {
  const dinner = { day: day(0), time: '16:45', minutes: 65 };
  assert.strictEqual(overlaps(dinner, { day: day(0), time: '17:50', minutes: 10 }), false, 'starts as it ends');
  assert.strictEqual(overlaps(dinner, { day: day(0), time: '15:15', minutes: 90 }), false, 'ends as it starts');
  assert.strictEqual(overlaps(dinner, { day: day(0), time: '17:49', minutes: 10 }), true);
  assert.strictEqual(overlaps(dinner, { day: day(1), time: '16:45', minutes: 65 }), false);
  assert.strictEqual(overlaps(dinner, { day: day(0), time: null, minutes: null }), false, 'all-day never overlaps');
});

test('sharesPerson: both meets everyone, two different people miss', () => {
  assert.strictEqual(sharesPerson(null, SAM), true);
  assert.strictEqual(sharesPerson(SAM, null), true);
  assert.strictEqual(sharesPerson(SAM, SAM), true);
  assert.strictEqual(sharesPerson(SAM, SIERRA), false);
});

/* ── counting ──────────────────────────────────────────────────────────── */
test('a shared rock has one count, whichever parent each instance is for', () => {
  const list = dinners(5);
  list[0].person = SIERRA; // Monday's dinner is hers alone
  const c = rockCounts(ROCKS, [], list).find((x) => x.rockId === 'dinners');
  assert.deepStrictEqual([c.person, c.count, c.counted], [null, 5, 'shared'], 'her dinner still counts for the household');
  const rule = ROCKS[0];
  assert.strictEqual(canDelete(rule, list, list[0]), false, 'at the minimum of 5, hers cannot go');
  assert.strictEqual(canDelete(rule, list.concat(inst('dinners', day(5), '16:45', 65)), list[0]), true, 'with a sixth it can');
  const gym = [inst('workouts', day(0), '06:00', 60, { person: SAM }), inst('workouts', day(0), '07:30', 45, { person: SIERRA })];
  assert.strictEqual(canDelete({ ...ROCKS[1], minimum: 1 }, gym, gym[0]), false, 'an each rock still counts per person');
});

test('rockCounts counts done and scheduled, per person for an each rock', () => {
  const slots = [{ rockId: 'workouts', person: SAM }, { rockId: 'workouts', person: SIERRA }];
  const list = [
    ...dinners(7),
    inst('workouts', day(0), '06:00', 60, { person: SAM, status: 'done' }),
    inst('workouts', day(1), '06:00', 60, { person: SAM }),
    inst('workouts', day(2), '06:00', 60, { person: SAM, status: 'missed' }),
    inst('workouts', day(3), '06:00', 60, { person: SAM, status: 'deleted' }),
  ];
  const c = rockCounts(ROCKS, slots, list);
  assert.deepStrictEqual(c.map((x) => [x.rockId, x.person, x.count]), [
    ['dinners', null, 7], ['workouts', SAM, 2], ['workouts', SIERRA, 0], ['date-night', null, 0],
  ]);
  const sam = c[1];
  assert.strictEqual(sam.below, true);
  assert.strictEqual(sam.needsMakeup, true, 'below minimum with a miss');
  assert.strictEqual(c[2].needsMakeup, false, 'below minimum with nothing missed is a partial week, not a make-up');
});

test('canDelete mirrors the trigger: allowed while the rest meet the minimum', () => {
  const dinner = ROCKS[0];
  const seven = dinners(7);
  assert.strictEqual(canDelete(dinner, seven, seven[0]), true);
  const five = dinners(5);
  assert.strictEqual(canDelete(dinner, five, five[0]), false);
  const sixWithMiss = dinners(6); sixWithMiss[1].status = 'missed';
  assert.strictEqual(canDelete(dinner, sixWithMiss, sixWithMiss[0]), false, 'a missed one does not hold the count up');
  const date = [inst('date-night', day(4), '19:15', 165)];
  assert.strictEqual(canDelete(ROCKS[2], date, date[0]), false, 'minimum equal to target is never deletable');
});

test('canDelete keeps each person to their own count', () => {
  const list = [
    ...[0, 1, 2, 3, 4, 5].map((k) => inst('workouts', day(k), '06:00', 60, { person: SAM })),
    ...[0, 1, 2, 3].map((k) => inst('workouts', day(k), '07:30', 45, { person: SIERRA })),
  ];
  assert.strictEqual(canDelete(ROCKS[1], list, list[0]), true, 'Sam has six');
  assert.strictEqual(canDelete(ROCKS[1], list, list[6]), false, 'Sierra has four');
});

/* ── check-ins ─────────────────────────────────────────────────────────── */
test('needsCheckIn once a scheduled instance has ended', () => {
  const gym = inst('workouts', day(0), '06:00', 60, { person: SAM });
  assert.strictEqual(needsCheckIn(gym, { day: day(0), minute: 6 * 60 + 59 }), false);
  assert.strictEqual(needsCheckIn(gym, { day: day(0), minute: 7 * 60 }), true);
  assert.strictEqual(needsCheckIn({ ...gym, status: 'done' }, { day: day(1), minute: 0 }), false);
});

test('checkInOpen runs through the Sunday after the week', () => {
  const gym = inst('workouts', day(0), '06:00', 60);
  assert.strictEqual(checkInOpen(gym, '2026-12-27'), true);
  assert.strictEqual(checkInOpen(gym, '2026-12-28'), false);
});

/* ── open slots ────────────────────────────────────────────────────────── */
test('slotProblem names each reason a slot is not open', () => {
  const list = dinners(7);
  const d = list[0];
  const ctx = { now: { day: day(1), minute: 12 * 60 } };
  assert.strictEqual(slotProblem(d, '2026-12-21', '16:45', list, ctx), 'a rock can only move within its own week');
  assert.strictEqual(slotProblem(d, day(2), '16:50', list, ctx), 'pick a time on the quarter hour');
  assert.strictEqual(slotProblem(d, day(2), '05:45', list, ctx), 'a rock has to fit between 6:00 AM and 10:00 PM');
  assert.strictEqual(slotProblem(d, day(2), '21:00', list, ctx), 'a rock has to fit between 6:00 AM and 10:00 PM');
  assert.strictEqual(slotProblem(d, day(0), '18:00', list, ctx), 'that time has already passed');
  assert.strictEqual(slotProblem(d, day(1), '11:45', list, ctx), 'that time has already passed');
  assert.strictEqual(slotProblem(d, day(2), '16:00', list, ctx), 'that overlaps Dinner');
  assert.strictEqual(slotProblem(d, day(2), '12:00', list, ctx), '');
});

test('a rock can move onto another person\'s rock but not its own person\'s', () => {
  const sierra = inst('workouts', day(2), '07:30', 45, { person: SIERRA, title: 'Home workout' });
  const sam = inst('workouts', day(1), '06:00', 60, { person: SAM, title: 'Gym' });
  const dinner = inst('dinners', day(2), '16:45', 65, { title: 'Dinner' });
  const list = [sierra, sam, dinner];
  assert.strictEqual(isOpenSlot(sam, day(2), '07:30', list, { now: MON }), true, 'beside Sierra');
  assert.strictEqual(isOpenSlot(sam, day(2), '16:45', list, { now: MON }), false, 'dinner is for both');
});

test('a deleted or missed rock does not hold a slot', () => {
  const gone = inst('dinners', day(2), '16:45', 65, { status: 'deleted' });
  const missed = inst('dinners', day(3), '16:45', 65, { status: 'missed' });
  const mover = inst('dinners', day(0), '16:45', 65);
  assert.strictEqual(isOpenSlot(mover, day(2), '16:45', [gone, missed, mover], { now: MON }), true);
  assert.strictEqual(isOpenSlot(mover, day(3), '16:45', [gone, missed, mover], { now: MON }), true);
});

test('a displaced rock cannot land back under the event being saved, unless it is someone else\'s', () => {
  const dinner = inst('dinners', day(2), '16:45', 65);
  const block = [{ day: day(2), time: '16:00', minutes: 180, who: SAM }];
  assert.strictEqual(slotProblem(dinner, day(2), '17:00', [dinner], { now: MON, block }), 'that is still under the event you are saving');
  const sierra = inst('workouts', day(2), '07:30', 45, { person: SIERRA });
  assert.strictEqual(isOpenSlot(sierra, day(2), '16:00', [sierra], { now: MON, block }), true);
});

test('hasOpenSlot finds room midweek and none when the week is over', () => {
  const date = inst('date-night', day(4), '19:15', 165);
  assert.strictEqual(hasOpenSlot(date, [date], { now: MON }), true);
  // Sunday, 7:30 PM: a 165-minute rock cannot end by 10.
  assert.strictEqual(hasOpenSlot(date, [date], { now: { day: day(6), minute: 19 * 60 + 30 } }), false);
  // Sunday 7:00 PM exactly still fits 7:15–10:00.
  assert.strictEqual(hasOpenSlot(date, [date], { now: { day: day(6), minute: 19 * 60 } }), true);
});

/* ── conflicts ─────────────────────────────────────────────────────────── */
test('blocksOf keeps timed occurrences from today on', () => {
  const occ = [
    { day: day(0), time: '16:00', minutes: 120 },
    { day: day(2), time: null, minutes: null },
    { day: day(3), time: '16:00', minutes: 120 },
  ];
  assert.deepStrictEqual(blocksOf(occ, SAM, { day: day(1), minute: 0 }), [{ day: day(3), time: '16:00', minutes: 120, who: SAM }]);
});

test('findConflicts: an event for Sam alone leaves Sierra\'s workout be', () => {
  const sierra = inst('workouts', day(0), '07:30', 45, { person: SIERRA });
  const gym = inst('workouts', day(0), '06:00', 60, { person: SAM });
  const run = [{ day: day(0), time: '07:30', minutes: 45, who: SAM }];
  assert.deepStrictEqual(findConflicts(run, [sierra, gym], MON), []);
  assert.deepStrictEqual(findConflicts([{ ...run[0], who: null }], [sierra, gym], MON).map((i) => i.id), [sierra.id]);
});

test('findConflicts lists each overlapped instance of a weekly event once, and skips what is settled or over', () => {
  const list = dinners(7);
  list[2].status = 'done';
  list[3].status = 'deleted';
  // Every day 4:00–6:00, seen on Tuesday evening after that day's dinner.
  const blocks = [0, 1, 2, 3, 4, 5, 6].map((k) => ({ day: day(k), time: '16:00', minutes: 120, who: null }));
  const hit = findConflicts(blocks, list, { day: day(1), minute: 18 * 60 });
  assert.deepStrictEqual(hit.map((i) => i.day), [day(4), day(5), day(6)]);
});

test('describeConflicts says what each rock can still do', () => {
  const five = dinners(5);
  const d = describeConflicts([five[4]], ROCKS, five, { now: MON });
  assert.deepStrictEqual(d, [{
    id: five[4].id, rockId: 'dinners', title: 'Dinner', person: null, day: day(4), time: '16:45', minutes: 65,
    canDelete: false, hasOpenSlot: true,
  }]);
});

/* ── resolutions ───────────────────────────────────────────────────────── */
const blockTue = [{ day: day(1), time: '16:00', minutes: 180, who: null }];

test('applyResolutions accepts a move to an open slot', () => {
  const list = dinners(7);
  const out = applyResolutions({ rocks: ROCKS, instances: list, conflicts: [list[1]], block: blockTue, now: MON,
    resolutions: [{ id: list[1].id, day: day(1), time: '12:00' }] });
  assert.deepStrictEqual(out, { ok: true, ops: [{ id: list[1].id, day: day(1), time: '12:00' }] });
  assert.strictEqual(list[1].time, '16:45', 'the caller\'s rows are untouched');
});

test('applyResolutions accepts a delete only while the minimum holds', () => {
  const seven = dinners(7);
  assert.deepStrictEqual(
    applyResolutions({ rocks: ROCKS, instances: seven, conflicts: [seven[1]], block: blockTue, now: MON, resolutions: [{ id: seven[1].id, delete: true }] }),
    { ok: true, ops: [{ id: seven[1].id, delete: true }] });
  const five = dinners(5);
  assert.deepStrictEqual(
    applyResolutions({ rocks: ROCKS, instances: five, conflicts: [five[1]], block: blockTue, now: MON, resolutions: [{ id: five[1].id, delete: true }] }),
    { ok: false, error: 'Dinners at home is at its minimum of 5 this week. Move it instead.' });
});

test('applyResolutions plays deletes forward: only one of two can be the spare', () => {
  const six = dinners(6);
  const block = [0, 1].map((k) => ({ day: day(k), time: '16:00', minutes: 180, who: null }));
  const out = applyResolutions({ rocks: ROCKS, instances: six, conflicts: [six[0], six[1]], block, now: MON,
    resolutions: [{ id: six[0].id, delete: true }, { id: six[1].id, delete: true }] });
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /at its minimum of 5/);
});

test('applyResolutions plays moves forward: two rocks cannot take the same hour', () => {
  const a = inst('dinners', day(1), '16:45', 65, { title: 'Dinner' });
  const b = inst('workouts', day(1), '17:00', 60, { title: 'Gym' });
  const out = applyResolutions({ rocks: ROCKS, instances: [a, b], conflicts: [a, b], block: blockTue, now: MON,
    resolutions: [{ id: a.id, day: day(2), time: '12:00' }, { id: b.id, day: day(2), time: '12:30' }] });
  assert.deepStrictEqual(out, { ok: false, error: 'Gym: that overlaps Dinner' });
});

test('applyResolutions refuses a missing decision, and a move back under the event', () => {
  const list = dinners(7);
  assert.deepStrictEqual(
    applyResolutions({ rocks: ROCKS, instances: list, conflicts: [list[1]], block: blockTue, now: MON, resolutions: [] }),
    { ok: false, error: 'Dinner still needs a decision' });
  assert.deepStrictEqual(
    applyResolutions({ rocks: ROCKS, instances: list, conflicts: [list[1]], block: blockTue, now: MON, resolutions: [{ id: list[1].id, day: day(1), time: '18:00' }] }),
    { ok: false, error: 'Dinner: that is still under the event you are saving' });
});

/* ── when an edit needs checking ───────────────────────────────────────── */
test('eventTimingChanged ignores a title and catches everything about when and who', () => {
  const ev = { title: 'A', day: day(0), time: '16:00:00', minutes: 60, repeat: { freq: 'weekly', days: [1] }, repeatUntil: null, who: null };
  assert.strictEqual(eventTimingChanged(null, ev), true, 'a new event');
  assert.strictEqual(eventTimingChanged(ev, { ...ev, title: 'B', time: '16:00' }), false);
  assert.strictEqual(eventTimingChanged(ev, { ...ev, day: day(1) }), true);
  assert.strictEqual(eventTimingChanged(ev, { ...ev, time: '16:15' }), true);
  assert.strictEqual(eventTimingChanged(ev, { ...ev, minutes: 90 }), true);
  assert.strictEqual(eventTimingChanged(ev, { ...ev, repeat: { freq: 'weekly', days: [1, 2] } }), true);
  assert.strictEqual(eventTimingChanged(ev, { ...ev, repeatUntil: day(6) }), true);
  assert.strictEqual(eventTimingChanged(ev, { ...ev, who: SAM }), true);
});

/* ── the rule in force for a week ──────────────────────────────────────── */
test('rulesForWeek applies an approved change from its effective week, and zeroes a paused week', async () => {
  const { rulesForWeek, ruleOf, weekTitle } = await import('./rocks.js');
  const base = [{ id: 'dinners', name: 'Dinners', minimum: 5, target: 7 }, { id: 'workouts', name: 'Workouts', minimum: 4, target: 6 }];
  const changes = [
    { rockId: 'dinners', minimum: 4, target: 6, status: 'approved', effectiveWeek: '2026-12-21' },
    { rockId: 'workouts', minimum: 2, target: 6, status: 'proposed', effectiveWeek: null },
  ];
  const pauses = [{ week: '2026-12-28', status: 'approved' }, { week: '2026-12-14', status: 'proposed' }];
  const min = (week) => rulesForWeek(base, changes, pauses, week).map((r) => r.minimum);
  assert.deepStrictEqual(min('2026-12-14'), [5, 4], 'before the change, and a proposed pause is not a pause');
  assert.deepStrictEqual(min('2026-12-21'), [4, 4], 'the approved change governs; the proposed one does not');
  assert.strictEqual(rulesForWeek(base, changes, pauses, '2026-12-21')[0].target, 6);
  assert.deepStrictEqual(min('2026-12-28'), [0, 0], 'a paused week has no minimums, whatever is pending');
  assert.strictEqual(rulesForWeek(base, changes, pauses, '2026-12-28')[0].paused, true);
  assert.strictEqual(base[0].minimum, 5, 'the input is left alone');
  assert.strictEqual(ruleOf(base, { rockId: 'workouts', week: 'x' }).name, 'Workouts');
  assert.strictEqual(ruleOf((id, week) => ({ id, week }), { rockId: 'a', week: 'w' }).week, 'w');
  assert.strictEqual(weekTitle('2026-12-28'), 'Dec 28 – Jan 3');
});

test('a paused week counts without flagging anything', async () => {
  const { rockCounts } = await import('./rocks.js');
  const rocks = [{ id: 'date-night', name: 'Date night', emoji: '', counted: 'shared', minimum: 0, target: 1, sort: 1, paused: true }];
  const [c] = rockCounts(rocks, [], [{ id: 'a', rockId: 'date-night', person: null, week: 'w', status: 'missed' }]);
  assert.deepStrictEqual([c.count, c.paused, c.below, c.needsMakeup], [0, true, false, false]);
});

test('rocksByDay shows made weeks as they are and coming weeks as the usual week', () => {
  const out = rocksByDay({
    instances: [
      { day: '2026-12-14', time: '06:00', minutes: 60, person: 'sam@x', title: 'Gym', status: 'done' },
      { day: '2026-12-15', time: '06:00', minutes: 60, person: 'sam@x', title: 'Gym', status: 'deleted' },
    ],
    madeWeeks: ['2026-12-14'],
    slots: [{ weekday: 1, time: '06:00', minutes: 60, person: 'sam@x', title: 'Gym' }, { weekday: 6, time: '19:00', minutes: 120, person: null, title: 'Date night' }],
    from: '2026-12-01', to: '2026-12-31', thisWeek: '2026-12-07',
  });
  assert.deepStrictEqual(out['2026-12-14'], [{ time: '06:00', minutes: 60, person: 'sam@x', title: 'Gym', status: 'done' }], 'a made week is not projected over');
  assert.strictEqual(out['2026-12-15'], undefined, 'a deleted rock is gone');
  assert.strictEqual(out['2026-11-30'], undefined, 'a past week never made stays empty, and so does a day before the range');
  assert.strictEqual(out['2026-12-07'].length, 1, 'this week, not made yet, shows the usual week');
  assert.strictEqual(out['2026-12-26'][0].title, 'Date night');
  assert.strictEqual(out['2027-01-02'], undefined, 'nothing past the range');
});
