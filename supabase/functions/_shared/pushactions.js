// Input checks for the push actions that ride on the api function. Pure, so
// the shapes are tested without a database.
import { unb64url } from './webpush.js';

export const PUSH_ACTIONS = ['pushSubscribe', 'pushUnsubscribe', 'pushTest'];

// The function POSTs to whatever endpoint a subscription names, so the name
// has to be a push service and nothing else: Apple, Chrome and Android (FCM),
// Firefox, Edge.
const PUSH_HOSTS = ['push.apple.com', 'fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com'];
const MAX_ENDPOINT = 2000;

export function isPushEndpoint(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  return PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h));
}

const decodes = (text, length) => {
  if (!/^[A-Za-z0-9_-]+$/.test(String(text || ''))) return false;
  try { return unb64url(text).length === length; } catch { return false; }
};

/** A short name for the browser, so a list of devices reads as phones rather than endpoints. */
export function deviceLabel(userAgent) {
  const ua = String(userAgent || '');
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh|Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Browser';
}

export function validateEndpoint(p) {
  const endpoint = String(p.endpoint || '').trim();
  if (!endpoint) return { error: 'endpoint required' };
  if (endpoint.length > MAX_ENDPOINT || !isPushEndpoint(endpoint)) return { error: 'that is not a push service address' };
  return { endpoint };
}

/** What PushSubscription.toJSON() sends: the endpoint and the two keys. */
export function validateSubscription(p) {
  const e = validateEndpoint(p);
  if (e.error) return e;
  const keys = p.keys && typeof p.keys === 'object' ? p.keys : {};
  // An uncompressed P-256 point and a 16-byte secret; anything else cannot be
  // encrypted to and would fail on every send.
  if (!decodes(keys.p256dh, 65) || !decodes(keys.auth, 16)) return { error: 'subscription keys are malformed' };
  return { endpoint: e.endpoint, p256dh: String(keys.p256dh), auth: String(keys.auth), label: deviceLabel(p.userAgent) };
}
