begin;
select plan(20);

select has_table('public', 'rule_changes', 'rule_changes exists');
select has_table('public', 'week_pauses', 'week_pauses exists');
select has_column('public', 'rock_instances', 'reminded_for', 'instances remember what they were reminded for');

-- Truncate, not delete: the guard refuses to remove an instance row by row.
truncate public.rock_instances, public.rock_weeks, public.rock_slots, public.rule_changes, public.week_pauses, public.rock_nudges;
-- Other runs may have changed the rules; these tests assume the seeded ones.
update public.rocks set minimum = 5, target = 7 where id = 'dinners';
insert into public.people (email, name) values ('ann@x.com', 'Ann'), ('bo@x.com', 'Bo') on conflict do nothing;

-- Date night once a week (minimum 1), in two weeks.
insert into public.rock_slots (rock_id, person, weekday, time, minutes, title) values ('date-night', null, 5, '19:15', 165, 'Date night');
-- Dinners on five days: exactly at the minimum of 5.
insert into public.rock_slots (rock_id, person, weekday, time, minutes, title)
  select 'dinners', null, d, '16:45', 65, 'Dinner' from generate_series(1, 5) d;
select public.generate_rock_week('2026-12-14', '2026-12-14');
select public.generate_rock_week('2026-12-21', '2026-12-21');

create function pg_temp.del(p_rock text, p_day date) returns void language sql as $$
  update public.rock_instances set status = 'deleted' where rock_id = p_rock and day = p_day
$$;

/* ── proposals ─────────────────────────────────────────────────────────── */
insert into public.rule_changes (rock_id, minimum, target, proposed_by) values ('dinners', 4, 7, 'ann@x.com');
select throws_ok($$insert into public.rule_changes (rock_id, minimum, target, proposed_by) values ('dinners', 3, 7, 'bo@x.com')$$,
  '23505', NULL, 'one open proposal per rock');
select throws_ok($$update public.rule_changes set status = 'approved', decided_by = 'ann@x.com', decided_at = now(), effective_week = '2026-12-21' where rock_id = 'dinners'$$,
  '23514', NULL, 'nobody approves their own proposal');
select throws_ok($$update public.rule_changes set status = 'approved', decided_by = 'bo@x.com', decided_at = now() where rock_id = 'dinners'$$,
  '23514', NULL, 'an approval names the week it starts');
select throws_ok($$insert into public.rule_changes (rock_id, minimum, target, proposed_by) values ('outings', 4, 3, 'ann@x.com')$$,
  '23514', NULL, 'a target below the minimum is refused');

/* ── a week follows the rule in force for that week ────────────────────── */
select is(public.rock_minimum('dinners', '2026-12-21'), 5, 'a proposal changes nothing');
update public.rule_changes set status = 'approved', decided_by = 'bo@x.com', decided_at = now(), effective_week = '2026-12-21' where rock_id = 'dinners';
select is(public.rock_minimum('dinners', '2026-12-14'), 5, 'the week before keeps the current minimum');
select is(public.rock_minimum('dinners', '2026-12-21'), 4, 'the effective week uses the approved one at once');
select throws_ok($$select pg_temp.del('dinners', '2026-12-14')$$, 'P0001', NULL, 'this week is still at its minimum');
select lives_ok($$select pg_temp.del('dinners', '2026-12-21')$$, 'next week already allows the delete');

select is(public.apply_rule_changes('2026-12-20'), 0, 'nothing applies before its Monday');
select is(public.apply_rule_changes('2026-12-21'), 1, 'it applies on its Monday');
select is((select minimum from public.rocks where id = 'dinners'), 4, 'rocks holds the new minimum');
select is((select status from public.rule_changes where rock_id = 'dinners'), 'applied', 'and the change is marked applied');

/* ── paused weeks ──────────────────────────────────────────────────────── */
select throws_ok($$select pg_temp.del('date-night', '2026-12-18')$$, 'P0001', NULL, 'date night cannot be deleted in an ordinary week');
insert into public.week_pauses (week, reason, proposed_by) values ('2026-12-14', 'Flu', 'ann@x.com');
select throws_ok($$insert into public.week_pauses (week, proposed_by) values ('2026-12-14', 'bo@x.com')$$, '23505', NULL, 'one open pause per week');
update public.week_pauses set status = 'approved', decided_by = 'bo@x.com', decided_at = now() where week = '2026-12-14';
select lives_ok($$select pg_temp.del('date-night', '2026-12-18')$$, 'a paused week has no minimums');

/* ── who can touch it ──────────────────────────────────────────────────── */
set local role authenticated;
select throws_ok($$update public.week_pauses set status = 'approved'$$, '42501', NULL, 'a signed-in member cannot approve from the browser');
reset role;

select * from finish();
rollback;
