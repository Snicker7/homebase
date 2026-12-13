// Runs only against the local stack: DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm test
import test from 'node:test';
import assert from 'node:assert';
import postgres from 'postgres';
import { rockAction, saveEventChecked, saveOccurrenceChecked, ensureWeeks, listInstances } from './rockdb.js';
import { saveEvent } from './caldb.js';

const DB_URL = process.env.DB_URL;
const ANN = 'ann@x.com';
const BO = 'bo@x.com';
const WEEK = '2026-12-14';
const day = (n) => '2026-12-' + (14 + n);
// Monday 5:00 AM, before anything in the week has happened.
const MON = { now: { day: day(0), minute: 300 }, user: ANN };
const at = (n, minute) => ({ now: { day: day(n), minute }, user: ANN });

// Dinners daily (minimum 5), Ann's workouts on six days and Bo's on four
// (minimum 4 each), and one date night (minimum 1).
async function reset(sql) {
  await sql`delete from event_exceptions`;
  await sql`delete from events`;
  // Truncate, not delete: the guard refuses to remove an instance row by row.
  await sql`truncate rock_instances, rock_weeks, rock_slots, rule_changes, week_pauses, rock_nudges`;
  // Other test files change the rules; these tests assume the seeded ones.
  await sql`update rocks set minimum = 5, target = 7 where id = 'dinners'`;
  await sql`update rocks set minimum = 4, target = 6 where id = 'workouts'`;
  await sql`insert into people (email, name) values (${ANN}, 'Ann'), (${BO}, 'Bo') on conflict do nothing`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'dinners', null, d, '16:45', 65, 'Dinner' from generate_series(1, 7) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'workouts', ${ANN}, d, '06:00', 60, 'Gym' from generate_series(1, 6) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'workouts', ${BO}, d, '07:30', 45, 'Home workout' from generate_series(1, 4) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title) values ('date-night', null, 5, '19:15', 165, 'Date night')`;
  await ensureWeeks(sql, WEEK);
}

const week = (sql) => listInstances(sql, WEEK, WEEK);
const find = (list, rockId, d, person = null) => list.find((i) => i.rockId === rockId && i.day === d && (i.person || null) === person);
const event = (extra) => ({
  id: null, title: 'Recital', notes: '', categoryId: 'family', day: day(1), time: '16:00', minutes: 180,
  repeat: null, repeatUntil: null, who: null, resolutions: [], ...extra,
});

test('rockdb: weeks generate once, this week and next', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    assert.strictEqual((await week(sql)).length, 18);
    assert.strictEqual((await listInstances(sql, '2026-12-21', '2026-12-21')).length, 18);
    assert.strictEqual(await ensureWeeks(sql, WEEK), 0, 'a second pass makes nothing');
    assert.deepStrictEqual(await rockAction(sql, 'rockWeek', { week: '2026-12-07' }, MON), { ok: false, error: 'a past week cannot be generated' });
    assert.deepStrictEqual(await rockAction(sql, 'rockWeek', { week: '2027-03-01' }, MON), { ok: false, error: 'that is further ahead than the calendar plans' });
    assert.deepStrictEqual(await rockAction(sql, 'rockWeek', { week: '2026-12-28' }, MON), { ok: true, made: 18 });
  } finally { await sql.end(); }
});

test('rockdb: check-in, move, delete and add follow the rules', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    let list = await week(sql);
    const gym = find(list, 'workouts', day(0), ANN);

    // Check-in: not before it ends, then either answer, then changeable.
    assert.deepStrictEqual(await rockAction(sql, 'rockCheckIn', { id: gym.id, status: 'done' }, MON), { ok: false, error: 'it has not happened yet' });
    assert.deepStrictEqual(await rockAction(sql, 'rockCheckIn', { id: gym.id, status: 'missed' }, at(0, 420)), { ok: true });
    assert.deepStrictEqual(await rockAction(sql, 'rockCheckIn', { id: gym.id, status: 'done' }, at(0, 480)), { ok: true });
    assert.deepStrictEqual(await rockAction(sql, 'rockCheckIn', { id: gym.id, status: 'done' }, { now: { day: '2026-12-28', minute: 0 }, user: ANN }),
      { ok: false, error: 'that week is closed' });
    // A checked-in rock is history.
    assert.deepStrictEqual(await rockAction(sql, 'rockMove', { id: gym.id, day: day(2), time: '12:00' }, MON), { ok: false, error: 'that one is already checked in' });

    // Move: onto an open slot only; an ended-but-unanswered one may still move.
    const tue = find(list, 'dinners', day(1));
    assert.deepStrictEqual(await rockAction(sql, 'rockMove', { id: tue.id, day: day(2), time: '16:00' }, MON), { ok: false, error: 'that overlaps Dinner' });
    assert.deepStrictEqual(await rockAction(sql, 'rockMove', { id: tue.id, day: '2026-12-21', time: '12:00' }, MON), { ok: false, error: 'a rock can only move within its own week' });
    assert.deepStrictEqual(await rockAction(sql, 'rockMove', { id: tue.id, day: day(3), time: '12:00' }, at(2, 600)), { ok: true });
    list = await week(sql);
    assert.strictEqual(find(list, 'dinners', day(3)) && list.filter((i) => i.rockId === 'dinners' && i.day === day(3)).length, 2);

    // Delete: two spare dinners, then the trigger's words.
    assert.deepStrictEqual(await rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(0)).id }, MON), { ok: true });
    assert.deepStrictEqual(await rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(2)).id }, MON), { ok: true });
    assert.deepStrictEqual(await rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(4)).id }, MON),
      { ok: false, error: 'Dinners at home is at its minimum of 5 this week. Move it instead.' });
    assert.deepStrictEqual(await rockAction(sql, 'rockDelete', { id: find(list, 'date-night', day(4)).id }, MON),
      { ok: false, error: 'Date night is at its minimum of 1 this week. Move it instead.' });
    assert.deepStrictEqual(await rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(0)).id }, MON), { ok: false, error: 'unknown rock' });
    assert.deepStrictEqual(await rockAction(sql, 'rockDelete', { id: 'not-a-uuid' }, MON), { ok: false, error: 'unknown rock' });

    // Add: the make-up. Past target is fine; the wrong person is not.
    const added = await rockAction(sql, 'rockAdd', { rockId: 'dinners', person: null, day: day(0), time: '12:00' }, MON);
    assert.strictEqual(added.ok, true);
    // A shared rock may be one parent's: it counts for the household all the same.
    assert.strictEqual((await rockAction(sql, 'rockAdd', { rockId: 'dinners', person: ANN, day: day(0), time: '13:30' }, MON)).ok, true);
    assert.deepStrictEqual(await rockAction(sql, 'rockAdd', { rockId: 'workouts', person: null, day: day(0), time: '13:30' }, MON), { ok: false, error: 'Workouts needs to be for one of you' });
    assert.deepStrictEqual(await rockAction(sql, 'rockAdd', { rockId: 'dinners', person: null, day: day(0), time: '12:30' }, MON), { ok: false, error: 'that overlaps Dinner' });
    assert.deepStrictEqual(await rockAction(sql, 'rockAdd', { rockId: 'dinners', person: null, day: '2027-01-04', time: '12:00' }, MON), { ok: false, error: 'a rock can be added to this week or next' });
    assert.deepStrictEqual(await rockAction(sql, 'rockAdd', { rockId: 'nope', person: null, day: day(0), time: '12:00' }, MON), { ok: false, error: 'unknown rock' });
  } finally { await sql.end(); }
});

test('rockdb: one parent can cover a shared rock, and it still counts for both', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const dinner = find(await week(sql), 'dinners', day(0));
    const alerts = [];
    assert.deepStrictEqual(await rockAction(sql, 'rockCover', { id: dinner.id, person: BO }, { ...MON, alerts }), { ok: true });
    assert.strictEqual(find(await week(sql), 'dinners', day(0), BO).id, dinner.id, 'Monday dinner is Bo\'s alone');
    assert.match(alerts[0].message.title, /Ann changed who has Dinner/);
    assert.match(alerts[0].message.body, /Bo has it/);
    // Ann's Monday evening is now free: a rock of hers can go where dinner was.
    const gym = find(await week(sql), 'workouts', day(0), ANN);
    assert.deepStrictEqual(await rockAction(sql, 'rockMove', { id: gym.id, day: day(0), time: '16:45' }, MON), { ok: true });
    // And back to both is refused while her gym sits there.
    const back = await rockAction(sql, 'rockCover', { id: dinner.id, person: null }, MON);
    assert.strictEqual(back.ok, false);
    assert.match(back.error, /overlaps/);
    // Seven dinners, minimum five: two may go, the third may not, whoever they are for.
    const list = await week(sql);
    assert.strictEqual((await rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(1)).id }, MON)).ok, true);
    assert.strictEqual((await rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(2)).id }, MON)).ok, true);
    const third = await rockAction(sql, 'rockDelete', { id: dinner.id }, MON);
    assert.strictEqual(third.ok, false, 'Bo\'s dinner is one of the five');
    // An each rock is its person's own.
    const refused = await rockAction(sql, 'rockCover', { id: find(list, 'workouts', day(1), ANN).id, person: BO }, MON);
    assert.strictEqual(refused.ok, false);
  } finally { await sql.end(); }
});

test('rockdb: the usual week can be added to, changed and trimmed, and the weeks on the calendar follow', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    // Wednesday noon: Monday to Wednesday have happened or are happening.
    const WED = at(2, 720);
    const next = () => listInstances(sql, '2026-12-21', '2026-12-21');
    const alerts = [];
    const slot = { id: null, rockId: 'date-night', person: null, weekday: 2, time: '19:00', minutes: 120, title: 'Game night' };
    const made = await rockAction(sql, 'slotSave', slot, { ...WED, alerts });
    assert.strictEqual(made.ok, true);
    assert.deepStrictEqual([alerts[0].message.title, alerts[0].message.body], ['Ann changed the usual week', 'Added Game night, Tuesdays 7:00 PM']);
    assert.strictEqual((await week(sql)).filter((i) => i.title === 'Game night').length, 0, 'this Tuesday has passed');
    assert.strictEqual((await next()).filter((i) => i.title === 'Game night' && i.day === '2026-12-22').length, 1, 'next Tuesday has one');

    assert.strictEqual((await rockAction(sql, 'slotSave', { ...slot, id: made.id, weekday: 4, time: '18:00', person: BO }, WED)).ok, true);
    const moved = (await week(sql)).find((i) => i.title === 'Game night');
    assert.ok(!moved, 'this week had none to move');
    const nextOne = (await next()).find((i) => i.title === 'Game night');
    assert.deepStrictEqual([nextOne.day, nextOne.time, nextOne.person], ['2026-12-24', '18:00', BO], 'a shared rock\'s slot can pass to one parent');

    assert.deepStrictEqual(await rockAction(sql, 'slotSave', { ...slot, rockId: 'workouts' }, WED), { ok: false, error: 'Workouts needs to be for one of you' });
    assert.strictEqual((await rockAction(sql, 'slotSave', { ...slot, id: made.id, rockId: 'dinners' }, WED)).ok, false, 'a slot keeps its rock');

    // Removing: the game night goes, since the real date night still meets the minimum of one.
    assert.deepStrictEqual(await rockAction(sql, 'slotDelete', { id: made.id }, WED), { ok: true, kept: 0 });
    assert.strictEqual((await next()).filter((i) => i.title === 'Game night' && i.status !== 'deleted').length, 0);
    // Removing the only date night: the ones on the calendar stay, as the minimum demands.
    const [dn] = await sql`select id from rock_slots where rock_id = 'date-night'`;
    assert.deepStrictEqual(await rockAction(sql, 'slotDelete', { id: dn.id }, WED), { ok: true, kept: 2 });
    assert.strictEqual((await next()).filter((i) => i.rockId === 'date-night' && i.status === 'scheduled').length, 1, 'still on next week');
    assert.strictEqual((await sql`select 1 from rock_slots where rock_id = 'date-night'`).length, 0, 'but gone from the usual week');
    assert.strictEqual((await rockAction(sql, 'slotDelete', { id: dn.id }, WED)).ok, false);
  } finally { await sql.end(); }
});

test('rockdb: two phones cannot both take the last spare', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL, { max: 4 });
  try {
    await reset(sql);
    const list = await week(sql);
    await rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(0)).id }, MON);
    // Six left, minimum five: exactly one of these may win.
    const out = await Promise.all([
      rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(1)).id }, MON),
      rockAction(sql, 'rockDelete', { id: find(list, 'dinners', day(2)).id }, MON),
    ]);
    assert.deepStrictEqual(out.map((o) => o.ok).sort(), [false, true]);
    assert.strictEqual((await week(sql)).filter((i) => i.rockId === 'dinners' && i.status === 'scheduled').length, 5);
  } finally { await sql.end(); }
});

test('rockdb: an event over a rock saves only with its resolutions, all or nothing', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const list = await week(sql);
    const tue = find(list, 'dinners', day(1));

    // Refused, and told which rock.
    const first = await saveEventChecked(sql, event(), MON);
    assert.strictEqual(first.ok, false);
    assert.deepStrictEqual(first.conflicts.map((c) => [c.id, c.canDelete, c.hasOpenSlot]), [[tue.id, true, true]]);
    assert.strictEqual((await sql`select count(*)::int as n from events`)[0].n, 0);

    // A bad resolution saves nothing, not even the event.
    const bad = await saveEventChecked(sql, event({ resolutions: [{ id: tue.id, day: day(1), time: '17:00' }] }), MON);
    assert.deepStrictEqual([bad.ok, bad.error], [false, 'Dinner: that is still under the event you are saving']);
    assert.strictEqual((await sql`select count(*)::int as n from events`)[0].n, 0);

    // A move, and both land together.
    const moved = await saveEventChecked(sql, event({ resolutions: [{ id: tue.id, day: day(1), time: '12:00' }] }), MON);
    assert.strictEqual(moved.ok, true);
    assert.strictEqual(find(await week(sql), 'dinners', day(1)).time, '12:00');

    // Someone else's event misses Bo's workout entirely.
    const run = await saveEventChecked(sql, event({ title: 'School run', day: day(0), time: '07:30', minutes: 45, who: ANN }), MON);
    assert.strictEqual(run.ok, true);
    // The same hour for both of them does not.
    const both = await saveEventChecked(sql, event({ title: 'Plumber', day: day(0), time: '07:30', minutes: 45 }), MON);
    assert.deepStrictEqual(both.conflicts.map((c) => c.title), ['Home workout']);
    // Bo sits at his minimum, so it can move but not go.
    assert.strictEqual(both.conflicts[0].canDelete, false);

    // A title edit on an event that sits under nothing new is never checked;
    // put a rock on top of the recital, then rename the recital.
    const wed = find(await week(sql), 'dinners', day(2));
    assert.deepStrictEqual(await rockAction(sql, 'rockMove', { id: wed.id, day: day(1), time: '18:00' }, MON), { ok: true });
    const renamed = await saveEventChecked(sql, event({ id: moved.id, title: 'Piano recital' }), MON);
    assert.deepStrictEqual(renamed, { ok: true, id: moved.id });
    // Retiming it is checked again.
    const retimed = await saveEventChecked(sql, event({ id: moved.id, minutes: 200 }), MON);
    assert.strictEqual(retimed.ok, false);

    // An all-day event overlaps nothing, and an unknown person is refused.
    assert.strictEqual((await saveEventChecked(sql, event({ title: 'Birthday', time: null, minutes: null }), MON)).ok, true);
    assert.deepStrictEqual(await saveEventChecked(sql, event({ who: 'stranger@x.com' }), MON), { ok: false, error: 'who must be one of you, or both' });
    assert.strictEqual((await saveEventChecked(sql, event({ id: '00000000-0000-0000-0000-000000000000' }), MON)).notFound, true);
  } finally { await sql.end(); }
});

test('rockdb: a weekly event lists every rock it covers, and rule 9 blocks a rock with nowhere to go', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    // Every evening, both weeks: fourteen dinners, each once.
    const weekly = await saveEventChecked(sql, event({ day: day(0), repeat: { freq: 'daily' } }), MON);
    assert.strictEqual(weekly.ok, false);
    assert.strictEqual(weekly.conflicts.length, 14);
    assert.strictEqual(new Set(weekly.conflicts.map((c) => c.id)).size, 14);

    // Sunday 7:30 PM: date night (165 minutes, minimum 1) moved to tonight
    // cannot be deleted and cannot end by 10 anywhere else.
    const date = find(await week(sql), 'date-night', day(4));
    await sql`update rock_instances set day = ${day(6)}, time = '19:15' where id = ${date.id}`;
    const late = await saveEventChecked(sql, event({ title: 'Movie', day: day(6), time: '19:30', minutes: 120 }), at(6, 19 * 60 + 5));
    assert.strictEqual(late.blocked, true);
    assert.match(late.error, /Date night cannot be deleted and has nowhere left to move/);
  } finally { await sql.end(); }
});

test('rockdb: moving one occurrence onto a rock is checked; skipping one is not', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    // Mondays at noon, clear of every rock.
    const id = await saveEvent(sql, { title: 'Lunch', notes: '', categoryId: 'family', day: day(0), time: '12:00', minutes: 30,
      repeat: { freq: 'weekly', days: [1] }, repeatUntil: null, who: null, user: ANN });
    const onto = { eventId: id, day: day(0), skipped: false, override: { time: '17:00', minutes: 30 }, resolutions: [] };
    const out = await saveOccurrenceChecked(sql, onto, MON);
    assert.deepStrictEqual([out.ok, out.conflicts.map((c) => c.title)], [false, ['Dinner']]);
    assert.strictEqual((await sql`select count(*)::int as n from event_exceptions`)[0].n, 0);
    const mon = find(await week(sql), 'dinners', day(0));
    assert.deepStrictEqual(await saveOccurrenceChecked(sql, { ...onto, resolutions: [{ id: mon.id, delete: true }] }, MON), { ok: true });
    assert.strictEqual(find(await week(sql), 'dinners', day(0)).status, 'deleted');
    assert.deepStrictEqual(await saveOccurrenceChecked(sql, { eventId: id, day: '2026-12-21', skipped: true, override: null, resolutions: [] }, MON), { ok: true });
    assert.deepStrictEqual(await saveOccurrenceChecked(sql, { eventId: id, day: day(0), skipped: false, override: { title: 'Late lunch' }, resolutions: [] }, MON), { ok: true });
  } finally { await sql.end(); }
});
