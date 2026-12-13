// Homebase's service worker. It exists for notifications and nothing else: no
// fetch handler and no cache, because the site has no build step and a cached
// script would outlive the deploy that replaced it.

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
    data: { url: String(data.url || '') },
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
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((c) => c.url.startsWith(scope));
    if (!open) { await self.clients.openWindow(target); return; }
    await open.focus();
    // Tell the page where to go; it routes on the hash without a reload.
    open.postMessage({ type: 'navigate', url: target });
  })());
});
