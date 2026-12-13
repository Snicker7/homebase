-- Web Push. One row per browser that has turned notifications on. The endpoint
-- is the push service's URL for that browser and is unique to it, so it is the
-- key: the same phone subscribing again, or a second person signing in on it,
-- replaces the row rather than adding one.
create table public.push_subscriptions (
  endpoint text primary key,
  person text not null references public.people(email) on delete cascade,
  -- The browser's public key and shared secret, base64url, used to encrypt
  -- each message so the push service cannot read it.
  p256dh text not null,
  auth text not null,
  label text not null default '',
  created_at timestamptz not null default now(),
  -- Last time the push service accepted a message for this browser.
  last_ok_at timestamptz
);
create index push_subscriptions_person on public.push_subscriptions (person);

-- No client policy at all, like plaid_items: anyone holding an endpoint and
-- its keys can send that phone a notification, so only the functions read it.
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
