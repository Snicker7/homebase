# Installable Homebase with push notifications

Piece 1 of 3 toward the family rocks calendar.

## Why

The rocks calendar depends on phones being told things: a rock is starting,
the other parent moved one, a make-up is needed. Homebase today is a web page
that can only send email. A native app is out: the Apple developer account
costs money, and a free one cannot send push.

An installed web app is free, sits on the Home Screen like an app, and
receives push with the phone locked. Building it first shows within a week
whether iPhone web push is dependable enough to carry the rocks.

## Roadmap

1. **Installable Homebase with push** (this document).
2. **Rocks.** Rocks, weekly instances, the rule check in the database, a week
   view with counters, done/missed check-ins. Existing calendar events are the
   flexible events. Decided: one parent moves a shared rock alone and the
   other is notified.
3. **Alerts and rule changes.** Reminders, check-in prompts, moved/deleted
   alerts, make-up prompts, two-parent approval of a new minimum or target.

## Goals

- Homebase installs to the Home Screen on an iPhone (iOS 16.4+) and an Android
  phone, with its own icon, opening full-screen.
- Each person can turn notifications on or off per device and send a test.
- The server can push a title, body and link to every device a person has on.
- A person can sign in inside the installed app.
- One real push runs daily, so dependability shows up without anyone testing.

## Non-goals

- Rock reminders and alerts (piece 3).
- Offline use. The service worker caches nothing.
- Action buttons on notifications. iPhone web push does not support them.
- A native build of any kind.

## Anti-goal

A stale app. Homebase has no build step, so a caching service worker would
serve old scripts after a deploy. The service worker handles push only.

## Approaches

- **Installed web app with Web Push (picked).** Free, one codebase, reuses
  everything Homebase has. iPhone needs a one-time Add to Home Screen.
- **Native shell around Homebase.** Dependable push and action buttons, but
  push needs the paid Apple account, and a free build expires every 7 days.
- **Separate Expo app.** Same cost problem, plus a second calendar.

## Design

### Install

- `manifest.webmanifest` at the site root: name Homebase, `display:
  standalone`, start URL `/`, theme and background from the paper tokens.
- Icons: 192, 512, a maskable 512, and a 180 `apple-touch-icon`. A plain house
  mark in coin on paper. Builder draws it; swap the files to change it.
- `sw.js` at the site root, registered on load. It handles two events:
  `push` shows the notification; `notificationclick` focuses an open Homebase
  window or opens one, at the link the push carried.

### Sign-in by code

The magic link opens in Safari, and an installed app on iPhone does not share
Safari's storage, so the link can never sign in the installed app. The login
email gains a 6-digit code and the login screen gains a second step:

```
Log in
  [ you@example.com        ] [ Send ]

  We sent a link and a code to you@example.com.
  [ 123456 ] [ Log in ]
```

The link keeps working in a browser. This needs a one-time edit to the Magic
Link email template in the Supabase dashboard, adding `{{ .Token }}`.

### Devices

Table `push_subscriptions`: `endpoint` (primary key), `person` (email),
`p256dh`, `auth`, `label` (a short device name from the user agent),
`created_at`, `last_ok_at`. Row-level security on with no client policy; the
`api` function owns every read and write, as it does for `plaid_items`.

New `api` actions: `pushSubscribe`, `pushUnsubscribe`, `pushTest`.

### The switch

More → Notifications opens a small panel:

```
Notifications on this phone                 [ on ]
[ Send a test ]
```

- In a browser tab on an iPhone, the switch is replaced by: "Add Homebase to
  your Home Screen first: Share, then Add to Home Screen."
- If the phone has blocked notifications for Homebase, it says so and says
  where to unblock.
- Whether this device is on comes from the browser's own subscription, not
  from the database.

### Sending

`supabase/functions/_shared/push.js` exports `sendPush(deps, person, { title,
body, url })`. It sends to each of that person's subscriptions, stamps
`last_ok_at` on success, and deletes a subscription the push service reports
gone (404 or 410). One failed device never blocks another. The HTTP sender is
injected so the module tests in node, as `mail.js` does.

VAPID keys: the public key goes in `js/config.js`; the private key is a
function secret. The VAPID subject is `https://homebase.samnichols.dev`, a URL
and not an email, because `homebase@samnichols.dev` is not a monitored inbox.

### The daily push

The morning agenda that `dispatch` already mails is also pushed to anyone with
a device on: title "Today", body the first three items or "Nothing on the
calendar", link `#/calendar`. Email is unchanged.

### Tests

- Node: `push.js` (fan-out, gone-subscription cleanup, one failure not
  blocking another), action validators, the device label.
- pgTAP: the table exists, and neither `anon` nor `authenticated` can read it.
- By hand, on both phones: install, sign in by code, switch on, test push with
  the phone locked, tap opens Homebase.

## Left to the builder

- The Web Push library or implementation for the Deno edge runtime.
- Icon artwork and panel styling, following `.interface-design/system.md`.
