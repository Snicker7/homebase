-- Reminders for calendar events, and the evening look at tomorrow.

-- One row per reminder sent: the day the occurrence is on and the start it
-- went out for. A moved occurrence no longer matches, so it is reminded again
-- for its new time without anyone clearing anything.
create table public.event_reminders (
  event_id uuid not null references public.events(id) on delete cascade,
  day date not null,
  start time not null,
  primary key (event_id, day, start)
);

-- The server's own bookkeeping, like rock_nudges: no policy, no browser access.
alter table public.event_reminders enable row level security;
revoke all on public.event_reminders from anon, authenticated;

-- 'tomorrow' is the evening push that lists the next day's events.
alter table public.rock_nudges drop constraint rock_nudges_kind_check;
alter table public.rock_nudges add constraint rock_nudges_kind_check check (kind in ('roundup', 'planning', 'tomorrow'));
