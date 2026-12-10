-- ADR 0035: personal tokens for agents (the MCP server at mcp.<domain>).
-- A person creates a token with a name and a scope (which apps, read or write, builder tools).
-- The secret is generated here, returned once and never stored: only its SHA-256 is kept.
-- Creating or changing a token needs the second factor (mfa_ok) and a recent sign-in, so a token
-- is as strong as a full sign-in. The MCP Worker (service role) verifies a token by its hash and
-- gets the scope cut down to what the owner may use right now.

create table platform.agent_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  last4 text not null check (char_length(last4) = 4),
  scope jsonb not null default '{"apps": [], "builder": false}'
    check (jsonb_typeof(scope) = 'object' and jsonb_typeof(scope -> 'apps') = 'array'),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  last_used_client text check (char_length(last_used_client) <= 80),
  created_at timestamptz not null default now()
);
create index agent_tokens_user_idx on platform.agent_tokens (user_id);

alter table platform.agent_tokens enable row level security;
revoke all on platform.agent_tokens from public, anon, authenticated;
-- Never the hash: a person sees name, last four characters, scope and use.
grant select (id, user_id, name, last4, scope, expires_at, revoked_at, last_used_at, last_used_client, created_at)
  on platform.agent_tokens to authenticated;
grant all on platform.agent_tokens to service_role;
create policy agent_tokens_own_read on platform.agent_tokens for select to authenticated
  using (user_id = (select auth.uid()));

-- Checks the shape of a scope and returns it cleaned: apps the person may open now (slug, mode),
-- record types (reserved for the suite tools), builder only for admins and trusted users.
create function platform.agent_scope_clean(p_scope jsonb) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_app jsonb;
  v_apps jsonb := '[]'::jsonb;
  v_types jsonb := '[]'::jsonb;
  v_slugs text[] := '{}';
begin
  if jsonb_typeof(p_scope) is distinct from 'object' then
    raise exception 'invalid_scope' using errcode = '22023';
  end if;
  if jsonb_typeof(p_scope -> 'apps') is distinct from 'array'
     or (case when jsonb_typeof(p_scope -> 'apps') = 'array' then jsonb_array_length(p_scope -> 'apps') > 50 else true end) then
    raise exception 'invalid_scope: apps' using errcode = '22023';
  end if;
  for v_app in select * from jsonb_array_elements(p_scope -> 'apps') loop
    if jsonb_typeof(v_app) is distinct from 'object'
       or coalesce(v_app ->> 'slug', '') !~ '^[a-z][a-z0-9-]{0,30}[a-z0-9]$'
       or coalesce(v_app ->> 'mode', '') not in ('read', 'write') then
      raise exception 'invalid_scope: app entry' using errcode = '22023';
    end if;
    if (v_app ->> 'slug') = any (v_slugs) then
      raise exception 'invalid_scope: duplicate app' using errcode = '22023';
    end if;
    -- The person must be able to open the app now (grant, role, second factor).
    if not (select platform.has_grant(v_app ->> 'slug')) then
      raise exception 'app_not_allowed: %', v_app ->> 'slug' using errcode = '42501';
    end if;
    v_slugs := v_slugs || (v_app ->> 'slug');
    v_apps := v_apps || jsonb_build_array(jsonb_build_object('slug', v_app ->> 'slug', 'mode', v_app ->> 'mode'));
  end loop;
  if p_scope ? 'records' then
    if jsonb_typeof(p_scope -> 'records') is distinct from 'array'
       or (case when jsonb_typeof(p_scope -> 'records') = 'array' then jsonb_array_length(p_scope -> 'records') > 50 else true end) then
      raise exception 'invalid_scope: records' using errcode = '22023';
    end if;
    for v_app in select * from jsonb_array_elements(p_scope -> 'records') loop
      if jsonb_typeof(v_app) is distinct from 'object'
         or coalesce(v_app ->> 'type', '') !~ '^[a-z][a-z0-9._-]{0,60}$'
         or coalesce(v_app ->> 'mode', '') not in ('read', 'write') then
        raise exception 'invalid_scope: record entry' using errcode = '22023';
      end if;
      v_types := v_types || jsonb_build_array(jsonb_build_object('type', v_app ->> 'type', 'mode', v_app ->> 'mode'));
    end loop;
  end if;
  if coalesce((p_scope ->> 'builder')::boolean, false)
     and (select platform.current_user_role()) not in ('admin', 'trusted') then
    raise exception 'builder_not_allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'apps', v_apps,
    'records', v_types,
    'builder', coalesce((p_scope ->> 'builder')::boolean, false)
  );
end;
$$;

-- Creates a token and returns its secret once. `mnk_` + 32 random bytes as base64url.
create function platform.agent_token_create(p_name text, p_scope jsonb, p_expires_at timestamptz default null)
returns table (id uuid, token text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_secret text;
  v_id uuid;
  v_scope jsonb;
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if not (select platform.mfa_ok()) or not (select platform.recent_auth(600)) then
    raise exception 'recent sign-in required' using errcode = '42501';
  end if;
  p_name := btrim(coalesce(p_name, ''));
  if char_length(p_name) not between 1 and 60 then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  if p_expires_at is not null and (p_expires_at <= now() or p_expires_at > now() + interval '3 years') then
    raise exception 'invalid_expiry' using errcode = '22023';
  end if;
  if (select count(*) from platform.agent_tokens t
      where t.user_id = v_user and t.revoked_at is null and (t.expires_at is null or t.expires_at > now())) >= 20 then
    raise exception 'too_many_tokens' using errcode = '53400';
  end if;
  v_scope := platform.agent_scope_clean(p_scope);
  v_secret := 'mnk_' || translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=' || chr(10), '-_');
  insert into platform.agent_tokens (user_id, name, token_hash, last4, scope, expires_at)
  values (v_user, p_name, sha256(convert_to(v_secret, 'UTF8')), right(v_secret, 4), v_scope, p_expires_at)
  returning platform.agent_tokens.id into v_id;
  insert into platform.audit_log (actor_id, action, detail)
  values (v_user, 'agent_token.created', jsonb_build_object('token_id', v_id, 'name', p_name, 'scope', v_scope));
  return query select v_id, v_secret;
end;
$$;

-- Changes the scope of an existing token (same rules as creating one).
create function platform.agent_token_set_scope(p_id uuid, p_scope jsonb) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_scope jsonb;
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if not (select platform.mfa_ok()) or not (select platform.recent_auth(600)) then
    raise exception 'recent sign-in required' using errcode = '42501';
  end if;
  v_scope := platform.agent_scope_clean(p_scope);
  update platform.agent_tokens set scope = v_scope
  where id = p_id and user_id = v_user and revoked_at is null;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  insert into platform.audit_log (actor_id, action, detail)
  values (v_user, 'agent_token.scope_changed', jsonb_build_object('token_id', p_id, 'scope', v_scope));
end;
$$;

-- Revokes at once. Needs no second factor: anyone who holds the session may cut a token off.
create function platform.agent_token_revoke(p_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  update platform.agent_tokens set revoked_at = now()
  where id = p_id and user_id = v_user and revoked_at is null;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  insert into platform.audit_log (actor_id, action, detail)
  values (v_user, 'agent_token.revoked', jsonb_build_object('token_id', p_id));
end;
$$;

-- For the MCP Worker (service role): who a token belongs to and what it may do right now.
-- Nothing is returned for an unknown, revoked or expired token, or when the owner is gone. The
-- scope only keeps apps the owner may still open, and builder only while the owner is admin or
-- trusted, so a token never exceeds its owner. Use is stamped at most once a minute.
create function platform.agent_token_verify(p_hash bytea, p_client text default null)
returns table (token_id uuid, user_id uuid, role text, name text, scope jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  t platform.agent_tokens;
  v_role platform.user_role;
  v_apps jsonb;
begin
  select * into t from platform.agent_tokens a
  where a.token_hash = p_hash and a.revoked_at is null and (a.expires_at is null or a.expires_at > now());
  if not found then
    return;
  end if;
  select p.role into v_role from platform.profiles p where p.user_id = t.user_id;
  if v_role is null then
    return;
  end if;
  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_apps
  from jsonb_array_elements(t.scope -> 'apps') e
  where exists (
    select 1 from platform.apps a
    where a.slug = e ->> 'slug' and a.status <> 'disabled' and v_role = any (a.allowed_roles)
      and (v_role = 'admin' or exists (
        select 1 from platform.app_grants g where g.app_slug = a.slug and g.user_id = t.user_id))
  );
  update platform.agent_tokens set last_used_at = now(), last_used_client = left(p_client, 80)
  where id = t.id and (last_used_at is null or last_used_at < now() - interval '1 minute');
  return query select t.id, t.user_id, v_role::text, t.name,
    jsonb_build_object(
      'apps', v_apps,
      'records', coalesce(t.scope -> 'records', '[]'::jsonb),
      'builder', coalesce((t.scope ->> 'builder')::boolean, false) and v_role in ('admin', 'trusted')
    );
end;
$$;

revoke execute on function platform.agent_scope_clean(jsonb) from public, anon, authenticated;
revoke execute on function platform.agent_token_create(text, jsonb, timestamptz) from public, anon;
revoke execute on function platform.agent_token_set_scope(uuid, jsonb) from public, anon;
revoke execute on function platform.agent_token_revoke(uuid) from public, anon;
revoke execute on function platform.agent_token_verify(bytea, text) from public, anon, authenticated;
grant execute on function platform.agent_token_create(text, jsonb, timestamptz) to authenticated;
grant execute on function platform.agent_token_set_scope(uuid, jsonb) to authenticated;
grant execute on function platform.agent_token_revoke(uuid) to authenticated;
grant execute on function platform.agent_token_verify(bytea, text) to service_role;
