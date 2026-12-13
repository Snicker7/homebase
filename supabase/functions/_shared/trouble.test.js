import test from 'node:test';
import assert from 'node:assert';
import { troublePush, reportTrouble } from './trouble.js';

test('troublePush names the job and the first failure, and counts the rest', () => {
  assert.deepStrictEqual(troublePush('Hourly job', ['backup — storage 500', 'office import — down']),
    { title: 'Homebase needs a look', body: 'Hourly job: backup — storage 500 (+1 more)', url: '#/' });
  assert.ok(troublePush('Bank sync', ['x'.repeat(500)]).body.length <= 160);
});

test('reportTrouble tells each person once a day, by email when no phone takes it, and never throws', async () => {
  const mails = [];
  let fresh = [{ person: 'ann@x.com' }, { person: 'bo@x.com' }];
  const sql = (strings) => Promise.resolve(/^insert into rock_nudges/.test(strings.join('?').trim()) ? fresh : []);
  const deps = { sql, vapid: null, mail: { send: async (m) => { mails.push(m); } } };
  assert.strictEqual(await reportTrouble(deps, 'Hourly job', [], '2026-12-13'), 0, 'nothing failed, nobody told');
  assert.strictEqual(await reportTrouble(deps, 'Hourly job', ['backup — <b>500</b>'], '2026-12-13'), 2);
  assert.strictEqual(mails[0].subject, 'Homebase needs a look');
  assert.match(mails[0].html, /&lt;b&gt;500/);
  fresh = [];
  assert.strictEqual(await reportTrouble(deps, 'Hourly job', ['again'], '2026-12-13'), 0, 'already told today');
  assert.strictEqual(await reportTrouble({ sql: () => Promise.reject(new Error('down')) }, 'x', ['y'], '2026-12-13'), 0);
  fresh = [{ person: 'ann@x.com' }];
  assert.strictEqual(await reportTrouble({ sql, vapid: null }, 'Reminders', ['y'], '2026-12-13'), 0, 'no mail and no phone: nobody reached');
});
