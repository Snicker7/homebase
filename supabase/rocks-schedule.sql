-- supabase/rocks-schedule.sql
-- The family's usual week: the rock slots and the routine around them. Run
-- once, after migration 0009, the way seed.sql is run:
--   psql "$DB_URL" -f supabase/rocks-schedule.sql
-- Not a migration: it is this household's schedule, not the schema. Running
-- it twice does nothing the second time.
--
-- Source: docs/superpowers/specs/2026-12-13-rocks-design.md, appendix.
-- Weekdays are 1 (Monday) to 7 (Sunday). Times are America/Denver.

do $$
declare
  sam text := (select email from public.people where name = 'Sam');
  sierra text := (select email from public.people where name = 'Sierra');
  today date := (now() at time zone 'America/Denver')::date;
  monday date := date_trunc('week', (now() at time zone 'America/Denver'))::date;
  r record;
begin
  if sam is null or sierra is null then
    raise exception 'people needs a row named Sam and a row named Sierra';
  end if;
  if exists (select 1 from public.rock_slots) then
    raise notice 'rock_slots already has rows; nothing loaded';
    return;
  end if;

  -- Rock slots: 27 rows, every rock at its target.
  insert into public.rock_slots (rock_id, person, weekday, time, minutes, title)
    select 'workouts', sam, d, '06:00'::time, 60, 'Gym' from generate_series(1, 6) d
    union all
    select 'workouts', sierra, d, '07:30', 45, 'Home workout' from generate_series(1, 6) d
    union all
    select 'outings', null::text, d, '15:15', 90, 'School pickup, then family outing' from generate_series(1, 4) d
    union all
    select 'outings', null, 6, '14:30', 120, 'Family outing'
    union all
    select 'dinners', null, d, '16:45', 65, 'Cook and eat dinner at home' from generate_series(1, 7) d
    union all
    select 'magic-night', sam, 2, '19:00', 180, 'Magic night'
    union all
    select 'date-night', null, 5, '19:15', 165, 'Date night, at home until there is a sitter'
    union all
    select 'creative-block', sierra, 6, '09:00', 120, 'Creative block';

  -- The routine: weekly events in the quiet Routine category. Each starts on
  -- its first weekday of this week, which a weekly rule has to include.
  for r in
    select * from (values
      ('School run with both kids, then toddler time', sam,    '07:30'::time,  45, array[1,2,3,4,5]),
      ('Work, long shift',                             sam,    '08:30',       210, array[1,2,3,4]),
      ('Toddler time',                                 sierra, '08:30',       210, array[1,2,3,4]),
      ('Work, long shift',                             sierra, '08:30',       210, array[5]),
      ('Toddler time',                                 sam,    '08:30',       210, array[5]),
      ('Lunch together',                               null,   '12:00',        30, array[1,2,3,4,5]),
      ('Work during nap',                              sam,    '12:30',       120, array[1,2,3,4,5]),
      ('Work during nap',                              sierra, '12:30',       120, array[1,2,3,4,5]),
      ('Work',                                         sierra, '14:30',        45, array[1,2,3,4]),
      ('Toddler time',                                 sam,    '14:30',        45, array[1,2,3,4]),
      ('Work',                                         sam,    '14:30',        45, array[5]),
      ('Toddler time',                                 sierra, '14:30',        45, array[5]),
      ('School pickup, then play at home',             null,   '15:15',        90, array[5]),
      ('Ten-minute pickup with a timer and music',     null,   '17:50',        10, array[1,2,3,4,5,6,7]),
      ('Bedtime routine',                              null,   '18:00',        60, array[1,2,3,4,5,6,7]),
      ('Overflow work',                                sam,    '19:00',       120, array[1]),
      ('Overflow work',                                sam,    '19:00',       150, array[3]),
      ('Outing with both kids',                        sam,    '09:00',       120, array[6]),
      ('Meal plan and groceries',                      null,   '09:00',        90, array[7]),
      ('Extended family visit, optional, two-hour cap', null,  '14:30',       120, array[7]),
      ('Plan the week: meals and calendar',            null,   '19:00',        20, array[7])
    ) as t(title, who, time, minutes, days)
  loop
    insert into public.events (title, category_id, day, time, minutes, repeat, who, created_by)
    values (r.title, 'routine', monday + (r.days[1] - 1), r.time, r.minutes,
            jsonb_build_object('freq', 'weekly', 'days', to_jsonb(r.days)), r.who, sam);
  end loop;

  -- This week from today on, and all of next week. The hourly dispatch keeps
  -- the following weeks coming.
  perform public.generate_rock_week(monday, today);
  perform public.generate_rock_week(monday + 7, monday + 7);
end $$;

select (select count(*) from public.rock_slots) as rock_slots,
       (select count(*) from public.events where category_id = 'routine') as routine_events,
       (select count(*) from public.rock_instances) as rock_instances;
