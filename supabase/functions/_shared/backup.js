// The weekly backup: every table in the public schema as JSON, gzipped, in a
// private storage bucket. Storage sits beside the database, not inside it, so
// a bad migration or a mistaken delete cannot take the copies with it; losing
// the whole Supabase project still can, which is why the app offers each one
// as a download. Bank access tokens live in the vault, not in these tables,
// so a backup carries none.
import { daysBetween } from './recur.js';

export const BUCKET = 'backups';
export const KEEP = 12;
export const EVERY_DAYS = 7;
const NAME = /^homebase-(\d{4}-\d{2}-\d{2})\.json\.gz$/;

export const backupName = (day) => 'homebase-' + day + '.json.gz';
export const isBackupName = (name) => NAME.test(String(name));

const publicTables = async (sql) => (await sql`select table_name from information_schema.tables
  where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`).map((r) => r.table_name);

/**
 * Resolves to { format, takenAt, migrations, tables: { name: rowsAsJsonText } }.
 * Postgres writes each table's JSON and it is kept as text, so no number or
 * date passes through JavaScript on the way out or back in.
 */
export async function dumpTables(sql) {
  // One snapshot, so a write that lands mid-backup cannot leave a row in one
  // table pointing at a row missing from another.
  return sql.begin('isolation level repeatable read read only', async (tx) => {
    const tables = {};
    for (const name of await publicTables(tx)) {
      const [row] = await tx`select coalesce(json_agg(t), '[]'::json)::text as rows from public.${tx(name)} t`;
      tables[name] = row.rows;
    }
    let migrations = [];
    try {
      migrations = (await tx`select version from supabase_migrations.schema_migrations order by version`).map((r) => r.version);
    } catch { /* a database built without the CLI has no such table */ }
    const [{ now }] = await tx`select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as now`;
    return { format: 1, takenAt: now, migrations, tables };
  });
}

/**
 * Replace every table the dump names with the dump's rows, all or nothing.
 * The database must already have the schema (run the migrations first).
 * Resolves to { restored: { name: rowCount }, skipped: [names the database lacks] }.
 */
export async function restoreDump(sql, dump) {
  if (!dump || dump.format !== 1 || !dump.tables) throw new Error('not a Homebase backup');
  return sql.begin(async (tx) => {
    // Rows go back exactly as they were: no trigger fires, and tables load
    // in any order whatever their foreign keys.
    await tx`set local session_replication_role = replica`;
    const have = new Set(await publicTables(tx));
    const names = Object.keys(dump.tables).filter((n) => have.has(n));
    const skipped = Object.keys(dump.tables).filter((n) => !have.has(n));
    if (names.length) await tx`truncate ${tx(names)} cascade`;
    const restored = {};
    for (const name of names) {
      // Through text: sent as json, the driver would quote the whole thing
      // into one JSON string.
      const rows = await tx`insert into public.${tx(name)}
        select * from json_populate_recordset(null::public.${tx(name)}, ${dump.tables[name]}::text::json) returning 1`;
      restored[name] = rows.length;
    }
    // A serial column's counter is not a row, so it is set past what came back.
    const serials = await tx`select table_name, column_name, pg_get_serial_sequence('public.' || quote_ident(table_name), column_name) as seq
      from information_schema.columns where table_schema = 'public' and table_name = any(${names})
        and pg_get_serial_sequence('public.' || quote_ident(table_name), column_name) is not null`;
    for (const s of serials) {
      await tx`select setval(${s.seq}, greatest((select max(${tx(s.column_name)}) from public.${tx(s.table_name)}), 1))`;
    }
    return { restored, skipped };
  });
}

export async function gzip(text) {
  return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}
export async function gunzip(bytes) {
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

// deps: { supabaseUrl, serviceKey, fetchImpl }. Only the server holds the
// service key; the bucket is private and has no policy for anyone else.
async function storage(deps, method, path, body, headers) {
  const res = await (deps.fetchImpl || fetch)(deps.supabaseUrl.replace(/\/$/, '') + '/storage/v1' + path, {
    method,
    headers: Object.assign({ Authorization: 'Bearer ' + deps.serviceKey, apikey: deps.serviceKey },
      typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}, headers),
    body,
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}
const failed = (what, r) => new Error(what + ' — storage ' + r.status + ': ' + r.text.slice(0, 200));
const noBucket = (r) => !r.ok && /bucket not found/i.test(r.text);

/** Newest first: [{ name, day, size }]. An absent bucket is an empty list. */
export async function listBackups(deps) {
  const r = await storage(deps, 'POST', '/object/list/' + BUCKET, JSON.stringify({ prefix: '', limit: 1000, sortBy: { column: 'name', order: 'desc' } }));
  if (noBucket(r)) return [];
  if (!r.ok) throw failed('list backups', r);
  return JSON.parse(r.text)
    .filter((o) => isBackupName(o.name))
    .map((o) => ({ name: o.name, day: NAME.exec(o.name)[1], size: (o.metadata && Number(o.metadata.size)) || 0 }))
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

/** Take a backup now, named for the day, and drop the oldest past KEEP. */
export async function runBackup(sql, deps, day) {
  const bytes = await gzip(JSON.stringify(await dumpTables(sql)));
  const name = backupName(day);
  const put = () => storage(deps, 'POST', '/object/' + BUCKET + '/' + name, bytes, { 'Content-Type': 'application/gzip', 'x-upsert': 'true' });
  let r = await put();
  if (noBucket(r)) {
    const made = await storage(deps, 'POST', '/bucket', JSON.stringify({ id: BUCKET, name: BUCKET, public: false }));
    if (!made.ok) throw failed('create the backup bucket', made);
    r = await put();
  }
  if (!r.ok) throw failed('store ' + name, r);
  const old = (await listBackups(deps)).slice(KEEP).map((b) => b.name);
  if (old.length) {
    const gone = await storage(deps, 'DELETE', '/object/' + BUCKET, JSON.stringify({ prefixes: old }));
    if (!gone.ok) throw failed('remove old backups', gone);
  }
  const made = { name, day, size: bytes.length };
  // For the emailed copy. Not enumerable, so logging the result does not
  // print the backup.
  Object.defineProperty(made, 'bytes', { value: bytes, enumerable: false });
  return made;
}

/** The hourly check: a backup when the newest is a week old or there is none. Resolves to it, or null. */
export async function backupIfDue(sql, deps, today) {
  const [newest] = await listBackups(deps);
  if (newest && daysBetween(newest.day, today) < EVERY_DAYS) return null;
  return runBackup(sql, deps, today);
}

/** A path under /storage/v1 that downloads one backup for the next minute. */
export async function backupLink(deps, name) {
  if (!isBackupName(name)) throw new Error('no such backup');
  const r = await storage(deps, 'POST', '/object/sign/' + BUCKET + '/' + name, JSON.stringify({ expiresIn: 60 }));
  if (!r.ok) throw failed('link to ' + name, r);
  const signed = JSON.parse(r.text).signedURL;
  return signed + (signed.includes('?') ? '&' : '?') + 'download=' + encodeURIComponent(name);
}

/** Fetch and unpack one backup. For the restore script. */
export async function readBackup(deps, name) {
  if (!isBackupName(name)) throw new Error('no such backup');
  const res = await (deps.fetchImpl || fetch)(deps.supabaseUrl.replace(/\/$/, '') + '/storage/v1/object/' + BUCKET + '/' + name,
    { headers: { Authorization: 'Bearer ' + deps.serviceKey, apikey: deps.serviceKey } });
  if (!res.ok) throw new Error('read ' + name + ' — storage ' + res.status);
  return JSON.parse(await gunzip(new Uint8Array(await res.arrayBuffer())));
}

export function base64(bytes) {
  let bin = '';
  // In pieces: one call with every byte as an argument overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The copy that leaves Supabase: one backup as an attachment, to the address in settings.backupEmailTo. Resolves to it, or ''. */
export async function mailBackup(sql, mail, made) {
  const [row] = await sql`select value #>> '{}' as v from settings where key = 'backupEmailTo'`;
  const to = row && row.v;
  if (!to) return '';
  await mail.send({
    to,
    subject: 'Homebase backup, ' + made.day,
    html: '<p>This week\'s Homebase backup is attached. Keep it; nothing else needs doing.</p>' +
      '<p>To put one back, see scripts/restore-backup.mjs. Bank connections are not in it.</p>',
    attachments: [{ filename: made.name, content: base64(made.bytes) }],
  });
  return to;
}
