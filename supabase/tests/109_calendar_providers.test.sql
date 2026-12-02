-- Calendar sync for Google and Apple side by side (ADR 0033).
begin;
select plan(13);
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

select * from finish();
rollback;
