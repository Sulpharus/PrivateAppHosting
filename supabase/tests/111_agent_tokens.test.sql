-- Personal tokens for agents (ADR 0035): the secret is shown once and only its hash is stored, a
-- token never exceeds its owner, and creating or changing one needs a recent sign-in.
begin;
select plan(32);
select tests.reset();

select tests.create_user('mia@example.com', 'Mia') as mia \gset
select tests.create_user('ole@example.com', 'Ole') as ole \gset
select tests.create_user('ada@example.com', 'Ada') as ada \gset
update platform.profiles set role = 'user' where user_id in (:'mia', :'ole');
update platform.profiles set role = 'trusted' where user_id = :'ada';
insert into platform.apps (slug, name, description, kind, target, manifest, status) values
  ('sculta', 'Sculta', 'x', 'static', 'cloudflare', '{}', 'online'),
  ('wunsch', 'Wunsch', 'x', 'spa', 'cloudflare', '{}', 'online');
insert into platform.app_grants (user_id, app_slug) values
  (:'mia', 'sculta'), (:'mia', 'wunsch'), (:'ole', 'wunsch'), (:'ada', 'sculta');

select tests.login(:'mia');
select token as secret, id as token_id
  from platform.agent_token_create('Claude', '{"apps":[{"slug":"sculta","mode":"write"}],"builder":false}') \gset
select ok(:'secret' like 'mnk\_%', 'the secret starts with mnk_');
select is(length(:'secret'), 47, 'and has 32 random bytes as base64url');
select is((select count(*)::int from platform.agent_tokens), 1, 'the owner sees the token');
select is((select last4 from platform.agent_tokens), right(:'secret', 4), 'with the last four characters');
select throws_ok($$select token_hash from platform.agent_tokens$$, '42501', null, 'but never the hash');

select tests.logout();
select is((select token_hash from platform.agent_tokens where id = :'token_id'),
  sha256(convert_to(:'secret', 'UTF8')), 'only the SHA-256 of the secret is stored');
select tests.login(:'ole');
select is((select count(*)::int from platform.agent_tokens), 0, 'another person sees nothing');
select throws_ok(format($$select platform.agent_token_revoke(%L)$$, :'token_id'), 'P0002', null,
  'and cannot revoke it');

select tests.login(:'mia');
select throws_ok($$select platform.agent_token_create('x', '{"apps":[{"slug":"nope","mode":"read"}]}')$$,
  '42501', null, 'a token cannot name an app the person may not open');
select throws_ok($$select platform.agent_token_create('x', '{"apps":[{"slug":"sculta","mode":"admin"}]}')$$,
  '22023', null, 'a mode must be read or write');
select throws_ok($$select platform.agent_token_create('x', '{"apps":[],"builder":true}')$$,
  '42501', null, 'builder tools are not for plain users');
select throws_ok($$select platform.agent_token_create('', '{"apps":[]}')$$, '22023', null, 'a token needs a name');
select tests.login(:'mia', 3600);
select throws_ok($$select platform.agent_token_create('x', '{"apps":[]}')$$, '42501', null,
  'creating a token needs a recent sign-in');
select throws_ok(format($$select platform.agent_token_set_scope(%L, '{"apps":[]}')$$, :'token_id'),
  '42501', null, 'so does changing its scope');

-- What the MCP Worker sees.
select tests.logout();
select is((select (scope -> 'apps' -> 0 ->> 'slug') from platform.agent_token_verify(sha256(convert_to(:'secret', 'UTF8')), 'claude.ai')),
  'sculta', 'verify returns the owner''s scope');
select is((select user_id from platform.agent_token_verify(sha256(convert_to(:'secret', 'UTF8')))), :'mia'::uuid,
  'and the owner');
select is((select last_used_client from platform.agent_tokens where id = :'token_id'), 'claude.ai', 'use is stamped');
delete from platform.app_grants where user_id = :'mia' and app_slug = 'sculta';
select is((select jsonb_array_length(scope -> 'apps') from platform.agent_token_verify(sha256(convert_to(:'secret', 'UTF8')))),
  0, 'a token loses an app when its owner loses the grant');
select is((select count(*)::int from platform.agent_token_verify(sha256(convert_to('mnk_wrong', 'UTF8')))), 0,
  'an unknown secret gets nothing');

update platform.agent_tokens set expires_at = now() - interval '1 minute' where id = :'token_id';
select is((select count(*)::int from platform.agent_token_verify(sha256(convert_to(:'secret', 'UTF8')))), 0,
  'an expired token gets nothing');
update platform.agent_tokens set expires_at = null where id = :'token_id';

select tests.login(:'mia');
select platform.agent_token_revoke(:'token_id');
select tests.logout();
select is((select count(*)::int from platform.agent_token_verify(sha256(convert_to(:'secret', 'UTF8')))), 0,
  'a revoked token gets nothing');
select is((select count(*)::int from platform.audit_log where action like 'agent_token.%'), 2,
  'creating and revoking are audited');

select tests.login(:'ada');
select lives_ok($$select platform.agent_token_create('Builder', '{"apps":[{"slug":"sculta","mode":"read"}],"builder":true}')$$,
  'a trusted user may ask for builder tools');
select tests.logout();
-- Changing a scope, limits, and a demoted owner.
select tests.login(:'mia');
select id as t2 from platform.agent_token_create('Second', '{"apps":[{"slug":"wunsch","mode":"read"}]}') \gset
select lives_ok(format($$select platform.agent_token_set_scope(%L, '{"apps":[{"slug":"wunsch","mode":"write"}]}')$$, :'t2'),
  'the owner may change the scope');
select is((select scope -> 'apps' -> 0 ->> 'mode' from platform.agent_tokens where id = :'t2'), 'write', 'and it sticks');
select throws_ok($$select platform.agent_token_create('x', '{"apps":[{"slug":"wunsch","mode":"read"},{"slug":"wunsch","mode":"write"}]}')$$,
  '22023', null, 'an app may appear once in a scope');
select throws_ok($$select platform.agent_token_create('x', '{"apps":[]}', now() - interval '1 day')$$,
  '22023', null, 'an expiry in the past is refused');
select tests.login(:'ole');
select throws_ok(format($$select platform.agent_token_set_scope(%L, '{"apps":[]}')$$, :'t2'), 'P0002', null,
  'another person cannot change it');
select tests.login(:'mia');
select platform.agent_token_create('t' || g, '{"apps":[]}') from generate_series(1, 19) g;
select throws_ok($$select platform.agent_token_create('one too many', '{"apps":[]}')$$, '53400', null,
  'a person may hold at most twenty valid tokens');
select tests.logout();
select tests.login(:'ada');
select token as ada_secret from platform.agent_token_create('Builder2', '{"apps":[],"builder":true}') \gset
select tests.logout();
select is((select (scope ->> 'builder')::boolean from platform.agent_token_verify(sha256(convert_to(:'ada_secret', 'UTF8')))),
  true, 'a trusted owner keeps builder tools');
update platform.profiles set role = 'user' where user_id = :'ada';
select is((select coalesce((scope ->> 'builder')::boolean, false) from platform.agent_token_verify(sha256(convert_to(:'ada_secret', 'UTF8')))),
  false, 'a demoted owner loses them');
select ok(not has_function_privilege('anon', 'platform.agent_token_create(text, jsonb, timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'platform.agent_token_verify(bytea, text)', 'EXECUTE'),
  'anon cannot create tokens and users cannot verify them');

select * from finish();
rollback;
