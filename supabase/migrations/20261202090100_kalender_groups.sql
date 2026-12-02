-- Group calendars in the Kalender (ADR 0034): MiniNode users plan together. Members share chosen
-- sources of their own calendar (busy only or with details), set their available hours, and see
-- where their free time overlaps. Shared events have participants who accept or decline; an
-- accepted event is copied into the participant's own calendar ("Meine Termine", data.group_event)
-- and so reaches Google or Apple when that calendar is synced.
--
-- Like the calendar sync (ADR 0010) these tables are reached only through the API (service role),
-- which checks the Kalender's origin and grant. Every function takes the acting user and enforces
-- the roles itself:
--   owner     everything; names co-owners; hands the group over; deletes it
--   coowner   adds members, removes members who are not co-owners, sets "may create events"
--   member    shares their availability, answers invitations, creates events when allowed

create table platform.kal_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table platform.kal_members (
  group_id uuid not null references platform.kal_groups (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'coowner', 'member')),
  can_create boolean not null default true,
  color text not null check (color ~ '^(blue|green|violet|amber|rose|teal|gray)$'),
  added_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index kal_members_user_idx on platform.kal_members (user_id);

-- Available hours per person (not per group), local wall-clock minutes in `tz`.
-- No rows: the default (Mon–Fri 17–22, Sat–Sun 9–22).
create table platform.kal_hours (
  user_id uuid not null references auth.users (id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6), -- 0 = Monday
  start_min smallint not null check (start_min between 0 and 1439),
  end_min smallint not null check (end_min between 1 and 1440),
  tz text not null default 'Europe/Berlin' check (char_length(tz) <= 60),
  primary key (user_id, weekday, start_min),
  check (end_min > start_min)
);

-- What a member shows the group: Kalender source ids with or without details.
create table platform.kal_shares (
  group_id uuid not null,
  user_id uuid not null,
  source text not null check (source ~ '^(col:[0-9a-f-]{36}|app:[a-z][a-z0-9-]{0,30}[a-z0-9]:[a-z_]{1,40})$'),
  detail boolean not null default false,
  primary key (group_id, user_id, source),
  foreign key (group_id, user_id) references platform.kal_members (group_id, user_id) on delete cascade
);

create table platform.kal_events (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references platform.kal_groups (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  rrule text check (char_length(rrule) <= 500),
  exdates text[] not null default '{}' check (cardinality(exdates) <= 500),
  place text check (char_length(place) <= 300),
  description text check (char_length(description) <= 10000),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at >= starts_at)
);
create index kal_events_group_idx on platform.kal_events (group_id, starts_at);

create table platform.kal_participants (
  event_id uuid not null references platform.kal_events (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  -- the copy in the participant's own calendar while accepted
  record_id uuid references platform.records (id) on delete set null,
  responded_at timestamptz,
  primary key (event_id, user_id)
);
create index kal_participants_user_idx on platform.kal_participants (user_id, status);

alter table platform.kal_groups enable row level security;
alter table platform.kal_members enable row level security;
alter table platform.kal_hours enable row level security;
alter table platform.kal_shares enable row level security;
alter table platform.kal_events enable row level security;
alter table platform.kal_participants enable row level security;
revoke all on platform.kal_groups, platform.kal_members, platform.kal_hours, platform.kal_shares,
  platform.kal_events, platform.kal_participants from public, anon, authenticated;
grant all on platform.kal_groups, platform.kal_members, platform.kal_hours, platform.kal_shares,
  platform.kal_events, platform.kal_participants to service_role;

create trigger kal_groups_touch before update on platform.kal_groups
  for each row execute function platform.touch_updated_at();

-- ---------- helpers ----------

create function platform.kal_forbidden() returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'forbidden' using errcode = '42501';
end;
$$;

create function platform.kal_role(p_group uuid, p_user uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from platform.kal_members where group_id = p_group and user_id = p_user;
$$;

-- The first colour no member of the group has yet (the palette repeats after seven people).
create function platform.kal_next_color(p_group uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select c from unnest(array['blue', 'rose', 'green', 'amber', 'violet', 'teal', 'gray'])
    with ordinality as p(c, n)
  order by (select count(*) from platform.kal_members m where m.group_id = p_group and m.color = p.c), n
  limit 1;
$$;

-- Writes (or rewrites) the copy of a shared event in a participant's own calendar.
create function platform.kal_write_copy(p_event platform.kal_events, p_user uuid, p_record uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_col uuid := platform.gcal_personal(p_user);
  v_data jsonb := jsonb_strip_nulls(jsonb_build_object(
    'group_event', p_event.id::text,
    'all_day', case when p_event.all_day then true end,
    'description', p_event.description,
    'recurrence', case when p_event.rrule is not null then jsonb_strip_nulls(jsonb_build_object(
      'rrule', p_event.rrule,
      'exdates', case when cardinality(p_event.exdates) > 0 then to_jsonb(p_event.exdates) end)) end));
  v_fields jsonb := jsonb_build_object('title', p_event.title, 'starts_at', p_event.starts_at,
    'ends_at', p_event.ends_at, 'data', v_data);
  v_id uuid;
begin
  if p_record is not null then
    update platform.records set title = p_event.title, starts_at = p_event.starts_at,
      ends_at = p_event.ends_at, place_name = p_event.place,
      -- the participant's own reminders and colour stay
      data = (data - 'all_day' - 'description' - 'recurrence') || v_data,
      deleted_at = null, updated_by_app = 'kalender',
      identity_hash = platform.identity_hash('event', v_fields),
      version = version + 1, updated_at = now()
    where id = p_record
    returning id into v_id;
    if v_id is not null then return v_id; end if;
  end if;
  insert into platform.records (type, collection_id, title, starts_at, ends_at, place_name, data,
    source_app, source_key, created_by, created_by_app, updated_by_app, identity_hash)
  values ('event', v_col, p_event.title, p_event.starts_at, p_event.ends_at, p_event.place, v_data,
    'kalender', 'group:' || p_event.id, p_user, 'kalender', 'kalender',
    platform.identity_hash('event', v_fields))
  on conflict (collection_id, source_app, type, source_key) where source_key is not null
  do update set title = excluded.title, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
    place_name = excluded.place_name,
    data = (platform.records.data - 'all_day' - 'description' - 'recurrence') || excluded.data,
    deleted_at = null, version = platform.records.version + 1, updated_at = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Removes a participant's copy (declined, left, removed, event deleted).
create function platform.kal_drop_copy(p_record uuid) returns void
language sql
security definer
set search_path = ''
as $$
  update platform.records set deleted_at = now(), version = version + 1, updated_at = now()
  where id = p_record and deleted_at is null;
$$;

-- Everything a member leaving the group leaves behind: invitations and copies.
create function platform.kal_forget_member(p_group uuid, p_user uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform platform.kal_drop_copy(p.record_id)
  from platform.kal_participants p
  join platform.kal_events e on e.id = p.event_id
  where e.group_id = p_group and p.user_id = p_user and p.record_id is not null;
  delete from platform.kal_participants p using platform.kal_events e
  where e.id = p.event_id and e.group_id = p_group and p.user_id = p_user;
  delete from platform.kal_members where group_id = p_group and user_id = p_user;
end;
$$;

-- ---------- groups and members ----------

create function platform.kal_create_group(p_actor uuid, p_name text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not platform.gcal_allowed(p_actor) then perform platform.kal_forbidden(); end if;
  insert into platform.kal_groups (name, owner_id) values (trim(p_name), p_actor) returning id into v_id;
  insert into platform.kal_members (group_id, user_id, role, can_create, color)
  values (v_id, p_actor, 'owner', true, 'blue');
  return v_id;
end;
$$;

create function platform.kal_rename_group(p_actor uuid, p_group uuid, p_name text) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if platform.kal_role(p_group, p_actor) is distinct from 'owner'
    and platform.kal_role(p_group, p_actor) is distinct from 'coowner' then
    perform platform.kal_forbidden();
  end if;
  update platform.kal_groups set name = trim(p_name) where id = p_group;
end;
$$;

-- Owner or co-owner adds someone who may use the Kalender.
create function platform.kal_add_member(p_actor uuid, p_group uuid, p_user uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(platform.kal_role(p_group, p_actor), 'none') not in ('owner', 'coowner') then
    perform platform.kal_forbidden();
  end if;
  if not platform.gcal_allowed(p_user) then
    raise exception 'not_a_kalender_user' using errcode = '22023';
  end if;
  if (select count(*) from platform.kal_members where group_id = p_group) >= 50 then
    raise exception 'group_full' using errcode = '22023';
  end if;
  insert into platform.kal_members (group_id, user_id, role, can_create, color)
  values (p_group, p_user, 'member', true, platform.kal_next_color(p_group))
  on conflict do nothing;
end;
$$;

-- The owner removes anyone else; a co-owner removes members who are not co-owners.
create function platform.kal_remove_member(p_actor uuid, p_group uuid, p_user uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text := platform.kal_role(p_group, p_actor);
  v_target text := platform.kal_role(p_group, p_user);
begin
  if v_target is null then return; end if;
  if p_user = p_actor or v_target = 'owner'
    or not (v_actor = 'owner' or (v_actor = 'coowner' and v_target = 'member')) then
    perform platform.kal_forbidden();
  end if;
  perform platform.kal_forget_member(p_group, p_user);
end;
$$;

-- Only the owner names co-owners (or takes it back). Handing over (`owner`) makes the old owner
-- a co-owner.
create function platform.kal_set_role(p_actor uuid, p_group uuid, p_user uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if platform.kal_role(p_group, p_actor) is distinct from 'owner' or p_user = p_actor
    or platform.kal_role(p_group, p_user) is null or p_role not in ('owner', 'coowner', 'member') then
    perform platform.kal_forbidden();
  end if;
  if p_role = 'owner' then
    update platform.kal_members set role = 'coowner' where group_id = p_group and user_id = p_actor;
    update platform.kal_groups set owner_id = p_user where id = p_group;
  end if;
  update platform.kal_members set role = p_role,
    can_create = case when p_role = 'member' then can_create else true end
  where group_id = p_group and user_id = p_user;
end;
$$;

-- Owner and co-owners decide who may create shared events (they always may themselves).
create function platform.kal_set_can_create(p_actor uuid, p_group uuid, p_user uuid, p_can boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(platform.kal_role(p_group, p_actor), 'none') not in ('owner', 'coowner')
    or platform.kal_role(p_group, p_user) is distinct from 'member' then
    perform platform.kal_forbidden();
  end if;
  update platform.kal_members set can_create = p_can where group_id = p_group and user_id = p_user;
end;
$$;

-- Each member picks their own colour.
create function platform.kal_set_color(p_actor uuid, p_group uuid, p_color text) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if platform.kal_role(p_group, p_actor) is null then perform platform.kal_forbidden(); end if;
  update platform.kal_members set color = p_color where group_id = p_group and user_id = p_actor;
end;
$$;

-- Leaving: members and co-owners; the owner hands the group over or deletes it first.
create function platform.kal_leave(p_actor uuid, p_group uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if platform.kal_role(p_group, p_actor) is null then return; end if;
  if platform.kal_role(p_group, p_actor) = 'owner' then
    raise exception 'owner_cannot_leave' using errcode = '22023';
  end if;
  perform platform.kal_forget_member(p_group, p_actor);
end;
$$;

create function platform.kal_delete_group(p_actor uuid, p_group uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if platform.kal_role(p_group, p_actor) is distinct from 'owner' then
    perform platform.kal_forbidden();
  end if;
  perform platform.kal_drop_copy(p.record_id)
  from platform.kal_participants p join platform.kal_events e on e.id = p.event_id
  where e.group_id = p_group and p.record_id is not null;
  delete from platform.kal_groups where id = p_group;
end;
$$;

-- ---------- availability ----------

-- Replaces what the member shows the group ([{source, detail}]).
create function platform.kal_set_shares(p_actor uuid, p_group uuid, p_shares jsonb) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if platform.kal_role(p_group, p_actor) is null then perform platform.kal_forbidden(); end if;
  if jsonb_typeof(p_shares) <> 'array' or jsonb_array_length(p_shares) > 100 then
    raise exception 'invalid_shares' using errcode = '22023';
  end if;
  delete from platform.kal_shares where group_id = p_group and user_id = p_actor;
  insert into platform.kal_shares (group_id, user_id, source, detail)
  select distinct on (s ->> 'source') p_group, p_actor, s ->> 'source',
    coalesce((s ->> 'detail')::boolean, false)
  from jsonb_array_elements(p_shares) s;
end;
$$;

-- Replaces the member's available hours ([{weekday, start, end}] in minutes, time zone p_tz).
create function platform.kal_set_hours(p_actor uuid, p_hours jsonb, p_tz text) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(p_hours) <> 'array' or jsonb_array_length(p_hours) > 70 then
    raise exception 'invalid_hours' using errcode = '22023';
  end if;
  delete from platform.kal_hours where user_id = p_actor;
  insert into platform.kal_hours (user_id, weekday, start_min, end_min, tz)
  select p_actor, (x ->> 'weekday')::smallint, (x ->> 'start')::smallint, (x ->> 'end')::smallint,
    coalesce(p_tz, 'Europe/Berlin')
  from jsonb_array_elements(p_hours) x
  on conflict (user_id, weekday, start_min) do update set end_min = greatest(
    platform.kal_hours.end_min, excluded.end_min);
end;
$$;

/*
 * What the members of a group show it between p_from and p_to: per member their available hours
 * and the records of their shared sources (types event and activity, which the Kalender may read).
 * A record carries title and place only when its member shows the source with details AND owns
 * it (created it in a calendar they own); everything else is busy only. The acting member's own
 * records always come with details. Copies of this group's shared events are left out (the group
 * shows the events themselves). The API expands series and applies the busy rule.
 */
create function platform.kal_availability_rows(
  p_actor uuid, p_group uuid, p_from timestamptz, p_to timestamptz
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if platform.kal_role(p_group, p_actor) is null then perform platform.kal_forbidden(); end if;
  return (
    with members as (
      select m.user_id, m.color, coalesce(p.display_name, 'Jemand') as name
      from platform.kal_members m
      left join platform.profiles p on p.user_id = m.user_id
      where m.group_id = p_group
    ),
    readable as (
      select type from platform.app_type_grants where app_slug = 'kalender' and type in ('event', 'activity')
    ),
    shared as (
      select s.user_id, s.source, s.detail, r.*, cm.role as member_role, c.owner_id as col_owner
      from platform.kal_shares s
      join platform.collection_members cm on cm.user_id = s.user_id
      join platform.collections c on c.id = cm.collection_id and c.deleted_at is null
      join platform.records r on r.collection_id = cm.collection_id
      where s.group_id = p_group
        and r.deleted_at is null
        and r.type in (select type from readable)
        and r.starts_at is not null
        and r.starts_at < p_to
        and (coalesce(r.ends_at, r.starts_at) >= p_from or r.data ? 'recurrence')
        and not coalesce(r.data ->> 'group_event' in (
          select id::text from platform.kal_events where group_id = p_group), false)
        and (
          (s.source like 'col:%' and coalesce(r.created_by_app, r.source_app, 'kalender') in
              ('kalender', 'google', 'apple')
            and 'col:' || r.collection_id = s.source)
          or (s.source like 'app:%' and coalesce(r.created_by_app, r.source_app, 'kalender') <> 'kalender'
            and 'app:' || coalesce(r.created_by_app, r.source_app) || ':' || r.type = s.source)
        )
    ),
    rows as (
      select distinct on (sh.user_id, sh.id) sh.user_id,
        -- copies of other groups' events were written by someone else: busy only
        (sh.user_id = p_actor or (sh.detail and sh.member_role = 'owner'
          and sh.col_owner = sh.user_id and sh.created_by = sh.user_id
          and not (sh.data ? 'group_event'))) as detail,
        sh.id, sh.starts_at, sh.ends_at, sh.title, sh.place_name, sh.data, sh.type
      from shared sh
      order by sh.user_id, sh.id, sh.detail desc
    )
    select jsonb_build_object(
      'members', coalesce((select jsonb_agg(jsonb_build_object(
        'userId', m.user_id,
        'name', m.name,
        'color', m.color,
        'hours', coalesce((select jsonb_agg(jsonb_build_object('weekday', h.weekday,
          'start', h.start_min, 'end', h.end_min, 'tz', h.tz) order by h.weekday, h.start_min)
          from platform.kal_hours h where h.user_id = m.user_id), '[]'),
        'records', coalesce((select jsonb_agg(
          jsonb_strip_nulls(jsonb_build_object(
            'id', case when r.detail then r.id end,
            'type', r.type,
            'starts_at', r.starts_at,
            'ends_at', r.ends_at,
            'detail', r.detail,
            'title', case when r.detail then r.title end,
            'place_name', case when r.detail then r.place_name end,
            'data', jsonb_strip_nulls(jsonb_build_object(
              'all_day', r.data -> 'all_day',
              'busy', r.data -> 'busy',
              'status', r.data -> 'status',
              'plan_status', r.data -> 'plan_status',
              'recurrence', r.data -> 'recurrence')))))
          from rows r where r.user_id = m.user_id), '[]')
      ) order by m.name) from members m), '[]'))
  );
end;
$$;

-- ---------- shared events ----------

/*
 * Creates (p_event null) or changes a shared event. p_fields: {title, starts_at, ends_at,
 * all_day, rrule, exdates, place, description}. p_participants: the members taking part; the
 * creator is always one and has accepted. New participants are invited (pending), removed ones
 * lose their copy, accepted copies follow every change. Returns the event id.
 */
create function platform.kal_save_event(
  p_actor uuid, p_group uuid, p_event uuid, p_fields jsonb, p_participants uuid[]
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := platform.kal_role(p_group, p_actor);
  v_ev platform.kal_events;
  v_p platform.kal_participants;
  v_people uuid[];
begin
  if v_role is null then perform platform.kal_forbidden(); end if;
  if p_event is null then
    if not (v_role in ('owner', 'coowner') or (select can_create from platform.kal_members
        where group_id = p_group and user_id = p_actor)) then
      perform platform.kal_forbidden();
    end if;
    insert into platform.kal_events (group_id, created_by, title, starts_at, ends_at, all_day,
      rrule, exdates, place, description)
    values (p_group, p_actor, trim(p_fields ->> 'title'), (p_fields ->> 'starts_at')::timestamptz,
      (p_fields ->> 'ends_at')::timestamptz, coalesce((p_fields ->> 'all_day')::boolean, false),
      nullif(p_fields ->> 'rrule', ''),
      coalesce(array(select jsonb_array_elements_text(p_fields -> 'exdates')), '{}'),
      nullif(trim(p_fields ->> 'place'), ''), nullif(p_fields ->> 'description', ''))
    returning * into v_ev;
  else
    select * into v_ev from platform.kal_events where id = p_event and group_id = p_group for update;
    if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
    if not (v_role in ('owner', 'coowner') or v_ev.created_by = p_actor) then
      perform platform.kal_forbidden();
    end if;
    update platform.kal_events set title = trim(p_fields ->> 'title'),
      starts_at = (p_fields ->> 'starts_at')::timestamptz,
      ends_at = (p_fields ->> 'ends_at')::timestamptz,
      all_day = coalesce((p_fields ->> 'all_day')::boolean, false),
      rrule = nullif(p_fields ->> 'rrule', ''),
      exdates = coalesce(array(select jsonb_array_elements_text(p_fields -> 'exdates')), '{}'),
      place = nullif(trim(p_fields ->> 'place'), ''),
      description = nullif(p_fields ->> 'description', ''),
      version = version + 1, updated_at = now()
    where id = v_ev.id
    returning * into v_ev;
  end if;

  -- participants: members only; the creator always takes part
  select coalesce(array_agg(distinct m.user_id), '{}') into v_people
  from platform.kal_members m
  where m.group_id = p_group
    and (m.user_id = any (coalesce(p_participants, '{}')) or m.user_id = v_ev.created_by);
  for v_p in select * from platform.kal_participants
    where event_id = v_ev.id and not (user_id = any (v_people)) loop
    if v_p.record_id is not null then perform platform.kal_drop_copy(v_p.record_id); end if;
    delete from platform.kal_participants where event_id = v_ev.id and user_id = v_p.user_id;
  end loop;
  insert into platform.kal_participants (event_id, user_id, status, responded_at)
  select v_ev.id, u, case when u = v_ev.created_by then 'accepted' else 'pending' end,
    case when u = v_ev.created_by then now() end
  from unnest(v_people) u
  on conflict do nothing;
  -- accepted participants get (or keep) their copy, up to date
  for v_p in select * from platform.kal_participants where event_id = v_ev.id and status = 'accepted' loop
    update platform.kal_participants set record_id = platform.kal_write_copy(v_ev, v_p.user_id, v_p.record_id)
    where event_id = v_ev.id and user_id = v_p.user_id;
  end loop;
  return v_ev.id;
end;
$$;

create function platform.kal_delete_event(p_actor uuid, p_event uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ev platform.kal_events;
begin
  select * into v_ev from platform.kal_events where id = p_event;
  if not found then return; end if;
  if not (coalesce(platform.kal_role(v_ev.group_id, p_actor), 'none') in ('owner', 'coowner')
      or (v_ev.created_by = p_actor and platform.kal_role(v_ev.group_id, p_actor) is not null)) then
    perform platform.kal_forbidden();
  end if;
  perform platform.kal_drop_copy(record_id) from platform.kal_participants
  where event_id = p_event and record_id is not null;
  delete from platform.kal_events where id = p_event;
end;
$$;

-- A participant accepts (the event lands in their calendar) or declines (its copy goes).
create function platform.kal_rsvp(p_actor uuid, p_event uuid, p_status text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p platform.kal_participants;
  v_ev platform.kal_events;
  v_record uuid;
begin
  if p_status not in ('accepted', 'declined') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  select * into v_p from platform.kal_participants where event_id = p_event and user_id = p_actor
  for update;
  if not found then perform platform.kal_forbidden(); end if;
  select * into v_ev from platform.kal_events where id = p_event;
  if p_status = 'accepted' then
    v_record := platform.kal_write_copy(v_ev, p_actor, v_p.record_id);
  elsif v_p.record_id is not null then
    perform platform.kal_drop_copy(v_p.record_id);
  end if;
  update platform.kal_participants set status = p_status, record_id = v_record, responded_at = now()
  where event_id = p_event and user_id = p_actor;
  return v_record;
end;
$$;

/*
 * Everything the Kalender shows about groups for one person: their groups with members, what they
 * share there, the shared events (with everyone's answer) that end after p_since or repeat, their
 * open invitations and their available hours.
 */
create function platform.kal_overview(p_actor uuid, p_since timestamptz) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select g.*, m.role, m.can_create, m.color
    from platform.kal_groups g
    join platform.kal_members m on m.group_id = g.id and m.user_id = p_actor
  )
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object(
      'id', g.id, 'name', g.name, 'role', g.role, 'canCreate', g.can_create or g.role <> 'member',
      'color', g.color,
      'members', (select jsonb_agg(jsonb_build_object('userId', m.user_id,
          'name', coalesce(p.display_name, 'Jemand'), 'role', m.role,
          'canCreate', m.can_create or m.role <> 'member', 'color', m.color)
          order by m.role = 'owner' desc, m.role = 'coowner' desc, p.display_name)
        from platform.kal_members m left join platform.profiles p on p.user_id = m.user_id
        where m.group_id = g.id),
      'shares', coalesce((select jsonb_agg(jsonb_build_object('source', s.source, 'detail', s.detail))
        from platform.kal_shares s where s.group_id = g.id and s.user_id = p_actor), '[]'),
      'events', coalesce((select jsonb_agg(jsonb_build_object(
          'id', e.id, 'title', e.title, 'startsAt', e.starts_at, 'endsAt', e.ends_at,
          'allDay', e.all_day, 'rrule', e.rrule, 'exdates', e.exdates, 'place', e.place,
          'description', e.description, 'createdBy', e.created_by,
          'participants', (select jsonb_agg(jsonb_build_object('userId', pp.user_id,
              'status', pp.status) order by pp.user_id)
            from platform.kal_participants pp where pp.event_id = e.id))
          order by e.starts_at)
        from platform.kal_events e
        where e.group_id = g.id and (e.ends_at >= p_since or e.rrule is not null)), '[]')
    ) order by g.name) from mine g), '[]'),
    'invitations', coalesce((select jsonb_agg(jsonb_build_object('eventId', e.id,
        'groupId', e.group_id, 'groupName', g.name, 'title', e.title, 'startsAt', e.starts_at,
        'endsAt', e.ends_at, 'allDay', e.all_day, 'rrule', e.rrule, 'place', e.place,
        'from', coalesce(pr.display_name, 'Jemand')) order by e.starts_at)
      from platform.kal_participants p
      join platform.kal_events e on e.id = p.event_id
      join platform.kal_groups g on g.id = e.group_id
      left join platform.profiles pr on pr.user_id = e.created_by
      where p.user_id = p_actor and p.status = 'pending'
        and (e.ends_at >= now() or e.rrule is not null)), '[]'),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('weekday', h.weekday, 'start', h.start_min,
        'end', h.end_min, 'tz', h.tz) order by h.weekday, h.start_min)
      from platform.kal_hours h where h.user_id = p_actor), '[]')
  );
$$;

revoke execute on function
  platform.kal_forbidden(), platform.kal_role(uuid, uuid), platform.kal_next_color(uuid),
  platform.kal_write_copy(platform.kal_events, uuid, uuid), platform.kal_drop_copy(uuid),
  platform.kal_forget_member(uuid, uuid), platform.kal_create_group(uuid, text),
  platform.kal_rename_group(uuid, uuid, text), platform.kal_add_member(uuid, uuid, uuid),
  platform.kal_remove_member(uuid, uuid, uuid), platform.kal_set_role(uuid, uuid, uuid, text),
  platform.kal_set_can_create(uuid, uuid, uuid, boolean), platform.kal_set_color(uuid, uuid, text),
  platform.kal_leave(uuid, uuid), platform.kal_delete_group(uuid, uuid),
  platform.kal_set_shares(uuid, uuid, jsonb), platform.kal_set_hours(uuid, jsonb, text),
  platform.kal_availability_rows(uuid, uuid, timestamptz, timestamptz),
  platform.kal_save_event(uuid, uuid, uuid, jsonb, uuid[]), platform.kal_delete_event(uuid, uuid),
  platform.kal_rsvp(uuid, uuid, text), platform.kal_overview(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function
  platform.kal_forbidden(), platform.kal_role(uuid, uuid), platform.kal_next_color(uuid),
  platform.kal_write_copy(platform.kal_events, uuid, uuid), platform.kal_drop_copy(uuid),
  platform.kal_forget_member(uuid, uuid), platform.kal_create_group(uuid, text),
  platform.kal_rename_group(uuid, uuid, text), platform.kal_add_member(uuid, uuid, uuid),
  platform.kal_remove_member(uuid, uuid, uuid), platform.kal_set_role(uuid, uuid, uuid, text),
  platform.kal_set_can_create(uuid, uuid, uuid, boolean), platform.kal_set_color(uuid, uuid, text),
  platform.kal_leave(uuid, uuid), platform.kal_delete_group(uuid, uuid),
  platform.kal_set_shares(uuid, uuid, jsonb), platform.kal_set_hours(uuid, jsonb, text),
  platform.kal_availability_rows(uuid, uuid, timestamptz, timestamptz),
  platform.kal_save_event(uuid, uuid, uuid, jsonb, uuid[]), platform.kal_delete_event(uuid, uuid),
  platform.kal_rsvp(uuid, uuid, text), platform.kal_overview(uuid, timestamptz)
  to service_role;
