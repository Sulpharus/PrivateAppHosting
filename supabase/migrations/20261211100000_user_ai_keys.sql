-- ADR 0037: people may use their own AI provider key instead of the shared pool.
-- The AI proxy (service role) is the only one that reads or writes this table: it encrypts the key
-- with a Worker secret before it is stored, so a database copy alone reveals nothing. Nobody else
-- gets a grant, not even the owner; the account page lists keys through the proxy (last four only).

create table platform.user_ai_keys (
  user_id uuid not null references auth.users (id) on delete cascade,
  -- `anthropic`, `google`, or the id of a row in platform.ai_providers.
  provider_id text not null check (provider_id ~ '^[a-z][a-z0-9-]{1,30}$'),
  -- base64(iv || AES-GCM ciphertext); bound to user and provider as additional data.
  ciphertext text not null check (char_length(ciphertext) between 20 and 2000),
  last4 text not null check (char_length(last4) = 4),
  created_at timestamptz not null default now(),
  primary key (user_id, provider_id)
);

alter table platform.user_ai_keys enable row level security;
revoke all on platform.user_ai_keys from public, anon, authenticated;
grant all on platform.user_ai_keys to service_role;

-- Calls made with a person's own key cost the pool nothing: they are logged as settled at 0, so the
-- budgets (which add up cost and reservations) do not move, and the usage views can still show them.
alter table platform.ai_usage add column own_key boolean not null default false;

create function platform.ai_log_own(
  p_user_id uuid,
  p_app_slug text,
  p_model text,
  p_input_tokens integer default null,
  p_output_tokens integer default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into platform.ai_usage
    (user_id, app_slug, model, status, reserved_micro, cost_micro, input_tokens, output_tokens, settled_at, own_key)
  values (p_user_id, p_app_slug, p_model, 'settled', 0, 0, p_input_tokens, p_output_tokens, now(), true);
$$;
revoke execute on function platform.ai_log_own(uuid, text, text, integer, integer) from public, anon, authenticated;
grant execute on function platform.ai_log_own(uuid, text, text, integer, integer) to service_role;
