import { expect, test } from '@playwright/test';
import { cleanup, createUser, PASSWORD } from './seed.ts';

// hosted/cad behind its local gate: draw a plate with typed sizes, extrude it to 3D, cut a hole,
// export STL, make views from the model, and find everything again after a reload.
const run = `e2ecad${Date.now().toString(36)}`;
const APP = 'http://localhost:8808';
const shots = process.env.SCREENSHOT_DIR;
const email = `${run}@example.com`;

/** An ASCII STL of an axis-aligned box (two triangles per face). */
function boxStl(x: number, y: number, z: number, w: number, d: number, h: number): Buffer {
  const p = (i: number, j: number, k: number) => [x + i * w, y + j * d, z + k * h];
  const quads = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)],
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(1, 1, 0), p(0, 1, 0), p(0, 1, 1), p(1, 1, 1)],
    [p(0, 1, 0), p(0, 0, 0), p(0, 0, 1), p(0, 1, 1)],
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)],
  ];
  const facet = (a: number[], b: number[], c: number[]) =>
    `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet`;
  const body = quads.flatMap(([a, b, c, e]) => [facet(a, b, c), facet(a, c, e)]).join('\n');
  return Buffer.from(`solid box\n${body}\nendsolid box\n`);
}

test.beforeAll(async () => {
  await createUser(email, 'user', `Cad ${run}`);
});

test.afterAll(async () => {
  await cleanup(run);
});

test('cad: drawing, 3D with a hole, export and views', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.goto(APP);
  await page.getByLabel('E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projekte' })).toBeVisible();
  await expect(page.getByText('Noch keine Projekte')).toBeVisible();

  // A new drawing project.
  await page.getByRole('button', { name: 'Erstes Projekt anlegen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Neues Projekt' });
  await dialog.getByLabel('Name').fill('Platte');
  await dialog.getByRole('button', { name: 'Zeichnung', exact: true }).click();
  await dialog.getByRole('button', { name: 'Projekt anlegen', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Platte' })).toBeVisible();

  // A rectangle 80 × 40 by typed coordinates.
  await page.getByRole('button', { name: 'Rechteck' }).first().click();
  const coord = page.getByLabel('Koordinate oder Maß eingeben');
  await coord.fill('0,0');
  await coord.press('Enter');
  await coord.fill('@80,40');
  await coord.press('Enter');
  await expect(page.locator('#subtitle')).toHaveText('1 Zeichenelement · 0 Körper');
  await expect(page.locator('.cad-panel')).toContainText('80 × 40 mm');

  // Extrude it, add a hole, read the volume.
  await page.getByRole('button', { name: '3D-Modell' }).click();
  await page.getByRole('button', { name: 'Extrudieren' }).first().click();
  await page.getByRole('dialog').getByLabel('Höhe (mm)').fill('5');
  await page.getByRole('button', { name: 'Körper erzeugen' }).click();
  await page.getByRole('button', { name: 'Bohrung' }).first().click();
  await expect(page.locator('.cad-panel').getByLabel('Radius (mm)')).toBeVisible();
  await expect(page.locator('#subtitle')).toHaveText('1 Zeichenelement · 2 Körper');
  // Escape clears the selection: the panel shows the whole model.
  await page.keyboard.press('Escape');
  await expect(page.locator('.cad-panel')).toContainText('80 × 40 × 5 mm');
  if (shots) await page.screenshot({ path: `${shots}/cad-3d.png`, fullPage: true });

  // A true ISO thread (M6 bolt) next to the plate, in steel, shown in the realistic view.
  await page.getByRole('button', { name: 'Gewinde' }).first().click();
  const threadDialog = page.getByRole('dialog', { name: 'Gewinde' });
  await threadDialog.getByRole('button', { name: 'Außengewinde' }).click();
  await threadDialog.getByLabel('Größe (ISO metrisch)').selectOption('6');
  await threadDialog.getByRole('button', { name: 'Gewinde erzeugen' }).click();
  await expect(page.locator('#subtitle')).toHaveText('1 Zeichenelement · 3 Körper');
  await expect(page.locator('.cad-panel')).toContainText('M6×1');
  await page.locator('.cad-panel').getByLabel('Material').selectOption('steel');
  await page.getByRole('button', { name: 'Realistisch' }).click();
  await expect(page.getByRole('button', { name: 'Realistisch' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // STL export of the combined model.
  await page.getByRole('button', { name: 'Exportieren' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /STL für den 3D-Drucker/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('Platte.stl');

  // Views from the 3D model land in the drawing.
  await page.getByRole('button', { name: 'Zeichnung aus 3D' }).click();
  await page.getByRole('button', { name: 'Ansichten erzeugen' }).click();
  await expect(page.getByText('Ansichten erzeugt')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Zeichnung', exact: true }).first(),
  ).toHaveAttribute('aria-pressed', 'true');

  // Everything is still there after a reload.
  await expect(page.locator('.cad-save')).toHaveText('Gespeichert');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Platte' })).toBeVisible();
  await expect(page.locator('#subtitle')).toContainText('3 Körper');

  // An assembly: two part files imported at their own positions overlap by 2 mm; the fit check
  // finds it, moving one part away makes it fit.
  await page.getByRole('button', { name: '3D-Modell' }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Importieren' }).click(),
  ]);
  await chooser.setFiles([
    { name: 'gehaeuse.stl', mimeType: 'model/stl', buffer: boxStl(200, 0, 0, 20, 20, 10) },
    { name: 'deckel.stl', mimeType: 'model/stl', buffer: boxStl(200, 0, 8, 20, 20, 3) },
  ]);
  await page.getByRole('button', { name: /Wie in den Dateien/ }).click();
  await expect(page.getByText('2 Dateien importiert, jede als eigenes Teil')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Passung prüfen' }).click();
  await expect(page.locator('.cad-parts')).toContainText('gehaeuse ↔ deckel');
  await page
    .locator('.cad-parts')
    .getByRole('button', { name: /^deckel/ })
    .click();
  await page.getByLabel('ΔZ (mm)').fill('2');
  await page.getByRole('button', { name: 'Teil verschieben' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Passung prüfen' }).click();
  await expect(page.locator('.cad-parts')).toContainText(
    'Keine Überschneidungen zwischen den Teilen',
  );

  // The print view shows the sheet.
  await page.getByRole('button', { name: 'Drucken' }).first().click();
  await expect(page.getByRole('img', { name: 'Vorschau des Zeichenblatts' })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/cad-print.png`, fullPage: true });
});

test('cad: g-code workspace', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.goto(APP);
  await page.getByLabel('E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projekte' })).toBeVisible();

  // A CNC project, opened in the G-code mode with the Lowrider.
  await page.getByRole('button', { name: 'Neues Projekt' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Neues Projekt' });
  await dialog.getByLabel('Name').fill('Fräsprogramm');
  await dialog.getByRole('button', { name: 'CNC', exact: true }).click();
  await dialog.getByRole('button', { name: 'Projekt anlegen', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Fräsprogramm' })).toBeVisible();
  await page.getByRole('button', { name: 'G-Code', exact: true }).click();
  await page
    .getByLabel('Maschine', { exact: true })
    .selectOption({ label: 'Lowrider V4 (FluidNC)' });
  await expect(page.locator('.cad-gc-dialect')).toHaveText('FluidNC');

  // X900 is outside the 800 mm work area: a translated diagnostic, the gutter mark on line 3 and
  // a toolpath with two moves.
  const code = page.getByLabel('G-Code-Programm');
  await code.fill('G21 G90\nG0 Z5\nG1 X900 Y0 F500');
  const tabs = page.getByRole('tablist', { name: 'Werkzeuge' });
  await tabs.getByRole('tab', { name: /^Meldungen/ }).click();
  const diag = page.locator('.cad-gc-diag', {
    hasText: 'X 900 mm liegt außerhalb des Arbeitsbereichs (0 bis 800 mm)',
  });
  await expect(diag).toBeVisible();
  await expect
    .poll(() => page.locator('.gc-ed-marks--error').evaluate((e) => e.textContent?.split('\n')))
    .toEqual(['', '', 'E']);
  await tabs.getByRole('tab', { name: 'Werkzeugweg' }).click();
  await expect(page.locator('.gc-tp-empty')).toBeHidden();
  await expect(page.locator('.gc-tp-canvas')).toHaveAttribute(
    'aria-label',
    /^Werkzeugweg mit 2 Bewegungen/,
  );

  // A click on the diagnostic moves the caret to its line.
  await code.press('Control+Home');
  await expect(page.locator('.cad-gc-pos')).toHaveText('Zeile 1 von 3');
  await tabs.getByRole('tab', { name: /^Meldungen/ }).click();
  await diag.click();
  await expect(page.locator('.cad-gc-pos')).toHaveText('Zeile 3 von 3');

  // Export with an error asks first and lists it; Escape keeps the program here.
  await page.getByRole('button', { name: 'Exportieren', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Trotz Fehlern exportieren?' });
  await expect(confirm).toContainText('Zeile 3');
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();

  // Fixed: no error rows, the stats bar shows the path length.
  const fixed = 'G21 G90\nG0 Z5\nG1 X700 Y0 F500\n';
  await code.fill(fixed);
  await expect(page.locator('.cad-gc-diag')).toHaveCount(0);
  await expect(page.getByText('Keine Meldungen')).toBeVisible();
  await expect(page.locator('.cad-gc-stats')).toContainText('Weg 705 mm');

  // The docs find the spindle article.
  await tabs.getByRole('tab', { name: 'Doku' }).click();
  await page.getByLabel('Doku durchsuchen').fill('stop the spindle');
  const first = page.locator('.cad-gc-hit').first();
  await expect(first).toHaveAttribute('data-doc', 'spindle');
  await first.click();
  await expect(
    page.getByRole('heading', { name: 'Spindel und Laserleistung (M3, M4, M5, S)' }),
  ).toBeVisible();

  // Export writes exactly the editor text into a .nc file.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Exportieren', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.nc$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString('utf8')).toBe(fixed);
  if (shots) await page.screenshot({ path: `${shots}/cad-gcode.png`, fullPage: true });

  // A 50,000-line program: only the visible lines are in the DOM and the page still answers.
  const big = ['G21 G90 G0 Z5'];
  for (let i = 0; i < 50_000; i++) big.push(`G1 X${i % 700} Y${(i * 7) % 1200} F1000`);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Importieren', exact: true }).click(),
  ]);
  await chooser.setFiles({
    name: 'gross.nc',
    mimeType: 'text/plain',
    buffer: Buffer.from(`${big.join('\n')}\n`),
  });
  await expect(page.locator('.cad-gc-pos')).toHaveText(/von 50.002$/);
  const rendered = await page
    .locator('.gc-ed-numbers')
    .evaluate((e) => (e.textContent ?? '').split('\n').length);
  expect(rendered).toBeLessThan(500);
  expect(await page.locator('.gc-ed *').count()).toBeLessThan(500);
  const started = Date.now();
  await tabs.getByRole('tab', { name: /^Meldungen/ }).click();
  await expect(tabs.getByRole('tab', { name: /^Meldungen/ })).toHaveAttribute(
    'aria-selected',
    'true',
    { timeout: 1000 },
  );
  expect(Date.now() - started).toBeLessThan(1000);
});

test('cad: g-code ai', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('pageerror', (error) => {
    throw error;
  });
  // The AI proxy is faked: the first edit answer moves to X950 (a new out-of-bounds error), the
  // app sends the linter error back, the second answer uses X700. "Ask the docs" cites the spindle article.
  const prompts: string[] = [];
  await page.route('**/v1/json', (route) => {
    const cors = {
      'access-control-allow-origin': APP,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON() as {
      messages: { content: string }[];
      schema: { properties: Record<string, unknown> };
    };
    if ('answer' in body.schema.properties)
      return route.fulfill({
        json: { json: { answer: 'Mit M5 hält die Spindel an.', sources: ['spindle'] } },
        headers: cors,
      });
    prompts.push(body.messages[0]?.content ?? '');
    const x = prompts.length === 1 ? 950 : 700;
    return route.fulfill({
      json: {
        json: {
          reply: `Zeile 3 fährt jetzt auf X ${x}.`,
          ops: [{ op: 'replace_lines', from: 3, to: 3, text: `G1 X${x} Y0 F500` }],
        },
      },
      headers: cors,
    });
  });
  await page.goto(APP);
  await page.getByLabel('E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projekte' })).toBeVisible();
  await page.getByRole('button', { name: 'Neues Projekt' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Neues Projekt' });
  await dialog.getByLabel('Name').fill('KI-Fräsprogramm');
  await dialog.getByRole('button', { name: 'CNC', exact: true }).click();
  await dialog.getByRole('button', { name: 'Projekt anlegen', exact: true }).click();
  await page.getByRole('button', { name: 'G-Code', exact: true }).click();
  await page
    .getByLabel('Maschine', { exact: true })
    .selectOption({ label: 'Lowrider V4 (FluidNC)' });
  const code = page.getByLabel('G-Code-Programm');
  const broken = 'G21 G90\nG0 Z5\nG1 X900 Y0 F500';
  await code.fill(broken);
  const tabs = page.getByRole('tablist', { name: 'Werkzeuge' });
  await expect(tabs.getByRole('tab', { name: /^Meldungen/ })).toContainText('1');

  // Ask for a fix with Ctrl+Enter: two rounds, then a checked proposal with a diff.
  await tabs.getByRole('tab', { name: 'KI' }).click();
  const message = page.getByLabel('Nachricht an den KI-Assistenten');
  await message.fill('Behebe den Fehler in Zeile 3');
  await message.press('Control+Enter');
  const proposal = page.locator('.cad-gc-ai-card');
  await expect(proposal).toContainText('Geprüft: keine neuen Fehler');
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('out_of_bounds');
  await expect(proposal).toContainText('Fehler: 1 vorher, 0 nachher');
  await expect(proposal.locator('.cad-gc-diff--del')).toHaveText(/−\s*3.*G1 X900 Y0 F500/);
  await expect(proposal.locator('.cad-gc-diff--add')).toHaveText(/\+\s*3.*G1 X700 Y0 F500/);
  await expect(page.locator('.cad-gc-ai-log')).toContainText('Zeile 3 fährt jetzt auf X 700.');
  await expect(code).toHaveValue(broken);
  if (shots) await page.screenshot({ path: `${shots}/cad-gcode-ai.png`, fullPage: true });

  // Apply is one undo step.
  await proposal.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(code).toHaveValue('G21 G90\nG0 Z5\nG1 X700 Y0 F500');
  await expect(proposal).toHaveCount(0);
  await code.focus();
  await code.press('Control+z');
  await expect(code).toHaveValue(broken);

  // A proposal for a program that changed since is refused.
  await message.fill('Behebe den Fehler in Zeile 3');
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await expect(proposal).toContainText('Geprüft: keine neuen Fehler');
  await code.fill(`${broken}\nM5`);
  await proposal.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByText('Das Programm hat sich seit dem Vorschlag geändert')).toBeVisible();
  await expect(code).toHaveValue(`${broken}\nM5`);
  await proposal.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(proposal).toHaveCount(0);

  // Ask the docs: a cited answer whose source opens the article in the docs tab.
  await message.fill('Wie stoppe ich die Spindel?');
  await page.getByRole('button', { name: 'Doku fragen' }).click();
  await expect(page.locator('.cad-gc-ai-log')).toContainText('Mit M5 hält die Spindel an.');
  await page.getByRole('button', { name: 'Spindel und Laserleistung (M3, M4, M5, S)' }).click();
  await expect(
    page.getByRole('heading', { name: 'Spindel und Laserleistung (M3, M4, M5, S)' }),
  ).toBeVisible();
});
