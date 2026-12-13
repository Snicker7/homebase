import test from 'node:test';
import assert from 'node:assert';
import { RULE_ACTIONS, validateRulePropose, validateProposalId, validateDecide, validatePausePropose } from './ruleactions.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('validateRulePropose takes a whole-number pair with the target at or above the minimum', () => {
  assert.deepStrictEqual(validateRulePropose({ rockId: 'workouts', minimum: '3', target: 6 }), { rockId: 'workouts', minimum: 3, target: 6 });
  assert.ok(validateRulePropose({ minimum: 3, target: 6 }).error);
  assert.ok(validateRulePropose({ rockId: 'w', minimum: 0, target: 6 }).error, 'a rock with no minimum is not a rock');
  assert.ok(validateRulePropose({ rockId: 'w', minimum: 4, target: 3 }).error);
  assert.ok(validateRulePropose({ rockId: 'w', minimum: 1.5, target: 3 }).error);
  assert.ok(validateRulePropose({ rockId: 'w', minimum: '', target: 3 }).error);
  assert.ok(validateRulePropose({ rockId: 'w', minimum: 1, target: 99 }).error);
});

test('validateDecide needs a real id and a plain yes or no', () => {
  assert.deepStrictEqual(validateDecide({ id: ID, approve: false }), { id: ID, approve: false });
  assert.ok(validateDecide({ id: ID }).error);
  assert.ok(validateDecide({ id: ID, approve: 'yes' }).error);
  assert.ok(validateProposalId({ id: "x' or 1=1" }).error);
});

test('validatePausePropose needs a Monday and a short reason', () => {
  assert.deepStrictEqual(validatePausePropose({ week: '2026-12-21', reason: ' Flying to Ohio ' }), { week: '2026-12-21', reason: 'Flying to Ohio' });
  assert.deepStrictEqual(validatePausePropose({ week: '2026-12-21' }), { week: '2026-12-21', reason: '' });
  assert.ok(validatePausePropose({ week: '2026-12-22' }).error);
  assert.ok(validatePausePropose({ week: '2026-12-21', reason: 'x'.repeat(201) }).error);
  assert.strictEqual(RULE_ACTIONS.length, 6);
});
