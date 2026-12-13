# Rock alerts, rule changes and paused weeks: implementation plan

**Goal:** Reminders, an evening check-in roundup, change alerts, two-parent rule changes and paused weeks for rocks.

**Architecture:** One migration adds the tables and a `rock_minimum(rock, week)` function the delete trigger asks. A pure function, `rulesForWeek`, answers the same question in JavaScript for the api and the browser. Writes return the alerts they caused; `api` sends them after commit. A new `remind` function on a five-minute cron sends timed pushes.

**Tech stack:** Postgres, pgTAP, Deno edge functions, plain ES modules, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-13-rock-alerts-design.md`

## Global constraints

- Times are `America/Denver`; a week is Monday to Sunday.
- The browser never writes to rock tables.
- A push failure never fails or delays a write.
- A timed push is marked sent before it is sent.

## Review focus

- A paused week with a pending raised minimum: paused wins, minimum is zero.
- An approved change is withdrawn after next week was planned against it.
- Two people approve and withdraw the same proposal at once: one lock, one outcome.
- A rock moved after its reminder: reminded again for the new start, once.
- A household of one (no other parent): alerts go nowhere, nothing throws.

## Task 1: Schema

- Create `supabase/migrations/0010_rock_alerts.sql`, `supabase/tests/0010_rock_alerts.sql`.
- Produces: `rock_instances.reminded_for timestamp`; `rock_nudges(kind, day, person)`; `rule_changes`; `week_pauses`; `rock_minimum(text, date) returns int`; `apply_rule_changes(date) returns int`; the guard trigger reading `rock_minimum`.
- Tests: one open row per rock and per week; decider differs from proposer; paused week allows a delete at the minimum; an approved lower minimum allows the delete only from its effective week; apply copies and marks; browser roles read and cannot write.

## Task 2: Pure rules and messages

- Modify `_shared/rocks.js`: `weekTitle(week)`, `rulesForWeek(rocks, changes, pauses, week)`, `ruleOf(rocks, inst)`; `describeConflicts` and `applyResolutions` accept an array or a `(rockId, week) => rock` function; `rockCounts` carries `paused`.
- Create `_shared/rockalerts.js`: `clock12`, `whenLabel`, `changeAlert(actor, changes)`, `makeupAlert`, `ruleAlert(kind, …)`, `pauseAlert(kind, …)`, `reminderPush(inst)`, `roundupPush(instances)`, `planningPush(nextWeek)`. Each returns `{ title, body, url }`.
- Create `_shared/ruleactions.js`: `RULE_ACTIONS`, `validateRulePropose`, `validateDecide`, `validateProposalId`, `validatePausePropose`.
- Tests beside each.

## Task 3: Writes and alerts

- Modify `_shared/rockdb.js`: apply due changes and load `ruleFor` inside the lock; each action returns `alerts: [{ to: [email], message }]`.
- Create `_shared/ruledb.js`: `ruleAction(sql, action, v, ctx)` for the six new actions.
- Modify `api/index.ts`: strip `alerts` from the response, send them after it.
- DB-gated tests in `rockdb.test.js` and a new `ruledb.test.js`.

## Task 4: Timed pushes

- Create `_shared/remind.js`: `gatherTimed(sql, now)` marks and returns `[{ to, message }]`; create `remind/index.ts`; add `[functions.remind]` to `config.toml`; create `supabase/cron-remind.sql`.
- DB-gated `remind.test.js`: window edges, a moved rock, paused week, roundup once, planning on Sunday only.

## Task 5: Screens

- Modify `js/weekhtml.js` (+tests): `proposalsHtml`, `pausedHtml`, paused counters, `rulesHtml`.
- Modify `js/week.js`: load proposals and pauses, apply `rulesForWeek`, banners, End pause, Rules link.
- Create `js/rules.js`; route `#/calendar/rules` in `js/calendar.js` and `js/app.js`; styles.

## Task 6: Verify and stage

- `npm test`, every pgTAP file, DB-gated tests, a local end-to-end through `api` and `remind`, a screenshot of the Week tab and Rules screen. Stage; do not commit or deploy.
