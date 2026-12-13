// Turns the evening roundup into notifications that can be answered where
// they land. A push reaches the service worker, which holds no session, so
// each button carries a signed token for one answer to one rock by one
// person; the checkup function takes it in place of a login. The push itself
// is encrypted to the phone, so the token travels no more openly than the
// session would.
import { signToken } from './token.js';

// Past this many unanswered rocks the single summary is kinder than a stack.
export const MAX_ASKED = 3;
const TTL_MS = 48 * 60 * 60 * 1000;

/**
 * alerts: [{ to, message }]. A message with `ask` ([{ id, title, day }])
 * becomes one push per rock per person, each with Done and Missed, when
 * there are few enough; otherwise it goes as the summary it already is.
 * ctx: { secret, url, nowMs } where url is the checkup function.
 */
export async function withCheckIns(alerts, ctx) {
  const out = [];
  for (const a of alerts) {
    const { ask, ...summary } = a.message;
    if (!ask) { out.push(a); continue; }
    if (ask.length > MAX_ASKED) { out.push({ to: a.to, message: summary }); continue; }
    const exp = ctx.nowMs + TTL_MS;
    for (const person of a.to) {
      for (const rock of ask) {
        const sign = (status) => signToken({ kind: 'rock', person, instanceId: rock.id, status, exp }, ctx.secret);
        out.push({ to: [person], message: {
          title: rock.title,
          body: 'Did it happen?',
          url: '#/calendar/day/' + rock.day,
          // One notification per rock: a second push about it replaces the first.
          tag: 'rock-' + rock.id,
          actions: [{ action: 'done', title: 'Done' }, { action: 'missed', title: 'Missed' }],
          checkin: { url: ctx.url, done: await sign('done'), missed: await sign('missed') },
        } });
      }
    }
  }
  return out;
}
