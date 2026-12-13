-- Rocks: the weekly commitments the calendar protects. A rock has a minimum
-- and a target per week; its instances can be moved within their week, and
-- deleted only while the week stays at or above the minimum. That last rule
-- lives in a trigger here, so no handler can skip it.

create table public.rocks (
  id text primary key,
  name text not null,
  emoji text not null default '',
  -- 'shared': one count for the household. 'each': one count per person.
  counted text not null check (counted in ('shared', 'each')),
  minimum int not null check (minimum >= 1),
  target int not null,
  sort int not null default 100,
  check (target >= minimum)
);

-- The usual week. One row is one weekday; a week's instances are copied from
-- these exactly once.
create table public.rock_slots (
  id serial primary key,
  rock_id text not null references public.rocks(id) on delete cascade,
  -- Null means both parents.
  person text references public.people(email),
  weekday int not null check (weekday between 1 and 7),
  time time not null,
  minutes int not null check (minutes between 1 and 1440),
  title text not null check (length(title) between 1 and 200)
);

-- A week that has been generated. Its presence is what stops a deleted or
-- moved instance from being created again.
create table public.rock_weeks (
  week date primary key check (extract(isodow from week) = 1),
  generated_at timestamptz not null default now()
);

create table public.rock_instances (
  id uuid primary key default gen_random_uuid(),
  rock_id text not null references public.rocks(id),
  person text references public.people(email),
  -- The Monday of the week this instance counts toward.
  week date not null check (extract(isodow from week) = 1),
  day date not null,
  time time not null,
  minutes int not null check (minutes between 1 and 1440),
  title text not null check (length(title) between 1 and 200),
  status text not null default 'scheduled' check (status in ('scheduled', 'done', 'missed', 'deleted')),
  -- Null for a make-up or any other instance added by hand.
  slot_id int references public.rock_slots(id) on delete set null,
  updated_by text references public.people(email),
  updated_at timestamptz not null default now(),
  -- Moving is within the week, and nothing here runs past midnight: the week
  -- an instance counts toward must be the week it happens in.
  check (day >= week and day <= week + 6),
  check (extract(hour from time) * 60 + extract(minute from time) + minutes <= 1440)
);
create index rock_instances_week on public.rock_instances (week);

-- Rules 6 and 7. An instance counts toward its week while it is scheduled or
-- done; deleting one is refused when the rest would fall below the minimum.
-- A miss is allowed to go below: that is rule 10's business, not this one's.
create function public.rock_instances_guard() returns trigger
  language plpgsql as $$
declare
  r public.rocks;
  remaining int;
begin
  if tg_op = 'DELETE' then
    raise exception 'rock instances are never removed, only marked deleted';
  end if;
  if new.rock_id <> old.rock_id or new.week <> old.week or new.person is distinct from old.person then
    raise exception 'a rock instance keeps its rock, its week and its person';
  end if;
  if old.status = 'deleted' and new.status <> 'deleted' then
    raise exception 'a deleted rock instance stays deleted';
  end if;
  if new.status = 'deleted' and old.status <> 'deleted' then
    select * into r from public.rocks where id = old.rock_id;
    select count(*) into remaining
      from public.rock_instances i
     where i.rock_id = old.rock_id and i.week = old.week
       and i.person is not distinct from old.person
       and i.status in ('scheduled', 'done')
       and i.id <> old.id;
    if remaining < r.minimum then
      -- The message is shown to the person as it stands.
      raise exception '% is at its minimum of % this week. Move it instead.', r.name, r.minimum
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

create trigger rock_instances_guard
  before update or delete on public.rock_instances
  for each row execute function public.rock_instances_guard();

-- Copy the slots into one week, once. p_from is the first day to create
-- instances for, so a week first generated on a Thursday starts on Thursday
-- rather than opening with three days of rocks nobody can check in. With no
-- slots loaded yet it does nothing at all, and leaves the week ungenerated.
create function public.generate_rock_week(p_week date, p_from date) returns int
  language plpgsql as $$
declare
  made int;
begin
  if extract(isodow from p_week) <> 1 then
    raise exception 'a week starts on a Monday';
  end if;
  if not exists (select 1 from public.rock_slots) then
    return 0;
  end if;
  insert into public.rock_weeks (week) values (p_week) on conflict do nothing;
  if not found then
    return 0;
  end if;
  insert into public.rock_instances (rock_id, person, week, day, time, minutes, title, slot_id)
    select s.rock_id, s.person, p_week, p_week + (s.weekday - 1), s.time, s.minutes, s.title, s.id
      from public.rock_slots s
     where p_week + (s.weekday - 1) >= p_from;
  get diagnostics made = row_count;
  return made;
end $$;

-- Events learn who they are for, so Sierra's workout and Sam's school run can
-- share 7:30 without being a conflict. Null means both, which is what every
-- existing event becomes.
alter table public.events add column who text references public.people(email);

-- A quiet category shows in the week and day views but stays out of the
-- agenda, the month grid and the morning message: the daily routine would
-- bury everything else there.
alter table public.event_categories add column quiet boolean not null default false;

insert into public.event_categories (id, name, color, sort, quiet) values
  ('routine', 'Routine', '#8d9bb5', 65, true)
  on conflict (id) do update set quiet = true;

insert into public.rocks (id, name, emoji, counted, minimum, target, sort) values
  ('dinners',        'Dinners at home', '🍽️', 'shared', 5, 7, 10),
  ('workouts',       'Workouts',        '💪', 'each',   4, 6, 20),
  ('outings',        'Family outings',  '🌳', 'shared', 3, 5, 30),
  ('date-night',     'Date night',      '🕯️', 'shared', 1, 1, 40),
  ('creative-block', 'Creative block',  '🎨', 'each',   1, 1, 50),
  ('magic-night',    'Magic night',     '🃏', 'each',   1, 1, 60)
  on conflict do nothing;

alter table public.rocks enable row level security;
alter table public.rock_slots enable row level security;
alter table public.rock_weeks enable row level security;
alter table public.rock_instances enable row level security;

-- Signed-in members read; every write goes through the api function.
create policy members_read_rocks on public.rocks for select to authenticated using (true);
create policy members_read_rock_slots on public.rock_slots for select to authenticated using (true);
create policy members_read_rock_weeks on public.rock_weeks for select to authenticated using (true);
create policy members_read_rock_instances on public.rock_instances for select to authenticated using (true);

-- The week view and the event editor name each parent. wallet_month already
-- shows both names and emails to a signed-in member, so this exposes nothing
-- new; it just lets the browser read them directly.
create policy members_read_people on public.people for select to authenticated using (true);
grant select on public.people to authenticated;

revoke all on public.rocks, public.rock_slots, public.rock_weeks, public.rock_instances from anon;
revoke insert, update, delete, truncate on public.rocks, public.rock_slots, public.rock_weeks, public.rock_instances from authenticated;
revoke all on function public.generate_rock_week(date, date) from public, anon, authenticated;
