// Homebase's service worker: notifications, and reading without a signal.
//
// The site has no build step, so a script served from a cache would outlive
// the deploy that replaced it. Nothing here is ever served from the cache
// while the network answers: every request goes to the network first, a good
// answer is kept, and the kept copy is used only when the network fails.
// With a connection this worker changes nothing; without one the pages and
// what they last read still open.

const SHELL = 'hb-shell-v1';
// What the pages read from the database. Kept apart so signing out can drop
// it: it is the household's data, and the next person at this browser must
// not find it.
const DATA = 'hb-data-v1';

const isRead = (url) => /\.supabase\.co$/.test(url.hostname) || url.hostname === '127.0.0.1'
  ? url.pathname.startsWith('/rest/v1/')
  : false;

async function networkFirst(request, cacheName, tellPage) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone()).catch(() => { /* a full disk must not fail the read */ });
    return res;
  } catch (err) {
    const kept = await cache.match(request, { ignoreVary: true });
    if (!kept) throw err;
    // The page says so on screen: these may be hours old.
    if (tellPage) {
      const windows = await self.clients.matchAll({ type: 'window' });
      for (const w of windows) w.postMessage({ type: 'offline' });
    }
    return kept;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin === self.location.origin) event.respondWith(networkFirst(req, SHELL, false));
  else if (isRead(url)) event.respondWith(networkFirst(req, DATA, true));
  else if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) event.respondWith(networkFirst(req, SHELL, false));
});

self.addEventListener('message', (event) => {
  if ((event.data || {}).type === 'forget') event.waitUntil(caches.delete(DATA));
});

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// iPhone revokes a subscription that receives a push and shows nothing, so
// every push becomes a notification even when its payload cannot be read.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* show the fallback */ }
  event.waitUntil(self.registration.showNotification(String(data.title || 'Homebase'), {
    body: String(data.body || (event.data ? '' : 'Step 3 of 3: an empty push reached this phone.')),
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    // Buttons, where the phone shows them (Android does, iPhone does not);
    // a tap on the notification itself still opens the app either way.
    actions: Array.isArray(data.actions) ? data.actions.slice(0, 2).map((a) => ({ action: String(a.action), title: String(a.title) })) : [],
    tag: data.tag ? String(data.tag) : undefined,
    data: { url: String(data.url || ''), checkin: data.checkin || null },
  }));
});

// A tap goes to the screen the push named. Only ever inside Homebase: a link
// that resolves to another origin opens the dashboard instead.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const scope = self.registration.scope;
  let target = scope;
  try {
    const url = new URL((event.notification.data || {}).url || '', scope);
    if (url.href.startsWith(scope)) target = url.href;
  } catch { /* keep the dashboard */ }
  event.waitUntil((async () => {
    // Done or Missed: answer from here, with the token the push carried. If
    // the answer does not take, fall through and open the day instead, so a
    // failed tap never looks like a recorded one.
    const checkin = (event.notification.data || {}).checkin;
    const token = checkin && event.action && checkin[event.action];
    if (token && /^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/checkup$/.test(String(checkin.url))) {
      try {
        const res = await fetch(checkin.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: token }) });
        if (res.ok && (await res.json()).ok) return;
      } catch { /* open the app below */ }
    }
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((c) => c.url.startsWith(scope));
    if (!open) { await self.clients.openWindow(target); return; }
    await open.focus();
    // Tell the page where to go; it routes on the hash without a reload.
    open.postMessage({ type: 'navigate', url: target });
  })());
});
