// The timed pushes for calendar events: one before each timed event, as far
// ahead as the event asks (an hour unless someone chose otherwise), and one
// each evening listing tomorrow's. The routine (a quiet category) and office
// items get neither; rocks have their own in remind.js. Each push is recorded
// as sent before it goes out, for the reason remind.js gives.
import { addDays, daysBetween, expandAll } from './recur.js';
import { listSeries, listExceptions, listQuietCategoryIds } from './caldb.js';
import { clock12, whenLabel } from './rockalerts.js';
import { QUIET_AT } from './remind.js';

// The longest lead an event can ask for, in days: how far ahead to look.
const LOOK_AHEAD_DAYS = 7;
export const TOMORROW_AT = 18 * 60;
const MAX_TITLES = 3;

const minuteOf = (time) => +time.slice(0, 2) * 60 + +time.slice(3, 5);
const dayUrl = (day) => '#/calendar/day/' + day;
/** Minutes from now until an occurrence starts. */
const until = (o, now) => daysBetween(now.day, o.day) * 1440 + minuteOf(o.time) - now.minute;

/**
 * The timed occurrences whose reminder is due: inside their lead, and not
 * yet inside its second half. An event made closer than half its lead gets
 * none, since whoever just typed it in knows; half the lead is also how long
 * a run of missed ticks is forgiven.
 */
export function startingSoon(occurrences, now) {
  return occurrences.filter((o) => {
    if (!o.time || !o.remind) return false;
    const left = until(o, now);
    return left <= o.remind && left > o.remind / 2;
  });
}

export const eventPush = (o, now) => ({
  title: o.title,
  body: o.day === now.day ? 'Starts at ' + clock12(o.time) : o.day === addDays(now.day, 1) ? 'Tomorrow at ' + clock12(o.time) : whenLabel(o.day, o.time),
  url: dayUrl(o.day),
});

/** One push for the whole of tomorrow, or null when it is empty. */
export function tomorrowPush(occurrences, day) {
  if (!occurrences.length) return null;
  const said = occurrences.slice(0, MAX_TITLES).map((o) => o.title + (o.time ? ' ' + clock12(o.time) : ''));
  const more = occurrences.length - said.length;
  return { title: 'Tomorrow', body: said.join(', ') + (more > 0 ? ' +' + more + ' more' : ''), url: dayUrl(day) };
}

/** now is { day, minute } in Denver. Resolves to [{ to: [email], message }], already recorded as sent. */
export async function gatherEventReminders(sql, now) {
  const tomorrow = addDays(now.day, 1);
  const last = addDays(now.day, LOOK_AHEAD_DAYS);
  const series = await listSeries(sql, now.day, last);
  if (!series.length) return [];
  const [exceptions, quiet, people] = await Promise.all([
    listExceptions(sql, series.map((s) => s.id)),
    listQuietCategoryIds(sql),
    sql`select email from people order by email`,
  ]);
  const everyone = people.map((p) => p.email);
  const loud = expandAll(series, exceptions, now.day, last).filter((o) => !quiet.includes(o.categoryId));
  const out = [];

  for (const o of startingSoon(loud, now)) {
    const fresh = await sql`insert into event_reminders (event_id, day, start)
      values (${o.eventId}, ${o.day}, ${o.time}) on conflict do nothing returning event_id`;
    if (fresh.length) out.push({ to: o.who ? [o.who] : everyone, message: eventPush(o, now) });
  }

  if (now.minute >= TOMORROW_AT && now.minute < QUIET_AT) {
    const fresh = await sql`insert into rock_nudges (kind, day, person)
      select 'tomorrow', ${now.day}::date, email from people on conflict do nothing returning person`;
    const ahead = loud.filter((o) => o.day === tomorrow);
    for (const row of fresh) {
      const message = tomorrowPush(ahead.filter((o) => !o.who || o.who === row.person), tomorrow);
      if (message) out.push({ to: [row.person], message });
    }
    // Once a day is often enough to forget reminders nobody can be sent again.
    if (fresh.length) await sql`delete from event_reminders where day < ${addDays(now.day, -7)}::date`;
  }
  return out;
}
