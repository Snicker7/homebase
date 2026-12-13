// What the Notifications screen should say about this browser. Pure: it is
// handed everything it inspects, so every state is tested without a phone.

/**
 * 'needs-install' — an iPhone or iPad in a Safari tab. Apple only offers
 *                   notifications to a site opened from its Home Screen icon.
 * 'unsupported'   — a browser with no push at all.
 * 'blocked'       — the person, or the phone's settings, said no.
 * 'on' / 'off'    — everything works, and this browser is or is not subscribed.
 */
export function pushState(env) {
  // Checked first: a Safari tab on iPhone has no PushManager, and "add it to
  // your Home Screen" is more use than "not supported".
  if (env.ios && !env.standalone) return 'needs-install';
  if (!env.hasWorker || !env.hasPush || !env.hasNotification) return 'unsupported';
  if (env.permission === 'denied') return 'blocked';
  return env.subscribed && env.permission === 'granted' ? 'on' : 'off';
}

/** iPadOS reports itself as a Mac; the touch points give it away. */
export function isIos(nav) {
  const ua = String((nav && nav.userAgent) || '');
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && Number(nav && nav.maxTouchPoints) > 1);
}

/** The VAPID public key as the bytes pushManager.subscribe wants. */
export function keyBytes(base64url) {
  const s = String(base64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
