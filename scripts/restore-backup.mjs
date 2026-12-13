// Put a Homebase backup back into a database.
//
//   DB_URL=postgresql://… node scripts/restore-backup.mjs homebase-2026-12-13.json.gz --replace
//
// The file is one downloaded from More → Backups. The database must already
// have the schema: for a new Supabase project run `npx supabase db push`
// first. Every table the backup names is emptied and refilled in a single
// transaction, so a failure leaves the database as it was. Without --replace
// the script only reports what the backup holds.
//
// Not in a backup: sign-ins (people sign in again by email) and bank
// connections (link each bank again under More → Banks).
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { gunzip, restoreDump } from '../supabase/functions/_shared/backup.js';

export async function loadBackupFile(path) {
  const bytes = await readFile(path);
  const text = path.endsWith('.gz') ? await gunzip(bytes) : bytes.toString('utf8');
  return JSON.parse(text);
}

export const describe = (dump) => Object.keys(dump.tables).sort()
  .map((n) => n + ': ' + JSON.parse(dump.tables[n]).length).join('\n');

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [file, flag] = process.argv.slice(2);
  if (!file) { console.error('usage: DB_URL=… node scripts/restore-backup.mjs <backup file> [--replace]'); process.exit(2); }
  const dump = await loadBackupFile(file);
  console.log('Backup taken ' + dump.takenAt + ', schema ' + (dump.migrations[dump.migrations.length - 1] || 'unknown') + '\n' + describe(dump));
  if (flag !== '--replace') { console.log('\nNothing changed. Add --replace to load it.'); process.exit(0); }
  if (!process.env.DB_URL) { console.error('DB_URL is not set'); process.exit(2); }
  const sql = postgres(process.env.DB_URL, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const out = await restoreDump(sql, dump);
    console.log('\nRestored ' + Object.keys(out.restored).length + ' tables.' + (out.skipped.length ? ' Skipped (not in this database): ' + out.skipped.join(', ') : ''));
  } finally {
    await sql.end();
  }
}
