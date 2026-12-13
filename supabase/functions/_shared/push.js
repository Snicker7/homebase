// Sending a notification to a person: every browser they have switched on
// gets it, and a browser that has gone away is forgotten. Callers pass a
// postgres.js handle; the fetch is injected so the tests never leave the
// machine.
import { buildPushRequest } from './webpush.js';

/** One browser is one row. Subscribing again, or as someone else, replaces it. */
export async function saveSubscription(sql, row) {
  await sql`
    insert into push_subscriptions (endpoint, person, p256dh, auth, label)
    values (${row.endpoint}, ${row.person}, ${row.p256dh}, ${row.auth}, ${row.label})
    on conflict (endpoint) do update set person = excluded.person, p256dh = excluded.p256dh,
      auth = excluded.auth, label = excluded.label, created_at = now(), last_ok_at = null`;
}

/** Only the owner can switch a browser off; someone else's endpoint is left alone. */
export async function deleteSubscription(sql, endpoint, person) {
  const rows = await sql`delete from push_subscriptions where endpoint = ${endpoint} and person = ${person} returning endpoint`;
  return rows.length > 0;
}

export const vapidReady = (vapid) => !!(vapid && vapid.publicKey && vapid.privateKey && vapid.subject);

// A push service that never answers must not hold up the hourly dispatch.
const TIMEOUT_MS = 10000;

async function deliver(fetchImpl, req) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetchImpl(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Push `message` ({ title, body, url }) to every browser `person` has on, or
 * to the one at `only` when the caller means a particular phone.
 * Resolves to what happened and never throws for a single browser: one dead
 * phone must not cost the other its reminder.
 */
export async function sendPush(deps, person, message, only) {
  const { sql, vapid, now } = deps;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const out = { sent: 0, gone: 0, failures: [] };
  if (!vapidReady(vapid)) { out.failures.push('push keys are not set'); return out; }
  const all = await sql`select endpoint, p256dh, auth, label from push_subscriptions where person = ${person} order by created_at`;
  const subs = only ? all.filter((s) => s.endpoint === only) : all;
  for (const sub of subs) {
    const name = sub.label || 'device';
    try {
      const req = await buildPushRequest(sub, message, vapid, now ? now() : Date.now());
      const res = await deliver(fetchImpl, req);
      if (res.status === 404 || res.status === 410) {
        // The push service's way of saying the browser unsubscribed or the app
        // was removed. It will never work again, so stop trying.
        await sql`delete from push_subscriptions where endpoint = ${sub.endpoint}`;
        out.gone++;
      } else if (res.ok) {
        await sql`update push_subscriptions set last_ok_at = now() where endpoint = ${sub.endpoint}`;
        out.sent++;
      } else {
        let detail = '';
        try { detail = (await res.text()).slice(0, 200); } catch { /* the status says enough */ }
        out.failures.push(name + ' — push service ' + res.status + (detail ? ': ' + detail : ''));
      }
    } catch (e) {
      out.failures.push(name + ' — ' + (e && e.name === 'AbortError' ? 'push service timed out' : (e && e.message) || String(e)));
    }
  }
  return out;
}

const MAX_TITLES = 3;

/** The morning agenda as a notification: today's first few items, from digestDays' output. */
export function digestPush(days) {
  const items = ((days && days[0]) || { items: [] }).items;
  const titles = items.slice(0, MAX_TITLES).map((o) => o.title);
  const more = items.length - titles.length;
  return {
    title: 'Today',
    body: items.length ? titles.join(' · ') + (more > 0 ? ' · +' + more + ' more' : '') : 'Nothing on the calendar',
    url: '#/calendar',
  };
}

/**
 * Deliver what a write or a timer produced: [{ to: [email], message }].
 * Resolves to a tally and never throws, so a caller can run it after it has
 * already answered.
 */
export async function sendAlerts(deps, alerts) {
  const out = { sent: 0, failures: [] };
  for (const a of alerts || []) {
    for (const person of a.to) {
      try {
        const r = await sendPush(deps, person, a.message);
        out.sent += r.sent;
        for (const f of r.failures) out.failures.push(a.message.title + ' to ' + person + ' — ' + f);
      } catch (e) {
        out.failures.push(a.message.title + ' to ' + person + ' — ' + ((e && e.message) || e));
      }
    }
  }
  return out;
}

/**
 * One message to one person, { to, subject, html, push }: the notification
 * if any of their phones takes it, the email otherwise. Email is the
 * fallback and not a copy, so a person with a working phone is told once,
 * and a person whose phone has lapsed is still told. A message with no html
 * has no email form and is dropped when no phone takes it. Resolves to
 * { via: 'push' | 'mail' | 'none', failures }; a failed email throws.
 */
export async function pushOrMail(deps, m) {
  let failures = [];
  if (m.push && vapidReady(deps.vapid)) {
    const out = await sendPush(deps, m.to, m.push);
    if (out.sent > 0) return { via: 'push', failures: out.failures };
    failures = out.failures;
  }
  if (!m.html) return { via: 'none', failures };
  await deps.mail.send({ to: m.to, subject: m.subject, html: m.html });
  return { via: 'mail', failures };
}
