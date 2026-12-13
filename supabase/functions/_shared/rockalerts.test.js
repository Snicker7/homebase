import test from 'node:test';
import assert from 'node:assert';
import { clock12, whenLabel, changeAlert, makeupAlert, ruleAlert, pauseAlert, reminderPush, roundupPush, planningPush } from './rockalerts.js';

test('clock12 reads the way a person says it', () => {
  assert.strictEqual(clock12('06:00'), '6:00 AM');
  assert.strictEqual(clock12('12:00'), '12:00 PM');
  assert.strictEqual(clock12('19:15'), '7:15 PM');
  assert.strictEqual(clock12('00:30'), '12:30 AM');
  assert.strictEqual(whenLabel('2026-12-19', '19:15'), 'Sat 19, 7:15 PM');
});

const moved = { kind: 'moved', title: 'Date night', day: '2026-12-19', time: '19:15' };

test('changeAlert for one rock says what happened to it and where it is now', () => {
  assert.deepStrictEqual(changeAlert('Sam', [moved]),
    { title: 'Sam moved Date night', body: 'Now Sat 19, 7:15 PM', url: '#/calendar/day/2026-12-19' });
  assert.deepStrictEqual(changeAlert('Sam', [{ kind: 'deleted', title: 'Family outing', day: '2026-12-17', time: '15:15' }]),
    { title: 'Sam deleted Family outing', body: 'Was Thu 17, 3:15 PM', url: '#/calendar/day/2026-12-17' });
  assert.strictEqual(changeAlert('Sam', [{ kind: 'added', title: 'Gym', day: '2026-12-19', time: '06:00' }]).body, 'Sat 19, 6:00 AM');
});

test('changeAlert folds several rocks into one notification', () => {
  const many = [
    { kind: 'moved', title: 'Dinner', day: '2026-12-22', time: '12:00' },
    { kind: 'moved', title: 'Gym', day: '2026-12-15', time: '06:00' },
    { kind: 'deleted', title: 'Date night', day: '2026-12-18', time: '19:15' },
    { kind: 'moved', title: 'Dinner', day: '2026-12-29', time: '12:00' },
  ];
  assert.deepStrictEqual(changeAlert('Sam', many), {
    title: 'Sam changed 4 rocks',
    body: 'Moved 3, deleted 1: Dinner, Gym, Date night +1 more',
    url: '#/calendar/day/2026-12-15',
  });
  assert.strictEqual(changeAlert('Sam', []), null, 'a save that touched no rock says nothing');
});

test('makeupAlert names whose count it is', () => {
  assert.deepStrictEqual(makeupAlert({ rock: 'Workouts', who: 'Sierra', count: 3, minimum: 4, week: '2026-12-14' }),
    { title: 'Workouts needs a make-up', body: 'Sierra is at 3, minimum 4, this week.', url: '#/calendar/rocks/2026-12-14' });
  assert.strictEqual(makeupAlert({ rock: 'Dinners at home', who: '', count: 4, minimum: 5, week: '2026-12-14' }).body, 'You are at 4, minimum 5, this week.');
});

test('ruleAlert covers the life of a proposal', () => {
  const p = { actor: 'Sam', rock: 'Workouts', minimum: 3, target: 6, effectiveWeek: '2026-12-21', current: { minimum: 4, target: 6 } };
  assert.deepStrictEqual(ruleAlert('proposed', p), { title: 'Sam proposes Workouts: minimum 3, target 6', body: 'Tap to approve or decline.', url: '#/calendar/rules' });
  assert.strictEqual(ruleAlert('approved', p).body, 'Starts Monday Dec 21.');
  assert.strictEqual(ruleAlert('declined', p).title, 'Sam declined Workouts: minimum 3, target 6');
  assert.strictEqual(ruleAlert('withdrawn', p).body, 'The rule stays at minimum 4, target 6.');
});

test('pauseAlert names the week and carries the reason', () => {
  assert.deepStrictEqual(pauseAlert('proposed', { actor: 'Sam', week: '2026-12-21', reason: 'Flying to Ohio' }),
    { title: 'Sam proposes pausing Dec 21 – 27', body: 'Flying to Ohio', url: '#/calendar/rules' });
  assert.strictEqual(pauseAlert('proposed', { actor: 'Sam', week: '2026-12-21', reason: '' }).body, 'Tap to approve or decline.');
  assert.strictEqual(pauseAlert('ended', { actor: 'Sam', week: '2026-12-28' }).title, 'Sam ended the pause for Dec 28 – Jan 3');
  assert.strictEqual(pauseAlert('approved', { actor: 'Bo', week: '2026-12-21' }).url, '#/calendar/rocks/2026-12-21');
});

test('timed pushes', () => {
  const gym = { title: 'Gym', time: '06:00', day: '2026-12-16', week: '2026-12-14' };
  assert.deepStrictEqual(reminderPush(gym), { title: 'Gym', body: 'Starts at 6:00 AM', url: '#/calendar/day/2026-12-16' });
  assert.strictEqual(roundupPush([]), null);
  assert.strictEqual(roundupPush([gym]).title, '1 rock needs a check-in');
  const four = roundupPush([gym, { ...gym, title: 'Outing' }, { ...gym, title: 'Dinner' }, { ...gym, title: 'Date night' }]);
  assert.deepStrictEqual([four.title, four.body], ['4 rocks need a check-in', 'Gym, Outing, Dinner +1 more']);
  assert.strictEqual(planningPush('2026-12-21').url, '#/calendar/week/2026-12-21');
});
