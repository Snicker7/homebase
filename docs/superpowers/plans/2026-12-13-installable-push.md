# Installable Homebase with Push Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Homebase installs to a phone's Home Screen, signs in by emailed code, and receives Web Push sent from the edge functions.

**Architecture:** A manifest and a push-only service worker at the site root make the page installable. Subscriptions live in one table the `api` function owns. Web Push (VAPID plus aes128gcm) is implemented on WebCrypto in a shared module so it runs in Deno and tests in node; `dispatch` pushes the morning agenda.

**Tech Stack:** Postgres, pgTAP, Supabase edge functions (Deno), WebCrypto, vanilla ES modules, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-13-installable-push-design.md`

## Global Constraints

- Branch `installable-push` off `origin/main`, in worktree `../homebase-push`.
- The user commits and deploys unless they say otherwise. Stage work; ask before production.
- The service worker caches nothing.
- VAPID subject is `https://homebase.samnichols.dev`. No email address goes to a push service.
- `push_subscriptions` has RLS on and no client policy.
- Shared modules are plain ES with injected `fetch`, tested by `node --test`.
- No new npm or Deno dependency.
- CSS follows `.interface-design/system.md`.

## Review Focus

- A subscription endpoint that is not a push service (an internal URL): refused, never fetched.
- The same phone subscribing twice, or after another person signed in on it: one row, owned by the latest person.
- A push service answering 404 or 410: that row is deleted; other devices still get the push.
- A push service timing out or answering 500: reported as a failure, the row kept.
- A browser without `PushManager` or `serviceWorker`: the panel says notifications are not supported, and nothing throws.
- A wrong or expired sign-in code: a plain message, and the form stays usable.

---

### Task 1: Table

**Files:** create `supabase/migrations/0008_push.sql`, `supabase/tests/0008_push.sql`.

**Produces:** `public.push_subscriptions(endpoint text pk, person text → people(email) on delete cascade, p256dh text, auth text, label text default '', created_at timestamptz, last_ok_at timestamptz)`, index on `person`.

- [ ] pgTAP: table exists; `anon` and `authenticated` both get 42501 on select.
- [ ] Migration; run pgTAP 0008.

### Task 2: Web Push on WebCrypto

**Files:** create `supabase/functions/_shared/webpush.js`, `webpush.test.js`.

**Produces:**
- `generateVapidKeys() → { publicKey, privateKey }` (base64url; raw P-256 point and the JWK `d`).
- `vapidHeader({ endpoint, subject, publicKey, privateKey, now }) → 'vapid t=…, k=…'`; `aud` is the endpoint's origin, `exp` is now + 12 h.
- `encryptPayload({ p256dh, auth }, bytes, deps?) → Uint8Array` per RFC 8291, record size 4096.
- `buildPushRequest(sub, payload, vapid, now) → { url, headers, body }`; TTL 86400, `Content-Encoding: aes128gcm`.

- [ ] Tests: the JWT verifies against the public key and carries `aud`, `exp`, `sub`; a payload encrypted for a test key pair decrypts back to the same bytes by the receiving side's derivation; the body header reads salt 16, record size 4096, key length 65.
- [ ] Implement; `npm test`.

### Task 3: Subscriptions and fan-out

**Files:** create `supabase/functions/_shared/pushactions.js`, `pushactions.test.js`, `push.js`, `push.test.js`. Modify `env.js`, `api/index.ts`, `dispatch/index.ts`, `.env.example`.

**Produces:**
- `PUSH_ACTIONS = ['pushSubscribe', 'pushUnsubscribe', 'pushTest']`
- `validateSubscription(p) → { endpoint, p256dh, auth, label } | { error }`. Endpoint must be `https` on a host ending in `push.apple.com`, `fcm.googleapis.com`, `push.services.mozilla.com` or `notify.windows.com`; p256dh decodes to 65 bytes, auth to 16.
- `deviceLabel(userAgent) → 'iPhone' | 'iPad' | 'Android' | 'Mac' | 'Windows' | 'Browser'`
- `saveSubscription(sql, row)`, `deleteSubscription(sql, endpoint, person)`
- `sendPush({ sql, fetchImpl, vapid, now }, person, { title, body, url }) → { sent, gone, failures: string[] }`
- `digestPush(days) → { title, body, url } `: title `Today`, body the first three of today's titles joined with ` · `, `+N more` past three, or `Nothing on the calendar`; url `#/calendar`.
- env: `vapidPublicKey`, `vapidPrivateKey`, `vapidSubject` (default `https://homebase.samnichols.dev`), all defaulting to empty so other functions boot without them.

- [ ] Tests for each Review Focus line that lands here, with a fake `sql` and `fetchImpl`.
- [ ] `api`: a third early branch for `PUSH_ACTIONS`. `pushTest` sends "Homebase / Notifications are working on this phone." to the caller.
- [ ] `dispatch`: after the digest mail loop, `sendPush` to each person; failures join `result.failures`.

### Task 4: Install and client

**Files:** create `manifest.webmanifest`, `sw.js`, `icons/icon-192.png`, `icons/icon-512.png`, `icons/icon-maskable-512.png`, `icons/apple-touch-icon.png`, `scripts/make-icons.py`, `js/push.js`, `js/push.test.js`. Modify `index.html`, `js/app.js`, `js/api.js`, `js/config.js`, `css/style.css`.

**Produces:**
- `js/api.js`: `verifyLoginCode(email, code)`.
- `js/push.js`: `pushState(env) → 'unsupported' | 'needs-install' | 'blocked' | 'off' | 'on'` (pure, takes what it inspects), `renderNotifications()`, `registerWorker()`.
- `CONFIG.VAPID_PUBLIC_KEY`.

- [ ] Node tests for `pushState` covering all five states.
- [ ] Login: second form with a code field shown after Send; a wrong code shows "That code didn't work. Check it, or send a new one."
- [ ] More → Notifications panel per the spec.
- [ ] `npm test`; load the page locally and check the manifest and worker register.

### Task 5: Ship (with the user's go-ahead)

- [ ] Generate VAPID keys; public into `js/config.js`, private via `npx supabase secrets set`.
- [ ] `npx supabase db push --remote`; `npx supabase functions deploy api dispatch`.
- [ ] User edits the Magic Link template to include `{{ .Token }}`.
- [ ] Merge to `main`; hand test on both phones.
