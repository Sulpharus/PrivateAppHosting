import { describe, expect, it } from 'vitest';
import { CalDav } from '../lib/caldav.ts';
import { SyncError } from '../lib/calsync.ts';
import { ensureTarget } from './acal.ts';

// The iCloud calendar "MiniNode": reuse one of that name, create it with MKCOL, and ask the
// person to make it when iCloud refuses.
const HOME = 'https://p42-caldav.icloud.com/123/calendars/';
const xml = (body: string) =>
  new Response(
    `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${body}</d:multistatus>`,
    { status: 207 },
  );
const cal = (href: string, name: string, write = true) =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>${name}</d:displayname><d:current-user-privilege-set><d:privilege><d:read/></d:privilege>${write ? '<d:privilege><d:write/></d:privilege>' : ''}</d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

function account(listing: string, mkcol: number, madeCalendar = true) {
  const methods: string[] = [];
  const dav = new CalDav(
    'a@b.c',
    'x',
    () => undefined,
    async (url, init) => {
      const method = init.method ?? 'GET';
      methods.push(method);
      if (method === 'PROPFIND' && url === HOME) return xml(listing);
      if (method === 'MKCOL') return new Response('', { status: mkcol });
      if (method === 'PROPFIND')
        return xml(
          `<d:response><d:href>${new URL(url).pathname}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/>${madeCalendar ? '<c:calendar/>' : ''}</d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
        );
      return new Response(null, { status: 204 });
    },
  );
  return { a: { dav, home: HOME }, methods };
}

describe('ensureTarget', () => {
  it('reuses a writable calendar named MiniNode (any case, trimmed), not a read-only one', async () => {
    const { a, methods } = account(
      cal('/123/calendars/shared/', 'MiniNode', false) + cal('/123/calendars/mine/', ' mininode '),
      201,
    );
    expect(await ensureTarget(a, null)).toBe('/123/calendars/mine/');
    expect(methods).not.toContain('MKCOL');
  });

  it('creates it with MKCOL and checks that it became a calendar', async () => {
    const { a, methods } = account(cal('/123/calendars/home/', 'Privat'), 201);
    expect(await ensureTarget(a, null)).toMatch(/^\/123\/calendars\/mininode-[0-9a-f]{8}\/$/);
    expect(methods).toEqual(['PROPFIND', 'MKCOL', 'PROPFIND']);
  });

  it.each([405, 403, 409])('asks the person to make it when iCloud answers %i', async (status) => {
    const { a } = account(cal('/123/calendars/home/', 'Privat'), status);
    const err = await ensureTarget(a, null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncError);
    expect((err as SyncError).code).toBe('apple_no_target');
  });

  it('removes a plain collection that ignored the calendar body', async () => {
    const { a, methods } = account(cal('/123/calendars/home/', 'Privat'), 201, false);
    const err = await ensureTarget(a, null).catch((e: unknown) => e);
    expect((err as SyncError).code).toBe('apple_no_target');
    expect(methods).toContain('DELETE');
  });
});
