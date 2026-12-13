begin;
select plan(9);

insert into public.people (email, name) values ('member@x.com', 'Member') on conflict do nothing;
insert into public.plaid_items (id, institution, access_token_id, linked_by)
  values ('t-lock', 'Test Bank', gen_random_uuid(), 'member@x.com');

select is((select count(*)::int from information_schema.role_table_grants
  where table_schema = 'public' and grantee in ('anon', 'authenticated')
    and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')), 0,
  'no browser role may write to any table or view');

set local role authenticated;
set local request.jwt.claims to '{"email":"Member@x.com","role":"authenticated"}';
select throws_ok($$delete from public.bank_items where id = 't-lock'$$, '42501', NULL, 'a member cannot delete a bank through the view');
select throws_ok($$update public.bank_items set institution = 'x' where id = 't-lock'$$, '42501', NULL, 'nor rewrite one');
select throws_ok($$truncate public.transactions$$, '42501', NULL, 'nor empty a table');
select ok(public.is_member(), 'a listed email is a member, whatever its case');
select ok((select count(*) from public.people) > 0, 'a member reads');
select ok((select count(*) from public.bank_items where id = 't-lock') = 1, 'and still sees the banks');

set local request.jwt.claims to '{"email":"stranger@x.com","role":"authenticated"}';
select ok(not public.is_member(), 'an unlisted email is not');
select is((select count(*)::int from public.people) + (select count(*)::int from public.events) + (select count(*)::int from public.transactions), 0,
  'a signed-in session that is not a member reads nothing');
reset role;

select * from finish();
rollback;
