// The database half runs only against the local stack: DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm test
import test from 'node:test';
import assert from 'node:assert';
import postgres from 'postgres';
import { startingSoon, eventPush, tomorrowPush, gatherEventReminders } from './eventremind.js';

const occ = (time, title, more) => Object.assign({ eventId: 'e-' + title, day: '2026-12-15', time, title, who: null, categoryId: 'family', remind: 60 }, more);
const at = (minute, day) => ({ day: day || '2026-12-15', minute });

test('startingSoon takes a timed event inside its lead and outside the second half of it', () => {
  const list = [occ('09:00', 'Dentist'), occ('08:20', 'Too soon'), occ('10:30', 'Too far'), occ(null, 'All day'), occ('09:00', 'Silent', { remind: 0 })];
  const due = (minute) => startingSoon(list, at(minute)).map((o) => o.title);
  assert.deepStrictEqual(due(8 * 60), ['Dentist'], '60 minutes ahead is in');
  assert.deepStrictEqual(due(8 * 60 + 29), ['Dentist'], '31 minutes ahead is in');
  assert.deepStrictEqual(due(8 * 60 + 30), [], '30 minutes ahead is out: made too late to need one');
  assert.deepStrictEqual(due(7 * 60 + 55), [], 'not yet');
});

test('startingSoon honours each event\'s own lead, across days', () => {
  const list = [occ('09:00', 'Quarter', { remind: 15 }), occ('09:00', 'Day', { remind: 1440 }), occ('09:00', 'Week', { remind: 10080 })];
  const due = (minute, day) => startingSoon(list, at(minute, day)).map((o) => o.title);
  assert.deepStrictEqual(due(8 * 60 + 45), ['Quarter']);
  assert.deepStrictEqual(due(9 * 60, '2026-12-14'), ['Day'], 'a day ahead to the minute');
  assert.deepStrictEqual(due(9 * 60 + 5, '2026-12-08'), ['Week']);
  assert.deepStrictEqual(due(8 * 60, '2026-12-14'), [], 'a day and an hour ahead: not yet');
});

test('eventPush says when it starts and opens its day', () => {
  const o = occ('14:30', 'Dentist');
  assert.deepStrictEqual(eventPush(o, at(0)), { title: 'Dentist', body: 'Starts at 2:30 PM', url: '#/calendar/day/2026-12-15' });
  assert.strictEqual(eventPush(o, at(0, '2026-12-14')).body, 'Tomorrow at 2:30 PM');
  assert.strictEqual(eventPush(o, at(0, '2026-12-08')).body, 'Tue 15, 2:30 PM');
});

test('tomorrowPush lists the first three with their times, and is null for an empty day', () => {
  assert.strictEqual(tomorrowPush([], '2026-12-16'), null);
  assert.deepStrictEqual(tomorrowPush([occ(null, 'Trash out'), occ('09:00', 'Dentist')], '2026-12-16'),
    { title: 'Tomorrow', body: 'Trash out, Dentist 9:00 AM', url: '#/calendar/day/2026-12-16' });
  assert.strictEqual(tomorrowPush([occ(null, 'A'), occ(null, 'B'), occ(null, 'C'), occ(null, 'D'), occ(null, 'E')], '2026-12-16').body, 'A, B, C +2 more');
});

const DB_URL = process.env.DB_URL;
const ANN = 'ann@x.com';
const BO = 'bo@x.com';
const TUE = '2026-12-15';

test('gatherEventReminders: one push an hour before, once, and again after a move', { skip: !DB_URL }, async () => {
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  try {
    await sql`truncate events, event_reminders, rock_nudges cascade`;
    await sql`insert into people (email, name) values (${ANN}, 'Ann'), (${BO}, 'Bo') on conflict do nothing`;
    await sql`insert into event_categories (id, name, color, quiet) values ('t-loud', 'Loud', '#57c785', false), ('t-quiet', 'Routine', '#8a93a8', true) on conflict (id) do update set quiet = excluded.quiet`;
    const add = (title, day, time, cat, who) => sql`insert into events (title, category_id, day, time, minutes, who, created_by)
      values (${title}, ${cat}, ${day}, ${time}, ${time ? 30 : null}, ${who || null}, ${ANN}) returning id`;
    const [dentist] = await add('Dentist', TUE, '09:00', 't-loud', ANN);
    await add('School run', TUE, '09:00', 't-quiet');
    await add('Recital', '2026-12-16', '18:00', 't-loud');
    await add('Trash out', '2026-12-16', null, 't-loud', BO);
    const tick = async (minute) => (await gatherEventReminders(sql, { day: TUE, minute }))
      .map((a) => ({ to: a.to.filter((t) => t === ANN || t === BO), title: a.message.title, body: a.message.body }))
      .filter((a) => a.to.length);

    assert.deepStrictEqual(await tick(7 * 60 + 55), [], 'too early');
    assert.deepStrictEqual(await tick(8 * 60), [{ to: [ANN], title: 'Dentist', body: 'Starts at 9:00 AM' }], 'hers alone; the routine is left out');
    assert.deepStrictEqual(await tick(8 * 60 + 5), [], 'not twice');
    await sql`update events set time = '09:20' where id = ${dentist.id}`;
    assert.deepStrictEqual(await tick(8 * 60 + 25), [{ to: [ANN], title: 'Dentist', body: 'Starts at 9:20 AM' }], 'a moved event is reminded for its new time');

    assert.deepStrictEqual(await tick(17 * 60 + 55), [], 'tomorrow waits for 6 PM');
    assert.deepStrictEqual(await tick(18 * 60), [
      { to: [ANN], title: 'Tomorrow', body: 'Recital 6:00 PM' },
      { to: [BO], title: 'Tomorrow', body: 'Trash out, Recital 6:00 PM' },
    ]);
    assert.deepStrictEqual(await tick(18 * 60 + 5), [], 'once an evening');
    await sql`delete from rock_nudges where kind = 'tomorrow'`;
    assert.deepStrictEqual(await tick(22 * 60), [], 'never after 10 PM');
  } finally {
    await sql`truncate events, event_reminders, rock_nudges cascade`;
    await sql`delete from event_categories where id in ('t-loud', 't-quiet')`;
    await sql.end();
  }
});
