# Budget: actual income, month totals, recurring forecast

## Why

"Left this month" subtracts only money already gone. A subscription or
insurance charge late in the month drops it by hundreds with no warning. The
household also cannot see income received so far, or how past months came out
overall.

## Goals

1. This month shows actual income to date under expected income.
2. A Months page lists each past month's actual income and actual expenses.
3. This month shows recurring charges still to come, and "Left this month"
   already accounts for them.

## Non-goals

- No hand-kept bill list, and no confirm or dismiss of a detected charge.
- No annual or semi-annual detection. Those need a year of history.
- No forecast of ordinary variable spending (groceries, gas).

## Anti-goal

A forecast that cries wolf. A wrong "upcoming" charge makes "Left this month"
wrong, so detection stays strict and a miss is preferred over a false alarm.

## Approaches

- **A SQL view read live (picked).** Every other budget number is a view the
  browser reads under RLS, with pgTAP tests. Detection joins the same months
  through `pace_window`, so the forecast and the summary cannot disagree.
- **Detect in the browser.** Testable in node, but it pulls three months of raw
  transactions to the client and splits the arithmetic away from the views.
- **Detect at sync time into a table.** The right base for confirm and dismiss
  later, but it adds a table and a write path for a feature not asked for.

## Design

One migration, `0007_budget_forecast.sql`. No table changes.

### Actual income to date

`month_summary` gains `actual_income`: this month's filed income-category
total, flipped positive. The summary block shows "Actual income so far" under
"Expected income". A deposit still in the inbox does not count until filed,
the same rule expected income follows.

### Recurring charges

New view `recurring_upcoming`, one row per merchant: `merchant`, `amount`,
`expected_day`.

A merchant is recurring when, over the last three complete months:

- it charged in at least two of them,
- exactly once in each month it charged, and
- every charge is within 20% of the most recent one.

Charges are settled, live, money out, and not filed to a transfer category.
Unfiled charges count. Merchants match on trimmed, lower-cased name.

A recurring merchant is upcoming when it has no settled charge this month.
`amount` is its most recent charge; `expected_day` is that charge's day of
month. A charge more than 10 days past its expected day drops out, on the
guess that it was cancelled.

A pending charge leaves its merchant upcoming, because pending charges are not
in "spent" yet either.

### Summary block

```
Left this month                      $1,240.00
  Expected income                    $6,500.00
  Actual income so far               $3,250.00
  Spent, filed                      -$3,900.00
  Spent, unfiled                      -$410.00
  Recurring still to come             -$950.00
    State Farm · around the 24th      -$310.00
    ...
```

`month_summary` gains `upcoming_recurring`, and `remaining` becomes expected
income minus spent minus `upcoming_recurring`. The merchant list sits in a
collapsed `<details>` under the line. The line is absent when nothing is
upcoming.

### Months page

A third tab, "Months", at `#/budget/months`. New view `month_totals`: `month`,
`income`, `expenses`, `net`. Income is filed income categories. Expenses match
the summary's definition: filed spend and wallet categories plus unfiled money
out. Transfers are excluded.

The page lists the last twelve months, newest first, one row each: month,
income, expenses, net, with net coloured when negative. The current month is
included and marked "so far".

### Tests

- pgTAP `supabase/tests/0007_budget_forecast.sql`: each detection rule, the
  10-day drop, the pending case, `month_totals`, and the new `remaining`.
- Node tests for the pure HTML builders in `js/summary.js`.

## Left to the builder

CSS for the nested merchant list and the Months rows, following
`.interface-design/system.md`.
