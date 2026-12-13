# Budget Forecast Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show actual income to date, a per-month income and expense page, and recurring charges still to come on the Budget screen.

**Architecture:** One migration adds two views (`recurring_upcoming`, `month_totals`) and two columns on `month_summary`. The browser reads them under RLS; pure HTML builders in `js/summary.js` render them and `js/reports.js` wires a third Budget tab.

**Tech Stack:** Postgres views, pgTAP, vanilla ES modules, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-12-budget-forecast-design.md`

## Global Constraints

- Branch `budget-forecast` off `chore-refund-gifts` (`main` lacks migrations 0005 and 0006). Work in a worktree; the main checkout holds unrelated uncommitted bank-sync changes.
- The user commits. Stage work, never commit, never stage `js/config.js`.
- Months cut in `America/Denver` by reading `public.pace_window`.
- Detection: last three complete months; charged in at least two; exactly once per month charged; every charge within 20% of the most recent; drops 10 days past its expected day.
- New views: `revoke all ... from anon; grant select ... to authenticated`.
- `create or replace view month_summary` may only append columns.
- Every interpolated string goes through `esc`; every dollar figure through `money`.
- CSS follows `.interface-design/system.md`: no new hues, no shadows, mono figures.

## Review Focus

- Merchant spelled with different case or padding across months ("NETFLIX " vs "Netflix"): one recurring merchant, not two.
- A charge that usually lands on the 31st, viewed in a 30-day month: expected day reads the 30th, not a day that does not exist.
- Pages deployed before the migration: This month still renders, without the new lines.
- A month with unfiled spend only and no filed rows: it still appears on the Months page.
- A merchant that charges twice in one month (Costco): never forecast.

---

### Task 1: Migration and pgTAP

**Files:**
- Create: `supabase/migrations/0007_budget_forecast.sql`
- Create: `supabase/tests/0007_budget_forecast.sql`
- Modify: `supabase/tests/0005_month_summary.sql` only if its numbers move (they should not: its fixture has no recurring merchant).

**Interfaces — produces:**
- `public.recurring_upcoming(merchant text, amount numeric(12,2), expected_day int)`
- `public.month_totals(month date, income numeric(12,2), expenses numeric(12,2), net numeric(12,2))`
- `public.month_summary` gains `actual_income numeric(12,2)`, `upcoming_recurring numeric(12,2)` as its last two columns; `remaining` = expected income − spent filed − spent unfiled − upcoming recurring.

- [ ] **Step 1: Write `supabase/tests/0007_budget_forecast.sql`**, same clear-then-fixture shape as `0005_month_summary.sql`. Dates relative to `this_month`. Fixture merchants over the three prior months, all settled spend unless noted:

| merchant | charges | expect |
| --- | --- | --- |
| `Netflix` / `NETFLIX ` | 15.49 on day 5 in months −3, −2, −1 | upcoming, 15.49, day 5 — unless today is past day 15 |
| `State Farm` | 300 in −2, 310 in −1, on day 1 of month + 27 | upcoming, 310 |
| `Costco` | two charges in −1, one in −2 | never |
| `Power Co` | 80 in −2, 120 in −1 | never (over 20%) |
| `Gym` | 40 in −2 and −1, and 40 settled this month | not upcoming |
| `Spotify` | 11 in −2 and −1, and 11 pending this month | upcoming |
| `Card pay` | 500 in −2 and −1, category `transfer` | never |
| `Once` | 99 in −1 only | never |

Because "today" moves, assert the 10-day drop by comparing against `pace_window.day_of_month` in the expected value, not by a fixed count. Also assert: `month_summary.actual_income` equals this month's filed income; `upcoming_recurring` equals `sum(amount)` of `recurring_upcoming`; `remaining` subtracts it; `month_totals` has a row for a month holding only an unfiled charge, excludes transfers, and `net = income − expenses`; anon cannot read either new view.

- [ ] **Step 2: Run it, expect failure** — `psql "$DB_URL" -f supabase/tests/0007_budget_forecast.sql` fails on the missing views.

- [ ] **Step 3: Write the migration.** `recurring_upcoming` keys merchants on `lower(btrim(merchant))`, skips blank merchants, takes rows with `amount > 0`, settled, live, category unfiled or kind `spend`/`wallet`. `expected_day` is `least(latest charge day, days_in_month)`. Upcoming when no settled charge this month and `day_of_month <= expected_day + 10`. `month_totals` full-joins filed totals from `monthly_actuals` with unfiled money out per month.

- [ ] **Step 4: Run 0003, 0005, 0006, 0007 pgTAP files, expect all pass.**

### Task 2: Pure builders

**Files:**
- Modify: `js/summary.js`, `js/summary.test.js`

**Interfaces — produces:**
- `summaryHtml(r, upcoming = [])` — `upcoming` is `recurring_upcoming` rows.
- `monthsHtml(rows, thisMonth)` — `rows` are `month_totals` rows newest first; `thisMonth` is `"YYYY-MM"`.

- [ ] **Step 1: Failing tests** in `js/summary.test.js`:
  - `Actual income so far` with `$3250.00` appears after `Expected income` when `r.actual_income` is set; absent when it is `undefined` (pre-migration row).
  - With `upcoming_recurring: '310.00'` and one upcoming row `{ merchant: 'State Farm', amount: '310.00', expected_day: 24 }`: matches `Recurring still to come.*−\$310\.00` and `State Farm · around the 24th`.
  - Ordinals: days 1, 2, 3, 11, 22, 23 read `1st, 2nd, 3rd, 11th, 22nd, 23rd`.
  - No recurring line when `upcoming_recurring` is `0` or `undefined`.
  - A merchant named `<script>` is escaped.
  - `monthsHtml`: a row per month labelled `Nov 2026`; income, expenses, net figures; class `over` on a negative net; the row whose month equals `thisMonth` says `so far`; `''` for no rows.
- [ ] **Step 2: `npm test`, expect the new tests to fail.**
- [ ] **Step 3: Implement.** Merchant list inside `<details class="summary-more">` with the recurring line as its `<summary>`.
- [ ] **Step 4: `npm test`, expect pass.**

### Task 3: Wiring and style

**Files:**
- Modify: `index.html` (third tab `budgetTabMonths`, `href="#/budget/months"`, label `Months`)
- Modify: `js/app.js` route: `#/budget/months` → `renderBudget('months')`
- Modify: `js/reports.js`: tab class for `months`; `renderMonth` also reads `recurring_upcoming` ordered by `expected_day`, tolerating an error the way it does for `wallet_month`; new `renderMonths` reads `month_totals` for the last twelve months, newest first, into `#budgetList`, empty text `No months yet.`
- Modify: `css/style.css`: `.summary-more`, nested merchant rows, `.month-row`

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: `npm test` passes; serve the page and load `#/budget` and `#/budget/months` against the local database.**
- [ ] **Step 3: Stage everything except `js/config.js`; report a suggested commit subject.**
