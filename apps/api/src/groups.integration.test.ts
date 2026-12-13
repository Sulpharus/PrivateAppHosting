// Group calendars (ADR 0034) through the API against the local Supabase stack.
import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiEnv } from './env.ts';
import { app } from './index.ts';

const url = process.env.SUPABASE_URL;
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;
const dbUrl = process.env.SUPABASE_DB_URL;
const enabled = Boolean(url && publishableKey && secretKey && dbUrl);

describe.skipIf(!enabled)('group calendars', () => {
  const run = Date.now().toString(36);
  const origin = `https://kalender-g${run}.test`;
  const password = 'correct horse battery staple';
  const env = {
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: publishableKey,
    SUPABASE_SECRET_KEY: secretKey,
    PORTAL_URL: 'https://example.org',
  } as unknown as ApiEnv;
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };
  const sql = postgres(dbUrl ?? '', { max: 1 });
  const admin = createClient(url ?? 'http://127.0.0.1', secretKey ?? 'unused', {
    auth: { persistSession: false },
  });
  const people: Record<'olga' | 'mia', { id: string; token: string }> = {
    olga: { id: '', token: '' },
    mia: { id: '', token: '' },
  };

  const call = (
    who: keyof typeof people,
    path: string,
    init: { method?: string; body?: unknown; origin?: string } = {},
  ) =>
    app.request(
      `/kalender${path}`,
      {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${people[who].token}`,
          'Content-Type': 'application/json',
          Origin: init.origin ?? origin,
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      },
      env,
      ctx,
    );
  const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

  let groupId = '';
  let familyId = '';
  let miaPersonal = '';

  beforeAll(async () => {
    await sql`insert into platform.apps (slug, name, description, kind, target, manifest, status)
      values ('kalender', 'Kalender', 'x', 'static', 'cloudflare', '{}', 'online')
      on conflict (slug) do nothing`;
    await sql`insert into platform.app_origins (origin, app_slug) values (${origin}, 'kalender')`;
    await sql`insert into platform.app_type_requests (app_slug, type, access, why)
      values ('kalender', 'event', 'delete', 'x') on conflict do nothing`;
    await sql`insert into platform.app_type_grants (app_slug, type, access)
      values ('kalender', 'event', 'delete')
      on conflict (app_slug, type) do update set access = excluded.access`;
    for (const who of ['olga', 'mia'] as const) {
      const email = `${who}-${run}@example.com`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (error) throw error;
      people[who].id = data.user.id;
      await sql`update platform.profiles set role = 'user', display_name = ${who} where user_id = ${data.user.id}`;
      await sql`insert into platform.app_grants (user_id, app_slug) values (${data.user.id}, 'kalender')`;
      const client = createClient(url ?? '', publishableKey ?? '', {
        auth: { persistSession: false },
      });
      const session = await client.auth.signInWithPassword({ email, password });
      people[who].token = session.data.session?.access_token ?? '';
    }
    const [personal] = await sql`select platform.gcal_personal(${people.mia.id}) as id`;
    miaPersonal = String(personal?.id);
    const [fam] = await sql`insert into platform.collections (name, family, owner_id)
      values ('Familie', 'kalender', ${people.olga.id}) returning id`;
    familyId = String(fam?.id);
    await sql`insert into platform.collection_members values (${familyId}, ${people.olga.id}, 'owner'),
      (${familyId}, ${people.mia.id}, 'editor')`;
    await sql`insert into platform.records (type, collection_id, title, starts_at, ends_at, place_name,
        data, created_by, created_by_app) values
      ('event', ${miaPersonal}, 'Zahnarzt', '2026-12-08T09:00:00Z', '2026-12-08T10:00:00Z', 'Praxis', '{}', ${people.mia.id}, 'kalender'),
      ('event', ${familyId}, 'Olgas Termin', '2026-12-09T09:00:00Z', '2026-12-09T10:00:00Z', 'Geheim', '{}', ${people.olga.id}, 'kalender')`;
  });

  afterAll(async () => {
    await sql`delete from platform.app_origins where origin = ${origin}`;
    // test-made app rows (description 'x', never a real registration), once no test file still
    // uses the Kalender: whichever file finishes last removes them
    await sql`delete from platform.apps where slug in ('kalender', 'sportplaner') and description = 'x'
      and not exists (select 1 from platform.app_origins o
        where o.app_slug = 'kalender' and o.origin like 'https://kalender-%.test')`;
    for (const p of Object.values(people)) await admin.auth.admin.deleteUser(p.id);
    await sql.end();
  });

  it('is only for the Kalender', async () => {
    expect((await call('olga', '/groups', { origin: 'https://other.test' })).status).toBe(403);
  });

  it('creates a group and adds a member', async () => {
    const res = await call('olga', '/groups', { method: 'POST', body: { name: 'Freunde' } });
    expect(res.status).toBe(201);
    groupId = String((await json(res)).id);
    expect(
      (
        await call('olga', `/groups/${groupId}/members`, {
          method: 'POST',
          body: { userId: people.mia.id },
        })
      ).status,
    ).toBe(200);
    const overview = (await json(await call('mia', '/groups'))) as {
      groups: { id: string; role: string; members: { userId: string; color: string }[] }[];
    };
    expect(overview.groups[0]).toMatchObject({ id: groupId, role: 'member' });
    expect(new Set(overview.groups[0]?.members.map((m) => m.color)).size).toBe(2);
    expect(
      (await call('mia', `/groups/${groupId}/members/${people.olga.id}`, { method: 'DELETE' }))
        .status,
    ).toBe(403);
  });

  it('forces busy-only for sources the member does not own', async () => {
    await call('mia', `/groups/${groupId}/shares`, {
      method: 'PUT',
      body: {
        shares: [
          { source: `col:${miaPersonal}`, detail: true },
          { source: `col:${familyId}`, detail: true },
        ],
      },
    });
    const res = await call(
      'olga',
      `/groups/${groupId}/availability?from=2026-12-01T00:00:00Z&to=2026-12-31T00:00:00Z`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const { members } = (await json(res)) as {
      members: { userId: string; records: Record<string, unknown>[] }[];
    };
    const mia = members.find((m) => m.userId === people.mia.id);
    expect(mia?.records).toHaveLength(2);
    const family = mia?.records.find((r) => String(r.starts_at).startsWith('2026-12-09'));
    expect(family).toEqual({
      type: 'event',
      starts_at: expect.any(String),
      ends_at: expect.any(String),
      detail: false,
      data: {},
    });
    expect(mia?.records.find((r) => r.detail)).toMatchObject({
      title: 'Zahnarzt',
      place_name: 'Praxis',
    });
  });

  it('limits the range', async () => {
    expect(
      (
        await call(
          'olga',
          `/groups/${groupId}/availability?from=2026-01-01T00:00:00Z&to=2026-12-31T00:00:00Z`,
        )
      ).status,
    ).toBe(400);
  });

  it('invites, and only an accepted event lands in the calendar', async () => {
    // relative to now: invitations list upcoming events only, a fixed date goes stale
    const eventStart = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const eventEnd = new Date(Date.now() + 2 * 86_400_000 + 7_200_000).toISOString();
    const res = await call('olga', `/groups/${groupId}/events`, {
      method: 'POST',
      body: {
        title: 'Kino',
        startsAt: eventStart,
        endsAt: eventEnd,
        place: 'Delphi',
        participants: [people.mia.id],
      },
    });
    expect(res.status).toBe(201);
    const eventId = String((await json(res)).id);
    const before = (await json(await call('mia', '/groups'))) as {
      invitations: { eventId: string }[];
    };
    expect(before.invitations.map((i) => i.eventId)).toEqual([eventId]);
    const [none] = await sql`select count(*)::int as n from platform.records
      where created_by = ${people.mia.id} and data ->> 'group_event' = ${eventId}`;
    expect(none?.n).toBe(0);
    const rsvp = await call('mia', `/events/${eventId}/rsvp`, {
      method: 'POST',
      body: { status: 'accepted' },
    });
    expect(rsvp.status).toBe(200);
    const [copy] = await sql`select title, place_name from platform.records
      where created_by = ${people.mia.id} and data ->> 'group_event' = ${eventId} and deleted_at is null`;
    expect(copy).toMatchObject({ title: 'Kino', place_name: 'Delphi' });
    // Mia may not change Olga's event
    expect(
      (
        await call('mia', `/groups/${groupId}/events/${eventId}`, {
          method: 'PUT',
          body: {
            title: 'x',
            startsAt: eventStart,
            endsAt: eventEnd,
            participants: [],
          },
        })
      ).status,
    ).toBe(403);
  });

  it('saves available hours and rejects empty ranges', async () => {
    expect(
      (
        await call('mia', '/hours', {
          method: 'PUT',
          body: { hours: [{ weekday: 0, start: 600, end: 500 }] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('mia', '/hours', {
          method: 'PUT',
          body: { hours: [{ weekday: 0, start: 1080, end: 1320 }] },
        })
      ).status,
    ).toBe(200);
    const overview = (await json(await call('mia', '/groups'))) as { hours: { start: number }[] };
    expect(overview.hours).toEqual([{ weekday: 0, start: 1080, end: 1320, tz: 'Europe/Berlin' }]);
  });
});
