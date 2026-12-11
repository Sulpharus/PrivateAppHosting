-- People's own AI keys (ADR 0037): only the proxy (service role) touches them, and calls made with
-- one never count against the shared budgets.
begin;
select plan(8);
select tests.reset();

select tests.create_user('mia@example.com', 'Mia') as mia \gset
insert into platform.apps (slug, name, description, kind, target, manifest, status)
  values ('wunsch', 'Wunsch', 'x', 'spa', 'cloudflare', '{}', 'online');

set local role service_role;
insert into platform.user_ai_keys (user_id, provider_id, ciphertext, last4)
  values (:'mia', 'google', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'abcd');
reset role;

select tests.login(:'mia');
select throws_ok($$select ciphertext from platform.user_ai_keys$$, '42501', null,
  'the owner cannot read their own key row');
select throws_ok($$delete from platform.user_ai_keys$$, '42501', null, 'nor change it');
select tests.logout();
select ok(not has_table_privilege('anon', 'platform.user_ai_keys', 'SELECT'), 'anon gets nothing');

set local role service_role;
select throws_ok(
  $$insert into platform.user_ai_keys (user_id, provider_id, ciphertext, last4)
    values ((select user_id from platform.user_ai_keys limit 1), 'Bad Id', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'abcd')$$,
  '23514', null, 'provider ids are checked');
select platform.ai_log_own(:'mia', 'wunsch', 'gemini-flash', 100, 20);
reset role;

select is((select count(*)::int from platform.ai_usage where own_key and cost_micro = 0 and status = 'settled'), 1,
  'a call with an own key is logged as settled at 0');
select is(platform.ai_spent_micro('user', :'mia'), 0::bigint, 'and does not count against the budget');
select ok(not has_function_privilege('authenticated', 'platform.ai_log_own(uuid, text, text, integer, integer)', 'EXECUTE'),
  'users cannot log usage themselves');
delete from auth.users where id = :'mia';
select is((select count(*)::int from platform.user_ai_keys), 0, 'the keys go with the person');

select * from finish();
rollback;
