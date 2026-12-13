// The five-minute clock for rocks: reminders, the evening roundup, and the
// Sunday planning nudge. Kept apart from dispatch, which sends mail and runs
// hourly; nothing here should ever be able to mail anyone twelve times an hour.
import postgres from 'postgres';
import { readEnv } from '../_shared/env.js';
import { corsHeaders, json } from '../_shared/cors.js';
import { tzNow } from '../_shared/clock.js';
import { gatherTimed } from '../_shared/remind.js';
import { sendAlerts, vapidReady } from '../_shared/push.js';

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
    const alerts = await gatherTimed(sql, tzNow(new Date()));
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
  // 500 on failure so the cron log shows the tick red.
  return json(result, result.ok ? 200 : 500, cors);
});
