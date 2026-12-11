-- ADR 0036: more AI providers and admin-defined aliases.
-- The four built-in aliases stay. The admin can add providers that speak the OpenAI chat protocol
-- (OpenRouter, Groq, Cerebras, DeepSeek, Mistral, Together, ...) and aliases that point at them,
-- with a tier and a fallback. Keys stay Worker secrets: a provider row only names the secret.

create table platform.ai_providers (
  id text primary key check (id ~ '^[a-z][a-z0-9-]{1,30}$' and id not in ('anthropic', 'google')),
  name text not null check (char_length(name) between 1 and 60),
  kind text not null default 'openai' check (kind = 'openai'),
  -- https only, a plain host name (no IP literal, no port, no credentials, no query), no trailing slash.
  base_url text not null
    check (base_url ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(/[A-Za-z0-9._~-]+)*$'
      and base_url ~ '^https://[^/]*\.[a-z][a-z0-9-]*(/|$)'   -- the last label is a name, so no IP form such as 0x7f.1
      and base_url !~ '(^|\.)(localhost|local|internal|lan)(/|$)'),
  -- The Worker secret that holds the key. Only AI_KEY_* names, so a row can never point at another secret.
  secret_name text not null check (secret_name ~ '^AI_KEY_[A-Z0-9_]{1,40}$'),
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null
);

alter table platform.ai_models
  drop constraint ai_models_alias_check,
  drop constraint ai_models_model_id_check;

alter table platform.ai_models
  add column provider_id text references platform.ai_providers (id) on delete restrict,
  add column tier text not null default 'paid' check (tier in ('free', 'cheap', 'paid')),
  add column fallback_alias text references platform.ai_models (alias) on delete set null,
  add column enabled boolean not null default true;

alter table platform.ai_models
  add constraint ai_models_alias_check check (alias ~ '^[a-z][a-z0-9-]{1,30}$'),
  -- OpenAI-compatible providers use ids such as `meta-llama/llama-3.3-70b-instruct:free`.
  add constraint ai_models_model_id_check check (model_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{1,99}$'),
  add constraint ai_models_builtin_or_provider check (
    alias in ('gemini-flash', 'gemini-pro', 'claude-haiku', 'claude-sonnet') or provider_id is not null),
  add constraint ai_models_builtin_has_no_provider check (
    alias not in ('gemini-flash', 'gemini-pro', 'claude-haiku', 'claude-sonnet') or provider_id is null),
  add constraint ai_models_no_self_fallback check (fallback_alias is distinct from alias);

update platform.ai_models set tier = 'cheap' where alias in ('gemini-flash', 'claude-haiku');

create function platform.ai_providers_stamp() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  return new;
end;
$$;
revoke execute on function platform.ai_providers_stamp() from public, anon, authenticated;
create trigger ai_providers_stamp before insert or update on platform.ai_providers
  for each row execute function platform.ai_providers_stamp();

alter table platform.ai_providers enable row level security;
revoke all on platform.ai_providers from public, anon, authenticated;
grant select on platform.ai_providers to authenticated;
grant insert (id, name, kind, base_url, secret_name, enabled) on platform.ai_providers to authenticated;
grant update (name, base_url, secret_name, enabled) on platform.ai_providers to authenticated;
grant delete on platform.ai_providers to authenticated;
grant all on platform.ai_providers to service_role;

create policy ai_providers_admin_read on platform.ai_providers for select to authenticated
  using ((select platform.is_admin()));
-- Where requests go (and which secret is sent there) needs a recent sign-in.
create policy ai_providers_admin_insert on platform.ai_providers for insert to authenticated
  with check ((select platform.is_admin()) and (select platform.recent_auth(600)));
create policy ai_providers_admin_update on platform.ai_providers for update to authenticated
  using ((select platform.is_admin()))
  with check ((select platform.is_admin()) and (select platform.recent_auth(600)));
create policy ai_providers_admin_delete on platform.ai_providers for delete to authenticated
  using ((select platform.is_admin()) and (select platform.recent_auth(600)));

-- The admin may now add and remove aliases of their own (never the four built-in ones) and set
-- the new columns. Built-in rows keep their model, prices and effort as before.
revoke update on platform.ai_models from authenticated;
grant select on platform.ai_models to authenticated;
grant insert (alias, model_id, input_eur_per_mtok, output_eur_per_mtok, effort, provider_id, tier,
  fallback_alias, enabled) on platform.ai_models to authenticated;
grant update (model_id, input_eur_per_mtok, output_eur_per_mtok, effort, provider_id, tier,
  fallback_alias, enabled) on platform.ai_models to authenticated;
grant delete on platform.ai_models to authenticated;

create policy ai_models_admin_insert on platform.ai_models for insert to authenticated
  with check ((select platform.is_admin()) and (select platform.recent_auth(600))
    and alias not in ('gemini-flash', 'gemini-pro', 'claude-haiku', 'claude-sonnet'));
create policy ai_models_admin_delete on platform.ai_models for delete to authenticated
  using ((select platform.is_admin()) and (select platform.recent_auth(600))
    and alias not in ('gemini-flash', 'gemini-pro', 'claude-haiku', 'claude-sonnet'));
