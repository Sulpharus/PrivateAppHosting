-- ADR 0036: when a fallback model answers, the usage row names the model that answered (the
-- reservation was made under the requested alias). The old four-argument function is replaced;
-- callers that do not pass p_model keep the alias of the reservation.

drop function platform.ai_settle(uuid, bigint, integer, integer);

create function platform.ai_settle(
  p_usage_id uuid,
  p_cost_micro bigint,
  p_input_tokens integer default null,
  p_output_tokens integer default null,
  p_model text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update platform.ai_usage
  set status = case when p_cost_micro is null then 'released' else 'settled' end,
      cost_micro = p_cost_micro,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      model = coalesce(p_model, model),
      settled_at = now()
  where id = p_usage_id and status = 'reserved';
  if not found then
    raise exception 'reservation % is not open', p_usage_id using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function platform.ai_settle(uuid, bigint, integer, integer, text) from public, anon, authenticated;
grant execute on function platform.ai_settle(uuid, bigint, integer, integer, text) to service_role;
