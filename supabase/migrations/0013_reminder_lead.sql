-- How long before an event its reminder goes out, in minutes. 0 is none.
-- An hour is what every event had before there was a choice.
alter table public.events add column remind int not null default 60 check (remind between 0 and 10080);

-- 'trouble' is the once-a-day push that says a scheduled job failed.
alter table public.rock_nudges drop constraint rock_nudges_kind_check;
alter table public.rock_nudges add constraint rock_nudges_kind_check check (kind in ('roundup', 'planning', 'tomorrow', 'trouble'));
