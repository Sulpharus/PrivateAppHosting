import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppleError, createApple } from './apple.ts';
import type { MininodeConfig } from './config.ts';

const config: MininodeConfig = {
  appSlug: 'kalender',
  appName: 'Kalender',
  supabaseUrl: 'http://127.0.0.1:54321',
  supabasePublishableKey: 'pk',
  portalUrl: 'https://example.org',
  apiUrl: 'https://api.example.org',
  aiUrl: 'https://ai.example.org',
};

afterEach(() => vi.restoreAllMocks());

function stubApi(responses: Response[]) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    return next;
  });
  return calls;
}

describe('mn.apple.calendarSync', () => {
  it('reads, changes and runs the Kalender sync with the session', async () => {
    const calls = stubApi([
      Response.json({ enabled: false, pushSources: [] }),
      Response.json({ ok: true }),
      Response.json({ ran: true }),
    ]);
    const apple = createApple(config, async () => 'session');
    expect(await apple.calendarSync.get()).toMatchObject({ enabled: false });
    await apple.calendarSync.set({ enabled: true, pushSources: [] });
    expect(await apple.calendarSync.sync()).toEqual({ ran: true });
    expect(calls.map((c) => [c.init?.method, c.url])).toEqual([
      ['GET', 'https://api.example.org/apple/calendar'],
      ['PUT', 'https://api.example.org/apple/calendar'],
      ['POST', 'https://api.example.org/apple/calendar/sync'],
    ]);
    expect(apple.connectUrl()).toBe('https://example.org/account#apple');
  });

  it('turns refusals into AppleError with the code', async () => {
    stubApi([
      Response.json({ error: 'forbidden', message: 'Nur aus dem Kalender.' }, { status: 403 }),
    ]);
    await expect(
      createApple(config, async () => 'session').calendarSync.get(),
    ).rejects.toMatchObject({
      code: 'forbidden',
      status: 403,
    });
    await expect(createApple(config, async () => null).calendarSync.sync()).rejects.toBeInstanceOf(
      AppleError,
    );
  });
});

describe('mn.calendarGroups', () => {
  it('calls the Kalender group routes', async () => {
    const { createCalendarGroups } = await import('./calendar-groups.ts');
    const calls = stubApi([
      Response.json({ groups: [], invitations: [], hours: [] }),
      Response.json({ recordId: 'r' }),
      Response.json({ error: 'forbidden', message: 'nein' }, { status: 403 }),
    ]);
    const groups = createCalendarGroups(config, async () => 'session');
    expect(await groups.overview()).toEqual({ groups: [], invitations: [], hours: [] });
    expect(await groups.rsvp('e1', 'accepted')).toEqual({ recordId: 'r' });
    await expect(groups.remove('g1')).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    expect(calls.map((c) => [c.init?.method, c.url])).toEqual([
      ['GET', 'https://api.example.org/kalender/groups'],
      ['POST', 'https://api.example.org/kalender/events/e1/rsvp'],
      ['DELETE', 'https://api.example.org/kalender/groups/g1'],
    ]);
  });
});
