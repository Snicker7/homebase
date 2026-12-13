import test from 'node:test';
import assert from 'node:assert';
import { withCheckIns, MAX_ASKED } from './checkinlinks.js';
import { verifyToken } from './token.js';

const ctx = { secret: 's3cret', url: 'https://x.supabase.co/functions/v1/checkup', nowMs: 1000 };
const rock = (id, title) => ({ id, title, day: '2026-12-15' });
const roundup = (to, ask) => ({ to, message: { title: ask.length + ' rocks need a check-in', body: 'x', url: '#/calendar/day/2026-12-15', ask } });

test('a short roundup becomes one answerable push per rock per person', async () => {
  const out = await withCheckIns([roundup(['ann@x.com', 'bo@x.com'], [rock('i1', 'Dinner')])], ctx);
  assert.deepStrictEqual(out.map((a) => a.to), [['ann@x.com'], ['bo@x.com']]);
  const m = out[0].message;
  assert.deepStrictEqual([m.title, m.body, m.url, m.tag], ['Dinner', 'Did it happen?', '#/calendar/day/2026-12-15', 'rock-i1']);
  assert.deepStrictEqual(m.actions.map((x) => x.action), ['done', 'missed']);
  assert.strictEqual(m.checkin.url, ctx.url);
  assert.deepStrictEqual(await verifyToken(m.checkin.missed, 's3cret', 2000),
    { kind: 'rock', person: 'ann@x.com', instanceId: 'i1', status: 'missed', exp: 1000 + 48 * 3600 * 1000 });
  assert.strictEqual((await verifyToken(out[1].message.checkin.done, 's3cret', 2000)).person, 'bo@x.com', 'each person answers as themself');
  assert.strictEqual(await verifyToken(m.checkin.done, 'other', 2000), null);
});

test('a long roundup stays one summary, and other alerts pass through untouched', async () => {
  const many = Array.from({ length: MAX_ASKED + 1 }, (_, i) => rock('i' + i, 'R' + i));
  const reminder = { to: ['ann@x.com'], message: { title: 'Gym', body: 'Starts at 6:00 AM', url: '#/' } };
  const out = await withCheckIns([roundup(['ann@x.com'], many), reminder], ctx);
  assert.strictEqual(out.length, 2);
  assert.strictEqual(out[0].message.title, '4 rocks need a check-in');
  assert.ok(!('ask' in out[0].message), 'the list of ids does not ride along');
  assert.strictEqual(out[1], reminder);
});
