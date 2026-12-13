import test from 'node:test';
import assert from 'node:assert';
import { weekTitle, dayHeading, countersHtml, makeupHtml, rockRowHtml, dayOptions, sheetHtml, addSheetHtml, conflictsHtml, proposalsHtml, pausedHtml, rulesHtml } from './weekhtml.js';

const SIERRA = 'sierra@x.com';
const names = { [SIERRA]: 'Sierra', 'sam@x.com': 'Sam' };
const WEEK = '2026-12-14';
const workout = { id: 'w1', rockId: 'workouts', person: SIERRA, week: WEEK, day: '2026-12-14', time: '07:30', minutes: 45, title: 'Home workout', status: 'scheduled' };
const ROCK = { id: 'workouts', name: 'Workouts', minimum: 4, target: 6 };
const before = { day: '2026-12-14', minute: 300 };
const after = { day: '2026-12-14', minute: 600 };

test('weekTitle spans the week, naming the second month only when it changes', () => {
  assert.strictEqual(weekTitle('2026-12-14'), 'Dec 14 – 20');
  assert.strictEqual(weekTitle('2026-12-28'), 'Dec 28 – Jan 3');
});

test('dayHeading marks today', () => {
  assert.strictEqual(dayHeading('2026-12-14', '2026-12-14'), 'Mon 14 · today');
  assert.strictEqual(dayHeading('2026-12-20', '2026-12-14'), 'Sun 20');
});

const counts = [
  { rockId: 'dinners', name: 'Dinners at home', emoji: '🍽️', person: null, count: 7, missed: 0, minimum: 5, target: 7, below: false, needsMakeup: false },
  { rockId: 'workouts', name: 'Workouts', emoji: '💪', person: SIERRA, count: 3, missed: 1, minimum: 4, target: 6, below: true, needsMakeup: true },
  { rockId: 'date-night', name: 'Date night', emoji: '', person: null, count: 1, missed: 0, minimum: 1, target: 1, below: false, needsMakeup: false },
];

test('countersHtml shows each count against its minimum and target, and flags a shortfall', () => {
  const html = countersHtml(counts, names);
  assert.match(html, /Dinners at home<\/span><b class="num">7<\/b><span class="muted">min 5 · target 7/);
  assert.match(html, /class="rock-count below">.*Workouts · Sierra<\/span><b class="num">3<\/b>/s);
  assert.match(html, /Date night<\/span><b class="num">1<\/b><span class="muted">of 1/);
  assert.strictEqual(html.split('rock-count below').length - 1, 1);
  assert.strictEqual(countersHtml([], names), '');
});

test('makeupHtml prompts only for a rock a miss took below minimum', () => {
  const html = makeupHtml(counts, names, true);
  assert.match(html, /Workouts · Sierra is at 3, below the minimum of 4\./);
  assert.match(html, /data-makeup="workouts" data-person="sierra@x\.com"/);
  assert.strictEqual(html.split('rock-makeup').length - 1, 1);
  assert.doesNotMatch(makeupHtml(counts, names, false), /<button/, 'a past week has nowhere to add one');
});

test('rockRowHtml marks a rock and says where it stands', () => {
  assert.match(rockRowHtml(workout, before, names), /data-rock="w1".*7:30 – 8:15 AM.*◆.*Home workout<\/span> · Sierra/s);
  assert.doesNotMatch(rockRowHtml(workout, before, names), /rock-status/);
  assert.match(rockRowHtml(workout, after, names), /needs check-in/);
  assert.match(rockRowHtml({ ...workout, status: 'done' }, after, names), /rock-status">done/);
  assert.match(rockRowHtml({ ...workout, status: 'missed' }, after, names), /class="cal-item rock missed"/);
});

test('rockRowHtml escapes a title', () => {
  assert.doesNotMatch(rockRowHtml({ ...workout, title: '<b>x</b>' }, before, names), /<b>x<\/b>/);
});

test('dayOptions offers today through Sunday of that week', () => {
  assert.deepStrictEqual(dayOptions(WEEK, '2026-12-18').map((o) => o.value), ['2026-12-18', '2026-12-19', '2026-12-20']);
  assert.strictEqual(dayOptions(WEEK, '2026-12-07').length, 7, 'a future week offers every day');
  assert.deepStrictEqual(dayOptions(WEEK, '2026-12-22'), [], 'a past week offers none');
});

test('sheetHtml before it starts: move and delete, no check-in', () => {
  const html = sheetHtml(workout, { now: before, names, rock: ROCK, canDelete: true });
  assert.doesNotMatch(html, /data-checkin/);
  assert.match(html, /data-move/);
  assert.match(html, /data-delete/);
});

test('sheetHtml at the minimum replaces delete with the reason', () => {
  const html = sheetHtml(workout, { now: before, names, rock: ROCK, canDelete: false });
  assert.doesNotMatch(html, /data-delete/);
  assert.match(html, /Workouts is at its minimum of 4 this week\. Move it instead\./);
});

test('sheetHtml after it ends: check-in, and still movable while unanswered', () => {
  const html = sheetHtml(workout, { now: after, names, rock: ROCK, canDelete: true });
  assert.match(html, /data-checkin="done".*data-checkin="missed"/s);
  assert.match(html, /Didn&#39;t happen yet\? Move it|Didn't happen yet\? Move it/);
});

test('sheetHtml for a checked-in rock offers only a changed answer', () => {
  const html = sheetHtml({ ...workout, status: 'done' }, { now: after, names, rock: ROCK, canDelete: true });
  assert.match(html, /data-checkin/);
  assert.doesNotMatch(html, /data-move|data-delete/);
});

test('sheetHtml closes a week after the following Sunday', () => {
  const html = sheetHtml({ ...workout, status: 'done' }, { now: { day: '2026-12-28', minute: 0 }, names, rock: ROCK, canDelete: true });
  assert.doesNotMatch(html, /data-checkin/);
  assert.match(html, /This week is closed/);
});

test('addSheetHtml carries the rock and person to add', () => {
  const html = addSheetHtml(ROCK, SIERRA, WEEK, { now: before, names });
  assert.match(html, /Add Workouts · Sierra/);
  assert.match(html, /data-add="workouts" data-person="sierra@x\.com"/);
});

const conflict = { id: 'd1', rockId: 'dinners', title: 'Dinner', person: null, day: '2026-12-15', time: '16:45', minutes: 65, canDelete: true, hasOpenSlot: true };

test('conflictsHtml offers a move and, while the minimum holds, a delete', () => {
  const html = conflictsHtml([conflict], { names, today: '2026-12-14' });
  assert.match(html, /data-conflict="d1"/);
  assert.match(html, /value="move" checked/);
  assert.match(html, /value="delete"/);
  assert.match(html, /<option value="2026-12-15" selected>/);
});

test('conflictsHtml at the minimum offers only the move', () => {
  const html = conflictsHtml([{ ...conflict, canDelete: false }], { names, today: '2026-12-14' });
  assert.doesNotMatch(html, /value="delete"/);
  assert.match(html, /can only move/);
});

test('conflictsHtml when blocked lists the rock and offers nothing', () => {
  const html = conflictsHtml([{ ...conflict, canDelete: false, hasOpenSlot: false }], { names, today: '2026-12-14', blocked: true });
  assert.match(html, /Dinner/);
  assert.doesNotMatch(html, /type="radio"/);
  assert.strictEqual(conflictsHtml([], { names, today: '2026-12-14' }), '');
});

/* ── rule changes and paused weeks ─────────────────────────────────────── */
const SAM = 'sam@x.com';
const RID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PID = '1f8fad5b-d9cb-469f-a165-70867728950e';
const rocksList = [
  { id: 'dinners', name: 'Dinners at home', emoji: '', minimum: 5, target: 7 },
  { id: 'workouts', name: 'Workouts', emoji: '', minimum: 4, target: 6 },
  { id: 'outings', name: 'Family outings', emoji: '', minimum: 3, target: 5 },
];
const proposed = { id: RID, rockId: 'workouts', minimum: 3, target: 6, status: 'proposed', proposedBy: SIERRA, effectiveWeek: null };
const pauseAsk = { id: PID, week: '2026-12-21', reason: 'Flying to <Ohio>', status: 'proposed', proposedBy: SIERRA, decidedBy: null };

test('a paused counter says so in place of its minimum', () => {
  const html = countersHtml([{ ...counts[1], paused: true, below: false }], names);
  assert.match(html, /<span class="muted">paused<\/span>/);
  assert.doesNotMatch(html, /below/);
});

test('proposalsHtml shows only what the other parent is waiting on me for', () => {
  const mine = proposalsHtml([proposed], [pauseAsk], { me: SAM, names, rocks: rocksList });
  assert.match(mine, /Sierra proposes Workouts: minimum 3 · target 6/);
  assert.match(mine, new RegExp('data-rule-decide="' + RID + '" data-approve="1"'));
  assert.match(mine, /Sierra proposes pausing Dec 21 – 27: “Flying to &lt;Ohio&gt;”/);
  assert.match(mine, new RegExp('data-pause-decide="' + PID + '" data-approve="0"'));
  assert.strictEqual(proposalsHtml([proposed], [pauseAsk], { me: SIERRA, names, rocks: rocksList }), '', 'nothing to decide on my own proposals');
  assert.strictEqual(proposalsHtml([{ ...proposed, status: 'approved' }], [], { me: SAM, names, rocks: rocksList }), '');
});

test('pausedHtml appears only for an approved pause', () => {
  assert.strictEqual(pausedHtml(pauseAsk), '');
  assert.strictEqual(pausedHtml(null), '');
  const html = pausedHtml({ ...pauseAsk, status: 'approved', reason: 'Flu' });
  assert.match(html, /<b>Paused<\/b> · Flu/);
  assert.match(html, new RegExp('data-pause-end="' + PID + '"'));
});

test('rulesHtml offers a form, a decision, or a withdrawal, by whose move it is', () => {
  const approved = { id: 'a'.repeat(36), rockId: 'outings', minimum: 2, target: 5, status: 'approved', proposedBy: SAM, effectiveWeek: '2026-12-21' };
  const ctx = { me: SAM, names, weeks: ['2026-12-14', '2026-12-28'] };
  const html = rulesHtml(rocksList, [proposed, approved], [pauseAsk, { id: 'b'.repeat(36), week: '2026-12-28', reason: '', status: 'approved', proposedBy: SAM, decidedBy: SIERRA }], ctx);
  assert.match(html, /data-rule-form="dinners"/, 'a rock with nothing waiting can be proposed');
  assert.match(html, /name="minimum" min="1" max="21" value="5"/);
  assert.doesNotMatch(html, /data-rule-form="workouts"/, 'one open question per rock');
  assert.match(html, /Sierra proposed minimum 3 · target 6<\/span><span class="row proposal-actions">/);
  assert.match(html, /Minimum 2 · target 5 from Mon Dec 21<\/span><button type="button" class="ghost" data-rule-withdraw=/);
  assert.match(html, /<b>Dec 21 – 27<\/b> · Flying to &lt;Ohio&gt; <span class="muted">proposed by Sierra<\/span>/);
  assert.match(html, /<b>Dec 28 – Jan 3<\/b> <span class="muted">approved by Sierra<\/span><\/span><button type="button" class="ghost" data-pause-end=[^>]*>End pause/);
  assert.match(html, /<option value="2026-12-14">Dec 14 – 20<\/option>/);

  const hers = rulesHtml(rocksList, [proposed], [pauseAsk], { me: SIERRA, names, weeks: [] });
  assert.match(hers, new RegExp('data-rule-withdraw="' + RID + '"'), 'the proposer withdraws');
  assert.match(hers, new RegExp('data-pause-end="' + PID + '"[^>]*>Withdraw'));
  assert.doesNotMatch(hers, /data-pause-form/, 'no weeks left to pause, no form');
});
