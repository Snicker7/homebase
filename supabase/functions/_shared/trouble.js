// Telling the household that a scheduled job failed. Until this, a failing
// hourly job, backup or bank sync showed only in a log nobody reads.
import { pushOrMail } from './push.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_BODY = 160;

export function troublePush(source, failures) {
  const first = String(failures[0]);
  const more = failures.length - 1;
  return {
    title: 'Homebase needs a look',
    body: (source + ': ' + first).slice(0, MAX_BODY) + (more > 0 ? ' (+' + more + ' more)' : ''),
    url: '#/',
  };
}

/**
 * At most one message a day to each person, whatever fails and however
 * often: the five-minute clock failing all night must not ring all night.
 * deps: { sql, vapid, mail }; without mail it is a push or nothing. Never
 * throws: reporting a failure must not become one. Resolves to how many
 * people were told.
 */
export async function reportTrouble(deps, source, failures, day) {
  if (!failures || !failures.length) return 0;
  let told = 0;
  try {
    const fresh = await deps.sql`insert into rock_nudges (kind, day, person)
      select 'trouble', ${day}::date, email from people on conflict do nothing returning person`;
    const push = troublePush(source, failures);
    for (const row of fresh) {
      const m = { to: row.person, push };
      if (deps.mail) {
        m.subject = push.title;
        m.html = '<p>' + esc(source) + ' reported:</p><ul>' + failures.slice(0, 10).map((f) => '<li>' + esc(f) + '</li>').join('') + '</ul>';
      }
      try { if ((await pushOrMail(deps, m)).via !== 'none') told++; } catch { /* the mail failed too; nothing is left to try */ }
    }
  } catch { /* the database is what is down */ }
  return told;
}
