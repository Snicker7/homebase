import test from 'node:test';
import assert from 'node:assert';
import { ROCK_ACTIONS, validateSlot, validateSlotId, validateCover, validateWho, validateWeek, validateCheckIn, validateMove, validateAdd, validateResolutions } from './rockactions.js';

test('ROCK_ACTIONS lists the eight actions api routes here', () => {
  assert.deepStrictEqual(ROCK_ACTIONS, ['rockWeek', 'rockCheckIn', 'rockMove', 'rockDelete', 'rockAdd', 'rockCover', 'slotSave', 'slotDelete']);
});

test('validateSlot: a rock, a weekday, a time that ends by midnight, and a name', () => {
  const ok = (more) => ({ rockId: 'magic-night', person: 'Sam@x.com', weekday: 1, time: '16:30', minutes: 240, title: ' Game night ', ...more });
  assert.deepStrictEqual(validateSlot(ok()), { id: null, rockId: 'magic-night', person: 'sam@x.com', weekday: 1, time: '16:30', minutes: 240, title: 'Game night' });
  assert.strictEqual(validateSlot(ok({ id: '7', person: '' })).id, 7);
  assert.strictEqual(validateSlot(ok({ person: '' })).person, null);
  for (const bad of [{ rockId: '' }, { weekday: 8 }, { time: '25:00' }, { minutes: 0 }, { time: '22:00', minutes: 180 }, { title: ' ' }, { id: 'x' }, { person: 'the dog' }]) {
    assert.ok(validateSlot(ok(bad)).error, JSON.stringify(bad));
  }
  assert.deepStrictEqual(validateSlotId({ id: '3' }), { id: 3 });
  assert.ok(validateSlotId({ id: 'x' }).error);
});

test('validateCover: one of you, or blank for both', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepStrictEqual(validateCover({ id, person: 'Sam@X.com' }), { id, person: 'sam@x.com' });
  assert.deepStrictEqual(validateCover({ id, person: '' }), { id, person: null });
  assert.ok(validateCover({ id, person: 'the dog' }).error);
  assert.ok(validateCover({ person: 'sam@x.com' }).error);
});

test('validateWho: blank is both, an email is lowercased, anything else is refused', () => {
  assert.deepStrictEqual(validateWho(null), { who: null });
  assert.deepStrictEqual(validateWho(''), { who: null });
  assert.deepStrictEqual(validateWho(' Sam@X.com '), { who: 'sam@x.com' });
  assert.deepStrictEqual(validateWho('Sam'), { error: 'who must be one of you, or both' });
});

test('validateWeek wants a real Monday', () => {
  assert.deepStrictEqual(validateWeek({ week: '2026-12-14' }), { week: '2026-12-14' });
  assert.deepStrictEqual(validateWeek({ week: '2026-12-15' }), { error: 'a week starts on a Monday' });
  assert.deepStrictEqual(validateWeek({ week: '2026-02-30' }), { error: 'a week starts on a Monday' });
  assert.deepStrictEqual(validateWeek({}), { error: 'a week starts on a Monday' });
});

test('validateCheckIn takes done or missed and nothing else', () => {
  assert.deepStrictEqual(validateCheckIn({ id: 'a', status: 'done' }), { id: 'a', status: 'done' });
  assert.deepStrictEqual(validateCheckIn({ id: 'a', status: 'missed' }), { id: 'a', status: 'missed' });
  assert.deepStrictEqual(validateCheckIn({ id: 'a', status: 'deleted' }), { error: 'a check-in is done or missed' });
  assert.deepStrictEqual(validateCheckIn({ status: 'done' }), { error: 'rock required' });
});

test('validateMove needs a real day and a clock time', () => {
  assert.deepStrictEqual(validateMove({ id: 'a', day: '2026-12-16', time: '12:00:00' }), { id: 'a', day: '2026-12-16', time: '12:00' });
  assert.deepStrictEqual(validateMove({ id: 'a', day: '2026-13-01', time: '12:00' }), { error: 'date must be a real YYYY-MM-DD date' });
  assert.deepStrictEqual(validateMove({ id: 'a', day: '2026-12-16', time: '25:00' }), { error: 'time must be HH:MM' });
});

test('validateAdd carries the rock, the person and the slot', () => {
  assert.deepStrictEqual(validateAdd({ rockId: 'workouts', person: 'Sam@x.com', day: '2026-12-16', time: '06:00' }),
    { rockId: 'workouts', person: 'sam@x.com', day: '2026-12-16', time: '06:00' });
  assert.deepStrictEqual(validateAdd({ rockId: 'dinners', day: '2026-12-16', time: '16:45' }),
    { rockId: 'dinners', person: null, day: '2026-12-16', time: '16:45' });
  assert.deepStrictEqual(validateAdd({ day: '2026-12-16', time: '16:45' }), { error: 'rock required' });
});

test('validateResolutions: a move or a delete per rock, each rock once', () => {
  assert.deepStrictEqual(validateResolutions(undefined), { resolutions: [] });
  assert.deepStrictEqual(validateResolutions([{ id: 'a', delete: true }, { id: 'b', day: '2026-12-16', time: '12:00' }]),
    { resolutions: [{ id: 'a', delete: true }, { id: 'b', day: '2026-12-16', time: '12:00' }] });
  assert.deepStrictEqual(validateResolutions([{ id: 'a', delete: true }, { id: 'a', delete: true }]), { error: 'one decision per rock' });
  assert.deepStrictEqual(validateResolutions([{ id: 'a' }]), { error: 'date must be a real YYYY-MM-DD date' });
  assert.deepStrictEqual(validateResolutions('nope'), { error: 'too many rocks to resolve in one save' });
  // "delete" has to be exactly true; a truthy string is a malformed move.
  assert.deepStrictEqual(validateResolutions([{ id: 'a', delete: 'yes' }]), { error: 'date must be a real YYYY-MM-DD date' });
});
