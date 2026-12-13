begin;
select plan(4);

select has_table('public', 'push_subscriptions', 'push_subscriptions exists');
select col_is_pk('public', 'push_subscriptions', 'endpoint', 'the endpoint is the key, so one browser is one row');

set local role anon;
select throws_ok('select * from public.push_subscriptions', '42501', NULL, 'anon cannot read subscriptions');
reset role;
set local role authenticated;
select throws_ok('select * from public.push_subscriptions', '42501', NULL, 'a signed-in member cannot read them either');
reset role;

select * from finish();
rollback;
