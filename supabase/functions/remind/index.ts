// The five-minute clock: rock reminders, the evening roundup, the Sunday
// planning nudge, and the reminders for calendar events. Kept apart from dispatch, which sends mail and runs
// hourly; nothing here should ever be able to mail anyone twelve times an hour.
import postgres from 'postgres';
import { readEnv } from '../_shared/env.js';
import { corsHeaders, json } from '../_shared/cors.js';
import { tzNow } from '../_shared/clock.js';
import { gatherTimed } from '../_shared/remind.js';
import { gatherEventReminders } from '../_shared/eventremind.js';
import { sendAlerts, vapidReady } from '../_shared/push.js';
import { reportTrouble } from '../_shared/trouble.js';
import { withCheckIns } from '../_shared/checkinlinks.js';

const env = readEnv();
const sql = postgres(env.dbUrl, { max: 2, prepare: false });

Deno.serve(async (req) => {
  const cors = corsHeaders(req, env.allowedOrigins);
  if ((req.headers.get('Authorization') || '') !== 'Bearer ' + env.dispatchSecret) {
    return json({ ok: false, error: 'forbidden' }, 403, cors);
  }
  const result = { ok: true, due: 0, sent: 0, failures: [] as string[] };
  try {
    // Without keys nothing could be delivered, and marking a reminder as sent
    // would lose it for good.
    if (!vapidReady(env.vapid)) return json({ ...result, skipped: 'push keys are not set' }, 200, cors);
    const now = tzNow(new Date());
    const timed = await withCheckIns(await gatherTimed(sql, now),
      { secret: env.checkupSecret, url: env.supabaseUrl.replace(/\/$/, '') + '/functions/v1/checkup', nowMs: Date.now() });
    const alerts = timed.concat(await gatherEventReminders(sql, now));
    result.due = alerts.length;
    const out = await sendAlerts({ sql, vapid: env.vapid }, alerts);
    result.sent = out.sent;
    result.failures = out.failures;
    result.ok = !out.failures.length;
  } catch (e) {
    result.failures.push((e as Error)?.message || String(e));
    result.ok = false;
  }
  if (result.due || !result.ok) console.log('remind', JSON.stringify(result));
  // Push only: this function never mails, as the note at the top says.
  await reportTrouble({ sql, vapid: env.vapid }, 'Reminders', result.failures, tzNow(new Date()).day);
  // 500 on failure so the cron log shows the tick red.
  return json(result, result.ok ? 200 : 500, cors);
});
