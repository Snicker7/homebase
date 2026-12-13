# Rock alerts, rule changes and paused weeks: design

Piece 3 of 3 toward the family rocks calendar. Piece 1 (installable Homebase
with push) and piece 2 (rocks, `2026-12-13-rocks-design.md`) are live.

## Why

Rocks are on the calendar and protected, but nothing tells anyone anything.
A rock starts unannounced, a parent finds out a shared rock moved by opening
the app, check-ins get forgotten, and the minimums can only be changed in
SQL. A week of travel or illness has no honest way to be exempt, so it would
just read as failure.

## Goals

- Each parent is reminded shortly before each of their rocks.
- One evening nudge when the day's rocks still need a check-in.
- The other parent hears right away when a rock is moved, deleted or added,
  and both hear when a miss takes a rock below its minimum.
- A minimum or target changes only when one parent proposes it and the other
  approves, and takes effect the following Monday (rule 11).
- A week can be paused when one parent proposes it and the other approves.

## Non-goals

- Editing the usual week (`rock_slots`) from the app.
- Per-person notification settings, quiet hours, snooze.
- Action buttons on notifications. A push opens Homebase at the right screen.
- Turning an unanswered check-in into a miss.
- Open-slot suggestions, the weekly review, outside calendars.

## Anti-goals

- Notification spam. Twenty rocks a week per parent is already twenty
  reminders; anything that repeats, duplicates or fires for a rock that was
  moved away is a reason to switch notifications off.
- A write that fails or waits because a push service is slow.
- A pause or a rule change one parent can grant themselves.

## Decided by the family

- Check-ins are nudged by one evening roundup, not a prompt per rock.
- Reminders fire 15 minutes before a rock.
- One parent moves a shared rock alone; the other is notified.
- A rule change takes effect the Monday after approval.
- A pause covers one whole week, needs the other parent's approval, and that
  week has no minimums and no reminders.
- An unanswered check-in never becomes a miss on its own.

## Approaches

- **A `remind` function on a five-minute cron, and alerts sent by `api` after
  each write commits (picked).** Timed pushes are found by a query each tick:
  "which scheduled rocks start within 15 minutes and have not been reminded
  for that start time". A moved rock moves its reminder with no bookkeeping.
  Change alerts go out from the same request that made the change.
- **Run the existing `dispatch` every five minutes.** It also sends habit
  mail and imports the office feed; every block in it would need an hour
  gate, and a mistake there mails people twelve times an hour.
- **Schedule each reminder as its own database job when the rock is
  written.** Exact to the minute, but every move, delete, pause and check-in
  has to find and reschedule its job. Two records of when a rock starts.
- **Reminders scheduled on the phone.** What the family's original design
  assumed. The web has no scheduled local notifications, so not available.

## Timed pushes

A new edge function, `remind`, called by pg_cron every five minutes with the
dispatch secret. It never sends mail. Times are `America/Denver`.

Each tick, in this order:

1. **Apply due rule changes** (see Rule changes).
2. **Rock reminders.** For every instance with status `scheduled`, in a week
   that is not paused, where `start - 15 min <= now < start` and
   `reminded_for` is not this instance's current start: set `reminded_for` to
   the start, then push to whoever the rock is for (both parents when it is
   for both).
   - Title: the instance title. Body: `Starts at 6:00 AM`. Opens the week.
   - A rock moved after its reminder gets a new one for the new time. A rock
     moved to start in less than 15 minutes is reminded on the next tick.
3. **Evening roundup**, at or after 8:30 PM and before 10:00 PM, once per
   parent per day. Covers `scheduled` instances that ended in the 24 hours
   before 8:30 PM today, share a person with that parent, and are in a week
   that is not paused. If there are none, nothing is sent.
   - Title: `2 rocks need a check-in`. Body: their titles, first three, then
     `+N more`. Opens the week.
   - The 24-hour window is so Friday's date night, which ends at 10:00 PM,
     is asked about on Saturday. (Builder's call.)
4. **Weekly planning reminder**, Sunday at or after 7:00 PM and before
   10:00 PM, once per parent. Title `Plan the week`. Body: `Meals and the
   calendar for next week.` Opens next week. From the family's original
   alert list; sent in a paused week too, since it is about the next one.

Every timed push is marked as sent in the same transaction that selects it,
before the push goes out. A push that then fails is lost, not retried: a
missed reminder costs less than one that repeats every five minutes.
(Builder's call.) Failures are returned in the response and logged, and the
function answers 500 so the cron log shows the tick red, as `dispatch` does.

A phone with notifications off gets nothing; there is no email fallback.

## Change alerts

Sent by the `api` function after the transaction commits, to every person in
`people` other than the one who made the change. The response to the browser
does not wait on the push service, and a push failure never fails the write.

| When | To | Notification |
| --- | --- | --- |
| A rock is moved (`rockMove`, or a move resolution in an event save) | The other parent | `Sam moved Date night` / `Now Sat 19, 7:15 PM` |
| A rock is deleted (`rockDelete`, or a delete resolution) | The other parent | `Sam deleted Family outing` / `Was Thu 17, 3:15 PM` |
| A rock is added (`rockAdd`) | The other parent | `Sam added Workout` / `Sat 19, 6:00 AM` |
| A check-in of `missed` takes a rock from at or above its minimum to below it | Both parents | `Workouts needs a make-up` / `Sierra is at 3, minimum 4, this week.` |
| A rule change is proposed | The other parent | `Sam proposes Workouts: minimum 3, target 6` / `Tap to approve or decline.` |
| A rule change is approved or declined | The proposer | `Sierra approved Workouts: minimum 3, target 6` / `Starts Monday Dec 21.` |
| A pause is proposed | The other parent | `Sam proposes pausing Dec 21 – 27` / the reason |
| A pause is approved or declined | The proposer | `Sierra approved pausing Dec 21 – 27` |
| A pause is ended | The other parent | `Sam ended the pause for Dec 21 – 27` |
| An approved rule change is withdrawn | The other parent | `Sam withdrew Workouts: minimum 3, target 6` / `The rule stays at minimum 4, target 6.` |

- Alerts go out for every rock, including one parent's own workout: a moved
  6:00 AM gym changes who has the kids. (Builder's call.)
- **One alert per save.** An event save can move or delete many rocks at
  once (a repeating event is checked through every generated week). One rock
  changed sends the row above. Several send a single alert: `Sam changed 4
  rocks` / `Moved 3, deleted 1: Dinner, Gym, Date night +1 more`, opening
  the earliest week affected. (Builder's call.)
- The make-up alert fires on the crossing only. A second miss when already
  below, or a week that started below, sends nothing; the week view's prompt
  is still there. (Builder's call.)
- Withdrawing a proposal that was never approved sends nothing; its banner
  just goes away. (Builder's call.)
- A check-in of `done` sends nothing.
- No make-up alert in a paused week, or for a week already over.
- Names come from `people.name`. Rock and rule alerts open the week the rock
  is in; proposal alerts open the Rules screen.

## Rule changes (rule 11)

New table `rule_changes`:

| column | note |
| --- | --- |
| `id` uuid pk | |
| `rock_id` | |
| `minimum`, `target` int | the proposed pair; `1 <= minimum <= target` |
| `status` | `proposed`, `approved`, `declined`, `withdrawn`, `applied` |
| `proposed_by`, `proposed_at` | |
| `decided_by`, `decided_at` | null until approved or declined |
| `effective_week` date | a Monday; set on approval |

- At most one row per rock is `proposed` or `approved` at a time. A second
  proposal for that rock is refused until the first is decided, withdrawn or
  applied.
- A proposal identical to the rock's current pair is refused.
- The minimum cannot exceed the number of usual slots the rock has for any
  one of its counts (six for each parent's workouts). A minimum the schedule
  cannot reach would make every week fail. (Builder's call.)
- Only someone other than the proposer can approve or decline. The database
  enforces `decided_by <> proposed_by`.
- The proposer can withdraw while it is `proposed`. Either parent can
  withdraw an `approved` change before it applies. (Builder's call: backing
  out of a change needs no second approval, since it leaves the rules as
  they are.)
- On approval, `effective_week` is the Monday after the approval day.
- **A week follows the rule in force for that week.** Once a change is
  approved, every week on or after its `effective_week` is counted, guarded
  and displayed against the new pair, starting immediately: planning Dec 21
  on the Sunday before uses the new minimum. Earlier weeks keep the current
  one. The delete trigger, the overlap check and the week view all ask the
  same question, "what is this rock's rule for this week", through one SQL
  function and one pure JavaScript function that agree. A paused week is the
  same question with the answer "minimum zero". (Builder's call.)
- Applying: a SQL function copies every `approved` change whose
  `effective_week` has arrived into `rocks` and marks it `applied`. It runs
  at the start of each `remind` tick and of every rock write. Because weeks
  already look the rule up, when exactly it runs changes nothing a person
  can see.
- Weeks before a change took effect show against today's rule once it has
  applied; history is not kept per week. (Builder's call.)
- Changing a target does not add or remove slots. The usual week is edited
  in SQL, as it was loaded.

## Paused weeks

New table `week_pauses`:

| column | note |
| --- | --- |
| `id` uuid pk | |
| `week` date | a Monday |
| `reason` text | optional, 200 characters |
| `status` | `proposed`, `approved`, `declined`, `withdrawn`, `ended` |
| `proposed_by`, `proposed_at`, `decided_by`, `decided_at` | as above |

- A week is **paused** when it has an `approved` row. At most one row per
  week is `proposed` or `approved`.
- The current week or any of the next eight can be paused. A past week
  cannot.
- Approval is by someone other than the proposer, enforced in the database.
  The proposer can withdraw a proposal.
- Either parent can end an approved pause alone, at any time. (Builder's
  call: going back to the rules needs no approval.) Rocks deleted during the
  pause stay deleted; the week may then sit below a minimum, and the
  counters say so.
- In a paused week:
  - Every minimum is zero. The delete trigger allows any delete, the sheet
    offers Delete on every scheduled rock, an event over a rock still asks
    for a decision but delete is always among the choices, and rule 9 never
    blocks a save.
  - No reminders, no evening roundup, no make-up prompt or alert.
  - The rocks stay on the calendar and can still be checked in, moved and
    added. Counters show the counts with "Paused" in place of the minimum
    and target, and nothing is flagged as below.
  - Weeks are still generated as usual.

## Writes

New `api` actions, each in the rock lock and transaction:

| Action | Does |
| --- | --- |
| `rulePropose` `{ rockId, minimum, target }` | Opens a proposal. |
| `ruleDecide` `{ id, approve }` | Approves or declines; not the proposer. |
| `ruleWithdraw` `{ id }` | Withdraws a proposed or approved change. |
| `pausePropose` `{ week, reason }` | Opens a pause proposal. |
| `pauseDecide` `{ id, approve }` | Approves or declines; not the proposer. |
| `pauseEnd` `{ id }` | Withdraws a proposed pause or ends an approved one. |

Existing rock actions and the two checked event saves return, alongside
their result, the list of alerts to send; the `api` function sends them after
the commit. Row-level security as in piece 2: signed-in members read both new
tables, nobody writes from the browser.

## Screens

**Week tab.**

- A pending proposal that the signed-in parent can decide shows as a banner
  above the counters, with Approve and Decline:

  ```
  Sierra proposes Workouts: minimum 3, target 6        Approve  Decline
  Sam proposes pausing Dec 21 – 27: "Flying to Ohio"   Approve  Decline
  ```

- A paused week shows `Paused · Flying to Ohio` under the title with an
  `End pause` button, and its counters read `6 · paused`.
- A line under the counters links to the Rules screen: `Rules and pauses`.

**Rules screen**, `#/calendar/rules`, reached from that link and from
proposal notifications.

```
Rules
Dinners at home      minimum 5 · target 7                      Propose a change
Workouts             minimum 4 · target 6
                     Sam proposed minimum 3 · target 6          Withdraw
Family outings       minimum 3 · target 5
                     Minimum 2 · target 5 from Mon Dec 21       Withdraw
...

Paused weeks
Dec 21 – 27   Flying to Ohio   approved by Sierra              End pause
Pause a week:  [ week ▾ ]  [ reason            ]               Propose
```

"Propose a change" opens two number fields for that rock. The week picker
lists this week and the next eight that are not already paused or proposed.
What the other parent sees in place of Withdraw is Approve and Decline.

## Setup

One more SQL file run once by hand in the Supabase SQL editor, like
`cron.sql`: it schedules `homebase-remind` every five minutes. One migration.
One new edge function to deploy, `remind`, alongside `api`.

## Left to the builder

- Table and column details beyond those above, index choices.
- How `api` sends after the response (`EdgeRuntime.waitUntil` or equivalent).
- Exact wording of refusals and of the Rules screen.
- Where the pure message builders live and how they are tested.
