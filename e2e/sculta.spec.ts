import { expect, test } from '@playwright/test';
import { cleanup, createUser, PASSWORD } from './seed.ts';

// hosted/sculta behind its local gate: the starter script runs in the WebAssembly engine, an edited
// script changes the part, STL export downloads, and project and script survive a reload. The AI
// chat is not covered: no AI proxy runs on the local stack (agent loop: hosted/sculta/test).
const run = `e2esculta${Date.now().toString(36)}`;
const APP = 'http://localhost:8812';
const email = `${run}@example.com`;

test.beforeAll(async () => {
  await createUser(email, 'user', `Sculta ${run}`);
});

test.afterAll(async () => {
  await cleanup(run);
});

test('sculta: script, preview, parts, export, reload', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.goto(APP);
  await page.getByLabel('E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sculta' })).toBeVisible();

  // The first start makes a project with a starter plate; the engine builds and renders it.
  await expect(page.locator('#preview')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#parts')).toContainText('plate');
  await expect(page.locator('#parts')).toContainText('60 × 40 × 5 mm');

  // A typed script replaces the part.
  await page
    .locator('#script')
    .fill('units("mm")\nblock = box(30, 20, 10) | cut(cyl(4, 30, segs=48))\n');
  await page.getByRole('button', { name: 'Ausführen' }).click();
  await expect(page.locator('#parts')).toContainText('block');
  await expect(page.locator('#parts')).toContainText('30 × 20 × 10 mm');

  // A script the engine rejects shows its reason and keeps the last good preview.
  await page.locator('#script').fill('x = foo(3)');
  await page.getByRole('button', { name: 'Ausführen' }).click();
  await expect(page.locator('#status')).toContainText("did you mean 'box'");
  await expect(page.locator('#preview')).toBeVisible();
  await page
    .locator('#script')
    .fill('units("mm")\nblock = box(30, 20, 10) | cut(cyl(4, 30, segs=48))\n');
  await page.getByRole('button', { name: 'Ausführen' }).click();
  await expect(page.locator('#status')).toContainText('Läuft');

  // STL export downloads a file.
  await page.locator('#format').selectOption('stl');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Herunterladen' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('Neues_Teil.stl');

  // Everything is still there after a reload.
  await page.waitForTimeout(1200); // the script autosaves after a short pause
  await page.reload();
  await expect(page.locator('#parts')).toContainText('block', { timeout: 30_000 });
});
