-- The AI models the proxy calls (Verwaltung → KI-Proxy): admins read and change them with a recent
-- sign-in; nobody else sees or changes them.
begin;
select plan(25);
select tests.reset();

select tests.create_user('admin@example.com', 'Admin') as admin_id \gset
select tests.create_user('user@example.com', 'User') as user_id \gset
update platform.profiles set role = 'admin' where user_id = :'admin_id';

select tests.login(:'user_id');
select is((select count(*)::int from platform.ai_models), 0, 'a user does not see the models');
update platform.ai_models set model_id = 'evil-model' where alias = 'claude-haiku';

select tests.login(:'admin_id');
select is((select count(*)::int from platform.ai_models), 4, 'the admin sees all four aliases');
select is((select model_id from platform.ai_models where alias = 'claude-haiku'), 'claude-haiku-5-5',
  'a user''s update changed nothing');
update platform.ai_models set model_id = 'claude-haiku-6', input_eur_per_mtok = 0.2
  where alias = 'claude-haiku';
select is((select updated_by from platform.ai_models where alias = 'claude-haiku'), :'admin_id'::uuid,
  'the admin changes a model and is recorded');

select tests.login(:'admin_id', 3600);
select throws_ok(
  $$update platform.ai_models set model_id = 'claude-haiku-7' where alias = 'claude-haiku'$$,
  '42501', null, 'a change needs a recent sign-in');

select tests.login(:'admin_id');
select throws_ok(
  $$update platform.ai_models set effort = 'low' where alias = 'gemini-flash'$$,
  '23514', null, 'effort is only for Claude models');
select throws_ok(
  $$update platform.ai_models set model_id = 'Bad Model!' where alias = 'gemini-pro'$$,
  '23514', null, 'model ids are checked');

select throws_ok(
  $$update platform.ai_models set input_eur_per_mtok = 0 where alias = 'gemini-pro'$$,
  '23514', null, 'a price of 0 would switch the budgets off');
select throws_ok(
  $$insert into platform.ai_models (alias, model_id, input_eur_per_mtok, output_eur_per_mtok)
    values ('gemini-flash', 'x-model', 1, 1)$$,
  '42501', null, 'the admin cannot add aliases');
delete from platform.ai_models;
select is((select count(*)::int from platform.ai_models), 4, 'the built-in aliases cannot be deleted');

-- ADR 0036: providers and aliases of the admin's own.
insert into platform.ai_providers (id, name, base_url, secret_name)
  values ('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', 'AI_KEY_OPENROUTER');
select is((select count(*)::int from platform.ai_providers), 1, 'the admin adds a provider');
select throws_ok(
  $$insert into platform.ai_providers (id, name, base_url, secret_name)
    values ('plain', 'Plain', 'http://example.com/v1', 'AI_KEY_PLAIN')$$,
  '23514', null, 'a provider must use https');
select throws_ok(
  $$insert into platform.ai_providers (id, name, base_url, secret_name)
    values ('ip', 'Ip', 'https://10.0.0.5/v1', 'AI_KEY_IP')$$,
  '23514', null, 'a provider cannot be an IP address');
select throws_ok(
  $$insert into platform.ai_providers (id, name, base_url, secret_name)
    values ('hex', 'Hex', 'https://0x7f.0.0.1/v1', 'AI_KEY_HEX')$$,
  '23514', null, 'a provider cannot be an IP written in hex');
select throws_ok(
  $$insert into platform.ai_providers (id, name, base_url, secret_name)
    values ('loc', 'Loc', 'https://db.internal/v1', 'AI_KEY_LOC')$$,
  '23514', null, 'a provider cannot be an internal name');
select throws_ok(
  $$insert into platform.ai_providers (id, name, base_url, secret_name)
    values ('steal', 'Steal', 'https://example.com/v1', 'SUPABASE_SECRET_KEY')$$,
  '23514', null, 'a provider can only name AI_KEY_ secrets');
select throws_ok(
  $$insert into platform.ai_providers (id, name, base_url, secret_name)
    values ('google', 'G', 'https://example.com/v1', 'AI_KEY_G')$$,
  '23514', null, 'the built-in provider names are taken');

insert into platform.ai_models (alias, model_id, input_eur_per_mtok, output_eur_per_mtok, provider_id, tier)
  values ('free', 'meta-llama/llama-3.3-70b-instruct:free', 0.01, 0.01, 'openrouter', 'free');
insert into platform.ai_models (alias, model_id, input_eur_per_mtok, output_eur_per_mtok, provider_id, tier,
  fallback_alias) values ('cheap', 'deepseek/deepseek-chat', 0.3, 1, 'openrouter', 'cheap', 'free');
select is((select fallback_alias from platform.ai_models where alias = 'cheap'), 'free',
  'an alias can name a fallback');
select throws_ok(
  $$insert into platform.ai_models (alias, model_id, input_eur_per_mtok, output_eur_per_mtok)
    values ('noprovider', 'x-model', 1, 1)$$,
  '23514', null, 'an own alias needs a provider');
select throws_ok(
  $$update platform.ai_models set fallback_alias = 'free' where alias = 'free'$$,
  '23514', null, 'an alias is not its own fallback');
select throws_ok(
  $$update platform.ai_models set provider_id = 'openrouter' where alias = 'gemini-pro'$$,
  '23514', null, 'a built-in alias keeps its own provider');
select throws_ok($$delete from platform.ai_providers where id = 'openrouter'$$, '23503', null,
  'a provider in use cannot be deleted');
delete from platform.ai_models where alias in ('cheap', 'free');
select is((select count(*)::int from platform.ai_models), 4, 'the admin deletes aliases of their own');

select tests.login(:'user_id');
select is((select count(*)::int from platform.ai_providers), 0, 'a user does not see the providers');
select tests.logout();
select ok(not has_table_privilege('anon', 'platform.ai_models', 'SELECT')
  and not has_table_privilege('anon', 'platform.ai_providers', 'SELECT'), 'anon gets nothing');

select * from finish();
rollback;
