// The database half runs only against the local stack: DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm test
import test from 'node:test';
import assert from 'node:assert';
import postgres from 'postgres';
import { backupName, isBackupName, gzip, gunzip, listBackups, runBackup, backupIfDue, backupLink, dumpTables, restoreDump, KEEP, base64, mailBackup } from './backup.js';

// A storage bucket in memory, speaking the four calls backup.js makes.
function fakeStorage(names, opts = {}) {
  const store = new Map((names || []).map((n) => [n, new Uint8Array(3)]));
  let bucket = !opts.noBucket;
  const calls = [];
  const reply = (status, body) => ({ ok: status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const fetchImpl = async (url, init) => {
    const path = url.replace('https://x.supabase.co/storage/v1', '');
    calls.push(init.method + ' ' + path);
    assert.strictEqual(init.headers.Authorization, 'Bearer service-key');
    if (path === '/bucket') { bucket = true; return reply(200, { name: 'backups' }); }
    if (!bucket) return reply(400, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
    if (path === '/object/list/backups') return reply(200, [...store].map(([name, b]) => ({ name, metadata: { size: b.length } })).concat([{ name: 'notes.txt', metadata: { size: 1 } }]));
    if (init.method === 'DELETE') { for (const n of JSON.parse(init.body).prefixes) store.delete(n); return reply(200, []); }
    if (path.startsWith('/object/sign/backups/')) return reply(200, { signedURL: '/object/sign/backups/' + path.split('/').pop() + '?token=t' });
    if (path.startsWith('/object/backups/')) { store.set(path.split('/').pop(), init.body); return reply(200, { Key: path }); }
    return reply(404, 'no route');
  };
  return { deps: { supabaseUrl: 'https://x.supabase.co/', serviceKey: 'service-key', fetchImpl }, store, calls };
}
const fakeSql = () => ({ begin: async () => ({ format: 1, takenAt: 't', migrations: [], tables: { people: '[]' } }) });

test('backup names carry their day and nothing else passes for one', () => {
  assert.strictEqual(backupName('2026-12-13'), 'homebase-2026-12-13.json.gz');
  assert.ok(isBackupName('homebase-2026-12-13.json.gz'));
  for (const bad of ['../homebase-2026-12-13.json.gz', 'homebase-2026-12-13.json.gz/x', 'other.json.gz', '', null]) assert.ok(!isBackupName(bad), String(bad));
});

test('gzip round-trips text', async () => {
  const text = JSON.stringify({ tables: { people: '[{"name":"Ann — é"}]' } });
  assert.strictEqual(await gunzip(await gzip(text)), text);
});

test('listBackups is newest first, ignores other files, and treats a missing bucket as empty', async () => {
  const s = fakeStorage(['homebase-2026-11-29.json.gz', 'homebase-2026-12-06.json.gz']);
  assert.deepStrictEqual(await listBackups(s.deps), [
    { name: 'homebase-2026-12-06.json.gz', day: '2026-12-06', size: 3 },
    { name: 'homebase-2026-11-29.json.gz', day: '2026-11-29', size: 3 },
  ]);
  assert.deepStrictEqual(await listBackups(fakeStorage([], { noBucket: true }).deps), []);
});

test('runBackup creates the bucket the first time and stores a readable file', async () => {
  const s = fakeStorage([], { noBucket: true });
  const out = await runBackup(fakeSql(), s.deps, '2026-12-13');
  assert.strictEqual(out.name, 'homebase-2026-12-13.json.gz');
  assert.ok(s.calls.includes('POST /bucket'));
  assert.deepStrictEqual(JSON.parse(await gunzip(s.store.get(out.name))).tables, { people: '[]' });
});

test('runBackup keeps the newest twelve', async () => {
  const days = Array.from({ length: 12 }, (_, i) => 'homebase-2026-' + String(i + 1).padStart(2, '0') + '-01.json.gz');
  const s = fakeStorage(days);
  await runBackup(fakeSql(), s.deps, '2026-12-13');
  assert.strictEqual(s.store.size, KEEP);
  assert.ok(!s.store.has('homebase-2026-01-01.json.gz'), 'the oldest went');
  assert.ok(s.store.has('homebase-2026-12-13.json.gz'));
});

test('backupIfDue waits a week since the newest, and runs when there is none', async () => {
  const s = fakeStorage(['homebase-2026-12-06.json.gz']);
  assert.strictEqual(await backupIfDue(fakeSql(), s.deps, '2026-12-12'), null, 'six days: not yet');
  assert.strictEqual((await backupIfDue(fakeSql(), s.deps, '2026-12-13')).day, '2026-12-13', 'seven days: due');
  assert.strictEqual((await backupIfDue(fakeSql(), fakeStorage([]).deps, '2026-12-13')).day, '2026-12-13');
});

test('backupLink signs a real backup name and refuses anything else', async () => {
  const s = fakeStorage(['homebase-2026-12-06.json.gz']);
  assert.strictEqual(await backupLink(s.deps, 'homebase-2026-12-06.json.gz'), '/object/sign/backups/homebase-2026-12-06.json.gz?token=t&download=homebase-2026-12-06.json.gz');
  await assert.rejects(() => backupLink(s.deps, '../secrets'), /no such backup/);
});

test('restoreDump refuses what is not a backup', async () => {
  await assert.rejects(() => restoreDump({}, { tables: {} }), /not a Homebase backup/);
});

test('base64 matches Buffer on more bytes than one call can take', () => {
  const bytes = new Uint8Array(100000).map((_, i) => i % 251);
  assert.strictEqual(base64(bytes), Buffer.from(bytes).toString('base64'));
});

test('mailBackup attaches the backup for the address in settings, and sends nothing without one', async () => {
  const s = fakeStorage([]);
  const made = await runBackup(fakeSql(), s.deps, '2026-12-13');
  assert.ok(!JSON.stringify(made).includes('bytes'), 'logging the result does not print the backup');
  const mails = [];
  const mail = { send: async (m) => { mails.push(m); } };
  assert.strictEqual(await mailBackup(() => Promise.resolve([]), mail, made), '');
  assert.strictEqual(await mailBackup(() => Promise.resolve([{ v: 'ann@x.com' }]), mail, made), 'ann@x.com');
  assert.strictEqual(mails.length, 1);
  assert.strictEqual(mails[0].attachments[0].filename, 'homebase-2026-12-13.json.gz');
  assert.deepStrictEqual(JSON.parse(await gunzip(Buffer.from(mails[0].attachments[0].content, 'base64'))).tables, { people: '[]' });
});

const DB_URL = process.env.DB_URL;

test('a dump restores to the same database: every table, type and counter', { skip: !DB_URL }, async () => {
  const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
  try {
    await sql`insert into people (email, name) values ('ann@x.com', 'Ann') on conflict do nothing`;
    await sql`insert into event_categories (id, name, color) values ('t-backup', 'Backup', '#57c785') on conflict do nothing`;
    await sql`insert into events (title, notes, category_id, day, time, minutes, repeat, created_by)
      values ('Dentist — é', 'line one\nline two', 't-backup', '2031-03-04', '09:15', 45, '{"freq":"yearly"}', 'ann@x.com')`;
    const before = await dumpTables(sql);
    assert.ok(Object.keys(before.tables).includes('events'));
    assert.ok(before.migrations.length > 0, 'the dump says which schema it is from');
    assert.match(before.tables.events, /Dentist — é/);

    await sql`delete from events where category_id = 't-backup'`;
    const out = await restoreDump(sql, JSON.parse(JSON.stringify(before)));
    assert.deepStrictEqual(out.skipped, []);
    const after = await dumpTables(sql);
    assert.deepStrictEqual(after.tables, before.tables, 'every row of every table came back as it was');

    const [{ next }] = await sql`select nextval(pg_get_serial_sequence('public.rock_slots', 'id')) as next`;
    const [{ top }] = await sql`select coalesce(max(id), 0) as top from rock_slots`;
    assert.ok(Number(next) > Number(top), 'a restored serial counter is past its rows');
  } finally {
    await sql`delete from events where category_id = 't-backup'`;
    await sql`delete from event_categories where id = 't-backup'`;
    await sql.end();
  }
});
