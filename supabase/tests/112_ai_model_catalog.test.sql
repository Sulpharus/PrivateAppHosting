-- The models a provider lists (filled by the AI proxy): only admins read them, nobody but the
-- proxy writes them, and they go away with their provider.
begin;
select plan(9);
select tests.reset();

select tests.create_user('admin@example.com', 'Admin') as admin_id \gset
select tests.create_user('user@example.com', 'User') as user_id \gset
update platform.profiles set role = 'admin' where user_id = :'admin_id';

select tests.login(:'admin_id');
insert into platform.ai_providers (id, name, base_url, secret_name)
  values ('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', 'AI_KEY_OPENROUTER');
select tests.logout();
set local role service_role;
insert into platform.ai_model_catalog (provider_id, model_id, name, input_per_mtok, output_per_mtok, free)
  values ('openrouter', 'vendor/model-a:free', 'Model A', 0, 0, true),
         ('openrouter', 'vendor/model-b', 'Model B', 1.5, 6, false),
         ('openrouter', 'vendor/model-c', null, null, null, false);
update platform.ai_providers set last_sync_at = now(), last_sync_error = null where id = 'openrouter';
reset role;

select tests.login(:'admin_id');
select is((select count(*)::int from platform.ai_model_catalog), 3, 'the admin sees the catalog');
select is((select last_sync_at is not null from platform.ai_providers where id = 'openrouter'), true,
  'and when it was last pulled');
select throws_ok(
  $$insert into platform.ai_model_catalog (provider_id, model_id) values ('openrouter', 'x-model')$$,
  '42501', null, 'the admin cannot write it');
select throws_ok(
  $$update platform.ai_providers set last_sync_error = 'x' where id = 'openrouter'$$,
  '42501', null, 'nor the sync state');

select tests.login(:'user_id');
select is((select count(*)::int from platform.ai_model_catalog), 0, 'a user sees nothing');

select tests.logout();
select ok(not has_table_privilege('anon', 'platform.ai_model_catalog', 'SELECT'), 'anon gets nothing');

set local role service_role;
select throws_ok(
  $$insert into platform.ai_model_catalog (provider_id, model_id, input_per_mtok) values ('openrouter', 'x-model', -1)$$,
  '23514', null, 'a negative price is refused');
select throws_ok(
  $$insert into platform.ai_model_catalog (provider_id, model_id) values ('openrouter', 'Bad Model!')$$,
  '23514', null, 'model ids are checked');
reset role;
delete from platform.ai_providers where id = 'openrouter';
select is((select count(*)::int from platform.ai_model_catalog), 0, 'the catalog goes with its provider');

select * from finish();
rollback;
