-- Calendar sync for Google and Apple side by side (ADR 0033).
begin;
select plan(20);
select tests.reset();

select tests.create_user('mia@example.com', 'Mia') as mia_id \gset
insert into platform.apps (slug, name, description, kind, target, manifest, status) values
  ('kalender', 'Kalender', 'x', 'static', 'cloudflare', '{}', 'online');
select platform.register_app_suite('kalender', '[{"type": "event", "access": "delete", "why": "x"}]');
insert into platform.app_type_grants (app_slug, type, access) values ('kalender', 'event', 'delete');
insert into platform.app_grants (user_id, app_slug) values (:'mia_id', 'kalender');
insert into platform.gcal_sync (user_id, provider, enabled) values
  (:'mia_id', 'google', true), (:'mia_id', 'apple', true);

-- Apple credentials are out of reach for users.
select tests.login(:'mia_id');
select throws_ok('select * from platform.caldav_accounts', '42501', null,
  'users cannot read Apple accounts');
select tests.logout();

-- Both providers run on their own.
select isnt(platform.gcal_begin(:'mia_id', null, 'google'), null, 'google starts');
select isnt(platform.gcal_begin(:'mia_id', null, 'apple'), null, 'apple starts at the same time');
select platform.gcal_finish(:'mia_id', null, false, 'apple');
select is((select status from platform.gcal_sync where user_id = :'mia_id' and provider = 'google'),
  'running', 'finishing apple leaves google running');

-- An iCloud calendar comes in with records marked as Apple's.
select platform.gcal_calendars_sync(:'mia_id', '/cal/mininode/', '[
  {"google_id": "/cal/home/", "name": "", "color": "green", "writable": true}]', 'apple');
select is((select name from platform.gcal_calendars where provider = 'apple'), 'iCloud',
  'nameless calendars are called iCloud');
select platform.gcal_apply(:'mia_id', '/cal/home/', 'pull', '[
  {"event_id": "/cal/home/a.ics", "etag": "e1", "fields": {"title": "Yoga",
   "starts_at": "2026-12-03T17:00:00Z", "ends_at": "2026-12-03T18:00:00Z", "data": {"busy": false}}}]',
  'sync-1', null, null, 'apple');
select is((select source_app from platform.records where title = 'Yoga'), 'apple',
  'pulled records come from apple');
select id as yoga from platform.records where title = 'Yoga' \gset

-- A series whose changed occurrence iCloud dropped: the single event goes too.
select platform.gcal_apply(:'mia_id', '/cal/home/', 'pull', '[
  {"event_id": "/cal/home/s.ics", "etag": "s1", "occurrences": ["/cal/home/s.ics#2026-12-10T19:00"],
   "fields": {"title": "Kurs", "starts_at": "2026-12-03T18:00:00Z", "ends_at": "2026-12-03T19:00:00Z",
   "data": {"recurrence": {"rrule": "FREQ=WEEKLY", "exdates": ["2026-12-10T19:00"]}}}},
  {"event_id": "/cal/home/s.ics#2026-12-10T19:00", "etag": "s1", "master_event_id": "/cal/home/s.ics",
   "exdate_key": "2026-12-10T19:00", "fields": {"title": "Kurs (später)", "starts_at": "2026-12-10T19:00:00Z",
   "ends_at": "2026-12-10T20:00:00Z", "data": {}}}]', null, null, null, 'apple');
select platform.gcal_apply(:'mia_id', '/cal/home/', 'pull', '[
  {"event_id": "/cal/home/s.ics", "etag": "s2", "occurrences": [], "updated": "2030-01-01T00:00:00Z",
   "fields": {"title": "Kurs", "starts_at": "2026-12-03T18:00:00Z", "ends_at": "2026-12-03T19:00:00Z",
   "data": {"recurrence": {"rrule": "FREQ=WEEKLY"}}}}]', null, null, null, 'apple');
select is((select count(*)::int from platform.records where title = 'Kurs (später)' and deleted_at is null), 0,
  'a dropped occurrence does not stay twice');

-- The same record can be linked in Google and Apple.
select platform.gcal_save_links(:'mia_id', jsonb_build_array(jsonb_build_object('record_id', :'yoga',
  'calendar_id', 'mn', 'event_id', 'g-yoga', 'etag', null, 'version', 1, 'kind', 'push')), '[]', 'google');
select is((select count(*)::int from platform.gcal_links where record_id = :'yoga'), 2,
  'one link per provider');

-- Switching Apple off keeps Google's links.
select platform.gcal_disable(:'mia_id', 'apple');
select is((select count(*)::int from platform.gcal_links where record_id = :'yoga'), 1,
  'apple off removes only its links');
select is((select provider from platform.gcal_links where record_id = :'yoga'), 'google',
  'google stays');
select is((select deleted_at is not null from platform.records where id = :'yoga'), true,
  'apple calendars leave MiniNode');

-- busy belongs to the provider: a pulled change replaces it.
select platform.gcal_personal(:'mia_id') as personal \gset
insert into platform.records (type, collection_id, title, starts_at, ends_at, data, created_by,
  created_by_app) values ('event', :'personal', 'Kopie', '2026-12-05T10:00:00Z',
  '2026-12-05T11:00:00Z', jsonb_build_object('group_event', gen_random_uuid()::text), :'mia_id',
  'kalender') returning id as copy \gset
select is(platform.gcal_editable(:'mia_id', (select r from platform.records r where id = :'copy')),
  false, 'copies of group events are not edited from outside');
select is(platform.gcal_managed_data('{"busy": true, "color": "rose"}'), '{"color": "rose"}'::jsonb,
  'busy is owned by the calendar service');

-- No loops (owner request 2026-12-02): Google's events never go to iCloud, iCloud's never to
-- Google, and what MiniNode sent never comes back as a copy.
select tests.create_user('leo@example.com', 'Leo') as leo_id \gset
insert into platform.app_grants (user_id, app_slug) values (:'leo_id', 'kalender');
insert into platform.gcal_sync (user_id, provider, enabled) values
  (:'leo_id', 'google', true), (:'leo_id', 'apple', true);
select platform.gcal_personal(:'leo_id') as leo_personal \gset
select platform.gcal_calendars_sync(:'leo_id', 'mn-google', '[
  {"google_id": "work", "name": "Arbeit", "color": "blue", "writable": true}]', 'google');
select platform.gcal_apply(:'leo_id', 'work', 'pull', '[
  {"event_id": "w1", "etag": "e1", "fields": {"title": "Meeting",
   "starts_at": "2030-03-04T09:00:00Z", "ends_at": "2030-03-04T10:00:00Z", "data": {}}}]',
  null, null, null, 'google');
-- made in Google's "MiniNode" calendar: it lands in the personal calendar, marked as Google's
select platform.gcal_apply(:'leo_id', 'mn-google', 'push', '[
  {"event_id": "g1", "etag": "e1", "fields": {"title": "Aus Google",
   "starts_at": "2030-03-05T09:00:00Z", "ends_at": "2030-03-05T10:00:00Z", "data": {}}}]',
  null, null, null, 'google');
insert into platform.records (type, collection_id, title, starts_at, ends_at, data, created_by,
  created_by_app) values ('event', :'leo_personal', 'Zahnarzt', '2030-03-06T09:00:00Z',
  '2030-03-06T10:00:00Z', '{}', :'leo_id', 'kalender') returning id as zahnarzt \gset
-- even when the Google calendar was chosen for iCloud (an older choice), it stays out
update platform.gcal_sync set push_sources = array['col:' || :'leo_personal',
  'col:' || (select collection_id from platform.gcal_calendars where user_id = :'leo_id' and google_id = 'work')]
where user_id = :'leo_id' and provider = 'apple';
select is(
  (select array_agg(op #>> '{record,title}' order by op #>> '{record,title}')
   from jsonb_array_elements(platform.gcal_push_plan(:'leo_id', 50, 'apple') -> 'upserts') op),
  array['Zahnarzt'], 'iCloud gets MiniNode''s own events only, nothing from Google');
select ok(
  (select bool_or(op #>> '{record,title}' = 'Aus Google')
   from jsonb_array_elements(platform.gcal_push_plan(:'leo_id', 50, 'google') -> 'upserts') op),
  'an event made in Google''s MiniNode calendar still syncs with Google');
-- a link that crossed before goes away
select platform.gcal_save_links(:'leo_id', jsonb_build_array(jsonb_build_object(
  'record_id', (select id from platform.records where title = 'Meeting' and created_by = :'leo_id'),
  'calendar_id', '/cal/mn/', 'event_id', '/cal/mn/m.ics', 'etag', null, 'version', 1, 'kind', 'push')),
  '[]', 'apple');
select is(
  (select count(*)::int from jsonb_array_elements(platform.gcal_push_plan(:'leo_id', 50, 'apple') -> 'deletes') op
   where op ->> 'event_id' = '/cal/mn/m.ics'),
  1, 'a Google event that was mirrored to iCloud before is removed there');
-- MiniNode's own event found in another Google calendar (moved or copied): no second copy
select platform.gcal_apply(:'leo_id', 'work', 'pull', jsonb_build_array(jsonb_build_object(
  'event_id', 'w2', 'etag', 'e1', 'record_id', :'zahnarzt', 'fields', jsonb_build_object(
  'title', 'Zahnarzt', 'starts_at', '2030-03-06T09:00:00Z', 'ends_at', '2030-03-06T10:00:00Z',
  'data', '{}'::jsonb))), null, null, null, 'google');
select is((select count(*)::int from platform.records where created_by = :'leo_id' and title = 'Zahnarzt'
  and deleted_at is null), 1, 'an event MiniNode sent never comes back as a copy');
select is((select count(*)::int from platform.records where created_by = :'leo_id'
  and title = 'Meeting' and deleted_at is null), 1, 'ordinary pulled events still arrive');

-- a calendar someone else shares carries their record ids: those events still come in
select tests.create_user('ida@example.com', 'Ida') as ida_id \gset
select platform.gcal_personal(:'ida_id') as ida_personal \gset
insert into platform.records (type, collection_id, title, starts_at, ends_at, data, created_by,
  created_by_app) values ('event', :'ida_personal', 'Idas Termin', '2030-03-07T09:00:00Z',
  '2030-03-07T10:00:00Z', '{}', :'ida_id', 'kalender') returning id as ida_rec \gset
select platform.gcal_apply(:'leo_id', 'work', 'pull', jsonb_build_array(jsonb_build_object(
  'event_id', 'w3', 'etag', 'e1', 'record_id', :'ida_rec', 'fields', jsonb_build_object(
  'title', 'Idas Termin', 'starts_at', '2030-03-07T09:00:00Z', 'ends_at', '2030-03-07T10:00:00Z',
  'data', '{}'::jsonb))), null, null, null, 'google');
select is((select count(*)::int from platform.records where created_by = :'leo_id'
  and title = 'Idas Termin' and deleted_at is null), 1,
  'another person''s record id does not hide a shared calendar''s event');

-- moved in Google from "MiniNode" into another calendar: gone from the target, then it arrives
select platform.gcal_save_links(:'leo_id', jsonb_build_array(jsonb_build_object(
  'record_id', :'zahnarzt', 'calendar_id', 'mn-google', 'event_id', 'g-zahn', 'etag', 'e1',
  'version', 1, 'kind', 'push')), '[]', 'google');
select platform.gcal_apply(:'leo_id', 'mn-google', 'push', '[{"event_id": "g-zahn", "deleted": true}]',
  null, null, null, 'google');
select platform.gcal_apply(:'leo_id', 'work', 'pull', jsonb_build_array(jsonb_build_object(
  'event_id', 'w4', 'etag', 'e1', 'record_id', :'zahnarzt', 'fields', jsonb_build_object(
  'title', 'Zahnarzt', 'starts_at', '2030-03-06T09:00:00Z', 'ends_at', '2030-03-06T10:00:00Z',
  'data', '{}'::jsonb))), null, null, null, 'google');
select is((select count(*)::int from platform.records r join platform.gcal_calendars g
  on g.collection_id = r.collection_id and g.google_id = 'work'
  where r.title = 'Zahnarzt' and r.deleted_at is null), 1,
  'an event moved out of MiniNode in Google arrives in that calendar');

select * from finish();
rollback;
