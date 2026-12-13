// The timed rock pushes: a reminder before each rock, one evening roundup of
// unanswered check-ins, and Sunday's planning nudge. Called every five
// minutes. Each push is marked as sent in the transaction that finds it, and
// sent after that commits: a push that then fails is lost, which costs less
// than one that repeats every five minutes.
import { addDays, weekday } from './recur.js';
import { weekStart, sharesPerson } from './rocks.js';
import { withRockLock, applyDue, instance, INSTANCE_COLS } from './rockdb.js';
import { reminderPush, roundupPush, planningPush } from './rockalerts.js';

export const LEAD_MINUTES = 15;
export const ROUNDUP_AT = 20 * 60 + 30;
export const PLANNING_AT = 19 * 60;
// Nothing is sent from here on. A tick that was missed all evening must not
// make up for it at midnight.
export const QUIET_AT = 22 * 60;

const START = (sql) => sql`(extract(hour from i.time) * 60 + extract(minute from i.time))`;
const NOT_PAUSED = (sql) => sql`not exists (select 1 from week_pauses p where p.week = i.week and p.status = 'approved')`;

/** now is { day, minute } in Denver. Resolves to [{ to: [email], message }], already marked as sent. */
export async function gatherTimed(sql, now) {
  return withRockLock(sql, async (tx) => {
    await applyDue(tx, now.day);
    const out = [];
    const people = (await tx`select email from people order by email`).map((p) => p.email);

    // reminded_for holds the start a reminder went out for, so a rock moved
    // afterwards no longer matches and is reminded for its new time.
    const due = (await tx`update rock_instances i set reminded_for = i.day + i.time
      where i.status = 'scheduled' and i.day = ${now.day}::date
        and ${START(tx)} > ${now.minute} and ${START(tx)} <= ${now.minute + LEAD_MINUTES}
        and i.reminded_for is distinct from (i.day + i.time)
        and ${NOT_PAUSED(tx)}
      returning ${INSTANCE_COLS(tx)}`).map(instance);
    due.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    for (const inst of due) out.push({ to: inst.person ? [inst.person] : people, message: reminderPush(inst) });

    if (now.minute >= ROUNDUP_AT && now.minute < QUIET_AT) {
      const fresh = await tx`insert into rock_nudges (kind, day, person)
        select 'roundup', ${now.day}::date, email from people on conflict do nothing returning person`;
      if (fresh.length) {
        // Since last evening's roundup, so a rock that ended after it (date
        // night runs to 10:00 PM) is asked about the next day.
        const open = (await tx`select ${INSTANCE_COLS(tx)} from rock_instances i
          where i.status = 'scheduled' and ${NOT_PAUSED(tx)}
            and ((i.day = ${now.day}::date and ${START(tx)} + i.minutes <= ${ROUNDUP_AT})
              or (i.day = ${addDays(now.day, -1)}::date and ${START(tx)} + i.minutes > ${ROUNDUP_AT}))
          order by i.day, i.time, i.id`).map(instance);
        for (const row of fresh) {
          const message = roundupPush(open.filter((i) => sharesPerson(i.person, row.person)));
          if (message) out.push({ to: [row.person], message });
        }
      }
    }

    if (weekday(now.day) === 7 && now.minute >= PLANNING_AT && now.minute < QUIET_AT) {
      const fresh = await tx`insert into rock_nudges (kind, day, person)
        select 'planning', ${now.day}::date, email from people on conflict do nothing returning person`;
      const message = planningPush(addDays(weekStart(now.day), 7));
      for (const row of fresh) out.push({ to: [row.person], message });
    }
    return out;
  });
}
