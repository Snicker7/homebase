// Runs only against the local stack: DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm test
import test from 'node:test';
import assert from 'node:assert';
import postgres from 'postgres';
import { ruleAction } from './ruledb.js';
import { rockAction, saveEventChecked, ensureWeeks, listInstances } from './rockdb.js';

const DB_URL = process.env.DB_URL;
const ANN = 'ann@x.com';
const BO = 'bo@x.com';
const WEEK = '2026-12-14';
const NEXT = '2026-12-21';
// Monday 5:00 AM.
const as = (user, alerts) => ({ now: { day: WEEK, minute: 300 }, user, alerts });

async function reset(sql) {
  await sql`delete from event_exceptions`;
  await sql`delete from events`;
  await sql`truncate rock_instances, rock_weeks, rock_slots, rule_changes, week_pauses, rock_nudges`;
  await sql`insert into people (email, name) values (${ANN}, 'Ann'), (${BO}, 'Bo') on conflict do nothing`;
  await sql`update rocks set minimum = 5, target = 7 where id = 'dinners'`;
  await sql`update rocks set minimum = 4, target = 6 where id = 'workouts'`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'dinners', null, d, '16:45', 65, 'Dinner' from generate_series(1, 5) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'workouts', ${ANN}, d, '06:00', 60, 'Gym' from generate_series(1, 6) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'workouts', ${BO}, d, '07:30', 45, 'Home workout' from generate_series(1, 4) d`;
  await sql`insert into rock_slots (rock_id, person, weekday, time, minutes, title) values ('date-night', null, 5, '19:15', 165, 'Date night')`;
  await ensureWeeks(sql, WEEK);
}
// A local database may hold other people too; only Ann and Bo matter here.
const toOnly = (alerts, who) => alerts.every((a) => a.to.includes(who) && !a.to.some((t) => t !== who && (t === ANN || t === BO)));
const pick = (list, rockId, day) => list.find((i) => i.rockId === rockId && i.day === day);

test('ruledb: a rule change is proposed by one and approved by the other', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const a = [];
    assert.match((await ruleAction(sql, 'rulePropose', { rockId: 'workouts', minimum: 5, target: 6 }, as(ANN, a))).error, /has 4 slots a week/, 'Bo only has four');
    assert.match((await ruleAction(sql, 'rulePropose', { rockId: 'dinners', minimum: 5, target: 7 }, as(ANN, a))).error, /already the rule/);
    assert.strictEqual(a.length, 0, 'a refusal tells nobody');
    const made = await ruleAction(sql, 'rulePropose', { rockId: 'dinners', minimum: 4, target: 7 }, as(ANN, a));
    assert.strictEqual(made.ok, true);
    assert.strictEqual(a[0].message.title, 'Ann proposes Dinners at home: minimum 4, target 7');
    assert.ok(toOnly(a, BO), 'the other parent hears');
    assert.match((await ruleAction(sql, 'rulePropose', { rockId: 'dinners', minimum: 3, target: 7 }, as(BO, []))).error, /already has a change waiting/);
    assert.match((await ruleAction(sql, 'ruleDecide', { id: made.id, approve: true }, as(ANN, []))).error, /other parent decides/);
    assert.match((await ruleAction(sql, 'ruleWithdraw', { id: made.id }, as(BO, []))).error, /Decline it instead/);

    // At five dinners with a minimum of five, neither week can lose one.
    const next = await listInstances(sql, NEXT, NEXT);
    const here = await listInstances(sql, WEEK, WEEK);
    assert.match((await rockAction(sql, 'rockDelete', { id: pick(next, 'dinners', '2026-12-21').id }, as(ANN, []))).error, /minimum of 5/);

    const b = [];
    assert.deepStrictEqual(await ruleAction(sql, 'ruleDecide', { id: made.id, approve: true }, as(BO, b)), { ok: true, effectiveWeek: NEXT });
    assert.deepStrictEqual([b[0].message.title, b[0].message.body], ['Bo approved Dinners at home: minimum 4, target 7', 'Starts Monday Dec 21.']);
    assert.ok(toOnly(b, ANN), 'the proposer hears');
    assert.match((await ruleAction(sql, 'ruleDecide', { id: made.id, approve: false }, as(BO, []))).error, /no longer open/);

    // Next week follows the approved rule at once; this week does not.
    assert.match((await rockAction(sql, 'rockDelete', { id: pick(here, 'dinners', '2026-12-16').id }, as(ANN, []))).error, /minimum of 5/);
    assert.deepStrictEqual(await rockAction(sql, 'rockDelete', { id: pick(next, 'dinners', '2026-12-21').id }, as(ANN, [])), { ok: true });
    assert.match((await rockAction(sql, 'rockDelete', { id: pick(next, 'dinners', '2026-12-22').id }, as(ANN, []))).error, /minimum of 4/);

    // Either parent can back out of an approved change, and the other hears.
    const w = [];
    assert.deepStrictEqual(await ruleAction(sql, 'ruleWithdraw', { id: made.id }, as(ANN, w)), { ok: true });
    assert.deepStrictEqual([w[0].message.title, w[0].message.body], ['Ann withdrew Dinners at home: minimum 4, target 7', 'The rule stays at minimum 5, target 7.']);
    assert.strictEqual((await sql`select minimum from rocks where id = 'dinners'`)[0].minimum, 5);
  } finally { await sql.end(); }
});

test('ruledb: an approved change is copied into rocks once its Monday comes', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const made = await ruleAction(sql, 'rulePropose', { rockId: 'dinners', minimum: 4, target: 6 }, as(ANN, []));
    await ruleAction(sql, 'ruleDecide', { id: made.id, approve: true }, as(BO, []));
    assert.strictEqual((await sql`select minimum from rocks where id = 'dinners'`)[0].minimum, 5, 'not yet');
    // Any rock write on or after the Monday applies it.
    await rockAction(sql, 'rockWeek', { week: NEXT }, { now: { day: NEXT, minute: 300 }, user: ANN });
    const [rock] = await sql`select minimum, target from rocks where id = 'dinners'`;
    assert.deepStrictEqual([rock.minimum, rock.target], [4, 6]);
    assert.strictEqual((await sql`select status from rule_changes where id = ${made.id}`)[0].status, 'applied');
    // And the rock is open to a new proposal again.
    assert.strictEqual((await ruleAction(sql, 'rulePropose', { rockId: 'dinners', minimum: 5, target: 6 }, { now: { day: NEXT, minute: 300 }, user: BO })).ok, true);
  } finally { await sql.end(); }
});

test('ruledb: a paused week has no minimums, and either parent can end it', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const list = await listInstances(sql, WEEK, WEEK);
    const date = pick(list, 'date-night', '2026-12-18');
    assert.match((await ruleAction(sql, 'pausePropose', { week: '2026-12-07', reason: '' }, as(ANN, []))).error, /week is over/);
    assert.match((await ruleAction(sql, 'pausePropose', { week: '2027-03-01', reason: '' }, as(ANN, []))).error, /further ahead/);
    const a = [];
    const made = await ruleAction(sql, 'pausePropose', { week: WEEK, reason: 'Flu' }, as(ANN, a));
    assert.deepStrictEqual([a[0].message.title, a[0].message.body], ['Ann proposes pausing Dec 14 – 20', 'Flu']);
    assert.match((await ruleAction(sql, 'pausePropose', { week: WEEK, reason: '' }, as(BO, []))).error, /already has a pause waiting/);
    assert.match((await ruleAction(sql, 'pauseDecide', { id: made.id, approve: true }, as(ANN, []))).error, /other parent decides/);
    assert.match((await rockAction(sql, 'rockDelete', { id: date.id }, as(ANN, []))).error, /minimum of 1/, 'a proposal pauses nothing');
    assert.deepStrictEqual(await ruleAction(sql, 'pauseDecide', { id: made.id, approve: true }, as(BO, [])), { ok: true });

    // Paused: an event over date night offers delete, and the delete goes through.
    const ev = { id: null, title: 'Urgent care', notes: '', categoryId: 'family', day: '2026-12-18', time: '19:00', minutes: 120, repeat: null, repeatUntil: null, who: null, resolutions: [] };
    const refused = await saveEventChecked(sql, ev, as(ANN, []));
    assert.strictEqual(refused.conflicts[0].canDelete, true);
    const c = [];
    assert.strictEqual((await saveEventChecked(sql, { ...ev, resolutions: [{ id: date.id, delete: true }] }, as(ANN, c))).ok, true);
    assert.strictEqual(c[0].message.title, 'Ann deleted Date night');

    // A miss in a paused week asks nobody for a make-up.
    const gym = pick(list, 'workouts', '2026-12-14');
    const m = [];
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16']) {
      const g = list.find((i) => i.rockId === 'workouts' && i.person === ANN && i.day === d);
      await rockAction(sql, 'rockCheckIn', { id: g.id, status: 'missed' }, { now: { day: '2026-12-17', minute: 300 }, user: ANN, alerts: m });
    }
    assert.strictEqual(m.length, 0);
    assert.ok(gym);

    const e = [];
    assert.deepStrictEqual(await ruleAction(sql, 'pauseEnd', { id: made.id }, as(ANN, e)), { ok: true });
    assert.strictEqual(e[0].message.title, 'Ann ended the pause for Dec 14 – 20');
    assert.strictEqual((await ruleAction(sql, 'pausePropose', { week: WEEK, reason: '' }, as(BO, []))).ok, true, 'the week can be proposed again');
  } finally { await sql.end(); }
});

test('rockdb: writes say who to tell, and a miss across the minimum tells both once', { skip: !DB_URL && 'set DB_URL' }, async () => {
  const sql = postgres(DB_URL);
  try {
    await reset(sql);
    const list = await listInstances(sql, WEEK, WEEK);
    const a = [];
    const date = pick(list, 'date-night', '2026-12-18');
    await rockAction(sql, 'rockMove', { id: date.id, day: '2026-12-19', time: '19:15' }, as(ANN, a));
    assert.deepStrictEqual([a[0].message.title, a[0].message.body], ['Ann moved Date night', 'Now Sat 19, 7:15 PM']);
    assert.ok(toOnly(a, BO));
    const refused = [];
    await rockAction(sql, 'rockDelete', { id: date.id }, as(ANN, refused));
    assert.strictEqual(refused.length, 0, 'a refused delete tells nobody');
    const add = [];
    await rockAction(sql, 'rockAdd', { rockId: 'workouts', person: ANN, day: '2026-12-20', time: '06:00' }, as(ANN, add));
    assert.strictEqual(add[0].message.title, 'Ann added Gym');

    // Bo has four workouts and a minimum of four: the first miss crosses, the second does not.
    const bo = list.filter((i) => i.rockId === 'workouts' && i.person === BO);
    const late = { now: { day: '2026-12-18', minute: 600 }, user: ANN };
    const m = [];
    await rockAction(sql, 'rockCheckIn', { id: bo[0].id, status: 'done' }, { ...late, alerts: m });
    assert.strictEqual(m.length, 0, 'done says nothing');
    await rockAction(sql, 'rockCheckIn', { id: bo[1].id, status: 'missed' }, { ...late, alerts: m });
    assert.deepStrictEqual([m[0].message.title, m[0].message.body], ['Workouts needs a make-up', 'Bo is at 3, minimum 4, this week.']);
    assert.ok(m[0].to.includes(ANN) && m[0].to.includes(BO), 'both hear');
    await rockAction(sql, 'rockCheckIn', { id: bo[2].id, status: 'missed' }, { ...late, alerts: m });
    await rockAction(sql, 'rockCheckIn', { id: bo[1].id, status: 'missed' }, { ...late, alerts: m });
    assert.strictEqual(m.length, 1, 'already below, and a repeated answer, say nothing more');
  } finally { await sql.end(); }
});
