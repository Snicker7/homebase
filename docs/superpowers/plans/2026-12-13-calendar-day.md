# Calendar on a phone: implementation plan

**Goal:** Day-first calendar with two lanes, a Rocks tab, and bottom-sheet editing.

**Architecture:** New pure builders in `js/dayhtml.js` draw the day, week list, week strip and rock record from plain entries. `js/week.js` keeps loading rocks and owns the rock sheet and the Rocks tab; `js/calendar.js` owns the views and the event editor. A small `js/sheet.js` shows one bottom sheet at a time. No server rule changes; `rockalerts.js` only changes the screens its notifications open.

**Spec:** `docs/superpowers/specs/2026-12-13-calendar-day-design.md`

## Global constraints

- Follow `.interface-design/system.md`: borders only, coin is the one action colour, mono figures.
- Keep the editor's element ids; the save path is unchanged.
- Works at 360px wide; sheets clear the bottom tab bar.

## Review focus

- A day where only one parent has entries: no empty lane.
- Three people in `people` (local data): no crash, extra person spans.
- An event that crosses midnight: the end time shows, the saved length is untouched unless edited.
- An occurrence edit: Who and repeat stay locked.
- `#/calendar/agenda` links from old notifications still land somewhere.

## Tasks

1. `js/dayhtml.js` + tests: `clockShort`, `dayTitle`, `weekStripHtml`, `laneRows`, `dayHtml`, `weekListHtml`, `recordHtml`.
2. `js/sheet.js`; rock sheet with day chips (`js/weekhtml.js` + tests).
3. `js/week.js`: `loadWeek` generates on first sight; `rockEntries`; `renderRocks`.
4. `js/calendar.js`, `index.html`, `js/app.js`: views, routes, header, menu, editor controls, scope chooser.
5. `css/style.css`: lanes, strip, record, sheets, compact wallet strip.
6. `_shared/rockalerts.js` + tests: notification targets.
7. Verify: `npm test`, screenshots at 390px of Day, Week, Rocks, both sheets. Stage.
