-- Closes what the December 2026 audit found.

-- 1. Browsers only read. Supabase grants every new table and view full
-- rights to anon and authenticated, and row-level security does not cover a
-- view: bank_items is a plain view over plaid_items, so a signed-in browser
-- could delete a linked bank, and its accounts and transactions with it,
-- through the view. Nor does it cover TRUNCATE on a table. Every write right
-- goes, on everything here now and on whatever a later migration creates.
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke insert, update, delete, truncate, references, trigger on tables from anon, authenticated;

-- 2. Being signed in is not being a member. The allowlist was checked only
-- when an account was created, so an account whose email later changed, or
-- whose row left people, kept reading everything.
create function public.is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.people where email = lower(auth.jwt() ->> 'email'));
$$;
revoke all on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated;

-- Every read policy said "any signed-in session"; each now says "a member".
do $$
declare p record;
begin
  for p in select tablename, policyname from pg_policies
    where schemaname = 'public' and cmd = 'SELECT' and qual = 'true'
  loop
    execute format('alter policy %I on public.%I using (public.is_member())', p.policyname, p.tablename);
  end loop;
end $$;

-- An account cannot change its email to one that is not on the list.
drop trigger if exists enforce_allowlist on auth.users;
create trigger enforce_allowlist
  before insert or update of email on auth.users
  for each row execute function public.enforce_allowlist();
