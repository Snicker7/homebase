begin;
select plan(19);

select has_view('public', 'recurring_upcoming', 'recurring_upcoming exists');
select has_view('public', 'month_totals', 'month_totals exists');

-- Running the node suite against this database leaves rows behind (see the
-- README), and the views below read every row in the month, not just this
-- file's. The whole file rolls back, so clearing first costs nothing and makes
-- the numbers below mean what they say.
delete from public.transactions;
delete from public.budget_categories;
delete from public.accounts;
delete from public.plaid_items;
delete from public.events;
delete from public.ledger;
delete from public.habit_state;
-- Rock slots and instances name people, and instances refuse a row-by-row
-- delete, so they are truncated before the people they point at can go.
truncate public.rock_instances, public.rock_weeks, public.rock_slots, public.rule_changes, public.week_pauses, public.rock_nudges;
delete from public.push_subscriptions;
delete from public.people;
delete from public.settings;

insert into public.people (email, name) values ('ann@x.com', 'Ann') on conflict do nothing;
insert into public.plaid_items (id, institution, access_token_id, linked_by)
  values ('item-f', 'Test Bank', gen_random_uuid(), 'ann@x.com');
insert into public.accounts (id, item_id, name) values ('acc-f', 'item-f', 'Checking');
insert into public.budget_categories (id, name, emoji, kind, wallet_owner) values
  ('bills', 'Bills', '🧾', 'spend', null),
  ('paycheck', 'Paycheck', '💵', 'income', null),
  ('wallet-ann', 'Ann''s wallet', '🌱', 'wallet', 'ann@x.com'),
  ('transfer', 'Transfer', '🔁', 'transfer', null)
  on conflict do nothing;

-- m(k) is the first of the month k months from this one, in Denver.
create function pg_temp.m(k int) returns date language sql as $$
  select (date_trunc('month', (now() at time zone 'America/Denver')) + make_interval(months => k))::date
$$;
-- The last day of that month.
create function pg_temp.eom(k int) returns date language sql as $$
  select (pg_temp.m(k + 1) - 1)
$$;

-- Each merchant is one case. Netflix is unfiled and spelled two ways; the
-- rest are filed. Days are offsets from the first, so +4 is the 5th.
insert into public.transactions (id, account_id, date, amount, merchant, pending, category_id) values
  -- steady, three months running, on the 5th
  ('n3', 'acc-f', pg_temp.m(-3) + 4, 15.49, 'Netflix',   false, null),
  ('n2', 'acc-f', pg_temp.m(-2) + 4, 15.49, 'Netflix',   false, null),
  ('n1', 'acc-f', pg_temp.m(-1) + 4, 15.49, 'NETFLIX ',  false, null),
  -- two of three months, a small rise, on the 28th
  ('s2', 'acc-f', pg_temp.m(-2) + 27, 300, 'State Farm', false, 'bills'),
  ('s1', 'acc-f', pg_temp.m(-1) + 27, 310, 'State Farm', false, 'bills'),
  -- twice in one month: shopping, not a bill
  ('c2', 'acc-f', pg_temp.m(-2) + 9,  45,  'Costco',     false, 'bills'),
  ('c1', 'acc-f', pg_temp.m(-1) + 9,  50,  'Costco',     false, 'bills'),
  ('cx', 'acc-f', pg_temp.m(-1) + 19, 60,  'Costco',     false, 'bills'),
  -- swings by more than 20%
  ('p2', 'acc-f', pg_temp.m(-2) + 14, 80,  'Power Co',   false, 'bills'),
  ('p1', 'acc-f', pg_temp.m(-1) + 14, 120, 'Power Co',   false, 'bills'),
  -- recurring, and already settled this month
  ('g2', 'acc-f', pg_temp.m(-2) + 24, 40,  'Gym',        false, 'wallet-ann'),
  ('g1', 'acc-f', pg_temp.m(-1) + 24, 40,  'Gym',        false, 'wallet-ann'),
  ('g0', 'acc-f', pg_temp.m(0),       40,  'Gym',        false, 'wallet-ann'),
  -- recurring, and only pending this month
  ('y2', 'acc-f', pg_temp.m(-2) + 24, 11,  'Spotify',    false, 'bills'),
  ('y1', 'acc-f', pg_temp.m(-1) + 24, 11,  'Spotify',    false, 'bills'),
  ('y0', 'acc-f', pg_temp.m(0),       11,  'Spotify',    true,  'bills'),
  -- steady, but a move between own accounts
  ('t2', 'acc-f', pg_temp.m(-2) + 24, 500, 'Card pay',   false, 'transfer'),
  ('t1', 'acc-f', pg_temp.m(-1) + 24, 500, 'Card pay',   false, 'transfer'),
  -- seen once
  ('o1', 'acc-f', pg_temp.m(-1) + 24, 99,  'Once',       false, 'bills'),
  -- always the last day of the month
  ('r2', 'acc-f', pg_temp.eom(-2),    1500,'Rent',       false, 'bills'),
  ('r1', 'acc-f', pg_temp.eom(-1),    1500,'Rent',       false, 'bills'),
  -- income, and a month that holds nothing but one unfiled charge
  ('i1', 'acc-f', pg_temp.m(-1) + 1,  -1000,'Payroll',   false, 'paycheck'),
  ('i0', 'acc-f', pg_temp.m(0),       -600, 'Payroll',   false, 'paycheck'),
  ('u5', 'acc-f', pg_temp.m(-5) + 2,  70,  'Old',        false, null);

-- Netflix is due on the 5th and drops out after the 15th, so what the view
-- should say depends on the day this file runs.
select is(
  (select count(*)::int from public.recurring_upcoming where lower(merchant) = 'netflix'),
  (select case when day_of_month <= 15 then 1 else 0 end from public.pace_window),
  'two spellings are one merchant, upcoming until 10 days past its day');
select is((select amount from public.recurring_upcoming where merchant = 'State Farm'), 310.00::numeric(12,2),
  'the amount is the most recent charge');
select is((select expected_day from public.recurring_upcoming where merchant = 'State Farm'), 28,
  'the expected day is the most recent charge''s day of month');
select is((select count(*)::int from public.recurring_upcoming where merchant = 'Costco'), 0,
  'a merchant that charges twice in a month is not recurring');
select is((select count(*)::int from public.recurring_upcoming where merchant = 'Power Co'), 0,
  'a charge that swings past 20% is not recurring');
select is((select count(*)::int from public.recurring_upcoming where merchant = 'Gym'), 0,
  'a charge already settled this month is not upcoming');
select is((select count(*)::int from public.recurring_upcoming where merchant = 'Spotify'), 1,
  'a pending charge leaves its merchant upcoming');
select is((select count(*)::int from public.recurring_upcoming where merchant = 'Card pay'), 0,
  'transfers are never forecast');
select is((select count(*)::int from public.recurring_upcoming where merchant = 'Once'), 0,
  'one month is not a pattern');
select is(
  (select expected_day from public.recurring_upcoming where merchant = 'Rent'),
  (select least(extract(day from pg_temp.eom(-1))::int, days_in_month) from public.pace_window),
  'a day past the end of this month reads as its last day');

select is((select actual_income from public.month_summary), 600.00::numeric(12,2),
  'actual income is this month''s filed income, as a positive number');
select is((select upcoming_recurring from public.month_summary),
  (select sum(amount)::numeric(12,2) from public.recurring_upcoming),
  'the summary carries the recurring total');
select is((select remaining from public.month_summary),
  (select (expected_income - spent_filed - spent_unfiled - upcoming_recurring)::numeric(12,2) from public.month_summary),
  'remaining leaves room for recurring charges still to come');

select results_eq(
  $$select income, expenses, net from public.month_totals where month = pg_temp.m(-5)$$,
  $$values (0.00::numeric(12,2), 70.00::numeric(12,2), (-70.00)::numeric(12,2))$$,
  'a month with only an unfiled charge still has a row');
-- 15.49 + 310 + 50 + 60 + 120 + 40 + 11 + 99 + 1500, and not the 500 transfer.
select results_eq(
  $$select income, expenses, net from public.month_totals where month = pg_temp.m(-1)$$,
  $$values (1000.00::numeric(12,2), 2205.49::numeric(12,2), (-1205.49)::numeric(12,2))$$,
  'a month totals filed and unfiled spend, skips transfers, and nets against income');

set local role anon;
select throws_ok('select * from public.recurring_upcoming', '42501', NULL, 'anon cannot read recurring_upcoming');
select throws_ok('select * from public.month_totals', '42501', NULL, 'anon cannot read month_totals');
reset role;

select * from finish();
rollback;
