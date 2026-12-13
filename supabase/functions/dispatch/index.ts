import postgres from 'postgres';
import { readEnv } from '../_shared/env.js';
import { corsHeaders, json } from '../_shared/cors.js';
import { runAction } from '../_shared/pg.js';
import { createService } from '../_shared/service.js';
import { createResendMailer } from '../_shared/mail.js';
import { importFeed } from '../_shared/officefeed.js';
import { tzDate, tzHourStr } from '../_shared/clock.js';
import { gatherDigest, digestDays, renderDigest } from '../_shared/caldigest.js';
import { digestPush, pushOrMail } from '../_shared/push.js';
import { backupIfDue, mailBackup } from '../_shared/backup.js';
import { reportTrouble } from '../_shared/trouble.js';
import { ensureWeeks } from '../_shared/rockdb.js';

const env = readEnv();
const sql = postgres(env.dbUrl, { max: 2, prepare: false });
const mail = createResendMailer({ apiKey: env.resendKey, from: env.mailFrom, replyTo: env.mailReplyTo });

type Msg = { to: string; subject?: string; html?: string; push?: { title: string; body: string; url: string } };

// A notification where a phone takes it, the email where none does.
const deliver = (m: Msg) => pushOrMail({ sql, vapid: env.vapid, mail }, m) as Promise<{ via: string; failures: string[] }>;

Deno.serve(async (req) => {
  const cors = corsHeaders(req, env.allowedOrigins);
  if ((req.headers.get('Authorization') || '') !== 'Bearer ' + env.dispatchSecret) {
    return json({ ok: false, error: 'forbidden' }, 403, cors);
  }
  // Settlement is journaled inside the transaction, under the advisory lock;
  // mail goes out only after that commits. Sending inside the lock would let a
  // rolled-back commit leave already-sent mail behind, and would hold every
  // other request behind the length of a Resend call.
  const queued: Msg[] = [];
  const queue = { send: async (m: Msg) => { queued.push(m); } };
  const result = await runAction(sql, (store) =>
    createService({ store, now: () => new Date(), mail: queue, dashboardUrl: env.dashboardUrl, secret: env.checkupSecret }).dispatch(),
  );
  for (const m of queued) {
    try {
      const out = await deliver(m);
      for (const f of out.failures) { result.failures.push('push to ' + m.to + ' — ' + f); result.ok = false; }
    } catch (e) {
      result.failures.push('send to ' + m.to + ' — ' + ((e as Error)?.message || e));
      result.ok = false;
    }
  }
  // The office import is independent of the habits dispatch: a feed that is
  // down must not cost the hour its reminders.
  if (env.keepsiteFeedToken) {
    // A database hiccup during the import must not swallow the failures the
    // mail loop already recorded in `result`.
    try {
      const today = tzDate(new Date());
      const office = await importFeed(sql, { token: env.keepsiteFeedToken, today });
      for (const f of office.failures) { result.failures.push(f); result.ok = false; }
      console.log('office import', JSON.stringify({ imported: office.imported, failures: office.failures.length }));
    } catch (e) {
      result.failures.push('office import — ' + ((e as Error)?.message || e));
      result.ok = false;
    }
  }
  // This week's and next week's rocks, copied from the usual week the first
  // time each comes into view. Independent of everything above.
  try {
    await ensureWeeks(sql, tzDate(new Date()));
  } catch (e) {
    result.failures.push('rock weeks — ' + ((e as Error)?.message || e));
    result.ok = false;
  }
  // The weekly backup. Asked every hour and due once a week, so a failed or
  // missed hour is made up by the next one.
  try {
    if (env.serviceKey) {
      const made = await backupIfDue(sql, { supabaseUrl: env.supabaseUrl, serviceKey: env.serviceKey }, tzDate(new Date()));
      if (made) console.log('backup', JSON.stringify(made));
      // The copy outside Supabase. Its own failure is reported like any other;
      // the stored backup is already safe.
      if (made) await mailBackup(sql, mail, made);
    }
  } catch (e) {
    result.failures.push('backup — ' + ((e as Error)?.message || e));
    result.ok = false;
  }
  // The calendar digest reads tables the habits snapshot does not carry, so it
  // runs here rather than inside the service. The hour gate lives inside this
  // try too: a settings-read throw must not skip the response below and lose
  // every failure already collected by the mail queue and office import.
  try {
    const hour = tzHourStr(new Date());
    const [digestSetting] = await sql`select value #>> '{}' as v from settings where key = 'calendarDigestTime'`;
    if ((digestSetting?.v || '07:00') === hour) {
      const today = tzDate(new Date());
      const items = await gatherDigest(sql, today);
      const cats = Object.fromEntries(
        (await sql`select id, color from event_categories`).map((c) => [c.id, { color: c.color }]),
      );
      const days = digestDays(items, today);
      const mail0 = renderDigest(days, cats, env.dashboardUrl);
      const people = await sql`select email from people order by email`;
      // The notification goes out on an empty day too: one push a day at a
      // known time is how the household learns whether a phone still gets
      // them. The email has nothing to say on an empty day, so there is none.
      const note = digestPush(days);
      for (const p of people) {
        try {
          const out = await deliver({ to: p.email, push: note, subject: mail0?.subject, html: mail0?.html });
          for (const f of out.failures) { result.failures.push('calendar push to ' + p.email + ' — ' + f); result.ok = false; }
        } catch (e) {
          result.failures.push('calendar digest to ' + p.email + ' — ' + ((e as Error)?.message || e));
          result.ok = false;
        }
      }
    }
  } catch (e) {
    result.failures.push('calendar digest — ' + ((e as Error)?.message || e));
    result.ok = false;
  }
  console.log('dispatch', JSON.stringify(result));
  await reportTrouble({ sql, vapid: env.vapid, mail }, 'Hourly job', result.failures, tzDate(new Date()));
  // 500 on failure so the cron log shows the hour red.
  return json(result, result.ok ? 200 : 500, cors);
});
