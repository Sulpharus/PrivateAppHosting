// Apple (iCloud) Calendar sync (ADR 0033) against the local Supabase stack, with a small
// in-memory CalDAV server standing in for iCloud.
import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiEnv } from './env.ts';
import { app } from './index.ts';

const url = process.env.SUPABASE_URL;
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const secretKey = process.env.SUPABASE_SECRET_KEY;
const dbUrl = process.env.SUPABASE_DB_URL;
const enabled = Boolean(url && publishableKey && secretKey && dbUrl);

const HOST = 'https://p7-caldav.icloud.com';
const HOME = '/42/calendars/';
const PASSWORD = 'abcd-efgh-ijkl-mnop';

interface Resource {
  data: string;
  etag: string;
  seq: number;
}

describe.skipIf(!enabled)('apple calendar sync', () => {
  const run = Date.now().toString(36);
  const origin = `https://kalender-a${run}.test`;
  const portal = 'https://portal.example.org';
  const password = 'correct horse battery staple';
  const env = {
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: publishableKey,
    SUPABASE_SECRET_KEY: secretKey,
    PORTAL_URL: portal,
    VAULT_KEY: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
  } as unknown as ApiEnv;
  const background: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => void background.push(p),
    passThroughOnException: () => undefined,
    props: {},
  };
  const sql = postgres(dbUrl ?? '', { max: 1 });
  const admin = createClient(url ?? 'http://127.0.0.1', secretKey ?? 'unused', {
    auth: { persistSession: false },
  });
  let userId = '';
  let token = '';

  // ---- a tiny iCloud ----
  let seq = 0;
  let acceptPassword = PASSWORD;
  const calendars = new Map<
    string,
    { name: string; items: Map<string, Resource>; gone: Map<string, number> }
  >([[`${HOME}home/`, { name: 'Privat', items: new Map(), gone: new Map() }]]);
  const save = (cal: string, href: string, data: string) => {
    const c = calendars.get(cal);
    if (!c) throw new Error(`no calendar ${cal}`);
    const r = { data, etag: `"${++seq}"`, seq };
    c.items.set(href, r);
    return r;
  };
  const ics = (...lines: string[]) =>
    ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n');
  const ms = (status: number, body: string) =>
    new Response(
      `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${body}</d:multistatus>`,
      {
        status,
      },
    );
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const target = new URL(String(input instanceof Request ? input.url : input));
    if (!target.hostname.endsWith('caldav.icloud.com')) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    if (headers.get('Authorization') !== `Basic ${btoa(`mia@icloud.com:${acceptPassword}`)}`)
      return new Response('', { status: 401 });
    if (target.hostname === 'caldav.icloud.com')
      return new Response(null, { status: 301, headers: { Location: `${HOST}/` } });
    const method = init?.method ?? 'GET';
    const body = String(init?.body ?? '');
    const path = target.pathname;
    if (method === 'PROPFIND' && path === '/')
      return ms(
        207,
        `<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/42/principal/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
      );
    if (method === 'PROPFIND' && path === '/42/principal/')
      return ms(
        207,
        `<d:response><d:href>/42/principal/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>${HOST}${HOME}</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
      );
    if (method === 'PROPFIND' && path === HOME)
      return ms(
        207,
        [...calendars.entries()]
          .map(
            ([href, c]) =>
              `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${c.name}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
          )
          .join(''),
      );
    if (method === 'PROPFIND')
      return calendars.has(path)
        ? ms(
            207,
            `<d:response><d:href>${path}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
          )
        : new Response('', { status: 404 });
    // the Workers runtime refuses MKCALENDAR as a method: calendars come from extended MKCOL
    if (method === 'MKCALENDAR') return new Response('', { status: 400 });
    if (method === 'MKCOL' && body.includes('<c:calendar/>')) {
      calendars.set(path, { name: 'MiniNode', items: new Map(), gone: new Map() });
      return new Response(null, { status: 201 });
    }
    const cal = calendars.get(path);
    if (method === 'REPORT' && cal && body.includes('sync-collection')) {
      // like iCloud: sync-collection is defined for Depth 0 only (RFC 6578 §3.2)
      if (headers.get('Depth') !== '0') return new Response('', { status: 400 });
      const since = Number(/sync-token>([^<]*)</.exec(body)?.[1]?.split('/').pop() || 0);
      const changed = [...cal.items.entries()].filter(([, r]) => r.seq > since);
      const gone = since ? [...cal.gone.entries()].filter(([, s]) => s > since) : [];
      return ms(
        207,
        `${changed
          .map(
            ([href, r]) =>
              `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${r.etag}</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
          )
          .join(
            '',
          )}${gone.map(([href]) => `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`).join('')}<d:sync-token>${HOST}/sync/${seq}</d:sync-token>`,
      );
    }
    if (method === 'REPORT' && cal) {
      const hrefs = [...body.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => m[1] ?? '');
      return ms(
        207,
        hrefs
          .map((href) => {
            const r = cal.items.get(href);
            return r
              ? `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${r.etag}</d:getetag><c:calendar-data><![CDATA[${r.data}]]></c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
              : `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
          })
          .join(''),
      );
    }
    const calPath = path.slice(0, path.lastIndexOf('/') + 1);
    const owner = calendars.get(calPath);
    if (!owner) return new Response('', { status: 404 });
    const existing = owner.items.get(path);
    if (method === 'GET')
      return existing
        ? new Response(existing.data, { headers: { ETag: existing.etag } })
        : new Response('', { status: 404 });
    if (method === 'PUT') {
      if (headers.get('If-None-Match') === '*' && existing)
        return new Response('', { status: 412 });
      const ifMatch = headers.get('If-Match');
      if (ifMatch && ifMatch !== existing?.etag) return new Response('', { status: 412 });
      const r = save(calPath, path, body);
      return new Response(null, { status: existing ? 204 : 201, headers: { ETag: r.etag } });
    }
    if (method === 'DELETE') {
      owner.items.delete(path);
      owner.gone.set(path, ++seq);
      return new Response(null, { status: 204 });
    }
    return new Response('unexpected', { status: 500 });
  });

  const call = (path: string, init: { method?: string; body?: unknown; origin?: string } = {}) =>
    app.request(
      path,
      {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Origin: init.origin ?? origin,
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      },
      env,
      ctx,
    );
  const sync = async () => {
    await sql`update platform.gcal_sync set last_attempt_at = null where user_id = ${userId}`;
    const res = await call('/apple/calendar/sync', { method: 'POST' });
    expect(res.status).toBe(200);
    return (await res.json()) as { ran: boolean; error?: string };
  };
  const day = (n: number, h = 10) => {
    const d = new Date(Date.now() + n * 86_400_000);
    d.setUTCHours(h, 0, 0, 0);
    return d
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '');
  };

  beforeAll(async () => {
    const email = `acal-${run}@example.com`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error) throw error;
    userId = data.user.id;
    await sql`insert into platform.apps (slug, name, description, kind, target, manifest, status)
      values ('kalender', 'Kalender', 'x', 'static', 'cloudflare', '{}', 'online'),
             ('sportplaner', 'Sportplaner', 'x', 'static', 'cloudflare', '{}', 'online')
      on conflict (slug) do nothing`;
    await sql`insert into platform.app_origins (origin, app_slug) values (${origin}, 'kalender')`;
    await sql`insert into platform.app_grants (user_id, app_slug) values (${userId}, 'kalender')
      on conflict do nothing`;
    await sql`update platform.profiles set role = 'user' where user_id = ${userId}`;
    await sql`insert into platform.app_type_requests (app_slug, type, access, why)
      values ('kalender', 'event', 'delete', 'x'), ('kalender', 'activity', 'read', 'x')
      on conflict do nothing`;
    await sql`insert into platform.app_type_grants (app_slug, type, access)
      values ('kalender', 'event', 'delete'), ('kalender', 'activity', 'read')
      on conflict (app_slug, type) do update set access = excluded.access`;
    const [sport] = await sql`insert into platform.collections (name, family, owner_id, personal)
      values ('Mein Sport', 'sport', ${userId}, true) returning id`;
    await sql`insert into platform.collection_members values (${sport?.id}, ${userId}, 'owner')`;
    await sql`insert into platform.records (type, collection_id, title, starts_at, ends_at, data,
        source_app, created_by_app, created_by)
      values ('activity', ${sport?.id}, 'Bouldern', now() + interval '1 day',
        now() + interval '1 day 2 hours', '{}', 'sportplaner', 'sportplaner', ${userId})`;
    save(
      `${HOME}home/`,
      `${HOME}home/zahn.ics`,
      ics(
        'BEGIN:VEVENT',
        'UID:apple-zahn',
        `DTSTART:${day(2)}`,
        `DTEND:${day(2, 11)}`,
        'SUMMARY:Zahnarzt',
        'X-APPLE-KEEP:1',
        'END:VEVENT',
      ),
    );
    save(
      `${HOME}home/chor.ics`.replace('chor.ics', ''),
      `${HOME}home/chor.ics`,
      ics(
        'BEGIN:VEVENT',
        'UID:apple-chor',
        `DTSTART:${day(3, 18)}`,
        `DTEND:${day(3, 19)}`,
        'RRULE:FREQ=WEEKLY',
        'SUMMARY:Chor',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:apple-chor',
        `RECURRENCE-ID:${day(10, 18)}`,
        `DTSTART:${day(10, 19)}`,
        `DTEND:${day(10, 20)}`,
        'SUMMARY:Chor (später)',
        'END:VEVENT',
      ),
    );
    const client = createClient(url ?? '', publishableKey ?? '', {
      auth: { persistSession: false },
    });
    const session = await client.auth.signInWithPassword({ email, password });
    token = session.data.session?.access_token ?? '';
  });

  afterAll(async () => {
    await sql`delete from platform.app_origins where origin = ${origin}`;
    // test-made app rows (description 'x', never a real registration), once no test file still
    // uses the Kalender: whichever file finishes last removes them
    await sql`delete from platform.apps where slug in ('kalender', 'sportplaner') and description = 'x'
      and not exists (select 1 from platform.app_origins o
        where o.app_slug = 'kalender' and o.origin like 'https://kalender-%.test')`;
    await admin.auth.admin.deleteUser(userId);
    await sql.end();
    vi.restoreAllMocks();
  });

  it('connects only from the portal and only with a password Apple accepts', async () => {
    const body = { email: 'mia@icloud.com', password: PASSWORD };
    expect((await call('/apple', { method: 'POST', body })).status).toBe(403);
    const wrong = await call('/apple', {
      method: 'POST',
      origin: portal,
      body: { ...body, password: 'wrong-password' },
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: 'apple_auth_invalid' });
    const ok = await call('/apple', {
      method: 'POST',
      origin: portal,
      body: { ...body, password: ` ${PASSWORD} ` },
    });
    expect(ok.status).toBe(200);
    const [row] =
      await sql`select password_enc, home_url from platform.caldav_accounts where user_id = ${userId}`;
    expect(row?.password_enc).not.toContain('abcd');
    expect(row?.home_url).toBe(`${HOST}${HOME}`);
    expect(await (await call('/apple', { origin: portal })).json()).toMatchObject({
      connected: true,
      email: 'mia@icloud.com',
    });
  });

  it('mirrors chosen sources into "MiniNode" and brings iCloud calendars in', async () => {
    const res = await call('/apple/calendar', {
      method: 'PUT',
      body: { enabled: true, pushSources: ['app:sportplaner:activity'] },
    });
    expect(res.status).toBe(200);
    await Promise.all(background);
    expect(await sync()).toEqual({ ran: true });
    const target = [...calendars.entries()].find(([, c]) => c.name === 'MiniNode');
    expect(target).toBeDefined();
    const mirrored = [...(target?.[1].items.values() ?? [])].map((r) => r.data);
    expect(mirrored).toHaveLength(1);
    expect(mirrored[0]).toContain('SUMMARY:Bouldern');
    expect(mirrored[0]).toContain('X-MININODE-ID:');
    const pulled = await sql`select r.title, r.data, c.name from platform.records r
      join platform.collections c on c.id = r.collection_id
      where r.created_by = ${userId} and r.source_app = 'apple' and r.deleted_at is null order by r.title`;
    expect(pulled.map((p) => p.title)).toEqual(['Chor', 'Chor (später)', 'Zahnarzt']);
    expect(pulled[0]?.data.recurrence.exdates).toHaveLength(1);
    expect(pulled[2]?.name).toBe('Privat');
  });

  it('sends changes both ways and keeps what iCloud has', async () => {
    await sql`update platform.records set title = 'Zahnarzt (Kontrolle)', version = version + 1,
      updated_at = now() where created_by = ${userId} and title = 'Zahnarzt'`;
    await sync();
    const zahn = calendars.get(`${HOME}home/`)?.items.get(`${HOME}home/zahn.ics`)?.data ?? '';
    expect(zahn).toContain('SUMMARY:Zahnarzt (Kontrolle)');
    expect(zahn).toContain('UID:apple-zahn');
    expect(zahn).toContain('X-APPLE-KEEP:1');

    // a changed occurrence edited here stays inside its series in iCloud
    await sql`update platform.records set title = 'Chor (verlegt)', version = version + 1,
      updated_at = now() where created_by = ${userId} and title = 'Chor (später)'`;
    await sync();
    const chor = calendars.get(`${HOME}home/`)?.items.get(`${HOME}home/chor.ics`)?.data ?? '';
    expect(chor).toContain('SUMMARY:Chor (verlegt)');
    expect(chor).toContain('SUMMARY:Chor\r\n');
    expect(chor.match(/BEGIN:VEVENT/g)).toHaveLength(2);

    save(
      `${HOME}home/`,
      `${HOME}home/zahn.ics`,
      zahn.replace('Zahnarzt (Kontrolle)', 'Zahnarzt verschoben'),
    );
    await sync();
    const [row] = await sql`select title from platform.records
      where created_by = ${userId} and source_app = 'apple' and title like 'Zahnarzt%'`;
    expect(row?.title).toBe('Zahnarzt verschoben');
  });

  it('a deleted series takes its changed occurrences along', async () => {
    const home = calendars.get(`${HOME}home/`);
    home?.items.delete(`${HOME}home/chor.ics`);
    home?.gone.set(`${HOME}home/chor.ics`, ++seq);
    await sync();
    const [left] = await sql`select count(*)::int as n from platform.records
      where created_by = ${userId} and title like 'Chor%' and deleted_at is null`;
    expect(left?.n).toBe(0);
  });

  it('shows a revoked password instead of retrying', async () => {
    acceptPassword = 'changed';
    expect(await sync()).toEqual({ ran: true, error: 'apple_auth_invalid' });
    const state = (await (await call('/apple/calendar')).json()) as Record<string, unknown>;
    expect(state).toMatchObject({
      status: 'error',
      error: 'apple_auth_invalid',
      errorDetail: 'Apple refused the password',
    });
    acceptPassword = PASSWORD;
  });

  it('disconnecting switches the sync off and removes iCloud calendars', async () => {
    expect((await call('/apple', { method: 'DELETE', origin: portal })).status).toBe(204);
    const [left] = await sql`select count(*)::int as n from platform.records
      where created_by = ${userId} and source_app = 'apple' and deleted_at is null`;
    expect(left?.n).toBe(0);
    const [acc] =
      await sql`select count(*)::int as n from platform.caldav_accounts where user_id = ${userId}`;
    expect(acc?.n).toBe(0);
  });
});
