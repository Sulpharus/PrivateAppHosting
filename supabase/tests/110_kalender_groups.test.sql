-- Group calendars (ADR 0034): roles, privacy of availability, invitations and copies.
begin;
select plan(36);
select tests.reset();

select tests.create_user('olga@example.com', 'Olga') as olga \gset
select tests.create_user('cem@example.com', 'Cem') as cem \gset
select tests.create_user('mia@example.com', 'Mia') as mia \gset
select tests.create_user('paul@example.com', 'Paul') as paul \gset
select tests.create_user('zoe@example.com', 'Zoe') as zoe \gset
insert into platform.apps (slug, name, description, kind, target, manifest, status) values
  ('kalender', 'Kalender', 'x', 'static', 'cloudflare', '{}', 'online'),
  ('sportplaner', 'Sportplaner', 'x', 'static', 'cloudflare', '{}', 'online');
select platform.register_app_suite('kalender', '[{"type": "event", "access": "delete", "why": "x"},
  {"type": "activity", "access": "read", "why": "x"}, {"type": "task", "access": "read", "why": "x"}]');
insert into platform.app_type_grants (app_slug, type, access) values
  ('kalender', 'event', 'delete'), ('kalender', 'activity', 'read'), ('kalender', 'task', 'read');
insert into platform.app_grants (user_id, app_slug) values
  (:'olga', 'kalender'), (:'cem', 'kalender'), (:'mia', 'kalender'), (:'paul', 'kalender');

-- Only the API (service role) reaches the groups.
select tests.login(:'olga');
select throws_ok('select * from platform.kal_groups', '42501', null, 'users cannot read groups');
select throws_ok(format('select platform.kal_create_group(%L, %L)', :'olga', 'x'), '42501', null,
  'nor call the functions');
select tests.logout();

-- ---------- roles ----------
select platform.kal_create_group(:'olga', 'Freunde') as grp \gset
select is(platform.kal_role(:'grp', :'olga'), 'owner', 'the creator owns the group');
select throws_ok(format('select platform.kal_add_member(%L, %L, %L)', :'olga', :'grp', :'zoe'),
  '22023', 'not_a_kalender_user', 'only people who may use the Kalender can join');
select platform.kal_add_member(:'olga', :'grp', :'cem');
select platform.kal_add_member(:'olga', :'grp', :'mia');
select isnt((select color from platform.kal_members where group_id = :'grp' and user_id = :'cem'),
  (select color from platform.kal_members where group_id = :'grp' and user_id = :'mia'),
  'every member gets their own colour');
select throws_ok(format('select platform.kal_add_member(%L, %L, %L)', :'cem', :'grp', :'paul'),
  '42501', null, 'members cannot add people');
select throws_ok(format('select platform.kal_set_role(%L, %L, %L, %L)', :'cem', :'grp', :'mia', 'coowner'),
  '42501', null, 'only the owner names co-owners');
select platform.kal_set_role(:'olga', :'grp', :'cem', 'coowner');
select lives_ok(format('select platform.kal_add_member(%L, %L, %L)', :'cem', :'grp', :'paul'),
  'co-owners add people');
select throws_ok(format('select platform.kal_set_role(%L, %L, %L, %L)', :'cem', :'grp', :'paul', 'coowner'),
  '42501', null, 'co-owners cannot name co-owners');
select platform.kal_set_can_create(:'cem', :'grp', :'paul', false);
select is((select can_create from platform.kal_members where group_id = :'grp' and user_id = :'paul'),
  false, 'co-owners decide who may create events');
select throws_ok(format('select platform.kal_set_can_create(%L, %L, %L, false)', :'mia', :'grp', :'paul'),
  '42501', null, 'members do not');
select throws_ok(format('select platform.kal_save_event(%L, %L, null, %L, null)', :'paul', :'grp',
  '{"title": "Kino", "starts_at": "2026-12-10T19:00:00Z", "ends_at": "2026-12-10T21:00:00Z"}'),
  '42501', null, 'someone who may not create cannot create');
select platform.kal_set_role(:'olga', :'grp', :'mia', 'coowner');
select throws_ok(format('select platform.kal_remove_member(%L, %L, %L)', :'cem', :'grp', :'mia'),
  '42501', null, 'co-owners cannot remove co-owners');
select platform.kal_set_role(:'olga', :'grp', :'mia', 'member');
select throws_ok(format('select platform.kal_leave(%L, %L)', :'olga', :'grp'), '22023',
  'owner_cannot_leave', 'the owner hands over or deletes instead of leaving');

-- ---------- availability ----------
select platform.gcal_personal(:'mia') as mia_cal \gset
select platform.gcal_personal(:'olga') as olga_cal \gset
insert into platform.records (type, collection_id, title, starts_at, ends_at, place_name, data,
  created_by, created_by_app) values
  ('event', :'mia_cal', 'Arzt', '2026-12-08T09:00:00Z', '2026-12-08T10:00:00Z', 'Praxis', '{}', :'mia', 'kalender'),
  ('event', :'mia_cal', 'Geheim', '2026-12-09T09:00:00Z', '2026-12-09T10:00:00Z', 'Zuhause', '{}', :'mia', 'kalender'),
  ('task', :'mia_cal', 'Steuer', null, null, null, '{}', :'mia', 'kalender');
-- a family calendar Olga owns, where Mia is an editor and Olga wrote an event
insert into platform.collections (name, family, owner_id) values ('Familie', 'kalender', :'olga')
  returning id as fam \gset
insert into platform.collection_members values (:'fam', :'olga', 'owner'), (:'fam', :'mia', 'editor');
insert into platform.records (type, collection_id, title, starts_at, ends_at, place_name, data,
  created_by, created_by_app) values
  ('event', :'fam', 'Omas Geburtstag', '2026-12-10T15:00:00Z', '2026-12-10T18:00:00Z', 'Oma', '{}', :'olga', 'kalender');

select platform.kal_set_shares(:'mia', :'grp', jsonb_build_array(
  jsonb_build_object('source', 'col:' || :'mia_cal', 'detail', true),
  jsonb_build_object('source', 'col:' || :'fam', 'detail', true)));
select platform.kal_availability_rows(:'cem', :'grp', '2026-12-01', '2026-12-31') -> 'members' as rows \gset
select is((select count(*)::int from jsonb_array_elements(:'rows'::jsonb) m,
    jsonb_array_elements(m -> 'records') r where m ->> 'name' = 'Mia'), 3,
  'shared sources come in, tasks do not');
select is((select array_agg(r ->> 'title' order by r ->> 'starts_at') from jsonb_array_elements(:'rows'::jsonb) m,
    jsonb_array_elements(m -> 'records') r where m ->> 'name' = 'Mia'),
  array['Arzt', 'Geheim', null], 'with details only what Mia owns');
select is((select r ->> 'place_name' from jsonb_array_elements(:'rows'::jsonb) m,
    jsonb_array_elements(m -> 'records') r where m ->> 'name' = 'Mia' and r ->> 'starts_at' like '2026-12-10%'),
  null, 'a family event Olga wrote is busy only, without its place');
select is((select r ->> 'id' from jsonb_array_elements(:'rows'::jsonb) m,
    jsonb_array_elements(m -> 'records') r where m ->> 'name' = 'Mia' and r ->> 'starts_at' like '2026-12-10%'),
  null, 'nor its id');
select platform.kal_set_shares(:'mia', :'grp', jsonb_build_array(
  jsonb_build_object('source', 'col:' || :'mia_cal', 'detail', false)));
select is((select count(*)::int from jsonb_array_elements(
    platform.kal_availability_rows(:'cem', :'grp', '2026-12-01', '2026-12-31') -> 'members') m,
    jsonb_array_elements(m -> 'records') r where m ->> 'name' = 'Mia' and r ? 'title'), 0,
  'busy only: no title at all');
select is((select count(*)::int from jsonb_array_elements(
    platform.kal_availability_rows(:'mia', :'grp', '2026-12-01', '2026-12-31') -> 'members') m,
    jsonb_array_elements(m -> 'records') r where m ->> 'name' = 'Mia' and r ? 'title'), 2,
  'but Mia sees her own details');
select throws_ok(format('select platform.kal_availability_rows(%L, %L, now(), now())', :'zoe', :'grp'),
  '42501', null, 'outsiders see nothing');
select platform.kal_set_hours(:'mia', '[{"weekday": 0, "start": 1080, "end": 1320}]', 'Europe/Berlin');
select is((select m -> 'hours' -> 0 ->> 'start' from jsonb_array_elements(
    platform.kal_availability_rows(:'cem', :'grp', '2026-12-01', '2026-12-31') -> 'members') m
    where m ->> 'name' = 'Mia'), '1080', 'available hours come along');

-- ---------- shared events ----------
select platform.kal_save_event(:'olga', :'grp', null,
  '{"title": "Kino", "starts_at": "2026-12-12T19:00:00Z", "ends_at": "2026-12-12T21:00:00Z", "place": "Delphi"}',
  array[:'mia', :'cem']::uuid[]) as ev \gset
select is((select status from platform.kal_participants where event_id = :'ev' and user_id = :'olga'),
  'accepted', 'the creator takes part');
select is((select status from platform.kal_participants where event_id = :'ev' and user_id = :'mia'),
  'pending', 'others are invited');
select is((select count(*)::int from platform.records where created_by = :'mia' and data ->> 'group_event' = :'ev'),
  0, 'nothing lands in a calendar before accepting');
select is((select count(*)::int from platform.records where created_by = :'olga' and data ->> 'group_event' = :'ev'
  and collection_id = :'olga_cal'), 1, 'the creator has it in Meine Termine');
select platform.kal_rsvp(:'mia', :'ev', 'accepted') as copy \gset
select is((select title from platform.records where id = :'copy'), 'Kino', 'accepting copies it');
select is(platform.gcal_editable(:'mia', (select r from platform.records r where id = :'copy')), false,
  'the copy is not edited from Google or Apple');
select is((select count(*)::int from jsonb_array_elements(
    platform.kal_availability_rows(:'cem', :'grp', '2026-12-01', '2026-12-31') -> 'members') m,
    jsonb_array_elements(m -> 'records') r where m ->> 'name' = 'Mia' and r ->> 'starts_at' like '2026-12-12%'), 0,
  'copies of the group''s own events are not shown twice');
select platform.kal_save_event(:'olga', :'grp', :'ev',
  '{"title": "Kino (später)", "starts_at": "2026-12-12T20:00:00Z", "ends_at": "2026-12-12T22:00:00Z"}',
  array[:'mia', :'cem']::uuid[]);
select is((select title || ' ' || to_char(starts_at at time zone 'UTC', 'HH24') from platform.records where id = :'copy'),
  'Kino (später) 20', 'changes reach accepted copies');
select is((select status from platform.kal_participants where event_id = :'ev' and user_id = :'mia'),
  'accepted', 'and keep the answer');
select throws_ok(format('select platform.kal_save_event(%L, %L, %L, %L, null)', :'mia', :'grp', :'ev',
  '{"title": "x", "starts_at": "2026-12-12T20:00:00Z", "ends_at": "2026-12-12T22:00:00Z"}'),
  '42501', null, 'only the creator, owner and co-owners change it');
select platform.kal_rsvp(:'mia', :'ev', 'declined');
select isnt((select deleted_at from platform.records where id = :'copy'), null, 'declining removes the copy');

-- a copy of this group's event shown in another group is busy only, even "with details"
select platform.kal_rsvp(:'mia', :'ev', 'accepted');
select platform.kal_create_group(:'olga', 'Andere') as grp2 \gset
select platform.kal_add_member(:'olga', :'grp2', :'mia');
select platform.kal_set_shares(:'mia', :'grp2', jsonb_build_array(
  jsonb_build_object('source', 'col:' || :'mia_cal', 'detail', true)));
select is((select count(*)::int from jsonb_array_elements(
    platform.kal_availability_rows(:'olga', :'grp2', '2026-12-01', '2026-12-31') -> 'members') m,
    jsonb_array_elements(m -> 'records') r
    where m ->> 'name' = 'Mia' and r ->> 'starts_at' like '2026-12-12%' and not r ? 'title'), 1,
  'copies of other groups'' events carry no details');
select platform.kal_rsvp(:'mia', :'ev', 'declined');

-- removing a member takes their invitations and copies along (Review Focus 1)
select platform.kal_rsvp(:'cem', :'ev', 'accepted') as cem_copy \gset
select platform.kal_set_role(:'olga', :'grp', :'cem', 'member');
select platform.kal_remove_member(:'olga', :'grp', :'cem');
select ok((select deleted_at is not null from platform.records where id = :'cem_copy')
  and not exists (select 1 from platform.kal_participants where user_id = :'cem')
  and not exists (select 1 from platform.kal_shares where user_id = :'cem'),
  'kal_remove_member_cleans_up');

select platform.kal_delete_group(:'olga', :'grp');
select is((select count(*)::int from platform.records where data ->> 'group_event' = :'ev' and deleted_at is null),
  0, 'deleting the group removes every copy');

select * from finish();
rollback;
