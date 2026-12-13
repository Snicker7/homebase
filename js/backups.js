// js/backups.js — More → Backups: what the weekly backup has saved, a
// download for each, and a button to take one now.
import { api } from './api.js';
import { $, esc } from './util.js';

const cfg = window.CONFIG || {};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const dayLabel = (day) => MONTHS[+day.slice(5, 7) - 1] + ' ' + (+day.slice(8, 10)) + ', ' + day.slice(0, 4);
export const sizeLabel = (bytes) => (bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB');

export function backupsHtml(backups) {
  if (!backups.length) return '<li class="muted">No backup yet. The first one is taken within the hour.</li>';
  return backups.map((b) =>
    '<li><span>' + esc(dayLabel(b.day)) + ' <span class="num muted">' + esc(sizeLabel(b.size)) + '</span></span>' +
    '<button type="button" class="ghost" data-backup="' + esc(b.name) + '">Download</button></li>').join('');
}

function msg(text, isError) {
  const el = $('backupMsg');
  el.textContent = text || '';
  el.hidden = !text;
  el.classList.toggle('err', !!isError);
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  $('backupNow').addEventListener('click', async () => {
    $('backupNow').disabled = true;
    msg('Saving a backup…');
    const r = await api('backupNow', {}).catch((e) => ({ ok: false, error: e.message }));
    $('backupNow').disabled = false;
    if (!r.ok) { msg(r.error || 'The backup failed.', true); return; }
    await renderBackups('Saved ' + dayLabel(r.backup.day) + '.');
  });
  $('backupMailToggle').addEventListener('click', async () => {
    const r = await api('backupMail', { on: !$('backupMailToggle').dataset.on }).catch((e) => ({ ok: false, error: e.message }));
    if (!r.ok) { msg(r.error || 'Could not change that.', true); return; }
    paint(r);
  });
  $('backupList').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-backup]');
    if (!btn) return;
    const r = await api('backupLink', { name: btn.dataset.backup }).catch((e) => ({ ok: false, error: e.message }));
    if (!r.ok) { msg(r.error || 'Could not fetch that backup.', true); return; }
    // The link is good for a minute and names the file, so the browser saves
    // it instead of showing it.
    const a = document.createElement('a');
    a.href = cfg.SUPABASE_URL.replace(/\/$/, '') + '/storage/v1' + r.path;
    a.download = btn.dataset.backup;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
}

function paint(r) {
  $('backupList').innerHTML = backupsHtml(r.backups);
  // To someone else is still on; say whose mailbox, since only one gets it.
  const mine = r.emailTo && r.emailTo === r.you;
  $('backupMail').textContent = !r.emailTo ? 'Off' : mine ? 'To you' : 'To ' + r.emailTo;
  $('backupMailToggle').textContent = mine ? 'Turn off' : 'Send to me';
  $('backupMailToggle').dataset.on = mine ? '1' : '';
}

export async function renderBackups(note) {
  wire();
  msg(note || '');
  const r = await api('backupList', {}).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) { $('backupList').innerHTML = ''; msg(r.error || 'Could not read the backups.', true); return; }
  paint(r);
}
