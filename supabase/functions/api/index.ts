import postgres from 'postgres';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { readEnv } from '../_shared/env.js';
import { corsHeaders, json } from '../_shared/cors.js';
import { runAction } from '../_shared/pg.js';
import { createService } from '../_shared/service.js';
import { createResendMailer } from '../_shared/mail.js';
import * as bank from '../_shared/bankdb.js';
import { BANK_ACTIONS, validateCategorize, validateCategory } from '../_shared/bankactions.js';
import * as cal from '../_shared/caldb.js';
import { CAL_ACTIONS, validateEvent, validateOccurrence, validateEventCategory, validateId } from '../_shared/calactions.js';
import { importFeed } from '../_shared/officefeed.js';
import { PUSH_ACTIONS, validateSubscription, validateEndpoint } from '../_shared/pushactions.js';
import { saveSubscription, deleteSubscription, sendPush, sendAlerts, vapidReady } from '../_shared/push.js';
import { RULE_ACTIONS, validateRulePropose, validateDecide, validateProposalId, validatePausePropose } from '../_shared/ruleactions.js';
import { ruleAction } from '../_shared/ruledb.js';
import { tzDate, tzNow } from '../_shared/clock.js';
import { listBackups, runBackup, backupLink } from '../_shared/backup.js';
import { ROCK_ACTIONS, validateWeek, validateCheckIn, validateMove, validateAdd, validateInstanceId, validateResolutions, validateCover, validateSlot, validateSlotId } from '../_shared/rockactions.js';
import { rockAction, saveEventChecked, saveOccurrenceChecked } from '../_shared/rockdb.js';

const env = readEnv();
const sql = postgres(env.dbUrl, { max: 2, prepare: false });
const mail = createResendMailer({ apiKey: env.resendKey, from: env.mailFrom, replyTo: env.mailReplyTo });

type Alert = { to: string[]; message: { title: string; body: string; url: string } };

// What a committed write wants the other phone told. Sent after the response:
// a slow push service must not make a move feel slow, and a failed push must
// not turn a saved move into an error.
function tell(alerts: Alert[]) {
  if (!alerts.length || !vapidReady(env.vapid)) return;
  const work = sendAlerts({ sql, vapid: env.vapid }, alerts).then((out: { failures: string[] }) => {
    if (out.failures.length) console.log('alerts', JSON.stringify(out.failures));
  });
  const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (rt && rt.waitUntil) rt.waitUntil(work);
}

// Requests served by this isolate so far; 1 means a cold start.
let served = 0;

Deno.serve(async (req) => {
  const cors = corsHeaders(req, env.allowedOrigins);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405, cors);
  served++;
  const t0 = Date.now();
  const marks: Record<string, number> = {};

  // Open the database connection while the auth server validates the token;
  // on a cold isolate the two together are most of the request.
  const warm = sql`select 1`.then(() => {}, () => {});
  const auth = req.headers.get('Authorization') || '';
  const supa = createClient(env.supabaseUrl, env.anonKey, { global: { headers: { Authorization: auth } } });
  const { data, error } = await supa.auth.getUser();
  marks.auth = Date.now();
  if (error || !data?.user?.email) {
    return json({ ok: false, error: 'not authorized — please log in again' }, 401, cors);
  }
  // Wait here rather than let runAction race a second connection open.
  await warm;

  let p: Record<string, unknown> = {};
  try { p = await req.json(); } catch { /* empty body is fine */ }
  // A JSON scalar or array body parses fine but isn't a payload; assigning
  // `user` onto it would throw outside the try.
  if (!p || typeof p !== 'object' || Array.isArray(p)) p = {};
  p.user = data.user.email.toLowerCase();
  // A valid session is not membership: an account outlives its row in people.
  const [member] = await sql`select 1 from people where email = ${String(p.user)}`;
  if (!member) return json({ ok: false, error: 'not authorized — this account is not part of this household' }, 401, cors);

  // Bank actions carry no reward rule, so they skip the snapshot and the lock.
  if (BANK_ACTIONS.includes(String(p.action))) {
    try {
      if (p.action === 'categorize') {
        const v = validateCategorize(p);
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        const hit = await bank.categorize(sql, v);
        if (!hit) return json({ ok: false, error: 'unknown transaction' }, 404, cors);
        let rule = null;
        if (v.remember && hit.merchant) {
          await bank.addRule(sql, { pattern: hit.merchant, categoryId: v.categoryId });
          rule = { pattern: hit.merchant, categoryId: v.categoryId };
        }
        return json({ ok: true, rule }, 200, cors);
      }
      const v = validateCategory(p);
      if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
      await bank.addCategory(sql, v);
      return json({ ok: true, category: v }, 200, cors);
    } catch (e) {
      const msg = (e as Error)?.message || String(e);
      // Two failures are the caller's doing rather than ours; say so plainly.
      if (/duplicate key/.test(msg)) return json({ ok: false, error: 'that category already exists' }, 500, cors);
      if (/foreign key/.test(msg)) return json({ ok: false, error: 'unknown category' }, 400, cors);
      return json({ ok: false, error: msg }, 500, cors);
    }
  }

  // Calendar actions carry no reward rule either, so they take the same road as
  // the bank ones: no snapshot, no advisory lock.
  if (CAL_ACTIONS.includes(String(p.action))) {
    try {
      if (p.action === 'eventSave') {
        const v = validateEvent(p);
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        const r = validateResolutions(p.resolutions);
        if ('error' in r) return json({ ok: false, error: r.error }, 400, cors);
        // A save over a rock comes back refused, with the rocks it has to
        // settle first; that is an answer, not a failure, so it is a 200.
        const alerts: Alert[] = [];
        const out = await saveEventChecked(sql, Object.assign({}, v, r), { now: tzNow(new Date()), user: p.user, alerts });
        tell(alerts);
        return json(out, out.notFound ? 404 : 200, cors);
      }
      if (p.action === 'eventDelete') {
        const v = validateId(p);
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        const hit = await cal.deleteEvent(sql, v.id);
        return hit ? json({ ok: true }, 200, cors) : json({ ok: false, error: 'unknown event' }, 404, cors);
      }
      if (p.action === 'occurrenceSkip' || p.action === 'occurrenceSave') {
        // The action decides; a `skipped` field in the payload must not turn an
        // edit into a silent delete.
        const v = validateOccurrence(Object.assign({}, p, { skipped: p.action === 'occurrenceSkip' }));
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        const r = validateResolutions(p.resolutions);
        if ('error' in r) return json({ ok: false, error: r.error }, 400, cors);
        const alerts: Alert[] = [];
        const out = await saveOccurrenceChecked(sql, Object.assign({}, v, r), { now: tzNow(new Date()), user: p.user, alerts });
        tell(alerts);
        return json(out, out.notFound ? 404 : 200, cors);
      }
      if (p.action === 'calCategorySave') {
        const v = validateEventCategory(p);
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        await cal.saveCategory(sql, v);
        return json({ ok: true, category: v }, 200, cors);
      }
      if (p.action === 'calCategoryRetire') {
        const v = validateId(p);
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        const hit = await cal.retireCategory(sql, v.id);
        return hit ? json({ ok: true }, 200, cors) : json({ ok: false, error: 'that category is reserved for the office' }, 400, cors);
      }
      if (p.action === 'officeRefresh') {
        if (!env.keepsiteFeedToken) return json({ ok: false, error: 'the office feed token is not set' }, 400, cors);
        const today = tzDate(new Date());
        const out = await importFeed(sql, { token: env.keepsiteFeedToken, today });
        return json({ ok: out.failures.length === 0, imported: out.imported, error: out.failures[0] }, 200, cors);
      }
      return json({ ok: false, error: 'unknown action' }, 400, cors);
    } catch (e) {
      const msg = (e as Error)?.message || String(e);
      if (/foreign key/.test(msg)) return json({ ok: false, error: 'unknown category' }, 400, cors);
      if (/duplicate key/.test(msg)) return json({ ok: false, error: 'that category already exists' }, 400, cors);
      return json({ ok: false, error: msg }, 500, cors);
    }
  }

  // Rocks: check-ins, moves, deletes, make-ups. Each is one locked
  // transaction in rockdb, and a refusal under the rules is an answer.
  if (ROCK_ACTIONS.includes(String(p.action))) {
    try {
      const validators: Record<string, (p: Record<string, unknown>) => Record<string, unknown>> = {
        rockWeek: validateWeek, rockCheckIn: validateCheckIn, rockMove: validateMove,
        rockDelete: validateInstanceId, rockAdd: validateAdd, rockCover: validateCover,
        slotSave: validateSlot, slotDelete: validateSlotId,
      };
      const v = validators[String(p.action)](p);
      if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
      const alerts: Alert[] = [];
      const out = await rockAction(sql, String(p.action), v, { now: tzNow(new Date()), user: p.user, alerts });
      tell(alerts);
      return json(out, 200, cors);
    } catch (e) {
      return json({ ok: false, error: (e as Error)?.message || String(e) }, 500, cors);
    }
  }

  // Rule changes and paused weeks: one parent proposes, the other decides.
  if (RULE_ACTIONS.includes(String(p.action))) {
    try {
      const validators: Record<string, (p: Record<string, unknown>) => Record<string, unknown>> = {
        rulePropose: validateRulePropose, ruleDecide: validateDecide, ruleWithdraw: validateProposalId,
        pausePropose: validatePausePropose, pauseDecide: validateDecide, pauseEnd: validateProposalId,
      };
      const v = validators[String(p.action)](p);
      if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
      const alerts: Alert[] = [];
      const out = await ruleAction(sql, String(p.action), v, { now: tzNow(new Date()), user: p.user, alerts });
      tell(alerts);
      return json(out, 200, cors);
    } catch (e) {
      return json({ ok: false, error: (e as Error)?.message || String(e) }, 500, cors);
    }
  }

  // Notifications for this browser: on, off, and a test. Direct SQL like the
  // two branches above.
  if (PUSH_ACTIONS.includes(String(p.action))) {
    try {
      const person = String(p.user);
      if (p.action === 'pushSubscribe') {
        const v = validateSubscription(Object.assign({}, p, { userAgent: req.headers.get('User-Agent') }));
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        await saveSubscription(sql, Object.assign({}, v, { person }));
        return json({ ok: true, label: v.label }, 200, cors);
      }
      if (p.action === 'pushUnsubscribe') {
        const v = validateEndpoint(p);
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        await deleteSubscription(sql, v.endpoint, person);
        // Off is off whether or not a row was there to remove.
        return json({ ok: true }, 200, cors);
      }
      // The test is for the phone that asked. Sending to every browser the
      // person has on would report "sent" when it reached some other one.
      let only: string | undefined;
      let label = '';
      if (p.endpoint) {
        const v = validateEndpoint(p);
        if ('error' in v) return json({ ok: false, error: v.error }, 400, cors);
        const [row] = await sql`select label from push_subscriptions where endpoint = ${v.endpoint} and person = ${person}`;
        if (!row) return json({ ok: false, error: 'The server has no record of this browser. Turn notifications off and on again.' }, 200, cors);
        only = v.endpoint;
        label = row.label || '';
      }
      // empty asks for a push with no body, which needs no decrypting: if it
      // arrives and the worded one does not, the fault is in the encryption.
      const out = await sendPush({ sql, vapid: env.vapid }, person,
        p.empty ? null : { title: 'Homebase', body: 'Step 2 of 3: this one came from the server.', url: '#/notifications' }, only);
      if (out.failures.length) return json({ ok: false, error: out.failures[0], sent: out.sent }, 200, cors);
      if (!out.sent) return json({ ok: false, error: 'no phone has notifications on' + (out.gone ? ' — this one had lapsed, so switch it on again' : '') }, 200, cors);
      return json({ ok: true, sent: out.sent, label }, 200, cors);
    } catch (e) {
      return json({ ok: false, error: (e as Error)?.message || String(e) }, 500, cors);
    }
  }

  // Backups: the list, a one-minute download link, and one taken now. Any
  // member may; a backup holds nothing a member cannot already read.
  if (['backupList', 'backupLink', 'backupNow', 'backupMail'].includes(String(p.action))) {
    if (!env.serviceKey) return json({ ok: false, error: 'Backups are not set up on the server.' }, 200, cors);
    const store = { supabaseUrl: env.supabaseUrl, serviceKey: env.serviceKey };
    try {
      if (p.action === 'backupNow') return json({ ok: true, backup: await runBackup(sql, store, tzDate(new Date())) }, 200, cors);
      if (p.action === 'backupLink') return json({ ok: true, path: await backupLink(store, String(p.name || '')) }, 200, cors);
      // The weekly copy by email goes to whoever switched it on, and to one
      // address only: it holds the household's finances.
      if (p.action === 'backupMail') {
        if (p.on) await sql`insert into settings (key, value) values ('backupEmailTo', to_jsonb(${String(p.user)}::text)) on conflict (key) do update set value = excluded.value`;
        else await sql`delete from settings where key = 'backupEmailTo'`;
      }
      const [mailTo] = await sql`select value #>> '{}' as v from settings where key = 'backupEmailTo'`;
      return json({ ok: true, backups: await listBackups(store), emailTo: (mailTo && mailTo.v) || '', you: p.user }, 200, cors);
    } catch (e) {
      return json({ ok: false, error: (e as Error)?.message || String(e) }, 500, cors);
    }
  }

  try {
    const result = await runAction(sql, (store) =>
      createService({ store, now: () => new Date(), mail, dashboardUrl: env.dashboardUrl, secret: env.checkupSecret }).route(p),
    marks);
    marks.done = Date.now();
    // Phase durations, readable in the browser's Network panel under Server Timing.
    const order = ['auth', 'begin', 'connected', 'locked', 'loaded', 'acted', 'applied', 'done'];
    let prev = t0;
    const timing = order.filter((k) => k in marks).map((k) => { const d = marks[k] - prev; prev = marks[k]; return `${k};dur=${d}`; });
    timing.push(`req${served};dur=${Date.now() - t0}`);
    console.log(`api ${p.action} ${timing.join(' ')}`);
    return json(result, 200, { ...cors, 'Server-Timing': timing.join(', ') });
  } catch (err) {
    const msg = String((err as Error)?.message || err);
    return json({ ok: false, error: msg }, /not authorized/.test(msg) ? 401 : 500, cors);
  }
});
