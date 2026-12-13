// Runs only against the local stack: DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm test
import test from 'node:test';
import assert from 'node:assert';
import postgres from 'postgres';
import { gatherTimed } from './remind.js';
import { rockAction, ensureWeeks, listInstances } from './rockdb.js';

const DB_URL = process.env.DB_URL;
const ANN = 'ann@x.com';
const BO = 'bo@x.com';
const WEEK = '2026-12-14';
const SUN = '2026-12-20';

// Ann's gym at 6:00 every day, dinner for both at 4:45 PM, date night Friday 7:15–10:00 PM.
async function reset(sql) {
  await sql`truncate rock_instances, rock_weeks, rock_slots, rule_changes, week_pauses, rock_nudges`;
  await sql`insert into people (email, name) values (${ANN}, 'Ann'), (${BO}, 'Bo') on conflict do nothing`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'workouts', ${ANN}, d, '06:00', 60, 'Gym' from generate_series(1, 7) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'dinners', null, d, '16:45', 65, 'Dinner' from generate_series(1, 7) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title) values ('date-night', null, 5, '19:15', 165, 'Date night')`;
  await ensureWeeks(sql, WEEK);
}
// Only Ann and Bo: a local database may hold other people too.
const tick = async (sql, day, minute) => (await gatherTimed(sql, { day, minute }))
  .map((a) => ({ to: a.to.filter((t) => t === ANN || t === BO), title: a.message.title, body: a.message.body }))
  .filter((a) => a.to.length);
const pause = (sql, week) => sql`insert into week_pauses (week, status, proposed_by, decided_by, decided_at) values (${week}, 'approved', ${ANN}, ${BO}, now())`;

test('remind: a rock is reminded once, 15 minutes ahead, to whoever it is for', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    assert.deepStrictEqual(await tick(sql, WEEK, 340), [], '5:40 is too early for 6:00');
    assert.deepStrictEqual(await tick(sql, WEEK, 345), [{ to: [ANN], title: 'Gym', body: 'Starts at 6:00 AM' }]);
    assert.deepStrictEqual(await tick(sql, WEEK, 350), [], 'the next tick does not repeat it');
    assert.deepStrictEqual(await tick(sql, WEEK, 360), [], 'nor does the start itself');
    assert.deepStrictEqual(await tick(sql, WEEK, 16 * 60 + 35), [{ to: [ANN, BO], title: 'Dinner', body: 'Starts at 4:45 PM' }], 'a missed tick is caught by the next');
  } finally { await sql.end(); }
});

test('remind: a moved rock is reminded for its new time, and a checked-in or paused one is not', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const list = await listInstances(sql, WEEK, WEEK);
    const gym = list.find((i) => i.rockId === 'workouts' && i.day === WEEK);
    await tick(sql, WEEK, 345);
    await rockAction(sql, 'rockMove', { id: gym.id, day: WEEK, time: '09:00' }, { now: { day: WEEK, minute: 350 }, user: ANN });
    assert.deepStrictEqual(await tick(sql, WEEK, 525), [{ to: [ANN], title: 'Gym', body: 'Starts at 9:00 AM' }]);
    assert.deepStrictEqual(await tick(sql, WEEK, 530), []);

    await sql`update rock_instances set status = 'missed' where rock_id = 'dinners' and day = ${WEEK}`;
    assert.deepStrictEqual(await tick(sql, WEEK, 16 * 60 + 30), [], 'a rock already answered is not announced');

    await pause(sql, '2026-12-21');
    assert.deepStrictEqual(await tick(sql, '2026-12-21', 345), [], 'a paused week is quiet');
    assert.deepStrictEqual(await tick(sql, '2026-12-21', 20 * 60 + 30), [], 'and has no roundup');
  } finally { await sql.end(); }
});

test('remind: one evening roundup per person, only when something is unanswered', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const FRI = '2026-12-18';
    const SAT = '2026-12-19';
    await sql`update rock_instances set status = 'done' where day < ${FRI}`;
    assert.deepStrictEqual(await tick(sql, FRI, 20 * 60 + 25), [], 'not before 8:30 PM');
    // Date night is still going at 8:30, so Friday's roundup leaves it out.
    assert.deepStrictEqual(await tick(sql, FRI, 20 * 60 + 30), [
      { to: [ANN], title: '2 rocks need a check-in', body: 'Gym, Dinner' },
      { to: [BO], title: '1 rock needs a check-in', body: 'Dinner' },
    ]);
    assert.deepStrictEqual(await tick(sql, FRI, 20 * 60 + 35), [], 'once a day');
    // Saturday picks up date night; Friday's gym and dinner are not repeated.
    await sql`update rock_instances set status = 'done' where day = ${SAT}`;
    assert.deepStrictEqual(await tick(sql, SAT, 20 * 60 + 40), [
      { to: [ANN], title: '1 rock needs a check-in', body: 'Date night' },
      { to: [BO], title: '1 rock needs a check-in', body: 'Date night' },
    ]);
    await sql`update rock_instances set status = 'done' where day = ${SUN}`;
    assert.deepStrictEqual((await tick(sql, SUN, 20 * 60 + 30)).filter((a) => /check-in/.test(a.title)), [], 'nothing open, nothing sent');
    assert.deepStrictEqual(await tick(sql, '2026-12-21', 22 * 60), [], 'a tick after 10:00 PM stays quiet');
  } finally { await sql.end(); }
});

test('remind: the planning nudge goes out on Sunday evening only, once', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    await sql`update rock_instances set status = 'done'`;
    assert.deepStrictEqual(await tick(sql, '2026-12-19', 19 * 60), [], 'not on Saturday');
    assert.deepStrictEqual(await tick(sql, SUN, 18 * 60 + 55), []);
    await pause(sql, WEEK);
    assert.deepStrictEqual(await tick(sql, SUN, 19 * 60), [
      { to: [ANN], title: 'Plan the week', body: 'Meals and the calendar for next week.' },
      { to: [BO], title: 'Plan the week', body: 'Meals and the calendar for next week.' },
    ], 'even in a paused week: it is about the next one');
    assert.deepStrictEqual(await tick(sql, SUN, 19 * 60 + 5), []);
  } finally { await sql.end(); }
});
