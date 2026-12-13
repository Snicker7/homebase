begin;
select plan(22);

select has_table('public', 'rock_instances', 'rock_instances exists');
select has_column('public', 'events', 'who', 'events carry who they are for');
select is((select quiet from public.event_categories where id = 'routine'), true, 'the Routine category is quiet');
select is((select count(*)::int from public.rocks), 6, 'six rocks are seeded');

-- The whole file rolls back, so clearing first costs nothing and makes the
-- counts below mean what they say.
-- Truncate, not delete: the guard refuses to remove an instance row by row.
truncate public.rock_instances, public.rock_weeks, public.rock_slots, public.rule_changes, public.week_pauses, public.rock_nudges;

insert into public.people (email, name) values ('ann@x.com', 'Ann'), ('bo@x.com', 'Bo') on conflict do nothing;

/* ── generating a week ─────────────────────────────────────────────────── */
select is(public.generate_rock_week('2026-12-14', '2026-12-14'), 0, 'with no slots, nothing is generated');
select is((select count(*)::int from public.rock_weeks), 0, 'and the week is left ungenerated');

-- Dinners every day (minimum 5); workouts for Ann on six days and Bo on four
-- (minimum 4 each).
insert into public.rock_slots (rock_id, person, weekday, time, minutes, title)
  select 'dinners', null, d, '16:45', 65, 'Dinner' from generate_series(1, 7) d;
insert into public.rock_slots (rock_id, person, weekday, time, minutes, title)
  select 'workouts', 'ann@x.com', d, '06:00', 60, 'Gym' from generate_series(1, 6) d;
insert into public.rock_slots (rock_id, person, weekday, time, minutes, title)
  select 'workouts', 'bo@x.com', d, '07:30', 45, 'Home workout' from generate_series(1, 4) d;

select throws_ok($$select public.generate_rock_week('2026-12-15', '2026-12-15')$$, 'P0001', 'a week starts on a Monday', 'a week must be a Monday');
select is(public.generate_rock_week('2026-12-14', '2026-12-14'), 17, 'a whole week copies every slot');
select is(public.generate_rock_week('2026-12-14', '2026-12-14'), 0, 'a second call creates nothing');
-- Thursday on: dinners Thu–Sun (4), Ann Thu–Sat (3), Bo Thu (1).
select is(public.generate_rock_week('2026-12-21', '2026-12-24'), 8, 'a week first generated midweek starts that day');

/* ── the minimum ───────────────────────────────────────────────────────── */
create function pg_temp.del(p_rock text, p_person text, p_day date) returns void language sql as $$
  update public.rock_instances set status = 'deleted'
   where rock_id = p_rock and person is not distinct from p_person and day = p_day
$$;

select lives_ok($$select pg_temp.del('dinners', null, '2026-12-14')$$, 'seven dinners: the first delete leaves six');
select lives_ok($$select pg_temp.del('dinners', null, '2026-12-15')$$, 'the second leaves five, the minimum');
select throws_ok($$select pg_temp.del('dinners', null, '2026-12-16')$$, 'P0001',
  'Dinners at home is at its minimum of 5 this week. Move it instead.', 'the third would leave four and is refused');

-- A miss is not a delete: it may take the week below the minimum.
select lives_ok($$update public.rock_instances set status = 'missed' where rock_id = 'dinners' and day = '2026-12-16'$$,
  'a miss is allowed to go below the minimum');
select throws_ok($$select pg_temp.del('dinners', null, '2026-12-17')$$, 'P0001', NULL, 'and after it no delete is possible');
-- Done counts the same as scheduled.
select lives_ok($$update public.rock_instances set status = 'done' where rock_id = 'workouts' and person = 'ann@x.com' and day = '2026-12-14'$$,
  'a check-in is an ordinary update');

-- Each person has their own count: Bo sits at four and cannot delete, while
-- Ann's six leave her room.
select throws_ok($$select pg_temp.del('workouts', 'bo@x.com', '2026-12-14')$$, 'P0001', NULL, 'Bo at the minimum cannot delete');
select lives_ok($$select pg_temp.del('workouts', 'ann@x.com', '2026-12-15')$$, 'Ann above it can');

/* ── what never changes ────────────────────────────────────────────────── */
select throws_ok($$update public.rock_instances set week = '2026-12-21', day = '2026-12-21' where rock_id = 'dinners' and day = '2026-12-18'$$,
  'P0001', 'a rock instance keeps its rock, its week and its person', 'an instance cannot leave its week');
select throws_ok($$delete from public.rock_instances where rock_id = 'dinners' and day = '2026-12-18'$$,
  'P0001', 'rock instances are never removed, only marked deleted', 'rows are never physically deleted');

/* ── who can touch it ──────────────────────────────────────────────────── */
set local role authenticated;
select throws_ok($$update public.rock_instances set status = 'deleted'$$, '42501', NULL, 'a signed-in member cannot write from the browser');
reset role;
set local role anon;
select throws_ok('select * from public.rock_instances', '42501', NULL, 'anon cannot read rocks');
reset role;

select * from finish();
rollback;
