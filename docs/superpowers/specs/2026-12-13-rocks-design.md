# Rocks design

Piece 2 of 3 toward the family rocks calendar. Piece 1 (installable Homebase
with push) is live. Piece 3 is reminders, alerts and rule changes.

## Why

The family has six weekly commitments ("rocks") that keep getting crowded out
by everything else. The calendar should make that impossible to do by
accident: a rock can be moved within its week, but it cannot be deleted, or
scheduled over, when that would take the week below the rock's minimum.

## Goals

- Both parents see one week with every rock and every routine entry on it.
- Each rock shows its count against its minimum and target.
- A rock instance can be moved within its week, and deleted only while the
  week stays at or above the minimum.
- Saving an event over a rock forces a decision about that rock, and the event
  and the decision save together or not at all.
- Each rock instance gets a done or missed check-in after it ends.
- A miss that drops a rock below its minimum prompts for a make-up.

## Non-goals (piece 3 or later)

- Reminders, check-in prompts and any push to the other parent.
- Changing a minimum or target, and the two-parent approval for it.
- Paused weeks for travel, illness or holidays.
- Open-slot suggestions, the weekly review, outside calendars.
- Turning an unanswered check-in into a miss automatically.

## Anti-goals

- A calendar that feels locked. Rocks outrank flexible events, so a displaced
  rock always has somewhere to go.
- A rule one code path can skip. The minimum is enforced where every write
  ends up.

## Rules, as built

Numbers are the rules from the family's own design.

| Rule | Built as |
| --- | --- |
| 1 | An entry is a rock instance (`rock_instances`) or a flexible event (`events`). |
| 2 | A week is Monday to Sunday in `America/Denver`. |
| 3 | A rock's weekly count is its instances with status `done` or `scheduled`. `missed` and `deleted` do not count. |
| 4 | Workouts are counted per parent. Every other rock is counted once. |
| 5 | After an instance ends it shows "needs check-in" until someone marks it done or missed. Until then it still counts. Either parent can check in any instance. A first answer, or a changed one, is accepted through the Sunday after the instance's week; after that the instance is closed as it stands. (Builder's call.) |
| 6 | Delete is allowed only if the count afterward is at or above the minimum. |
| 7 | Otherwise delete is refused and the instance can only be moved within the same week. |
| 8 | Saving a timed event that overlaps a scheduled rock instance sharing a person with it is refused until each such instance has a resolution: a move, or a delete under rule 6. Event and resolutions commit in one transaction. |
| 9 | If an overlapped instance cannot be deleted and has no open slot left, the event cannot be saved. |
| 10 | When a miss takes a count below the minimum, the week view shows a make-up prompt for that rock until the count recovers or the week ends. |
| 11 | Piece 3. |

Decided by the family:

- One parent moves a shared rock alone. (The other is notified in piece 3.)
- Rocks outrank flexible events. A moved rock may land on top of a flexible
  event; both then show, and the family sorts it out.

Definitions these rules need:

- **Shares a person.** An event or rock instance is for one parent or for
  both. Two entries share a person unless one is for Sam only and the other
  for Sierra only.
- **Open slot.** A start time in the same week, not before now, on a
  15-minute boundary, with the instance ending by 10:00 PM and starting no
  earlier than 6:00 AM, where no other scheduled or done rock instance sharing
  a person overlaps it. Flexible events do not block a slot. When rule 9 is
  evaluated for an event being saved, that event's own time is not open.
- **A valid move** lands on an open slot.
- **Movable and deletable.** Only a `scheduled` instance can be moved or
  deleted, including one that has ended without a check-in: "it didn't happen,
  we're doing it Thursday" is a move. A `done` or `missed` instance stays where
  it is. (Builder's call.)
- **Overlap** is strict: an entry ending at 5:50 does not overlap one starting
  at 5:50.

## Approaches

- **Minimum in the database, overlap in the `api` function (picked).** A
  trigger on `rock_instances` refuses any delete that breaks a minimum, so no
  code path can skip rules 6 and 7. Overlap (rules 8 and 9) needs recurring
  events expanded, and Homebase expands recurrence in one shared JavaScript
  module, so that check runs in the `api` function inside the same
  transaction as the save. The browser cannot write to these tables at all.
- **Everything in SQL.** Matches the original design's wording, but means
  rewriting recurrence expansion in SQL beside the JavaScript one. Two
  implementations of one rule drift.
- **Everything in the `api` function.** Simplest, but a bug in one handler
  could delete below a minimum with nothing behind it.

## Data model

One migration. Row-level security on every new table: signed-in members read,
nobody writes from the browser.

### rocks

| column | note |
| --- | --- |
| `id` text pk | `dinners`, `workouts`, `outings`, `date-night`, `creative-block`, `magic-night` |
| `name`, `emoji` | |
| `counted` | `shared` (one count for the household) or `each` (one count per person) |
| `minimum`, `target` int | `1 <= minimum <= target` |
| `sort` int | |

Seeded with the six rocks:

| Rock | Counted | Minimum | Target |
| --- | --- | --- | --- |
| Dinners at home | shared | 5 | 7 |
| Workouts | each | 4 | 6 |
| Family outings | shared | 3 | 5 |
| Date night | shared | 1 | 1 |
| Creative block | each | 1 | 1 |
| Magic night | each | 1 | 1 |

Creative block and Magic night are `each` rocks with slots for one person
only, so only that person has a count.

### rock_slots

The usual week: `id`, `rock_id`, `person` (email, null for both), `weekday`
1–7, `time`, `minutes`, `title` (what the entry is called that day, such as
"Gym" or "Home workout"). A `shared` rock's slots have no person; an `each`
rock's slots always have one. One row is one weekday: the family's nine
schedule lines expand to 27 rows, which is every rock at its target.

### rock_weeks

`week` (a Monday, pk), `generated_at`. A week's instances are created from
`rock_slots` exactly once, so an instance someone deleted or moved is never
recreated.

### rock_instances

`id` uuid, `rock_id`, `person` (null for both), `week` (its Monday), `day`,
`time`, `minutes`, `title`, `status` (`scheduled`, `done`, `missed`,
`deleted`), `slot_id` (null for a make-up), `updated_by`, `updated_at`.
Checks: `day` falls inside `week`; the instance does not cross midnight.

A trigger refuses a change of `status` to `deleted` when the count for that
rock, week and person would fall below the rock's minimum. Rows are never
physically deleted.

### events and event_categories

- `events.who`: email, or null for both. Existing events become "both".
- `event_categories.quiet` boolean. Entries in a quiet category show in the
  week and day views but not in the agenda, the morning email or the morning
  push. One new seeded category, Routine, is quiet.

## Generating weeks

A SQL function creates a week's instances from the slots if `rock_weeks` has
no row for it. `dispatch` calls it hourly for the current week and the next.
Opening the week view on a later week asks the `api` function to generate it,
up to eight weeks ahead. Past weeks are never generated.

The first week generated in production starts from the day it is loaded;
earlier days of that week get no instances. Counts in that partial week can
sit below minimum, and deletes in it are simply refused.

## Writes

New `api` actions, each one transaction holding one advisory lock so two
phones cannot interleave:

| Action | Does |
| --- | --- |
| `rockWeek` | Generates a week if allowed. |
| `rockCheckIn` | Sets `done` or `missed` on an instance that has ended. |
| `rockMove` | Moves an instance to an open slot in its week. |
| `rockDelete` | Deletes under rule 6. |
| `rockAdd` | Adds an instance of a rock on an open slot in the current or next week: the make-up, and also how a week reaches target after a delete. The target is not a cap; a seventh workout is allowed and the counter just reads 7. For an `each` rock the person must be one who has a slot for it, so only Sierra can add a Creative block. (Builder's call.) |

`eventSave` and `occurrenceSave` gain the overlap check. It runs for a new
event, and for an edit that changes the day, time, length, repeat, end date
or Who; fixing a title never trips it. (Builder's call: a rock moved onto a
flexible event must not make that event uneditable.) `eventDelete` and
`occurrenceSkip` are never checked. It covers the event's occurrences from
now through the last generated week. With unresolved
overlaps the save is refused and the response lists each overlapped instance,
whether it can be deleted, and whether it has any open slot. The browser
resubmits with a resolution per instance. The function applies event and
resolutions, re-runs the check, and commits only if nothing still overlaps.

Not checked: all-day events, office items, and weeks not yet generated. When
a later week is generated under a standing event, the overlap simply shows in
the week view.

## Screens

Rock instances appear in the Week tab and the single-day view only. The
agenda, the month grid, the morning email and the morning push are unchanged
and still list every flexible event for both parents; a dinner and two
workouts every day would bury them, and piece 3's reminders are what tell a
phone a rock is starting. (Builder's call.)

The week view steps back through any week that was generated, so last week's
check-ins can still be answered.

A third Calendar tab, Week, and the default one. A phone-width list, not a
seven-column grid:

```
‹  Dec 14 – 20  ›                                Today

Dinners 7 · min 5 · target 7      Outings 5 · min 3 · target 5
Workouts  Sam 6 · Sierra 5 · min 4 · target 6
Date night 1 of 1   Creative block 1 of 1   Magic night 1 of 1

⚠ Workouts · Sierra is at 3, below the minimum of 4.  [ Add a make-up ]

Mon 14
  6:00   ◆ Gym · Sam                              done
  7:30   ◆ Home workout · Sierra                  needs check-in
  7:30     School run, then toddler time · Sam
  8:30     Work, long shift · Sam
  ...
  4:45   ◆ Cook and eat dinner at home
```

Rocks carry a mark and the coin colour; flexible entries are plain. A count
below minimum is in brick.

Tapping a rock opens a sheet:

```
◆ Home workout · Sierra
Mon Dec 14 · 7:30–8:15 AM

[ Done ]  [ Missed ]           (after it ends)
[ Move ]  → day and time, same week only
[ Delete ]  or, at the minimum:
  "Workouts is at its minimum of 4 this week. Move it instead."
```

The event editor gains a Who field (Both, Sam, Sierra). When a save is
refused for overlap, the editor shows each overlapped rock with Move and
Delete choices, then one Save that sends everything. Under rule 9 it says
which rock has nowhere to go and offers no Save.

## Starting schedule

A one-off SQL file, run once in production like `seed.sql`: the rock slots
and the flexible entries from the family's schedule (appendix) as weekly
repeating events in the Routine category, each with its Who. It writes rows
directly, so the overlap check does not run; no flexible entry in the
schedule overlaps a rock that shares a person with it. The two "Nothing
scheduled" rows are left out; they are the open evenings. Entries listed for
both parents with different activities at the same time ("Work" and "Toddler
time") are separate events, one per person.

## Tests

- pgTAP: the trigger (delete at, above and below the minimum; per-person
  counts; a miss is allowed to drop below), week generation running once,
  row-level security.
- Node: overlap and shares-a-person, open slots, resolution checking, the
  week view's counters and make-up prompt, validators.
- Database-backed node tests for each action's transaction, gated on `DB_URL`
  like the existing calendar tests.
- By hand on a phone: the week view, each sheet action, and an event saved
  over a rock both ways (move, delete).

## Left to the builder

- SQL and module layout, following the calendar phase's files.
- The look of the week view and sheets, following
  `.interface-design/system.md`.
- How the week view fetches and merges instances with expanded events.

## Appendix: the family's schedule

Times are `America/Denver`. "Both" means no person.

### Rock slots

| Days | Time | Title | Who | Rock |
| --- | --- | --- | --- | --- |
| Mon–Sat | 6:00–7:00 AM | Gym | Sam | Workouts |
| Mon–Fri | 7:30–8:15 AM | Home workout | Sierra | Workouts |
| Sat | 7:30–8:15 AM | Home workout | Sierra | Workouts |
| Mon–Thu | 3:15–4:45 PM | School pickup, then family outing | Both | Family outings |
| Sat | 2:30–4:30 PM | Family outing | Both | Family outings |
| Daily | 4:45–5:50 PM | Cook and eat dinner at home | Both | Dinners at home |
| Tue | 7:00–10:00 PM | Magic night | Sam | Magic night |
| Fri | 7:15–10:00 PM | Date night, at home until there is a sitter | Both | Date night |
| Sat | 9:00–11:00 AM | Creative block | Sierra | Creative block |

### Flexible entries (Routine)

| Days | Time | Title | Who |
| --- | --- | --- | --- |
| Mon–Fri | 7:30–8:15 AM | School run with both kids, then toddler time | Sam |
| Mon–Thu | 8:30 AM–12:00 PM | Work, long shift | Sam |
| Mon–Thu | 8:30 AM–12:00 PM | Toddler time | Sierra |
| Fri | 8:30 AM–12:00 PM | Work, long shift | Sierra |
| Fri | 8:30 AM–12:00 PM | Toddler time | Sam |
| Mon–Fri | 12:00–12:30 PM | Lunch together | Both |
| Mon–Fri | 12:30–2:30 PM | Work during nap | Sam |
| Mon–Fri | 12:30–2:30 PM | Work during nap | Sierra |
| Mon–Thu | 2:30–3:15 PM | Work | Sierra |
| Mon–Thu | 2:30–3:15 PM | Toddler time | Sam |
| Fri | 2:30–3:15 PM | Work | Sam |
| Fri | 2:30–3:15 PM | Toddler time | Sierra |
| Fri | 3:15–4:45 PM | School pickup, then play at home | Both |
| Daily | 5:50–6:00 PM | Ten-minute pickup with a timer and music | Both |
| Daily | 6:00–7:00 PM | Bedtime routine | Both |
| Mon | 7:00–9:00 PM | Overflow work | Sam |
| Wed | 7:00–9:30 PM | Overflow work | Sam |
| Sat | 9:00–11:00 AM | Outing with both kids | Sam |
| Sun | 9:00–10:30 AM | Meal plan and groceries | Both |
| Sun | 2:30–4:30 PM | Extended family visit, optional, two-hour cap | Both |
| Sun | 7:00–7:20 PM | Plan the week: meals and calendar | Both |

Left out: "Nothing scheduled" on Thursday and Saturday evenings.
