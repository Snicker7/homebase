-- supabase/rocks-game-night.sql
-- Run once in the Supabase SQL editor. Adds Sam's game night, Mondays
-- 4:30–8:30 PM, as a second slot of the magic-night rock: either night meets
-- the rock's minimum of one a week. Monday's outing and dinner stay as they
-- are and overlap it: a shared rock cannot yet belong to one parent for a
-- day. Running it twice does nothing the second time.
-- Not a migration, for the reason rocks-schedule.sql gives.
do $$
declare
  sam text := (select email from public.people where name = 'Sam');
  today date := (now() at time zone 'America/Denver')::date;
  slot int;
begin
  if sam is null then
    raise exception 'people needs a row named Sam';
  end if;
  if exists (select 1 from public.rock_slots where rock_id = 'magic-night' and weekday = 1) then
    raise notice 'game night is already in the usual week; nothing changed';
    return;
  end if;

  update public.rocks set name = 'Game or magic night' where id = 'magic-night';

  insert into public.rock_slots (rock_id, person, weekday, time, minutes, title)
    values ('magic-night', sam, 1, '16:30', 240, 'Game night') returning id into slot;
  -- Weeks already copied from the usual week do not see a new slot, so the
  -- Mondays still to come in them get theirs here.
  insert into public.rock_instances (rock_id, person, week, day, time, minutes, title, slot_id)
    select 'magic-night', sam, w.week, w.week, '16:30', 240, 'Game night', slot
      from public.rock_weeks w where w.week >= today;
end $$;

select s.weekday, s.time, s.minutes, s.title, p.name as who
  from public.rock_slots s left join public.people p on p.email = s.person
  where s.weekday = 1 order by s.time;
