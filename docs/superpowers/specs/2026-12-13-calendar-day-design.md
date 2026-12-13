# Calendar on a phone: design

## Why

The calendar's first entry sits about 650px down a phone screen, a weekday is
16 full-width rows, and editing happens at the bottom of the page, away from
the thing that was tapped.

## Who and feel

Two parents on phones, checking "what is next and who has the kids", often
one-handed. The same ledger as the rest of Homebase: paper, ink, coin, rules
instead of cards, mono figures, no shadows (`.interface-design/system.md`).

## Design (approved 2026-12-13)

- **Day is the default view**, opening on today. A week strip above it picks
  another day; its arrows step a week.
- **Two lanes, one per parent.** Entries for one parent sit in that parent's
  column, paired by start time; entries for both span the row. The two
  columns echo the two wallets in the strip. Lanes appear only on a day when
  both parents have entries of their own.
- **Tabs: Day, Week, Month, Rocks.** Agenda is removed. Week lists rocks and
  events for seven days with the routine folded to a count per day.
- **Rocks tab** holds the record: one ledger row per rock, a pip per counted
  instance (done filled, planned outlined), a tick at the minimum, make-up,
  proposals, the paused line, and the link to Rules.
- **Editing opens in a sheet from the bottom**, over the day.
  - Rock: Done and Missed, Move as day chips and a time, Delete.
  - Event: title, Who as a three-way toggle, date, start and end times with
    duration chips, category chips; repeat and notes under a fold.
  - A repeating event asks "Just this one" or "Every one" in the sheet.
- **A ⋯ menu** holds Sync office, Categories and Rules.
- **The wallet strip is one line on Calendar only.**
- Notifications open the day or the Rocks tab they are about.

## Approaches

- **Restyle in place, keeping the form's element ids and the data layer
  (picked).** The rules, saves and tests behind the calendar do not change.
- A rewrite of the calendar screen: more freedom, and every rule re-proven.
- An hour-grid day (proportional heights): shows gaps, but a 16-hour day does
  not fit a phone and short entries become untappable.

## Left to the builder

Class names, the compact time format, breakpoints, and the exact wording.
