import { type Browser, expect, type Page, test } from '@playwright/test';
import type { ApiEnv } from '../apps/api/src/env.ts';
import { app as api } from '../apps/api/src/index.ts';
import { admin, cleanup, createUser, grant, PASSWORD } from './seed.ts';

// Group calendars (ADR 0034) in hosted/kalender: Lena makes a group, adds Tom, shares her own
// calendar and plans an event; Tom only finds it in his calendar after accepting. Locally there
// is no API Worker, so the Kalender's calls to /api are answered by the API app in this process.
const run = `e2eg${Date.now().toString(36)}`;
const APP = 'http://localhost:8799';
const PORTAL = 'http://localhost:5173';
const shots = process.env.SCREENSHOT_DIR;
const WEEK = '2030-03-04'; // a Monday, far from real data
const people = {
  lena: { email: `${run}-lena@example.com`, name: `Lena ${run}` },
  tom: { email: `${run}-tom@example.com`, name: `Tom ${run}` },
};
const ids: Record<string, string> = {};
const env = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
  PORTAL_URL: PORTAL,
} as unknown as ApiEnv;

test.beforeAll(async () => {
  for (const [key, p] of Object.entries(people)) {
    ids[key] = await createUser(p.email, 'user', p.name);
    await grant(ids[key] ?? '', 'kalender');
  }
  const db = admin.schema('platform');
  const { data: requests } = await db
    .from('app_type_requests')
    .select('type, access')
    .eq('app_slug', 'kalender');
  await db
    .from('app_type_grants')
    .upsert(
      (requests ?? []).map((r) => ({ app_slug: 'kalender', type: r.type, access: r.access })),
    );
  const { data: personal, error } = await db.rpc('gcal_personal', { p_user: ids.lena });
  if (error) throw error;
  await db.from('records').insert({
    type: 'event',
    collection_id: personal,
    title: 'Probe',
    starts_at: '2030-03-05T18:00:00Z',
    ends_at: '2030-03-05T20:00:00Z',
    data: {},
    created_by: ids.lena,
    created_by_app: 'kalender',
  });
});

test.afterAll(async () => {
  await cleanup(run);
});

async function signedIn(browser: Browser, email: string, path: string): Promise<Page> {
  const page = await (
    await browser.newContext({
      timezoneId: 'Europe/Berlin',
      viewport: { width: 1280, height: 900 },
    })
  ).newPage();
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.route(`${PORTAL}/api/**`, async (route) => {
    const request = route.request();
    const path =
      new URL(request.url()).pathname.replace(/^\/api/, '') + new URL(request.url()).search;
    const body = request.postData();
    const response = await api.request(
      path,
      { method: request.method(), headers: await request.allHeaders(), ...(body ? { body } : {}) },
      env,
      { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} },
    );
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.goto(`${APP}${path}`);
  await page.getByLabel('E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`^${APP}/`));
  return page;
}

test('group calendar: share, overlap, invite, accept', async ({ browser }) => {
  test.setTimeout(150_000);
  const lena = await signedIn(browser, people.lena.email, `/?view=groups&date=${WEEK}`);
  await expect(lena.getByRole('heading', { name: 'Noch keine Gruppe' })).toBeVisible();

  // A group with Tom in it.
  await lena.getByRole('button', { name: 'Neue Gruppe' }).first().click();
  await lena.getByRole('dialog').getByLabel('Name der Gruppe').fill('Kinoclub');
  await lena.getByRole('dialog').getByRole('button', { name: 'Gruppe anlegen' }).click();
  const members = lena.getByRole('dialog', { name: 'Mitglieder von „Kinoclub“' });
  await members.getByLabel('Person hinzufügen').selectOption({ label: people.tom.name });
  await members.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await expect(
    lena.getByRole('dialog', { name: 'Mitglieder von „Kinoclub“' }).getByText(people.tom.name),
  ).toBeVisible();
  await lena.getByRole('dialog').getByRole('button', { name: 'Schließen' }).click();

  // Lena shows her own calendar with details.
  await expect(lena.getByText('Du teilst in dieser Gruppe noch nichts')).toBeVisible();
  await lena.getByRole('button', { name: 'Was ich teile' }).click();
  const shares = lena.getByRole('dialog', { name: 'Was ich in „Kinoclub“ teile' });
  await shares.getByLabel('Meine Termine teilen').selectOption('detail');
  await shares.getByRole('button', { name: 'Speichern' }).click();
  await expect(
    lena.getByRole('img', { name: new RegExp(`^Lena ${run}: Probe, 19:00–21:00`) }),
  ).toBeVisible();

  // She plans an event with Tom; it is hers right away.
  await lena.getByRole('button', { name: 'Termin planen' }).click();
  const editor = lena.getByRole('dialog', { name: 'Termin planen' });
  await editor.getByLabel('Titel').fill('Kino');
  await editor.getByLabel('Beginn', { exact: true }).fill('2030-03-06');
  await editor.getByLabel('Uhrzeit Beginn').fill('19:00');
  await editor.getByLabel('Ende', { exact: true }).fill('2030-03-06');
  await editor.getByLabel('Uhrzeit Ende').fill('21:00');
  await editor.getByRole('button', { name: 'Einladen' }).click();
  await expect(lena.getByRole('button', { name: /^Kino, 19:00, 1 von 2 dabei/ })).toBeVisible();
  if (shots) await lena.screenshot({ path: `${shots}/kalender-groups.png`, fullPage: true });

  // Tom has an invitation and nothing in his calendar until he accepts.
  const tom = await signedIn(browser, people.tom.email, `/?view=week&date=${WEEK}`);
  await expect(tom.getByRole('button', { name: /^Kino/ })).toHaveCount(0);
  await expect(tom.getByRole('button', { name: 'Gruppen, 1 offene Einladungen' })).toBeVisible();
  await tom.getByRole('button', { name: 'Gruppen, 1 offene Einladungen' }).click();
  await expect(tom.getByRole('heading', { name: 'Einladungen (1)' })).toBeVisible();
  // Lena's own event shows to Tom with its title (she shares it with details)
  await expect(tom.getByRole('img', { name: new RegExp(`^Lena ${run}: Probe`) })).toBeVisible();
  await tom.getByRole('button', { name: 'Zusagen' }).click();
  await expect(tom.getByRole('heading', { name: /^Einladungen/ })).toHaveCount(0);
  await expect(tom.getByRole('button', { name: /^Kino, 19:00, 2 von 2 dabei/ })).toBeVisible();

  // Now it is in his calendar, as a shared event he can decline but not edit.
  await tom.goto(`${APP}/?view=week&date=${WEEK}`);
  const kino = tom.getByRole('button', { name: /^Kino, Mi\., 6\. März, 19:00–21:00/ });
  await expect(kino).toBeVisible();
  await kino.click();
  const detail = tom.getByRole('dialog', { name: 'Kino' });
  await expect(detail.getByText('Gemeinsamer Termin', { exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Bearbeiten' })).toHaveCount(0);
  await detail.getByRole('button', { name: 'Absagen' }).click();
  await expect(kino).toBeHidden();
});
