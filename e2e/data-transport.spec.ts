import { expect, type Page, test } from '@playwright/test';
import { cleanup, createUser, grant, PASSWORD } from './seed.ts';

// hosted/data-transport behind its local gate: one person sends a file, another one receives it
// with the code (two accounts, signalling over mn.realtime, WebRTC between the browsers).
const run = `e2edt${Date.now().toString(36)}`;
const APP = 'http://localhost:8811';

test.afterAll(async () => {
  await cleanup(run);
});

async function signIn(page: Page, email: string) {
  await page.goto(APP);
  await page.getByLabel('E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`^${APP}/`));
}

test('a file goes from one account to another with the code', async ({ browser }) => {
  test.setTimeout(120_000);
  const people = ['ana', 'ben'].map((n) => `${run}-${n}@example.com`);
  for (const [i, email] of people.entries())
    await grant(await createUser(email, 'user', i ? 'Ben' : 'Ana'), 'data-transport');
  const [sender, receiver] = await Promise.all(
    people.map(async () => (await browser.newContext()).newPage()),
  );
  const errors: string[] = [];
  for (const page of [sender, receiver]) page.on('pageerror', (e) => errors.push(e.message));
  await signIn(sender, people[0] ?? '');
  await signIn(receiver, people[1] ?? '');

  await sender.getByLabel('Dateien auswählen').setInputFiles({
    name: 'notiz.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Hallo von Ana'.repeat(2000)),
  });
  await expect(sender.getByText('notiz.txt').first()).toBeVisible();
  await sender.getByRole('button', { name: 'Code erstellen' }).click();
  const code = (await sender.getByTestId('transfer-code').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  await receiver.getByRole('button', { name: 'Empfangen' }).first().click();
  await receiver.getByLabel('Übertragungscode').fill(code);
  await receiver.getByRole('button', { name: 'Verbinden' }).click();
  await expect(receiver.getByText('Alle Dateien empfangen')).toBeVisible({ timeout: 60_000 });
  await expect(sender.getByText('Alle Dateien übertragen')).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});
