import test from 'node:test';
import assert from 'node:assert';
import { generateVapidKeys, vapidHeader, encryptPayload, buildPushRequest, deriveContentKeys, b64url, unb64url } from './webpush.js';

const subtle = globalThis.crypto.subtle;
const ENDPOINT = 'https://web.push.apple.com/abc123';

// A phone: the key pair and secret a browser makes when it subscribes.
async function phone() {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const auth = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return { pair, pub, auth, sub: { endpoint: ENDPOINT, p256dh: b64url(pub), auth: b64url(auth) } };
}

// What the phone does with a delivered body, per RFC 8291.
async function open(ph, body) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const peer = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: peer }, ph.pair.privateKey, 256));
  const { cek, nonce } = await deriveContentKeys({ secret, auth: ph.auth, uaPublic: ph.pub, asPublic, salt });
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, body.slice(21 + idlen)));
  return plain;
}

test('b64url round-trips bytes without padding or url-unsafe characters', () => {
  const bytes = new Uint8Array([251, 255, 254, 0, 1]);
  const text = b64url(bytes);
  assert.doesNotMatch(text, /[+/=]/);
  assert.deepStrictEqual(unb64url(text), bytes);
});

test('vapidHeader signs a token the public key verifies, bound to the push service', async () => {
  const keys = await generateVapidKeys();
  const now = Date.UTC(2026, 11, 13, 12);
  const header = await vapidHeader({ endpoint: ENDPOINT, subject: 'https://homebase.samnichols.dev', ...keys, now });
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert.ok(m, header);
  assert.strictEqual(m[4], keys.publicKey);
  const claims = JSON.parse(new TextDecoder().decode(unb64url(m[2])));
  assert.deepStrictEqual(claims, {
    aud: 'https://web.push.apple.com',
    exp: now / 1000 + 12 * 3600,
    sub: 'https://homebase.samnichols.dev',
  });
  const pub = await subtle.importKey('raw', unb64url(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, unb64url(m[3]), new TextEncoder().encode(m[1] + '.' + m[2]));
  assert.strictEqual(ok, true);
});

test('encryptPayload writes the aes128gcm header and a body only the phone can open', async () => {
  const ph = await phone();
  const message = new TextEncoder().encode('{"title":"Today"}');
  const body = await encryptPayload(ph.sub, message);
  assert.strictEqual(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096, 'record size');
  assert.strictEqual(body[20], 65, 'key length');
  const plain = await open(ph, body);
  assert.strictEqual(plain[plain.length - 1], 2, 'last-record delimiter');
  assert.deepStrictEqual(plain.slice(0, -1), message);
});

test('encryptPayload uses a fresh key and salt each time', async () => {
  const ph = await phone();
  const message = new TextEncoder().encode('same');
  const a = await encryptPayload(ph.sub, message);
  const b = await encryptPayload(ph.sub, message);
  assert.notDeepStrictEqual(a, b);
});

test('encryptPayload refuses malformed keys and a message past one record', async () => {
  const ph = await phone();
  await assert.rejects(encryptPayload({ ...ph.sub, auth: b64url(new Uint8Array(4)) }, new Uint8Array(1)), /malformed/);
  await assert.rejects(encryptPayload(ph.sub, new Uint8Array(4000)), /too long/);
});

test('buildPushRequest carries the headers a push service requires', async () => {
  const ph = await phone();
  const keys = await generateVapidKeys();
  const req = await buildPushRequest(ph.sub, { title: 'Today', body: 'Dinner', url: '#/calendar' },
    { subject: 'https://homebase.samnichols.dev', ...keys }, Date.now());
  assert.strictEqual(req.url, ENDPOINT);
  assert.strictEqual(req.headers['Content-Encoding'], 'aes128gcm');
  assert.strictEqual(req.headers.TTL, '86400');
  assert.strictEqual(req.headers.Urgency, 'high');
  assert.match(req.headers.Authorization, /^vapid t=/);
  const plain = await open(ph, req.body);
  assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(plain.slice(0, -1))), { title: 'Today', body: 'Dinner', url: '#/calendar' });
});
