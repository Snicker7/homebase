// Notifications on this phone: the More → Notifications screen, and the
// service worker that shows what the server pushes. The decision about what to
// say lives in pushstate.js; this file is the browser plumbing around it.
import { api } from './api.js';
import { $, banner } from './util.js';
import { pushState, isIos, keyBytes, samsungNote } from './pushstate.js';

const cfg = window.CONFIG || {};
const canRegister = () => 'serviceWorker' in navigator;

// Registered on every load, signed in or not: the worker has to exist before
// a push arrives, and registering one that already exists costs nothing.
export async function registerWorker() {
  if (!canRegister()) return null;
  try {
    // A tap on a notification while Homebase is open asks the page to move.
    navigator.serviceWorker.addEventListener('message', (e) => {
      const d = e.data || {};
      // The worker answered a read from what it had kept: there is no signal.
      if (d.type === 'offline') { banner('No connection. Showing what was loaded last; changes will not save.', true); return; }
      if (d.type !== 'navigate' || !d.url) return;
      try { location.hash = new URL(d.url).hash || '#/'; } catch { /* stay put */ }
    });
    return await navigator.serviceWorker.register('sw.js');
  } catch {
    return null;
  }
}

async function currentSubscription() {
  if (!canRegister() || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

async function readState() {
  const sub = await currentSubscription().catch(() => null);
  return pushState({
    hasWorker: canRegister(),
    hasPush: 'PushManager' in window,
    hasNotification: 'Notification' in window,
    ios: isIos(navigator),
    standalone: standalone(),
    permission: 'Notification' in window ? Notification.permission : 'default',
    subscribed: !!sub,
  });
}

const msg = (text, isError) => {
  const m = $('notifyMsg');
  m.textContent = text;
  m.hidden = !text;
  m.style.color = isError ? 'var(--brick)' : '';
};

const COPY = {
  'needs-install': 'Add Homebase to your Home Screen first: tap Share, then Add to Home Screen. Open it from the new icon and come back here.',
  unsupported: 'This browser cannot receive notifications. On an iPhone it needs iOS 16.4 or later.',
  blocked: 'Notifications are blocked for Homebase on this phone. Allow them in the phone\'s Settings, under Notifications, then come back here.',
};

export async function renderNotifications(keepMsg) {
  if (!keepMsg) msg('');
  const state = await readState();
  const on = state === 'on';
  const usable = on || state === 'off';
  $('notifyHelp').hidden = usable;
  $('notifyHelp').textContent = COPY[state] || '';
  $('notifyRow').hidden = !usable;
  $('notifyState').textContent = on ? 'On' : 'Off';
  $('notifyToggle').textContent = on ? 'Turn off' : 'Turn on';
  $('notifyToggle').className = on ? 'ghost' : '';
  $('notifyToggle').dataset.on = on ? '1' : '';
  $('notifyTest').hidden = !on;
  const note = samsungNote(navigator, standalone());
  $('notifyNote').textContent = note;
  $('notifyNote').hidden = !note;
  wire();
}

async function turnOn() {
  if (!cfg.VAPID_PUBLIC_KEY) { msg('Notifications are not set up on the server yet.', true); return; }
  // Must be the first await after the tap: iPhone only shows the permission
  // prompt from inside a user gesture.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') { await renderNotifications(); return; }
  const reg = (await navigator.serviceWorker.getRegistration()) || (await registerWorker());
  if (!reg) { msg('Could not start notifications on this browser.', true); return; }
  await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.VAPID_PUBLIC_KEY) });
  const r = await api('pushSubscribe', sub.toJSON());
  if (!r.ok) {
    // The server has no row, so a browser that thinks it is subscribed would
    // show "On" and never receive anything.
    await sub.unsubscribe().catch(() => {});
    msg(r.error || 'Could not turn notifications on.', true);
    await renderNotifications(true);
    return;
  }
  msg('Notifications are on for this ' + (r.label && r.label !== 'Browser' ? r.label : 'browser') + '.');
  await renderNotifications(true);
}

async function turnOff() {
  const sub = await currentSubscription();
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    await api('pushUnsubscribe', { endpoint });
  }
  msg('Notifications are off for this browser.');
  await renderNotifications(true);
}

// Three notifications, so a silent phone says which part is broken. The first
// is asked of the browser by the page itself and needs no network. The second
// travels through the server and the browser maker's push service, encrypted.
// The third is the same trip with no message in it. The page cannot see which
// of them the phone displayed: a browser accepts a notification and can still
// drop it, so the wording says what was sent, never what was shown.
async function sendTest() {
  let local = false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg.showNotification('Homebase', { body: 'Step 1 of 3: this phone can show notifications.', icon: 'icons/icon-192.png', tag: 'hb-test-local' });
    local = true;
  } catch { /* reported below */ }
  // Named by endpoint, so "accepted" means accepted for this browser and not
  // for some other one the same person switched on.
  const sub = await currentSubscription().catch(() => null);
  const r = await api('pushTest', sub ? { endpoint: sub.endpoint } : {});
  const bare = r.ok ? await api('pushTest', sub ? { endpoint: sub.endpoint, empty: true } : { empty: true }) : null;
  if (!r.ok) {
    msg((local ? '' : 'This browser refused the first test notification. ') + (r.error || 'The server could not send the test.'), true);
  } else {
    const sent = (local ? 1 : 0) + 1 + (bare && bare.ok ? 1 : 0);
    msg('Sent ' + sent + ' test notifications to this ' + (r.label && r.label !== 'Browser' ? r.label : 'browser') +
      '; they should appear within a few seconds. If none do, notifications are blocked for this app or browser in the phone\'s settings. ' +
      'If only step 1 does, the phone is holding back messages from the server.' +
      (local ? '' : ' This browser refused step 1.'), !local);
  }
  // A lapsed subscription is removed server-side; show Off rather than a
  // switch that claims otherwise.
  if (!r.ok) await renderNotifications(true);
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  const guard = (btn, fn) => btn.addEventListener('click', async () => {
    btn.classList.add('is-loading');
    try { await fn(); } catch (e) { msg(e.message || String(e), true); } finally { btn.classList.remove('is-loading'); }
  });
  guard($('notifyToggle'), () => ($('notifyToggle').dataset.on ? turnOff() : turnOn()));
  guard($('notifyTest'), sendTest);
}
