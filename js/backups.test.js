import test from 'node:test';
import assert from 'node:assert';

// backups.js reads window.CONFIG and imports the Supabase client; the pure
// helpers are tested through a window that has neither.
globalThis.window = { CONFIG: {}, supabase: { createClient: () => null } };
const { dayLabel, sizeLabel, backupsHtml } = await import('./backups.js');

test('labels read as a date and a size', () => {
  assert.strictEqual(dayLabel('2026-12-06'), 'Dec 6, 2026');
  assert.strictEqual(sizeLabel(300), '1 KB');
  assert.strictEqual(sizeLabel(84 * 1024), '84 KB');
  assert.strictEqual(sizeLabel(3 * 1048576), '3.0 MB');
});

test('backupsHtml lists each backup with its download, or says none exists yet', () => {
  const html = backupsHtml([{ name: 'homebase-2026-12-06.json.gz', day: '2026-12-06', size: 2048 }]);
  assert.match(html, /Dec 6, 2026/);
  assert.match(html, /data-backup="homebase-2026-12-06\.json\.gz"/);
  assert.match(backupsHtml([]), /No backup yet/);
});
