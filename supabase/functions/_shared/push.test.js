import test from 'node:test';
import assert from 'node:assert';
import { sendPush, digestPush, saveSubscription, deleteSubscription, pushOrMail } from './push.js';
import { PUSH_ACTIONS, validateSubscription, validateEndpoint, isPushEndpoint, deviceLabel } from './pushactions.js';
import { generateVapidKeys, b64url } from './webpush.js';

const subtle = globalThis.crypto.subtle;

// A browser's half of a subscription, with real keys so encryption runs.
async function subscription(endpoint, label) {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  return { endpoint, p256dh: b64url(pub), auth: b64url(globalThis.crypto.getRandomValues(new Uint8Array(16))), label: label || 'iPhone' };
}

// A stand-in for postgres.js: records each statement and answers selects with `rows`.
function fakeSql(rows) {
  const calls = [];
  const sql = (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    calls.push({ text, values });
    return Promise.resolve(/^select/.test(text) ? rows : /returning/.test(text) ? sql.returning : []);
  };
  sql.calls = calls;
  sql.returning = [];
  return sql;
}

const vapid = async () => ({ subject: 'https://homebase.samnichols.dev', ...(await generateVapidKeys()) });
const reply = (status, text) => ({ status, ok: status >= 200 && status < 300, text: async () => text || '' });
const await_vapid = await vapid();
const MSG = { title: 'Today', body: 'Dinner', url: '#/calendar' };

/* ── sendPush ──────────────────────────────────────────────────────────── */
test('sendPush delivers to every browser the person has on and stamps each', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/a'), await subscription('https://fcm.googleapis.com/fcm/send/b', 'Android')]);
  const hits = [];
  const out = await sendPush({ sql, vapid: await vapid(), fetchImpl: async (url, init) => { hits.push({ url, init }); return reply(201); } }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out, { sent: 2, gone: 0, failures: [] });
  assert.deepStrictEqual(hits.map((h) => h.url), ['https://web.push.apple.com/a', 'https://fcm.googleapis.com/fcm/send/b']);
  assert.strictEqual(hits[0].init.method, 'POST');
  assert.strictEqual(hits[0].init.headers['Content-Encoding'], 'aes128gcm');
  assert.deepStrictEqual(sql.calls[0].values, ['ann@x.com']);
  assert.strictEqual(sql.calls.filter((c) => /^update push_subscriptions set last_ok_at/.test(c.text)).length, 2);
});

test('sendPush reaches only the named browser when one is named', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/a'), await subscription('https://fcm.googleapis.com/fcm/send/b', 'Android')]);
  const hits = [];
  const send = (only) => sendPush({ sql, vapid: await_vapid, fetchImpl: async (url) => { hits.push(url); return reply(201); } }, 'ann@x.com', MSG, only);
  assert.strictEqual((await send('https://fcm.googleapis.com/fcm/send/b')).sent, 1);
  assert.deepStrictEqual(hits, ['https://fcm.googleapis.com/fcm/send/b']);
  assert.strictEqual((await send('https://fcm.googleapis.com/fcm/send/unknown')).sent, 0, 'a browser the server has no row for gets nothing');
});

test('sendPush forgets a browser the push service says is gone, and still reaches the other', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/dead'), await subscription('https://web.push.apple.com/live')]);
  const out = await sendPush({ sql, vapid: await vapid(), fetchImpl: async (url) => reply(/dead/.test(url) ? 410 : 201) }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out, { sent: 1, gone: 1, failures: [] });
  const deletes = sql.calls.filter((c) => /^delete from push_subscriptions/.test(c.text));
  assert.deepStrictEqual(deletes.map((c) => c.values), [['https://web.push.apple.com/dead']]);
});

test('sendPush treats 404 the same as 410', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/dead')]);
  const out = await sendPush({ sql, vapid: await vapid(), fetchImpl: async () => reply(404) }, 'ann@x.com', MSG);
  assert.strictEqual(out.gone, 1);
});

test('sendPush keeps a browser through a server error and reports it', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/a')]);
  const out = await sendPush({ sql, vapid: await vapid(), fetchImpl: async () => reply(500, 'try later') }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out, { sent: 0, gone: 0, failures: ['iPhone — push service 500: try later'] });
  assert.strictEqual(sql.calls.filter((c) => /^delete/.test(c.text)).length, 0);
});

test('sendPush survives a fetch that throws and goes on to the next browser', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/a'), await subscription('https://web.push.apple.com/b', 'Android')]);
  let n = 0;
  const out = await sendPush({ sql, vapid: await vapid(), fetchImpl: async () => { if (n++ === 0) throw new Error('network down'); return reply(201); } }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out, { sent: 1, gone: 0, failures: ['iPhone — network down'] });
});

test('sendPush names a timeout for what it is', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/a')]);
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const out = await sendPush({ sql, vapid: await vapid(), fetchImpl: async () => { throw abort; } }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out.failures, ['iPhone — push service timed out']);
});

test('sendPush reports a stored row with broken keys instead of throwing', async () => {
  const sql = fakeSql([{ endpoint: 'https://web.push.apple.com/a', p256dh: 'AAAA', auth: 'AAAA', label: '' }]);
  const out = await sendPush({ sql, vapid: await vapid(), fetchImpl: async () => reply(201) }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out, { sent: 0, gone: 0, failures: ['device — subscription keys are malformed'] });
});

test('sendPush without keys says so and never reads the table', async () => {
  const sql = fakeSql([]);
  const out = await sendPush({ sql, vapid: { publicKey: '', privateKey: '', subject: '' }, fetchImpl: async () => reply(201) }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out, { sent: 0, gone: 0, failures: ['push keys are not set'] });
  assert.strictEqual(sql.calls.length, 0);
});

test('sendPush with no browsers on is a quiet nothing', async () => {
  const out = await sendPush({ sql: fakeSql([]), vapid: await vapid(), fetchImpl: async () => reply(201) }, 'ann@x.com', MSG);
  assert.deepStrictEqual(out, { sent: 0, gone: 0, failures: [] });
});

/* ── rows ──────────────────────────────────────────────────────────────── */
test('saveSubscription upserts on the endpoint so one browser is one row', async () => {
  const sql = fakeSql([]);
  await saveSubscription(sql, { endpoint: 'https://web.push.apple.com/a', person: 'bo@x.com', p256dh: 'p', auth: 'a', label: 'iPhone' });
  assert.match(sql.calls[0].text, /on conflict \(endpoint\) do update set person = excluded\.person/);
  assert.deepStrictEqual(sql.calls[0].values, ['https://web.push.apple.com/a', 'bo@x.com', 'p', 'a', 'iPhone']);
});

test('deleteSubscription only removes the caller\'s own browser', async () => {
  const sql = fakeSql([]);
  assert.strictEqual(await deleteSubscription(sql, 'https://web.push.apple.com/a', 'ann@x.com'), false);
  assert.match(sql.calls[0].text, /where endpoint = \? and person = \?/);
  sql.returning = [{ endpoint: 'https://web.push.apple.com/a' }];
  assert.strictEqual(await deleteSubscription(sql, 'https://web.push.apple.com/a', 'ann@x.com'), true);
});

/* ── the morning agenda ────────────────────────────────────────────────── */
const day = (titles) => [{ day: '2026-12-13', heading: 'Today', items: titles.map((title) => ({ title })) }, { items: [{ title: 'Tomorrow thing' }] }];

test('digestPush lists today and only today', () => {
  assert.deepStrictEqual(digestPush(day(['Dinner', 'Workout'])), { title: 'Today', body: 'Dinner · Workout', url: '#/calendar' });
});

test('digestPush counts what it left out past three', () => {
  assert.strictEqual(digestPush(day(['A', 'B', 'C', 'D', 'E'])).body, 'A · B · C · +2 more');
});

test('digestPush still says something on an empty day', () => {
  assert.strictEqual(digestPush(day([])).body, 'Nothing on the calendar');
  assert.strictEqual(digestPush([]).body, 'Nothing on the calendar');
});

/* ── validators ────────────────────────────────────────────────────────── */
test('PUSH_ACTIONS lists the three actions api routes here', () => {
  assert.deepStrictEqual(PUSH_ACTIONS, ['pushSubscribe', 'pushUnsubscribe', 'pushTest']);
});

test('isPushEndpoint accepts the push services and nothing else', () => {
  for (const ok of [
    'https://web.push.apple.com/QGx',
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-by3p.notify.windows.com/w/?token=abc',
  ]) assert.strictEqual(isPushEndpoint(ok), true, ok);
  for (const bad of [
    'http://web.push.apple.com/QGx',
    'https://localhost/x',
    'https://10.0.0.5/x',
    'https://evilpush.apple.com.example.org/x',
    'https://notpush.apple.com/x',
    'https://user:pw@web.push.apple.com/x',
    'https://web.push.apple.com:8443/x',
    'not a url', '', null,
  ]) assert.strictEqual(isPushEndpoint(bad), false, String(bad));
});

test('validateSubscription takes what a browser sends and labels the device', async () => {
  const sub = await subscription('https://web.push.apple.com/a');
  const v = validateSubscription({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
  assert.deepStrictEqual(v, { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, label: 'iPhone' });
});

test('validateSubscription refuses a non-push endpoint and malformed keys', async () => {
  const sub = await subscription('https://web.push.apple.com/a');
  const keys = { p256dh: sub.p256dh, auth: sub.auth };
  assert.deepStrictEqual(validateSubscription({ keys }), { error: 'endpoint required' });
  assert.deepStrictEqual(validateSubscription({ endpoint: 'https://internal.example/x', keys }), { error: 'that is not a push service address' });
  assert.deepStrictEqual(validateSubscription({ endpoint: sub.endpoint }), { error: 'subscription keys are malformed' });
  assert.deepStrictEqual(validateSubscription({ endpoint: sub.endpoint, keys: { p256dh: 'short', auth: sub.auth } }), { error: 'subscription keys are malformed' });
  assert.deepStrictEqual(validateSubscription({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: 'a+b/' } }), { error: 'subscription keys are malformed' });
});

test('validateEndpoint is the unsubscribe check', () => {
  assert.deepStrictEqual(validateEndpoint({ endpoint: ' https://web.push.apple.com/a ' }), { endpoint: 'https://web.push.apple.com/a' });
  assert.deepStrictEqual(validateEndpoint({ endpoint: 'https://example.com/a' }), { error: 'that is not a push service address' });
});

test('deviceLabel names the phone', () => {
  assert.strictEqual(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'iPhone');
  assert.strictEqual(deviceLabel('Mozilla/5.0 (Linux; Android 15; Pixel 9)'), 'Android');
  assert.strictEqual(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'Mac');
  assert.strictEqual(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Windows');
  assert.strictEqual(deviceLabel(''), 'Browser');
  assert.strictEqual(deviceLabel(undefined), 'Browser');
});

test('pushOrMail sends the notification and no email when a phone takes it', async () => {
  const sql = fakeSql([await subscription('https://web.push.apple.com/a')]);
  const mails = [];
  const out = await pushOrMail({ sql, vapid: await_vapid, fetchImpl: async () => reply(201), mail: { send: async (x) => { mails.push(x); } } },
    { to: 'ann@x.com', subject: 'Chores today', html: '<p>x</p>', push: MSG });
  assert.deepStrictEqual(out, { via: 'push', failures: [] });
  assert.deepStrictEqual(mails, []);
});

test('pushOrMail falls back to email when no phone is on, the phone has lapsed, or the push fails', async () => {
  const mails = [];
  const mail = { send: async (x) => { mails.push(x); } };
  const m = { to: 'ann@x.com', subject: 'Chores today', html: '<p>x</p>', push: MSG };
  assert.strictEqual((await pushOrMail({ sql: fakeSql([]), vapid: await_vapid, fetchImpl: async () => reply(201), mail }, m)).via, 'mail');
  assert.strictEqual((await pushOrMail({ sql: fakeSql([await subscription('https://web.push.apple.com/dead')]), vapid: await_vapid, fetchImpl: async () => reply(410), mail }, m)).via, 'mail');
  const failed = await pushOrMail({ sql: fakeSql([await subscription('https://web.push.apple.com/a')]), vapid: await_vapid, fetchImpl: async () => reply(500, 'down'), mail }, m);
  assert.strictEqual(failed.via, 'mail');
  assert.strictEqual(failed.failures.length, 1, 'the failed push is still reported');
  assert.strictEqual((await pushOrMail({ sql: fakeSql([]), vapid: null, mail }, m)).via, 'mail', 'no push keys: email as before');
  assert.deepStrictEqual(mails[0], { to: 'ann@x.com', subject: 'Chores today', html: '<p>x</p>' }, 'the email does not carry the push');
  assert.strictEqual(mails.length, 4);
});

test('pushOrMail drops a message with no email form when no phone takes it', async () => {
  const mails = [];
  const out = await pushOrMail({ sql: fakeSql([]), vapid: await_vapid, mail: { send: async (x) => { mails.push(x); } } }, { to: 'ann@x.com', push: MSG });
  assert.deepStrictEqual(out, { via: 'none', failures: [] });
  assert.deepStrictEqual(mails, []);
});
