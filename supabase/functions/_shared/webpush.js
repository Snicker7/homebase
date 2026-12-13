// Web Push on WebCrypto: the VAPID header that tells a push service who is
// sending (RFC 8292) and the aes128gcm encryption that keeps the service from
// reading the message (RFC 8291, RFC 8188). Plain ES and globalThis.crypto
// only, so the edge functions and the node tests run the same code. The usual
// library leans on Node's crypto and https modules, which the edge runtime
// only emulates.

const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64url(text) {
  const s = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** A fresh VAPID pair: the public key as a raw P-256 point, the private as its scalar. */
export async function generateVapidKeys() {
  const pair = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  const jwk = await subtle().exportKey('jwk', pair.privateKey);
  return { publicKey: b64url(raw), privateKey: jwk.d };
}

/**
 * The Authorization header for one push service. The token is bound to that
 * service's origin, and Apple refuses one that lives longer than a day.
 */
export async function vapidHeader({ endpoint, subject, publicKey, privateKey, now }) {
  const pub = unb64url(publicKey);
  if (pub.length !== 65) throw new Error('VAPID public key is not a P-256 point');
  const key = await subtle().importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: privateKey, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)),
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor((now || Date.now()) / 1000) + 12 * 3600,
    sub: subject,
  })));
  const sig = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + claims));
  return 'vapid t=' + head + '.' + claims + '.' + b64url(sig) + ', k=' + publicKey;
}

async function hkdf(salt, ikm, info, length) {
  const key = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** The content key and nonce both ends derive from the ECDH secret. Shared with the tests, which play the phone. */
export async function deriveContentKeys({ secret, auth, uaPublic, asPublic, salt }) {
  const ikm = await hkdf(auth, secret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  return {
    cek: await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16),
    nonce: await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12),
  };
}

const RECORD_SIZE = 4096;

/** One aes128gcm record: header, then the ciphertext of the message and its end-of-record byte. */
export async function encryptPayload(sub, bytes) {
  const uaPublic = unb64url(sub.p256dh);
  const auth = unb64url(sub.auth);
  if (uaPublic.length !== 65 || auth.length !== 16) throw new Error('subscription keys are malformed');
  // Header 86 bytes, padding delimiter 1, GCM tag 16: what is left of one record.
  if (bytes.length > RECORD_SIZE - 86 - 1 - 16) throw new Error('push message is too long');

  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  const peer = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: peer }, pair.privateKey, 256));
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const { cek, nonce } = await deriveContentKeys({ secret, auth, uaPublic, asPublic, salt });

  const key = await subtle().importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // 0x02 marks the last record; there is only ever one.
  const sealed = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(bytes, new Uint8Array([2]))));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, size, new Uint8Array([asPublic.length]), asPublic, sealed);
}

/**
 * Everything fetch needs to deliver one message to one browser. A null
 * payload makes a push with no body: nothing to encrypt, so nothing for the
 * phone to fail to decrypt. The test uses it to tell delivery from decryption.
 */
export async function buildPushRequest(sub, payload, vapid, now) {
  const body = payload == null ? undefined : await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
  return {
    url: sub.endpoint,
    headers: {
      Authorization: await vapidHeader({ endpoint: sub.endpoint, subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey, now }),
      ...(body ? { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' } : {}),
      // A day: a reminder that arrives after that is noise.
      TTL: '86400',
      // Without this a push service may hold the message until the phone next
      // wakes on its own, which on a locked Android can be many minutes.
      Urgency: 'high',
    },
    body,
  };
}
