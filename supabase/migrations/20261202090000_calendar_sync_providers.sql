-- Calendar sync for more than Google (ADR 0033): the same engine also syncs Apple's iCloud
-- calendars over CalDAV. Every gcal_* table gets a `provider` ('google' or 'apple'), and every
-- gcal_* function takes a trailing p_provider (default 'google', so the running API keeps
-- working while this deploys). A record can be linked to Google and to Apple at the same time.
-- The tables only ever held Google rows (the default fills them), so the keys change in place.
-- Also: `busy` is a field the calendar services own (Google transparency, iCalendar TRANSP),
-- and copies of shared group events (data.group_event, ADR 0034) are never edited from outside.

-- ---------- tables ----------
alter table platform.gcal_sync
  add column provider text not null default 'google' check (provider in ('google', 'apple'));
alter table platform.gcal_sync drop constraint gcal_sync_pkey;
alter table platform.gcal_sync add primary key (user_id, provider);

alter table platform.gcal_calendars
  add column provider text not null default 'google' check (provider in ('google', 'apple'));
alter table platform.gcal_calendars drop constraint gcal_calendars_pkey;
alter table platform.gcal_calendars add primary key (user_id, provider, google_id);

alter table platform.gcal_links
  add column provider text not null default 'google' check (provider in ('google', 'apple'));
alter table platform.gcal_links drop constraint gcal_links_pkey;
alter table platform.gcal_links
  drop constraint gcal_links_user_id_google_calendar_id_google_event_id_key;
alter table platform.gcal_links add primary key (user_id, provider, record_id);
alter table platform.gcal_links
  add constraint gcal_links_event_key unique (user_id, provider, google_calendar_id, google_event_id);

-- The Apple account of a user: Apple ID and an app-specific password, sealed by the API
-- (AES-GCM, never readable in the database). Discovery results are kept to save requests.
create table platform.caldav_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null check (char_length(email) between 3 and 320),
  password_enc text not null,
  principal_url text,
  home_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table platform.caldav_accounts enable row level security;
revoke all on platform.caldav_accounts from public, anon, authenticated;
grant all on platform.caldav_accounts to service_role;
create trigger caldav_accounts_touch before update on platform.caldav_accounts
  for each row execute function platform.touch_updated_at();

-- Copies of shared group events point at their event (ADR 0034).
update platform.record_types
set schema = jsonb_set(schema, '{properties,group_event}',
      '{"type": "string", "pattern": "^[0-9a-f-]{36}$"}'::jsonb),
    version = version + 1
where type = 'event';

-- ---------- functions ----------
drop function platform.gcal_begin(uuid, interval);
drop function platform.gcal_finish(uuid, text, boolean);
drop function platform.gcal_set_calendars(uuid, jsonb);
drop function platform.gcal_disable(uuid);
drop function platform.gcal_set_calendar(uuid, text, boolean);
drop function platform.gcal_calendars_sync(uuid, text, jsonb);
drop function platform.gcal_apply(uuid, text, text, jsonb, text, text, text[]);
drop function platform.gcal_write(uuid, uuid, uuid, jsonb, text);
drop function platform.gcal_push_plan(uuid, integer);
drop function platform.gcal_save_links(uuid, jsonb, jsonb);
drop function platform.gcal_due(integer);

create or replace function platform.gcal_managed_data(p_data jsonb) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_data, '{}') - 'all_day' - 'description' - 'status' - 'recurrence'
    - 'reminders' - 'busy';
$$;

-- Whether the user may change the record from the calendar (own event, editor or owner, and
-- not a copy of a shared group event: those change only in their group).
create or replace function platform.gcal_editable(p_user uuid, p_record platform.records)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_record.type = 'event'
    and coalesce(p_record.created_by_app, 'kalender') = 'kalender'
    and not coalesce(p_record.data ? 'group_event', false)
    and exists (
      select 1 from platform.collection_members m
      join platform.collections c on c.id = m.collection_id and c.deleted_at is null
      where m.collection_id = p_record.collection_id and m.user_id = p_user
        and m.role in ('owner', 'editor'));
$$;

create function platform.gcal_begin(
  p_user uuid, p_min_gap interval default null, p_provider text default 'google'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v platform.gcal_sync;
begin
  if not platform.gcal_allowed(p_user) then return null; end if;
  update platform.gcal_sync set status = 'running', locked_until = now() + interval '5 minutes',
    last_attempt_at = now()
  where user_id = p_user and provider = p_provider and enabled
    and (locked_until is null or locked_until < now())
    and (p_min_gap is null or last_attempt_at is null or last_attempt_at < now() - p_min_gap
      or requested_at > last_attempt_at)
  returning * into v;
  if not found then return null; end if;
  return to_jsonb(v) || jsonb_build_object('calendars', (
    select coalesce(jsonb_agg(to_jsonb(c)), '[]') from platform.gcal_calendars c
    where c.user_id = p_user and c.provider = p_provider));
end;
$$;

create function platform.gcal_finish(
  p_user uuid, p_error text, p_paused boolean default false, p_provider text default 'google'
) returns void
language sql
security definer
set search_path = ''
as $$
  update platform.gcal_sync set
    status = case when p_error is not null then 'error' when p_paused then 'paused' else 'idle' end,
    error = p_error,
    locked_until = null,
    last_sync_at = case when p_error is null and not p_paused then now() else last_sync_at end
  where user_id = p_user and provider = p_provider;
$$;

create function platform.gcal_set_calendar(
  p_user uuid, p_google_id text, p_enabled boolean, p_provider text default 'google'
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_col uuid;
begin
  select collection_id into v_col from platform.gcal_calendars
  where user_id = p_user and provider = p_provider and google_id = p_google_id;
  if not p_enabled and v_col is not null then
    update platform.records set deleted_at = now(), version = version + 1, updated_at = now()
    where collection_id = v_col and deleted_at is null;
    update platform.collections set deleted_at = now() where id = v_col;
  end if;
  if not p_enabled then
    delete from platform.gcal_links
    where user_id = p_user and provider = p_provider and google_calendar_id = p_google_id;
  end if;
  update platform.gcal_calendars set enabled = p_enabled,
    collection_id = case when p_enabled then collection_id else null end,
    sync_token = case when p_enabled then sync_token else null end
  where user_id = p_user and provider = p_provider and google_id = p_google_id;
end;
$$;

create function platform.gcal_set_calendars(
  p_user uuid, p_switches jsonb, p_provider text default 'google'
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
begin
  for v_key in select jsonb_object_keys(coalesce(p_switches, '{}')) loop
    perform platform.gcal_set_calendar(p_user, v_key, (p_switches ->> v_key)::boolean, p_provider);
  end loop;
end;
$$;

create function platform.gcal_disable(p_user uuid, p_provider text default 'google') returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text;
begin
  for v_id in select google_id from platform.gcal_calendars
    where user_id = p_user and provider = p_provider loop
    perform platform.gcal_set_calendar(p_user, v_id, false, p_provider);
  end loop;
  delete from platform.gcal_calendars where user_id = p_user and provider = p_provider;
  delete from platform.gcal_links where user_id = p_user and provider = p_provider;
  update platform.gcal_sync set enabled = false, target_sync_token = null,
    target_page_token = null, status = 'idle', error = null, locked_until = null
  where user_id = p_user and provider = p_provider;
end;
$$;

create function platform.gcal_calendars_sync(
  p_user uuid, p_target text, p_list jsonb, p_provider text default 'google'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cal platform.gcal_calendars;
  v_col uuid;
  v_default text := case p_provider when 'apple' then 'iCloud' else 'Google' end;
begin
  if jsonb_typeof(p_list) <> 'array' then
    raise exception 'invalid_list' using errcode = '22023';
  end if;
  update platform.gcal_sync set target_calendar_id = p_target,
    target_sync_token = case when target_calendar_id is distinct from p_target then null
      else target_sync_token end
  where user_id = p_user and provider = p_provider;
  insert into platform.gcal_calendars (user_id, provider, google_id, name, color, writable)
  select p_user, p_provider, c ->> 'google_id',
    left(coalesce(nullif(c ->> 'name', ''), v_default), 100),
    c ->> 'color', coalesce((c ->> 'writable')::boolean, false)
  from jsonb_array_elements(p_list) c
  where c ->> 'google_id' is not null
  on conflict (user_id, provider, google_id) do update
    set name = excluded.name, color = excluded.color, writable = excluded.writable;
  -- at most 50 calendars come in (the rest stay switched off)
  update platform.gcal_calendars set enabled = false
  where user_id = p_user and provider = p_provider and collection_id is null
    and google_id not in (
      select google_id from platform.gcal_calendars
      where user_id = p_user and provider = p_provider
      order by enabled desc, name limit 50);
  -- calendars no longer in the provider's list leave MiniNode
  for v_cal in select * from platform.gcal_calendars g
    where g.user_id = p_user and g.provider = p_provider
      and not exists (select 1 from jsonb_array_elements(p_list) c where c ->> 'google_id' = g.google_id)
  loop
    perform platform.gcal_set_calendar(p_user, v_cal.google_id, false, p_provider);
    delete from platform.gcal_calendars
    where user_id = p_user and provider = p_provider and google_id = v_cal.google_id;
  end loop;
  -- deleted or left in MiniNode: switched off here, the provider stays as it is
  for v_cal in select g.* from platform.gcal_calendars g
    where g.user_id = p_user and g.provider = p_provider and g.enabled
      and g.collection_id is not null
      and not exists (select 1 from platform.collections c
        join platform.collection_members m on m.collection_id = c.id and m.user_id = p_user
        where c.id = g.collection_id and c.deleted_at is null)
  loop
    delete from platform.gcal_links
    where user_id = p_user and provider = p_provider and google_calendar_id = v_cal.google_id;
    update platform.gcal_calendars set enabled = false, collection_id = null, sync_token = null,
      page_token = null
    where user_id = p_user and provider = p_provider and google_id = v_cal.google_id;
  end loop;
  -- enabled calendars without a (live) collection get one
  for v_cal in select g.* from platform.gcal_calendars g
    left join platform.collections c on c.id = g.collection_id and c.deleted_at is null
    where g.user_id = p_user and g.provider = p_provider and g.enabled and c.id is null
  loop
    insert into platform.collections (name, family, owner_id, personal, color)
    values (v_cal.name, 'kalender', p_user, false, v_cal.color)
    returning id into v_col;
    insert into platform.collection_members (collection_id, user_id, role)
    values (v_col, p_user, case when v_cal.writable then 'owner' else 'viewer' end);
    update platform.gcal_calendars set collection_id = v_col, sync_token = null
    where user_id = p_user and provider = p_provider and google_id = v_cal.google_id;
  end loop;
  return (select coalesce(jsonb_agg(to_jsonb(g)), '[]') from platform.gcal_calendars g
    where g.user_id = p_user and g.provider = p_provider);
end;
$$;

-- Writes a record from the provider: new ones into p_collection, existing ones by id. Only the
-- fields the provider owns change; the data schema still applies.
create function platform.gcal_write(
  p_user uuid, p_collection uuid, p_id uuid, p_fields jsonb, p_source_key text,
  p_provider text default 'google'
) returns platform.records
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row platform.records;
  v_schema jsonb := (select schema from platform.record_types where type = 'event');
  v_data jsonb;
begin
  if p_id is null then
    v_data := jsonb_strip_nulls(coalesce(p_fields -> 'data', '{}'));
    if not extensions.jsonb_matches_schema(v_schema::json, v_data) then
      raise exception 'invalid_data' using errcode = '22023';
    end if;
    insert into platform.records (type, collection_id, title, starts_at, ends_at, place_name, data,
      source_app, source_key, created_by, created_by_app, updated_by_app, field_sources,
      identity_hash)
    values ('event', p_collection, p_fields ->> 'title', (p_fields ->> 'starts_at')::timestamptz,
      (p_fields ->> 'ends_at')::timestamptz, p_fields ->> 'place_name', v_data, p_provider,
      p_source_key, p_user, 'kalender', 'kalender', '{}',
      platform.identity_hash('event', p_fields || jsonb_build_object('data', v_data)))
    returning * into v_row;
  else
    select * into v_row from platform.records where id = p_id for update;
    v_data := jsonb_strip_nulls(platform.gcal_managed_data(v_row.data)
      || coalesce(p_fields -> 'data', '{}'));
    if not extensions.jsonb_matches_schema(v_schema::json, v_data) then
      raise exception 'invalid_data' using errcode = '22023';
    end if;
    update platform.records set title = p_fields ->> 'title',
      starts_at = (p_fields ->> 'starts_at')::timestamptz,
      ends_at = (p_fields ->> 'ends_at')::timestamptz,
      place_name = p_fields ->> 'place_name', data = v_data, updated_by_app = 'kalender',
      identity_hash = platform.identity_hash('event', p_fields || jsonb_build_object('data', v_data)),
      version = version + 1, updated_at = now()
    where id = p_id
    returning * into v_row;
  end if;
  return v_row;
end;
$$;

-- Applies one page of changed events of a calendar (kind `pull`: a calendar of the provider;
-- `push`: the provider's calendar "MiniNode"). See the first version (20260930124131) for the
-- item format. Returns {applied, skipped, failed: [{event_id, error}]}.
create function platform.gcal_apply(
  p_user uuid, p_calendar text, p_kind text, p_items jsonb, p_sync_token text,
  p_page_token text default null, p_seen text[] default null, p_provider text default 'google'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_col uuid;
  v_item jsonb;
  v_link platform.gcal_links;
  v_rec platform.records;
  v_row platform.records;
  v_applied integer := 0;
  v_skipped integer := 0;
  v_failed jsonb := '[]';
begin
  if p_kind = 'pull' then
    select collection_id into v_col from platform.gcal_calendars
    where user_id = p_user and provider = p_provider and google_id = p_calendar and enabled;
    if v_col is null then
      return jsonb_build_object('applied', 0, 'skipped', 0, 'failed', '[]'::jsonb);
    end if;
  elsif p_kind = 'push' then
    v_col := platform.gcal_personal(p_user);
  else
    raise exception 'invalid_kind' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    begin
      if coalesce((v_item ->> 'skip')::boolean, false) then
        continue;
      end if;
      v_link := null;
      v_rec := null;

      -- a calendar resource (CalDAV) lists its changed occurrences: those it no longer has are
      -- gone (the series shows that date again), so their single events must not stay twice
      if v_item ? 'occurrences' and strpos(v_item ->> 'event_id', '#') = 0 then
        for v_link in select * from platform.gcal_links l
          where l.user_id = p_user and l.provider = p_provider and l.google_calendar_id = p_calendar
            and left(l.google_event_id, length(v_item ->> 'event_id') + 1) = (v_item ->> 'event_id') || '#'
            and not (l.google_event_id = any (array(
              select jsonb_array_elements_text(v_item -> 'occurrences'))))
        loop
          select * into v_rec from platform.records where id = v_link.record_id;
          if p_kind = 'pull' or platform.gcal_editable(p_user, v_rec) then
            update platform.records set deleted_at = now(), version = version + 1, updated_at = now()
            where id = v_link.record_id and deleted_at is null;
          end if;
          delete from platform.gcal_links
          where user_id = p_user and provider = p_provider and record_id = v_link.record_id;
        end loop;
        v_link := null;
        v_rec := null;
      end if;

      if v_item ->> 'master_event_id' is not null and v_item ->> 'exdate_key' is not null then
        select * into v_link from platform.gcal_links
        where user_id = p_user and provider = p_provider and google_calendar_id = p_calendar
          and google_event_id = v_item ->> 'master_event_id';
        if found then
          select * into v_rec from platform.records where id = v_link.record_id;
          if p_kind = 'push' and not platform.gcal_editable(p_user, v_rec) then
            update platform.gcal_links set synced_version = -1
            where user_id = p_user and provider = p_provider and record_id = v_link.record_id;
            v_skipped := v_skipped + 1;
            continue;
          end if;
          update platform.records set
            data = jsonb_set(data, '{recurrence,exdates}',
              coalesce(data #> '{recurrence,exdates}', '[]') || to_jsonb(v_item ->> 'exdate_key')),
            version = version + 1, updated_at = now()
          where id = v_link.record_id and data ? 'recurrence'
            and not coalesce(data #> '{recurrence,exdates}', '[]') ? (v_item ->> 'exdate_key')
          returning * into v_row;
          if found and v_link.synced_version = v_row.version - 1 then
            update platform.gcal_links set synced_version = v_row.version
            where user_id = p_user and provider = p_provider and record_id = v_row.id;
          end if;
        end if;
        v_link := null;
        v_rec := null;
      end if;

      select * into v_link from platform.gcal_links
      where user_id = p_user and provider = p_provider and google_calendar_id = p_calendar
        and google_event_id = v_item ->> 'event_id';
      if found then
        select * into v_rec from platform.records where id = v_link.record_id;
      elsif p_kind = 'push' and v_item ->> 'record_id' is not null
        and v_item ->> 'master_event_id' is null
        and not coalesce((v_item ->> 'deleted')::boolean, false) then
        insert into platform.gcal_links (user_id, provider, record_id, google_calendar_id,
          google_event_id, etag, synced_version, kind)
        select p_user, p_provider, r.id, p_calendar, v_item ->> 'event_id', v_item ->> 'etag', -1,
          'push'
        from platform.records r
        join platform.collection_members m on m.collection_id = r.collection_id and m.user_id = p_user
        where r.id::text = v_item ->> 'record_id'
        on conflict do nothing;
        v_applied := v_applied + 1;
        continue;
      end if;

      if coalesce((v_item ->> 'deleted')::boolean, false) then
        if v_link.record_id is not null then
          if p_kind = 'pull' or platform.gcal_editable(p_user, v_rec) then
            update platform.records set deleted_at = now(), version = version + 1, updated_at = now()
            where id = v_link.record_id and deleted_at is null;
          end if;
          delete from platform.gcal_links
          where user_id = p_user and provider = p_provider and record_id = v_link.record_id;
        end if;
        -- a whole calendar resource is gone: its changed occurrences (`href#key`) go with it
        if strpos(v_item ->> 'event_id', '#') = 0 then
          for v_link in select * from platform.gcal_links l
            where l.user_id = p_user and l.provider = p_provider and l.google_calendar_id = p_calendar
              and left(l.google_event_id, length(v_item ->> 'event_id') + 1) = (v_item ->> 'event_id') || '#'
          loop
            select * into v_rec from platform.records where id = v_link.record_id;
            if p_kind = 'pull' or platform.gcal_editable(p_user, v_rec) then
              update platform.records set deleted_at = now(), version = version + 1, updated_at = now()
              where id = v_link.record_id and deleted_at is null;
            end if;
            delete from platform.gcal_links
            where user_id = p_user and provider = p_provider and record_id = v_link.record_id;
          end loop;
        end if;
        v_applied := v_applied + 1;
        continue;
      end if;

      if v_link.record_id is not null then
        if v_rec.deleted_at is not null or v_link.etag = v_item ->> 'etag' then
          v_skipped := v_skipped + 1;
          continue;
        end if;
        if p_kind = 'push' and not platform.gcal_editable(p_user, v_rec) then
          update platform.gcal_links set synced_version = -1
          where user_id = p_user and provider = p_provider and record_id = v_rec.id;
          v_skipped := v_skipped + 1;
          continue;
        end if;
        if v_rec.version <> v_link.synced_version
           and v_rec.updated_at > coalesce((v_item ->> 'updated')::timestamptz, '-infinity') then
          v_skipped := v_skipped + 1;
          continue;
        end if;
        v_row := platform.gcal_write(p_user, null, v_rec.id, v_item -> 'fields', null, p_provider);
        update platform.gcal_links set etag = v_item ->> 'etag', synced_version = v_row.version
        where user_id = p_user and provider = p_provider and record_id = v_rec.id;
      else
        v_row := platform.gcal_write(p_user, v_col, null, v_item -> 'fields', v_item ->> 'event_id',
          p_provider);
        insert into platform.gcal_links (user_id, provider, record_id, google_calendar_id,
          google_event_id, etag, synced_version, kind)
        values (p_user, p_provider, v_row.id, p_calendar, v_item ->> 'event_id', v_item ->> 'etag',
          case when p_kind = 'push' then -1 else v_row.version end, p_kind);
        if p_kind = 'push' then
          update platform.gcal_sync set push_sources = push_sources || ('col:' || v_col)
          where user_id = p_user and provider = p_provider
            and not ('col:' || v_col = any (push_sources));
        end if;
      end if;
      v_applied := v_applied + 1;
    exception when others then
      v_failed := v_failed || jsonb_build_object('event_id', v_item ->> 'event_id',
        'error', sqlstate || ' ' || left(sqlerrm, 200));
    end;
  end loop;

  if p_seen is not null and p_kind = 'pull' then
    with gone as (
      update platform.records r set deleted_at = now(), version = version + 1, updated_at = now()
      from platform.gcal_links l
      where l.user_id = p_user and l.provider = p_provider and l.google_calendar_id = p_calendar
        and l.kind = 'pull' and l.record_id = r.id and r.deleted_at is null
        -- `href#key` (a changed occurrence inside a calendar resource) counts with its resource
        and not (split_part(l.google_event_id, '#', 1) = any (p_seen))
      returning r.id
    )
    delete from platform.gcal_links
    where user_id = p_user and provider = p_provider and record_id in (select id from gone);
  end if;

  if p_kind = 'pull' then
    update platform.gcal_calendars set
      sync_token = case when p_page_token is null then coalesce(p_sync_token, sync_token) else sync_token end,
      page_token = p_page_token,
      pulled_at = case when p_page_token is null then now() else pulled_at end
    where user_id = p_user and provider = p_provider and google_id = p_calendar;
  else
    update platform.gcal_sync set
      target_sync_token = case when p_page_token is null then coalesce(p_sync_token, target_sync_token)
        else target_sync_token end,
      target_page_token = p_page_token
    where user_id = p_user and provider = p_provider;
  end if;
  return jsonb_build_object('applied', v_applied, 'skipped', v_skipped, 'failed', v_failed);
end;
$$;

-- What to send to the provider. Calendars pulled from this provider are never mirrored back
-- into its "MiniNode" (a loop); calendars from the other provider may be.
create function platform.gcal_push_plan(
  p_user uuid, p_limit integer, p_provider text default 'google'
) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select * from platform.gcal_sync where user_id = p_user and provider = p_provider and enabled
  ),
  cols as (
    select m.collection_id, c.color from platform.collection_members m
    join platform.collections c on c.id = m.collection_id and c.deleted_at is null
    where m.user_id = p_user
  ),
  gcols as (
    select collection_id, google_id, writable from platform.gcal_calendars
    where user_id = p_user and provider = p_provider and collection_id is not null
  ),
  readable as (
    select type from platform.app_type_grants where app_slug = 'kalender'
  ),
  wanted as (
    select r.*, t.calendar as projection, a.name as app_name, cols.color as collection_color
    from platform.records r
    join cols on cols.collection_id = r.collection_id
    join platform.record_types t on t.type = r.type
    left join platform.apps a on a.slug = r.created_by_app
    cross join me
    where r.deleted_at is null
      and t.calendar is not null
      and r.type in (select type from readable)
      and r.collection_id not in (select collection_id from gcols)
      and (
        (coalesce(r.created_by_app, r.source_app, 'kalender') = 'kalender'
          and 'col:' || r.collection_id = any (me.push_sources))
        or (coalesce(r.created_by_app, r.source_app, 'kalender') <> 'kalender'
          and 'app:' || coalesce(r.created_by_app, r.source_app) || ':' || r.type = any (me.push_sources))
      )
      and coalesce(r.starts_at, r.due_at) is not null
      and (r.data ? 'recurrence'
        or coalesce(r.ends_at, r.starts_at, r.due_at) >= now() - interval '30 days')
  ),
  push_up as (
    select jsonb_build_object('kind', 'push', 'record', to_jsonb(w), 'event_id', l.google_event_id,
      'calendar_id', l.google_calendar_id, 'etag', l.etag) as op
    from wanted w
    cross join me
    left join platform.gcal_links l
      on l.user_id = p_user and l.provider = p_provider and l.record_id = w.id
    where l.record_id is null or l.synced_version <> w.version
      or l.google_calendar_id is distinct from me.target_calendar_id
  ),
  pull_up as (
    select jsonb_build_object('kind', 'pull', 'record', to_jsonb(r) || jsonb_build_object('projection', 'span'),
      'event_id', l.google_event_id, 'calendar_id', g.google_id, 'etag', l.etag) as op
    from platform.records r
    join gcols g on g.collection_id = r.collection_id and g.writable
    left join platform.gcal_links l
      on l.user_id = p_user and l.provider = p_provider and l.record_id = r.id
    where r.deleted_at is null and r.type = 'event'
      and (l.record_id is null or l.synced_version <> r.version)
      and platform.gcal_editable(p_user, r)
  ),
  gone as (
    select jsonb_build_object('record_id', l.record_id, 'calendar_id', l.google_calendar_id,
      'event_id', l.google_event_id, 'kind', l.kind, 'etag', l.etag) as op
    from platform.gcal_links l
    left join platform.records r on r.id = l.record_id
    left join platform.collections c on c.id = r.collection_id
    where l.user_id = p_user and l.provider = p_provider
      and not (l.kind = 'pull' and c.deleted_at is not null)
      and (r.deleted_at is not null
        or (l.kind = 'push' and l.record_id not in (select id from wanted)))
  )
  select jsonb_build_object(
    'target', (select target_calendar_id from me),
    'prefs', (select value from platform.app_kv
      where app_slug = 'kalender' and owner_id = p_user and key = 'prefs'),
    'deletes', coalesce((select jsonb_agg(op) from (select op from gone limit p_limit) x), '[]'),
    'upserts', coalesce((select jsonb_agg(op) from (
      select op from push_up union all select op from pull_up limit p_limit) x), '[]'));
$$;

create function platform.gcal_save_links(
  p_user uuid, p_links jsonb, p_removed jsonb, p_provider text default 'google'
) returns void
language sql
security definer
set search_path = ''
as $$
  delete from platform.gcal_links
  where user_id = p_user and provider = p_provider
    and record_id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(p_removed, '[]')) x);
  insert into platform.gcal_links (user_id, provider, record_id, google_calendar_id,
    google_event_id, etag, synced_version, kind)
  select p_user, p_provider, (l ->> 'record_id')::uuid, l ->> 'calendar_id', l ->> 'event_id',
    l ->> 'etag', (l ->> 'version')::integer, l ->> 'kind'
  from jsonb_array_elements(coalesce(p_links, '[]')) l
  join platform.records r on r.id = (l ->> 'record_id')::uuid
  on conflict (user_id, provider, record_id) do update
    set google_calendar_id = excluded.google_calendar_id,
    google_event_id = excluded.google_event_id, etag = excluded.etag,
    synced_version = excluded.synced_version, kind = excluded.kind;
$$;

create function platform.gcal_due(p_limit integer, p_provider text default 'google')
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select user_id from platform.gcal_sync
  where provider = p_provider and enabled and (locked_until is null or locked_until < now())
    and (last_attempt_at is null or requested_at > last_attempt_at or status = 'paused'
      or last_attempt_at < now() - case when status = 'error' then interval '1 hour'
        else interval '5 minutes' end)
    and platform.gcal_allowed(user_id)
  order by coalesce(last_attempt_at, '-infinity') limit p_limit;
$$;

revoke execute on function
  platform.gcal_editable(uuid, platform.records),
  platform.gcal_begin(uuid, interval, text),
  platform.gcal_finish(uuid, text, boolean, text),
  platform.gcal_set_calendar(uuid, text, boolean, text),
  platform.gcal_set_calendars(uuid, jsonb, text),
  platform.gcal_disable(uuid, text),
  platform.gcal_calendars_sync(uuid, text, jsonb, text),
  platform.gcal_write(uuid, uuid, uuid, jsonb, text, text),
  platform.gcal_apply(uuid, text, text, jsonb, text, text, text[], text),
  platform.gcal_push_plan(uuid, integer, text),
  platform.gcal_save_links(uuid, jsonb, jsonb, text),
  platform.gcal_due(integer, text)
  from public, anon, authenticated;
grant execute on function
  platform.gcal_editable(uuid, platform.records),
  platform.gcal_begin(uuid, interval, text),
  platform.gcal_finish(uuid, text, boolean, text),
  platform.gcal_set_calendar(uuid, text, boolean, text),
  platform.gcal_set_calendars(uuid, jsonb, text),
  platform.gcal_disable(uuid, text),
  platform.gcal_calendars_sync(uuid, text, jsonb, text),
  platform.gcal_write(uuid, uuid, uuid, jsonb, text, text),
  platform.gcal_apply(uuid, text, text, jsonb, text, text, text[], text),
  platform.gcal_push_plan(uuid, integer, text),
  platform.gcal_save_links(uuid, jsonb, jsonb, text),
  platform.gcal_due(integer, text)
  to service_role;
