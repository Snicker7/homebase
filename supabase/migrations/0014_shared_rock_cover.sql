-- One parent can cover a shared rock. Until now a shared rock's instances
-- were all for both parents, so when one of them had game night the outing
-- and dinner under it could only overlap. An instance or a slot of a shared
-- rock may now name one parent: it sits in that parent's lane alone and
-- still counts toward the household's one count.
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
  select * into r from public.rocks where id = old.rock_id;
  if new.rock_id <> old.rock_id or new.week <> old.week then
    raise exception 'a rock instance keeps its rock and its week';
  end if;
  -- A shared rock can pass to one parent and back; an `each` rock is its
  -- person's own.
  if new.person is distinct from old.person and r.counted <> 'shared' then
    raise exception 'a rock instance keeps its person';
  end if;
  if old.status = 'deleted' and new.status <> 'deleted' then
    raise exception 'a deleted rock instance stays deleted';
  end if;
  if new.status = 'deleted' and old.status <> 'deleted' then
    least_allowed := public.rock_minimum(old.rock_id, old.week);
    select count(*) into remaining
      from public.rock_instances i
     where i.rock_id = old.rock_id and i.week = old.week
       and (r.counted = 'shared' or i.person is not distinct from old.person)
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
