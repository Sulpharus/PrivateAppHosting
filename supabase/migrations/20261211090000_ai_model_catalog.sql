-- ADR 0036 follow-up: the models a provider offers, pulled from its own /models list.
-- The AI proxy fills this table (nightly and on demand). A row here is only a suggestion: nothing
-- can use a model until the admin turns it into an alias, so a new model never costs money by
-- itself.

create table platform.ai_model_catalog (
  provider_id text not null references platform.ai_providers (id) on delete cascade,
  model_id text not null check (model_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{1,99}$'),
  name text check (char_length(name) <= 120),
  -- US dollars per million tokens as the provider lists them; null = the provider gives no price.
  input_per_mtok numeric check (input_per_mtok >= 0 and input_per_mtok <= 100000),
  output_per_mtok numeric check (output_per_mtok >= 0 and output_per_mtok <= 100000),
  free boolean not null default false,
  first_seen_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  primary key (provider_id, model_id)
);
create index ai_model_catalog_seen_idx on platform.ai_model_catalog (provider_id, seen_at);

alter table platform.ai_model_catalog enable row level security;
revoke all on platform.ai_model_catalog from public, anon, authenticated;
grant select on platform.ai_model_catalog to authenticated;
grant all on platform.ai_model_catalog to service_role;
create policy ai_model_catalog_admin_read on platform.ai_model_catalog for select to authenticated
  using ((select platform.is_admin()));

-- When the last sync ran and what went wrong, per provider. Only the proxy (service role) writes
-- them: the admin's column grants on ai_providers do not include these.
alter table platform.ai_providers
  add column last_sync_at timestamptz,
  add column last_sync_error text check (char_length(last_sync_error) <= 200);
