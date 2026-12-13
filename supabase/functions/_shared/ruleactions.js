// Input checks for rule changes and paused weeks. Pure. Whether a proposal is
// allowed (one open at a time, not your own to approve) needs the database
// and lives in ruledb.js.
import { validateWeek } from './rockactions.js';

export const RULE_ACTIONS = ['rulePropose', 'ruleDecide', 'ruleWithdraw', 'pausePropose', 'pauseDecide', 'pauseEnd'];

const MAX_PER_WEEK = 21;
const MAX_REASON = 200;

const whole = (v) => (typeof v === 'number' || /^\d+$/.test(String(v ?? '').trim()) ? Number(v) : NaN);

export function validateRulePropose(p) {
  const rockId = String(p.rockId || '').trim();
  if (!rockId) return { error: 'rock required' };
  const minimum = whole(p.minimum);
  const target = whole(p.target);
  if (!Number.isInteger(minimum) || !Number.isInteger(target)) return { error: 'minimum and target are whole numbers' };
  if (minimum < 1) return { error: 'a minimum is at least 1' };
  if (target < minimum) return { error: 'the target cannot be below the minimum' };
  if (target > MAX_PER_WEEK) return { error: 'that is more than a week holds' };
  return { rockId, minimum, target };
}

export function validateProposalId(p) {
  const id = String(p.id || '').trim();
  return /^[0-9a-f-]{36}$/i.test(id) ? { id } : { error: 'unknown proposal' };
}

export function validateDecide(p) {
  const v = validateProposalId(p);
  if (v.error) return v;
  if (typeof p.approve !== 'boolean') return { error: 'approve or decline' };
  return { id: v.id, approve: p.approve };
}

export function validatePausePropose(p) {
  const w = validateWeek(p);
  if (w.error) return w;
  const reason = String(p.reason || '').trim();
  if (reason.length > MAX_REASON) return { error: 'keep the reason under ' + MAX_REASON + ' characters' };
  return { week: w.week, reason };
}
