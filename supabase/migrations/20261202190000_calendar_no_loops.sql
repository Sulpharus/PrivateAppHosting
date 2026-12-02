-- Calendar sync without loops (owner request 2026-12-02): nothing that came from Google goes to
-- iCloud or back the other way, and nothing MiniNode sent out comes back as a copy.
--   gcal_push_plan: calendars pulled from any service and events made in the other service's
--     "MiniNode" calendar (source_app) are never mirrored; links that crossed before are removed
--     by the plan's existing clean-up (push links whose record is no longer wanted).
--   gcal_apply: a pulled event that carries the id of a live MiniNode record this person can see
--     is skipped (another person's shared calendar still comes in).
-- Bodies are copied from 20261202090000_calendar_sync_providers.sql; only the marked parts changed.

create or replace function platform.gcal_push_plan(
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
  -- calendars pulled from any service (Google or iCloud): never mirrored anywhere
  synced as (
    select collection_id from platform.gcal_calendars
    where user_id = p_user and collection_id is not null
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
      and r.collection_id not in (select collection_id from synced)
      -- an event made in one service's "MiniNode" calendar stays with that service
      and (coalesce(r.source_app, '') not in ('google', 'apple') or r.source_app = p_provider)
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

create or replace function platform.gcal_apply(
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
        -- an event MiniNode wrote carries its record id (Google `mn`, iCloud X-MININODE-ID): found
        -- in another calendar of the service (moved or copied there), it is no new event
        if p_kind = 'pull' and v_item ->> 'record_id' is not null and exists (
          select 1 from platform.records r
          join platform.collection_members m on m.collection_id = r.collection_id and m.user_id = p_user
          where r.id::text = v_item ->> 'record_id' and r.deleted_at is null
        ) then
          v_skipped := v_skipped + 1;
          continue;
        end if;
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
