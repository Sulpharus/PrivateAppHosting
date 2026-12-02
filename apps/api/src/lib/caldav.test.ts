import { describe, expect, it } from 'vitest';
import { CalDav, CalDavError, parseXml } from './caldav.ts';

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
function fake(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetcher = async (url: string, init: RequestInit) => {
    const call = {
      url,
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === 'string' ? init.body : '',
    };
    calls.push(call);
    return handler(call);
  };
  let taken = 0;
  return { calls, fetcher, take: () => void taken++, taken: () => taken };
}
const xml = (body: string, status = 207) =>
  new Response(`<?xml version="1.0"?>${body}`, {
    status,
    headers: { 'Content-Type': 'application/xml' },
  });

describe('XML', () => {
  it('resolves namespaces, CDATA, entities and attributes', () => {
    const root = parseXml(
      `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/a%20b.ics</d:href><c:calendar-data><![CDATA[BEGIN:VCALENDAR]]></c:calendar-data><c:comp name="VEVENT"/><d:x>a &amp; b</d:x></d:response></d:multistatus>`,
    );
    const response = root.children[0]?.children[0];
    expect(response?.ns).toBe('DAV:');
    expect(response?.children.map((c) => [c.ns, c.name, c.text, c.attrs.name ?? null])).toEqual([
      ['DAV:', 'href', '/a%20b.ics', null],
      ['urn:ietf:params:xml:ns:caldav', 'calendar-data', 'BEGIN:VCALENDAR', null],
      ['urn:ietf:params:xml:ns:caldav', 'comp', '', 'VEVENT'],
      ['DAV:', 'x', 'a & b', null],
    ]);
  });
});

describe('CalDAV client', () => {
  it('discovery follows the partition redirect with the credentials', async () => {
    const f = fake((call) => {
      if (call.url === 'https://caldav.icloud.com/')
        return new Response(null, {
          status: 301,
          headers: { Location: 'https://p42-caldav.icloud.com/' },
        });
      if (call.url === 'https://p42-caldav.icloud.com/')
        return xml(
          `<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop><current-user-principal><href>/123/principal/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`,
        );
      return xml(
        `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><response><href>/123/principal/</href><propstat><prop><C:calendar-home-set><href>https://p42-caldav.icloud.com:443/123/calendars/</href></C:calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`,
      );
    });
    const dav = new CalDav('mia@icloud.com', 'abcd-efgh-ijkl-mnop', f.take, f.fetcher);
    expect(await dav.discover()).toEqual({
      principal: 'https://p42-caldav.icloud.com/123/principal/',
      home: 'https://p42-caldav.icloud.com/123/calendars/',
    });
    expect(f.calls.map((c) => c.headers.authorization)).toEqual(
      Array(3).fill(`Basic ${btoa('mia@icloud.com:abcd-efgh-ijkl-mnop')}`),
    );
    expect(f.taken()).toBe(3);
  });

  it('never sends the credentials outside iCloud', async () => {
    const f = fake(
      () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
    );
    const dav = new CalDav('a@b.c', 'x', f.take, f.fetcher);
    await expect(dav.discover()).rejects.toMatchObject({ code: 'apple_error' });
    expect(f.calls.map((c) => c.url)).toEqual(['https://caldav.icloud.com/']);
    await expect(dav.get('https://evil.example/x.ics')).rejects.toMatchObject({
      code: 'apple_error',
    });
    expect(f.calls).toHaveLength(1);
  });

  it('a 401 maps to apple_auth_invalid', async () => {
    const f = fake(() => new Response('', { status: 401 }));
    const dav = new CalDav('a@b.c', 'x', f.take, f.fetcher);
    await expect(dav.discover()).rejects.toMatchObject({ code: 'apple_auth_invalid' });
    await expect(dav.discover()).rejects.toBeInstanceOf(CalDavError);
  });

  it('lists only event calendars, with colour and write access', async () => {
    const f = fake(() =>
      xml(`<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:A="http://apple.com/ns/ical/">
        <response><href>/123/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
        <response><href>/123/calendars/home/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype><displayname>Privat</displayname><A:calendar-color>#FF2968FF</A:calendar-color><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set><current-user-privilege-set><privilege><read/></privilege><privilege><write/></privilege></current-user-privilege-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>
        <response><href>/123/calendars/tasks/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype><displayname>Erinnerungen</displayname><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>
        <response><href>/123/calendars/shared/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype><displayname>Familie</displayname><current-user-privilege-set><privilege><read/></privilege></current-user-privilege-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>
      </multistatus>`),
    );
    const dav = new CalDav('a@b.c', 'x', f.take, f.fetcher);
    expect(await dav.calendars('https://p42-caldav.icloud.com/123/calendars/')).toEqual([
      { href: '/123/calendars/home/', name: 'Privat', color: '#FF2968FF', writable: true },
      { href: '/123/calendars/shared/', name: 'Familie', color: null, writable: false },
    ]);
    expect(f.calls[0]?.headers.depth).toBe('1');
  });

  it('sync-collection returns changed and removed hrefs, or asks for a full listing', async () => {
    const f = fake((call) => {
      if (call.body.includes('<d:sync-token>old</d:sync-token>'))
        return new Response('', { status: 403 });
      return xml(`<multistatus xmlns="DAV:">
        <response><href>/123/calendars/home/a.ics</href><propstat><prop><getetag>"e1"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response>
        <response><href>/123/calendars/home/b.ics</href><status>HTTP/1.1 404 Not Found</status></response>
        <response><href>/123/calendars/home/</href><propstat><prop><getetag>"c"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat></response>
        <sync-token>https://p42-caldav.icloud.com/sync/42</sync-token></multistatus>`);
    });
    const dav = new CalDav('a@b.c', 'x', f.take, f.fetcher);
    const url = 'https://p42-caldav.icloud.com/123/calendars/home/';
    expect(await dav.syncCollection(url, 'tok')).toEqual({
      changed: [{ href: '/123/calendars/home/a.ics', etag: '"e1"' }],
      removed: ['/123/calendars/home/b.ics'],
      token: 'https://p42-caldav.icloud.com/sync/42',
    });
    expect(await dav.syncCollection(url, 'old')).toMatchObject({ invalid: true });
    expect(f.calls.every((c) => c.headers.depth === '0')).toBe(true);
  });

  it('creates calendars with extended MKCOL, never MKCALENDAR (Workers refuse that method)', async () => {
    const f = fake((call) =>
      call.method === 'MKCOL'
        ? new Response(null, { status: 201 })
        : xml(
            `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><response><href>/123/calendars/mn/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`,
          ),
    );
    const dav = new CalDav('a@b.c', 'x', f.take, f.fetcher);
    expect(
      await dav.mkcalendar('https://p42-caldav.icloud.com/123/calendars/', 'MiniNode', 'mn'),
    ).toBe('/123/calendars/mn/');
    expect(f.calls[0]?.method).toBe('MKCOL');
    expect(f.calls[0]?.body).toContain(
      '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
    );
    expect(f.calls[0]?.body).toContain('<d:displayname>MiniNode</d:displayname>');
  });

  it('only uses methods the Workers runtime accepts', async () => {
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('./caldav.ts', import.meta.url), 'utf8'),
    );
    const methods = [...source.matchAll(/request\(\s*'([A-Z]+)'/g)].map((m) => m[1]);
    const viaMultistatus = [...source.matchAll(/multistatus\(\s*'([A-Z]+)'/g)].map((m) => m[1]);
    // checked against workerd: MKCALENDAR is refused with "Invalid HTTP method string"
    const accepted = ['GET', 'PUT', 'DELETE', 'PROPFIND', 'REPORT', 'MKCOL'];
    for (const m of [...methods, ...viaMultistatus]) expect(accepted).toContain(m);
    expect(methods).toContain('MKCOL');
  });

  it('put creates with If-None-Match and updates with If-Match', async () => {
    const f = fake((call) =>
      call.headers['if-match'] === '"stale"'
        ? new Response('', { status: 412 })
        : new Response('', { status: 201, headers: { ETag: '"new"' } }),
    );
    const dav = new CalDav('a@b.c', 'x', f.take, f.fetcher);
    expect(await dav.put('https://p42-caldav.icloud.com/x.ics', 'BEGIN:VCALENDAR', null)).toEqual({
      etag: '"new"',
    });
    expect(f.calls[0]?.headers['if-none-match']).toBe('*');
    expect(f.calls[0]?.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(await dav.put('https://p42-caldav.icloud.com/x.ics', 'BEGIN:VCALENDAR', '"stale"')).toBe(
      'conflict',
    );
  });

  it('multiget returns calendar data per resource', async () => {
    const f = fake(() =>
      xml(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/h/a.ics</d:href><d:propstat><d:prop><d:getetag>"1"</d:getetag><c:calendar-data>BEGIN:VCALENDAR&#13;
END:VCALENDAR</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:response><d:href>/h/gone.ics</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response></d:multistatus>`),
    );
    const dav = new CalDav('a@b.c', 'x', f.take, f.fetcher);
    expect(
      await dav.multiget('https://p42-caldav.icloud.com/h/', ['/h/a.ics', '/h/gone.ics']),
    ).toEqual([
      { href: '/h/a.ics', etag: '"1"', status: 200, data: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' },
      { href: '/h/gone.ics', etag: '', status: 404, data: null },
    ]);
  });
});
