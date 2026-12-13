-- Piece 3 of rocks: reminders, the rule-change approval of rule 11, and paused
-- weeks. The question "what is this rock's minimum for this week" gets one
-- answer here, rock_minimum, and the delete guard asks it.

-- The start a reminder was last sent for. A moved rock no longer matches, so
-- it is reminded again for its new time without anyone clearing anything.
alter table public.rock_instances add column reminded_for timestamp;

-- The once-a-day pushes that belong to a person, not a rock.
create table public.rock_nudges (
  kind text not null check (kind in ('roundup', 'planning')),
  day date not null,
  person text not null references public.people(email) on delete cascade,
  primary key (kind, day, person)
);

create table public.rule_changes (
  id uuid primary key default gen_random_uuid(),
  rock_id text not null references public.rocks(id) on delete cascade,
  minimum int not null check (minimum >= 1),
  target int not null,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'declined', 'withdrawn', 'applied')),
  proposed_by text not null references public.people(email),
  proposed_at timestamptz not null default now(),
  decided_by text references public.people(email),
  decided_at timestamptz,
  -- The first week the new pair governs. Set on approval.
  effective_week date check (effective_week is null or extract(isodow from effective_week) = 1),
  check (target >= minimum),
  -- Rule 11: nobody approves their own proposal.
  check (decided_by is null or decided_by <> proposed_by),
  check (status not in ('approved', 'applied') or (decided_by is not null and effective_week is not null))
);
-- One open question per rock at a time.
create unique index rule_changes_open on public.rule_changes (rock_id) where status in ('proposed', 'approved');

create table public.week_pauses (
  id uuid primary key default gen_random_uuid(),
  week date not null check (extract(isodow from week) = 1),
  reason text not null default '' check (length(reason) <= 200),
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'declined', 'withdrawn', 'ended')),
  proposed_by text not null references public.people(email),
  proposed_at timestamptz not null default now(),
  decided_by text references public.people(email),
  decided_at timestamptz,
  check (decided_by is null or decided_by <> proposed_by),
  check (status not in ('approved', 'ended') or decided_by is not null)
);
create unique index week_pauses_open on public.week_pauses (week) where status in ('proposed', 'approved');

-- A paused week has no minimums. Otherwise an approved change governs every
-- week from its effective week on, starting the moment it is approved, so
-- next week can be planned against next week's rule. rulesForWeek in rocks.js
-- gives the same answer to the api function and the browser.
create function public.rock_minimum(p_rock text, p_week date) returns int
  language sql stable as $$
  select case
    when exists (select 1 from public.week_pauses p where p.week = p_week and p.status = 'approved') then 0
    else coalesce(
      (select c.minimum from public.rule_changes c
        where c.rock_id = p_rock and c.status = 'approved' and c.effective_week <= p_week),
      (select r.minimum from public.rocks r where r.id = p_rock))
  end
$$;

-- Copies each approved change whose week has come into rocks. Weeks already
-- look the rule up through rock_minimum, so when this runs changes nothing a
-- person can see; it keeps rocks as the current rule.
create function public.apply_rule_changes(p_today date) returns int
  language plpgsql as $$
declare
  c record;
  n int := 0;
begin
  for c in select * from public.rule_changes
            where status = 'approved' and effective_week <= p_today
            order by decided_at
  loop
    -- One statement, so the target >= minimum check sees the pair together.
    update public.rocks set minimum = c.minimum, target = c.target where id = c.rock_id;
    update public.rule_changes set status = 'applied' where id = c.id;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.rock_instances_guard() returns trigger
  language plpgsql as $$
declare
  r public.rocks;
  least_allowed int;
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
    least_allowed := public.rock_minimum(old.rock_id, old.week);
    select count(*) into remaining
      from public.rock_instances i
     where i.rock_id = old.rock_id and i.week = old.week
       and i.person is not distinct from old.person
       and i.status in ('scheduled', 'done')
       and i.id <> old.id;
    if remaining < least_allowed then
      -- The message is shown to the person as it stands.
      raise exception '% is at its minimum of % this week. Move it instead.', r.name, least_allowed
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

alter table public.rock_nudges enable row level security;
alter table public.rule_changes enable row level security;
alter table public.week_pauses enable row level security;

-- Signed-in members read proposals and pauses; every write goes through the
-- api function. rock_nudges is the server's own bookkeeping and has no policy.
create policy members_read_rule_changes on public.rule_changes for select to authenticated using (true);
create policy members_read_week_pauses on public.week_pauses for select to authenticated using (true);

revoke all on public.rock_nudges, public.rule_changes, public.week_pauses from anon;
revoke all on public.rock_nudges from authenticated;
revoke insert, update, delete, truncate on public.rule_changes, public.week_pauses from authenticated;
revoke all on function public.rock_minimum(text, date) from public, anon, authenticated;
revoke all on function public.apply_rule_changes(date) from public, anon, authenticated;
