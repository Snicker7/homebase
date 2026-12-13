import postgres from 'postgres';
import { readEnv } from '../_shared/env.js';
import { corsHeaders, json } from '../_shared/cors.js';
import { runAction } from '../_shared/pg.js';
import { createService } from '../_shared/service.js';
import { verifyToken } from '../_shared/token.js';
import { createResendMailer } from '../_shared/mail.js';
import { rockAction } from '../_shared/rockdb.js';
import { validateCheckIn } from '../_shared/rockactions.js';
import { sendAlerts, vapidReady } from '../_shared/push.js';
import { tzNow } from '../_shared/clock.js';

const env = readEnv();
const sql = postgres(env.dbUrl, { max: 2, prepare: false });
const mail = createResendMailer({ apiKey: env.resendKey, from: env.mailFrom, replyTo: env.mailReplyTo });

Deno.serve(async (req) => {
  const cors = corsHeaders(req, env.allowedOrigins);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405, cors);
  let body: { t?: string } = {};
  try { body = await req.json(); } catch { /* fallthrough */ }
  const payload = await verifyToken(body.t, env.checkupSecret, Date.now());
  if (!payload) return json({ ok: false, error: 'this link has expired — open the dashboard instead' }, 200, cors);
  // A rock answered from its notification: the token names the person, the
  // rock and the answer, and the action applies every rule a tap in the app
  // would.
  if (payload.kind === 'rock') {
    try {
      const v = validateCheckIn({ id: payload.instanceId, status: payload.status });
      if ('error' in v) return json({ ok: false, error: v.error }, 200, cors);
      const alerts: { to: string[]; message: { title: string; body: string; url: string } }[] = [];
      const out = await rockAction(sql, 'rockCheckIn', v, { now: tzNow(new Date()), user: String(payload.person), alerts });
      if (alerts.length && vapidReady(env.vapid)) await sendAlerts({ sql, vapid: env.vapid }, alerts);
      return json(out, 200, cors);
    } catch (err) {
      return json({ ok: false, error: String((err as Error)?.message || err) }, 500, cors);
    }
  }
  try {
    const result = await runAction(sql, (store) =>
      createService({ store, now: () => new Date(), mail, dashboardUrl: env.dashboardUrl, secret: env.checkupSecret }).checkup(payload),
    );
    return json(result, 200, cors);
  } catch (err) {
    return json({ ok: false, error: String((err as Error)?.message || err) }, 500, cors);
  }
});
