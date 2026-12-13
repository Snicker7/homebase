// Rule changes (rule 11) and paused weeks: one parent proposes, the other
// decides. Each action is one transaction under the rock lock, so an approve
// and a withdraw sent at the same moment have one outcome. What the rules
// then mean for a week is rock_minimum in SQL and rulesForWeek in rocks.js;
// this file only moves proposals through their states.
import { addDays } from './recur.js';
import { weekStart } from './rocks.js';
import { locked, applyDue, household, MAX_WEEKS_AHEAD } from './rockdb.js';
import { ruleAlert, pauseAlert } from './rockalerts.js';

const refuse = (error) => ({ ok: false, error });
const CLOSED = 'that proposal is no longer open';
const NOT_YOURS = 'the other parent decides this one';

async function getChange(tx, id) {
  const [row] = await tx`select c.id, c.rock_id, c.minimum, c.target, c.status, c.proposed_by,
      to_char(c.effective_week, 'YYYY-MM-DD') as effective_week, r.name, r.minimum as now_minimum, r.target as now_target
    from rule_changes c join rocks r on r.id = c.rock_id where c.id = ${id}`;
  return row;
}

async function getPause(tx, id) {
  const [row] = await tx`select id, to_char(week, 'YYYY-MM-DD') as week, reason, status, proposed_by from week_pauses where id = ${id}`;
  return row;
}

/** ctx: { now: { day, minute }, user, alerts? }. Resolves to what the api sends back. */
export async function ruleAction(sql, action, v, ctx) {
  const { now, user } = ctx;
  const thisWeek = weekStart(now.day);
  return locked(sql, ctx, async (tx, alerts) => {
    await applyDue(tx, now.day);
    const home = await household(tx, user);

    if (action === 'rulePropose') {
      const [rock] = await tx`select id, name, minimum, target from rocks where id = ${v.rockId}`;
      if (!rock) return refuse('unknown rock');
      const [open] = await tx`select 1 from rule_changes where rock_id = ${rock.id} and status in ('proposed', 'approved')`;
      if (open) return refuse(rock.name + ' already has a change waiting. Decide or withdraw that one first.');
      if (rock.minimum === v.minimum && rock.target === v.target) return refuse('that is already the rule');
      // A minimum the usual week cannot reach would fail every week. For a
      // rock counted per person, the person with the fewest slots sets it.
      const [{ cap }] = await tx`select min(n)::int as cap from (select count(*) as n from rock_slots where rock_id = ${rock.id} group by person) s`;
      if (cap != null && v.minimum > cap) {
        return refuse(rock.name + ' has ' + cap + (cap === 1 ? ' slot' : ' slots') + ' a week, so its minimum cannot be more than ' + cap + '.');
      }
      const [row] = await tx`insert into rule_changes (rock_id, minimum, target, proposed_by)
        values (${rock.id}, ${v.minimum}, ${v.target}, ${user}) returning id`;
      alerts.push({ to: home.others, message: ruleAlert('proposed', { actor: home.actor, rock: rock.name, minimum: v.minimum, target: v.target }) });
      return { ok: true, id: row.id };
    }

    if (action === 'ruleDecide' || action === 'ruleWithdraw') {
      const c = await getChange(tx, v.id);
      if (!c) return refuse(CLOSED);
      const said = { actor: home.actor, rock: c.name, minimum: c.minimum, target: c.target };
      if (action === 'ruleDecide') {
        if (c.status !== 'proposed') return refuse(CLOSED);
        if (c.proposed_by === user) return refuse(NOT_YOURS);
        if (!v.approve) {
          await tx`update rule_changes set status = 'declined', decided_by = ${user}, decided_at = now() where id = ${c.id}`;
          alerts.push({ to: [c.proposed_by], message: ruleAlert('declined', said) });
          return { ok: true };
        }
        const effectiveWeek = addDays(thisWeek, 7);
        await tx`update rule_changes set status = 'approved', decided_by = ${user}, decided_at = now(), effective_week = ${effectiveWeek} where id = ${c.id}`;
        alerts.push({ to: [c.proposed_by], message: ruleAlert('approved', { ...said, effectiveWeek }) });
        return { ok: true, effectiveWeek };
      }
      if (c.status === 'proposed') {
        if (c.proposed_by !== user) return refuse('only the one who proposed it can withdraw it. Decline it instead.');
        await tx`update rule_changes set status = 'withdrawn' where id = ${c.id}`;
        return { ok: true };
      }
      if (c.status !== 'approved') return refuse(CLOSED);
      // Backing out leaves the rules as they are, so either parent may.
      await tx`update rule_changes set status = 'withdrawn' where id = ${c.id}`;
      alerts.push({ to: home.others, message: ruleAlert('withdrawn', { ...said, current: { minimum: c.now_minimum, target: c.now_target } }) });
      return { ok: true };
    }

    if (action === 'pausePropose') {
      if (v.week < thisWeek) return refuse('that week is over');
      if (v.week > addDays(thisWeek, 7 * MAX_WEEKS_AHEAD)) return refuse('that is further ahead than the calendar plans');
      const [open] = await tx`select status from week_pauses where week = ${v.week} and status in ('proposed', 'approved')`;
      if (open) return refuse(open.status === 'approved' ? 'that week is already paused' : 'that week already has a pause waiting');
      const [row] = await tx`insert into week_pauses (week, reason, proposed_by) values (${v.week}, ${v.reason}, ${user}) returning id`;
      alerts.push({ to: home.others, message: pauseAlert('proposed', { actor: home.actor, week: v.week, reason: v.reason }) });
      return { ok: true, id: row.id };
    }

    const p = await getPause(tx, v.id);
    if (!p) return refuse(CLOSED);
    const said = { actor: home.actor, week: p.week, reason: p.reason };
    if (action === 'pauseDecide') {
      if (p.status !== 'proposed') return refuse(CLOSED);
      if (p.proposed_by === user) return refuse(NOT_YOURS);
      if (v.approve && p.week < thisWeek) return refuse('that week is over');
      const status = v.approve ? 'approved' : 'declined';
      await tx`update week_pauses set status = ${status}, decided_by = ${user}, decided_at = now() where id = ${p.id}`;
      alerts.push({ to: [p.proposed_by], message: pauseAlert(status, said) });
      return { ok: true };
    }
    // pauseEnd
    if (p.status === 'proposed') {
      if (p.proposed_by !== user) return refuse('only the one who proposed it can withdraw it. Decline it instead.');
      await tx`update week_pauses set status = 'withdrawn' where id = ${p.id}`;
      return { ok: true };
    }
    if (p.status !== 'approved') return refuse(CLOSED);
    // Going back to the rules needs no second approval.
    await tx`update week_pauses set status = 'ended' where id = ${p.id}`;
    alerts.push({ to: home.others, message: pauseAlert('ended', said) });
    return { ok: true };
  });
}
