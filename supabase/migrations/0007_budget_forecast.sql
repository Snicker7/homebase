-- Budget forecast: recurring charges still to come this month, income actually
-- received so far, and one row of totals per month. "Left this month" used to
-- subtract only money already gone, so a subscription or insurance charge late
-- in the month dropped it without warning.

-- A merchant is recurring when, over the last three complete months, it
-- charged in at least two of them, exactly once in each, and every charge sits
-- within 20% of the most recent one. Strict on purpose: a wrong row here makes
-- "left this month" wrong, so a missed bill is preferred over a false alarm.
-- Once-a-month rules out groceries and gas; the 20% band rules out bills that
-- swing.
create view public.recurring_upcoming as
  with win as (
    select this_month, day_of_month, days_in_month,
           (this_month - interval '3 months')::date as look_start,
           (this_month + interval '1 month')::date as next_month
      from public.pace_window
  ),
  -- Money out that the summary would count as spend: settled, live, and either
  -- unfiled or filed to a spend or wallet category. The bank's spelling of a
  -- merchant drifts in case and padding from month to month.
  charges as (
    select lower(btrim(t.merchant)) as key, btrim(t.merchant) as merchant,
           t.id, t.date, t.amount,
           date_trunc('month', t.date)::date as month
      from public.transactions t
      left join public.budget_categories c on c.id = t.category_id
     where t.removed_at is null
       and not t.pending
       and t.amount > 0
       and btrim(t.merchant) <> ''
       and (t.category_id is null or c.kind in ('spend', 'wallet'))
  ),
  past as (
    select ch.* from charges ch, win
     where ch.date >= win.look_start and ch.date < win.this_month
  ),
  latest as (
    select distinct on (key) key, merchant, amount, extract(day from date)::int as day
      from past
     order by key, date desc, id desc
  ),
  recurring as (
    select l.key, l.merchant, l.amount, l.day
      from latest l
      join past p on p.key = l.key
     group by l.key, l.merchant, l.amount, l.day
    having count(distinct p.month) >= 2
       and count(*) = count(distinct p.month)
       and bool_and(abs(p.amount - l.amount) <= 0.2 * l.amount)
  )
  -- A charge that usually lands on the 31st is due on the last day of a
  -- shorter month. Ten days past due with nothing settled reads as cancelled.
  -- A pending charge is not in "spent" yet either, so its merchant stays here
  -- until it posts.
  select r.merchant,
         r.amount::numeric(12,2) as amount,
         least(r.day, win.days_in_month) as expected_day
    from recurring r, win
   where win.day_of_month <= least(r.day, win.days_in_month) + 10
     and not exists (
       select 1 from charges ch
        where ch.key = r.key and ch.date >= win.this_month and ch.date < win.next_month);

-- month_summary gains the income actually filed this month and the recurring
-- total, and remaining now leaves room for charges that have not hit yet.
-- New columns go last: create or replace cannot reorder a view.
create or replace view public.month_summary as
  with income as (
    select case when win.months_in_window > 0
                then -coalesce(sum(m.total), 0) / win.months_in_window
                else 0 end as expected_raw
      from public.pace_window win
      left join public.monthly_actuals m
        on m.kind = 'income' and m.month >= win.window_start and m.month < win.this_month
     group by win.months_in_window
  ),
  received as (
    select -coalesce(sum(m.total), 0) as actual
      from public.pace_window win
      left join public.monthly_actuals m
        on m.kind = 'income' and m.month = win.this_month
  ),
  filed as (
    select coalesce(sum(m.total), 0) as spent
      from public.pace_window win
      left join public.monthly_actuals m
        on m.kind in ('spend', 'wallet') and m.month = win.this_month
  ),
  unfiled as (
    select coalesce(sum(t.amount), 0) as spent
      from public.pace_window win
      left join public.transactions t
        on t.category_id is null
       and t.removed_at is null
       and not t.pending
       and t.amount > 0
       and t.date >= win.this_month
       and t.date < (win.this_month + interval '1 month')::date
  ),
  upcoming as (
    select coalesce(sum(amount), 0) as total from public.recurring_upcoming
  )
  select income.expected_raw::numeric(12,2) as expected_income,
         filed.spent::numeric(12,2) as spent_filed,
         unfiled.spent::numeric(12,2) as spent_unfiled,
         (income.expected_raw - filed.spent - unfiled.spent - upcoming.total)::numeric(12,2) as remaining,
         win.months_in_window, win.day_of_month, win.days_in_month,
         received.actual::numeric(12,2) as actual_income,
         upcoming.total::numeric(12,2) as upcoming_recurring
    from public.pace_window win, income, received, filed, unfiled, upcoming;

-- One row per month that saw any money move. Expenses are cut the way
-- month_summary cuts them — filed spend and wallet categories plus unfiled
-- money out — so the current month's row agrees with the summary above it.
create view public.month_totals as
  with filed as (
    select month,
           -coalesce(sum(total) filter (where kind = 'income'), 0) as income,
           coalesce(sum(total) filter (where kind in ('spend', 'wallet')), 0) as expenses
      from public.monthly_actuals
     group by month
  ),
  unfiled as (
    select date_trunc('month', t.date)::date as month, sum(t.amount) as expenses
      from public.transactions t
     where t.category_id is null
       and t.removed_at is null
       and not t.pending
       and t.amount > 0
     group by date_trunc('month', t.date)
  )
  select month,
         coalesce(f.income, 0)::numeric(12,2) as income,
         (coalesce(f.expenses, 0) + coalesce(u.expenses, 0))::numeric(12,2) as expenses,
         (coalesce(f.income, 0) - coalesce(f.expenses, 0) - coalesce(u.expenses, 0))::numeric(12,2) as net
    from filed f
    full join unfiled u using (month);

revoke all on public.recurring_upcoming from anon;
revoke all on public.month_totals from anon;
grant select on public.recurring_upcoming to authenticated;
grant select on public.month_totals to authenticated;
