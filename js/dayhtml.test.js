import test from 'node:test';
import assert from 'node:assert';
import { clockShort, dayTitle, weekStripHtml, laneRows, entryHtml, dayHtml, weekListHtml, recordHtml, monthBarsHtml, upcomingItems, upcomingHtml } from './dayhtml.js';

const SAM = 'sam@x.com';
const SIERRA = 'sierra@x.com';
const names = { [SAM]: 'Sam', [SIERRA]: 'Sierra' };
const people = [SAM, SIERRA];
const ev = (time, title, person, extra) => ({ kind: 'event', time, minutes: 60, person: person || null, title, attrs: 'data-event="' + title + '"', state: '', ...extra });
const rock = (time, title, person, extra) => ({ ...ev(time, title, person, extra), kind: 'rock', attrs: 'data-rock="' + title + '"' });

test('clockShort is the shortest honest time', () => {
  assert.deepStrictEqual(['06:00', '07:30', '12:00', '15:15', '00:05'].map(clockShort), ['6a', '7:30a', '12p', '3:15p', '12:05a']);
  assert.strictEqual(dayTitle('2026-12-13'), 'Sun, Dec 13');
});

test('weekStripHtml marks the day in view, today, and days that want attention', () => {
  const html = weekStripHtml('2026-12-14', '2026-12-16', '2026-12-15', { '2026-12-14': 'ask', '2026-12-17': 'missed' });
  assert.strictEqual(html.split('class="wk-chip').length - 1, 7);
  assert.match(html, /href="#\/calendar\/day\/2026-12-16" class="wk-chip on" aria-current="date"/);
  assert.match(html, /href="#\/calendar\/day\/2026-12-15" class="wk-chip today"/);
  assert.match(html, /day\/2026-12-14".*?<span class="wk-dot ask">/s);
  assert.match(html, /day\/2026-12-17".*?<span class="wk-dot missed">/s);
});

const weekday = [
  rock('06:00', 'Gym', SAM),
  ev('07:30', 'School run', SAM),
  rock('07:30', 'Home workout', SIERRA),
  ev('08:30', 'Toddler time', SIERRA),
  ev('08:30', 'Work', SAM),
  ev('12:00', 'Lunch together'),
  rock('16:45', 'Dinner'),
  ev('', 'Trash day'),
];

test('laneRows pairs each parent by start time and spans what is for both', () => {
  const { lanes, rows } = laneRows(weekday, people);
  assert.deepStrictEqual(lanes, people);
  const shape = rows.map((r) => (r.span ? [r.time, r.span.title] : [r.time, (r.cells[0] || {}).title || null, (r.cells[1] || {}).title || null]));
  assert.deepStrictEqual(shape, [
    ['', 'Trash day'],
    ['06:00', 'Gym', null],
    ['07:30', 'School run', 'Home workout'],
    ['08:30', 'Work', 'Toddler time'],
    ['12:00', 'Lunch together'],
    ['16:45', 'Dinner'],
  ]);
  assert.ok(rows.slice(1).every((r) => r.first), 'one row per start time here');
});

test('laneRows stacks two of one parent at the same time, and labels the time once', () => {
  const { rows } = laneRows([ev('09:00', 'A', SAM), ev('09:00', 'B', SAM), ev('09:00', 'C', SIERRA), ev('09:00', 'Both')], people);
  assert.deepStrictEqual(rows.map((r) => r.first), [true, false, false]);
  assert.strictEqual(rows[0].span.title, 'Both');
  assert.deepStrictEqual(rows[2].cells.map((c) => c && c.title), ['B', null]);
});

test('laneRows uses no lanes when only one parent has entries of their own', () => {
  const { lanes, rows } = laneRows([rock('06:00', 'Gym', SAM), rock('16:45', 'Dinner')], people);
  assert.strictEqual(lanes, null);
  assert.ok(rows.every((r) => r.span));
});

test('laneRows gives a third person a spanning row rather than a crash', () => {
  const { lanes, rows } = laneRows([ev('09:00', 'A', SAM), ev('09:00', 'B', SIERRA), ev('09:00', 'Sitter', 'ann@x.com')], people);
  assert.deepStrictEqual(lanes, people);
  assert.strictEqual(rows[0].span.title, 'Sitter');
});

test('entryHtml marks a rock, says its state, and escapes', () => {
  const html = entryHtml(rock('06:00', '<b>Gym</b>', SAM, { state: 'ask' }), names, true);
  assert.match(html, /class="ent rock ask"/);
  assert.match(html, /◆<\/span> &lt;b&gt;Gym/);
  assert.match(html, /<span class="ent-sub">to 7a · needs check-in · Sam<\/span>/);
  assert.doesNotMatch(entryHtml(rock('06:00', 'Gym', SAM), names, false), /Sam/, 'a lane already says whose it is');
  assert.match(entryHtml(ev('', 'Invoice', null, { href: 'https://office.example/1', sub: 'Acme' }), names, true), /<a class="ent link" href="https:\/\/office\.example\/1" target="_blank"/);
});

test('dayHtml heads the lanes with names and rules off what has started', () => {
  const html = dayHtml(weekday, { names, people, nowMinute: 8 * 60 });
  assert.match(html, /<div class="day lanes"><div class="day-row day-head"><span><\/span><span>Sam<\/span><span>Sierra<\/span>/);
  assert.match(html, /<span class="day-time num">all day<\/span>/);
  assert.match(html, /<span class="day-time num">7:30a<\/span>/);
  assert.match(html, /<span class="ent-gap"><\/span>/, 'Sierra has nothing at 6:00');
  assert.strictEqual(html.split('now-rule').length - 1, 1);
  assert.ok(html.indexOf('now-rule') > html.indexOf('School run') && html.indexOf('now-rule') < html.indexOf('Toddler time'));
  assert.doesNotMatch(dayHtml(weekday, { names, people }), /now-rule/, 'another day has no now');
  assert.doesNotMatch(dayHtml(weekday, { names, people, nowMinute: 300 }), /now-rule/, 'nothing has started yet');
  assert.match(dayHtml([], { names, people }), /Nothing on this day/);
});

test('weekListHtml folds the routine to a count that opens the day', () => {
  const html = weekListHtml([
    { day: '2026-12-14', entries: [rock('06:00', 'Gym', SAM), ev('10:00', 'Dentist')], quiet: 9 },
    { day: '2026-12-15', entries: [], quiet: 0 },
  ], { names, today: '2026-12-14' });
  assert.match(html, /<section class="wk-day is-today"><a class="wk-head" href="#\/calendar\/day\/2026-12-14">Mon 14 · today<\/a>/);
  assert.match(html, /Gym<\/span><span class="ent-sub">to 7a · Sam<\/span>/, 'with no lanes, the row says whose');
  assert.match(html, /<a class="wk-quiet" href="#\/calendar\/day\/2026-12-14">\+ 9 routine<\/a>/);
  assert.match(html, /Tue 15<\/a><span class="wk-quiet">Nothing planned\.<\/span>/);
});

const count = (extra) => ({ rockId: 'workouts', name: 'Workouts', emoji: '', person: SIERRA, count: 5, done: 2, missed: 0, minimum: 4, target: 6, below: false, needsMakeup: false, paused: false, ...extra });

test('recordHtml draws done, planned and open places with a tick at the minimum', () => {
  const html = recordHtml([count()], names, true);
  assert.match(html, /Workouts · Sierra<\/span><span class="num">5 of 6<\/span>/);
  assert.strictEqual(html.split('class="pip done"').length - 1, 2);
  assert.strictEqual(html.split('class="pip planned"').length - 1, 3);
  assert.strictEqual(html.split('class="pip"').length - 1, 1);
  assert.strictEqual(html.split('pip-min').length - 1, 1);
  assert.ok(html.indexOf('pip-min') > html.split('<span class="pip').slice(0, 5).join('<span class="pip').length, 'after the fourth pip');
  assert.match(html, /<span class="muted">minimum 4<\/span>/);
});

test('recordHtml flags a shortfall and offers the make-up only while there is a week to add to', () => {
  const below = count({ count: 3, done: 3, missed: 1, below: true, needsMakeup: true });
  const html = recordHtml([below], names, true);
  assert.match(html, /class="rec-row below"/);
  assert.match(html, /minimum 4 · 1 missed · below minimum/);
  assert.match(html, /data-makeup="workouts" data-person="sierra@x\.com"/);
  assert.doesNotMatch(recordHtml([below], names, false), /data-makeup/);
});

test('recordHtml for a paused week, a rock past target, and a minimum equal to target', () => {
  const paused = recordHtml([count({ minimum: 0, paused: true })], names, true);
  assert.match(paused, /<span class="muted">paused<\/span>/);
  assert.doesNotMatch(paused, /pip-min/);
  assert.strictEqual(recordHtml([count({ count: 7, done: 7 })], names, true).split('class="pip done"').length - 1, 7, 'a seventh workout gets a seventh pip');
  assert.doesNotMatch(recordHtml([count({ person: null, name: 'Date night', count: 1, done: 0, minimum: 1, target: 1 })], names, true), /pip-min/, 'no tick at the end of the row');
  assert.match(recordHtml([], names, true), /No rocks this week/);
});

test('an entry says when it ends; an all-day one does not', () => {
  assert.match(entryHtml(ev('15:15', 'Pickup', null, { minutes: 90 }), {}, true), /<span class="ent-sub">to 4:45p<\/span>/);
  assert.match(entryHtml(ev('23:30', 'Late', null, { minutes: 60 }), {}, true), /to 12:30a/);
  assert.doesNotMatch(entryHtml(ev('', 'Trash out', null, { minutes: null }), {}, true), /ent-sub/);
});

test('monthBarsHtml leads with what is particular to the day and counts what does not fit', () => {
  const html = monthBarsHtml([
    ev('07:30', 'School run', null, { quiet: true, color: '#8a93a8' }), rock('06:00', 'Gym', SAM, { state: 'done' }),
    ev('09:00', 'Dentist', null, { color: '#57c785' }), ev('10:00', 'A', null, { quiet: true }), ev('11:00', 'B', null, { quiet: true }),
  ], 4);
  assert.ok(html.indexOf('#57c785') < html.indexOf('rock done'), 'the appointment leads');
  assert.ok(html.indexOf('rock done') < html.indexOf('cal-bar quiet'), 'the routine comes last');
  assert.strictEqual((html.match(/class="cal-bar/g) || []).length, 4);
  assert.match(html, /<span class="cal-more">\+1<\/span>/);
  assert.strictEqual(monthBarsHtml([], 4), '');
});

test('upcomingItems keeps every one-off and only the next of anything that repeats', () => {
  const o = (day, title, eventId, repeating) => ({ day, time: '09:00', title, eventId, repeating, notes: '' });
  const got = upcomingItems([o('2026-12-15', 'Piano', 'p', true), o('2026-12-16', 'Dentist', 'd', false), o('2026-12-22', 'Piano', 'p', true), o('2027-03-04', 'Checkup', 'c', false)]);
  assert.deepStrictEqual(got.map((x) => x.day + ' ' + x.title), ['2026-12-15 Piano', '2026-12-16 Dentist', '2027-03-04 Checkup']);
});

test('upcomingHtml heads each month, links each row to its day, and carries searchable words', () => {
  const html = upcomingHtml([
    { day: '2026-12-16', time: '09:00', title: 'Dentist', notes: 'Dr. Lee <3', eventId: 'd', repeating: false, who: 'sam@x.com' },
    { day: '2027-03-04', time: null, title: 'Checkup', notes: '', eventId: 'c', repeating: true, who: null },
  ], { 'sam@x.com': 'Sam' });
  assert.match(html, /<h3 class="up-month">December 2026<\/h3>/);
  assert.match(html, /<h3 class="up-month">March 2027<\/h3>/);
  assert.match(html, /href="#\/calendar\/day\/2026-12-16" data-text="dentist dr\. lee &lt;3"/);
  assert.match(html, /9a · Sam/);
  assert.match(html, /all day · repeats/);
  assert.match(upcomingHtml([], {}), /Nothing ahead/);
});
