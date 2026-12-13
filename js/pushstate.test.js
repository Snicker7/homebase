import test from 'node:test';
import assert from 'node:assert';
import { pushState, isIos, keyBytes, samsungNote } from './pushstate.js';

const able = { hasWorker: true, hasPush: true, hasNotification: true, ios: false, standalone: false, permission: 'default', subscribed: false };

test('pushState sends an iPhone in a Safari tab to the Home Screen first', () => {
  assert.strictEqual(pushState({ ...able, ios: true, hasPush: false, hasNotification: false }), 'needs-install');
});

test('pushState lets an installed iPhone through', () => {
  assert.strictEqual(pushState({ ...able, ios: true, standalone: true }), 'off');
});

test('pushState calls a browser with no push unsupported', () => {
  assert.strictEqual(pushState({ ...able, hasPush: false }), 'unsupported');
  assert.strictEqual(pushState({ ...able, hasWorker: false }), 'unsupported');
  assert.strictEqual(pushState({ ...able, hasNotification: false }), 'unsupported');
  // An installed iPhone too old for web push lands here, not on "install it".
  assert.strictEqual(pushState({ ...able, ios: true, standalone: true, hasPush: false }), 'unsupported');
});

test('pushState reports a refusal as blocked, even with a subscription left over', () => {
  assert.strictEqual(pushState({ ...able, permission: 'denied', subscribed: true }), 'blocked');
});

test('pushState is on only with both permission and a subscription', () => {
  assert.strictEqual(pushState({ ...able, permission: 'granted', subscribed: true }), 'on');
  assert.strictEqual(pushState({ ...able, permission: 'granted', subscribed: false }), 'off');
  assert.strictEqual(pushState({ ...able, permission: 'default', subscribed: true }), 'off');
});

test('isIos spots an iPhone, and an iPad pretending to be a Mac', () => {
  assert.strictEqual(isIos({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 }), true);
  assert.strictEqual(isIos({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 }), true);
  assert.strictEqual(isIos({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 }), false);
  assert.strictEqual(isIos({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', maxTouchPoints: 5 }), false);
  assert.strictEqual(isIos(undefined), false);
});

test('keyBytes decodes a base64url key', () => {
  assert.deepStrictEqual(keyBytes('-_8A'), new Uint8Array([251, 255, 0]));
  assert.strictEqual(keyBytes('').length, 0);
});

test('samsungNote warns Samsung browser and no one else', () => {
  const samsung = { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 SamsungBrowser/31.0 Chrome/148.0.0.0 Mobile Safari/537.36' };
  const chrome = { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36' };
  assert.match(samsungNote(samsung, true), /^Notifications do not arrive/);
  assert.match(samsungNote(samsung, false), /^Notifications work here in a Samsung browser tab/);
  assert.strictEqual(samsungNote(chrome, true), '');
  assert.strictEqual(samsungNote(null, false), '');
});
