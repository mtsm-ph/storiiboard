import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { screenplayPdf } from './fixtures/screenplayPdf';
import { skipOnboarding } from './onboarding';

// Script import (1.17, 1.18) in the memory build: a Fountain, Final Draft, PDF, Markdown or plain text file, previewed,
// then imported as scene shells in one step that one undo takes back.

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Bey County'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
});

const FOUNTAIN = `Title: Bey County

INT. DINER - NIGHT

Rain on the windows.

MARY
We're closed.

TOM (O.S.)
Door was open.

EXT. COUNTY ROAD - DAY

A truck idles.

INT. DINER - MOMENTS LATER

MARY
Still here?
`;

const FDX = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
<Content>
<Paragraph Number="7" Type="Scene Heading"><SceneProperties Length="1 3/8"/><Text>EXT. BRIDGE - DUSK</Text></Paragraph>
<Paragraph Type="Character"><Text>MARY</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>There.</Text></Paragraph>
</Content>
</FinalDraft>`;

const scenesTile = (page: Page) => page.getByRole('region', { name: 'Scenes', exact: true });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const preview = (page: Page) => page.getByRole('dialog', { name: /^Import / });
const undoKey = async (page: Page) => `${(await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta' : 'Control'}+z`;

async function choose(page: Page, name: string, text: string) {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await expect(preview(page)).toBeVisible();
}

test('previews a Fountain script, then imports its scenes in one step that ⌘Z takes back', async ({ page }) => {
  await choose(page, 'Bey County.fountain', FOUNTAIN);
  await expect(preview(page).getByRole('heading', { name: 'Import Bey County' })).toBeVisible();
  const rows = preview(page).getByRole('table', { name: 'Scenes in the script' }).locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('INT. DINER — NIGHT');
  await expect(rows.nth(0)).toContainText('MARY, TOM');
  await expect(rows.nth(2)).toContainText('INT. DINER — MOMENTS LATER');
  await expect(preview(page).getByText('3 new scenes · 2 new locations · 2 new characters')).toBeVisible();

  await preview(page).getByRole('button', { name: 'Import 3 scenes' }).click();
  await expect(preview(page)).toHaveCount(0);
  await expect(board(page).getByText('INT. DINER — NIGHT')).toBeVisible();
  await expect(scenesTile(page).getByText('EXT. COUNTY ROAD — DAY')).toBeVisible();

  await page.reload();
  await page.getByRole('list', { name: 'Recent projects' }).getByRole('button', { name: /^Bey County/ }).click();
  await expect(scenesTile(page).getByText('INT. DINER — MOMENTS LATER')).toBeVisible();

  await page.keyboard.press(await undoKey(page));
  await expect(scenesTile(page).getByText('No scenes yet. Add one, or import a script.')).toBeVisible();
});

test('a script imported again finds its scenes on the board and leaves them', async ({ page }) => {
  await choose(page, 'Bey County.fountain', FOUNTAIN);
  await preview(page).getByRole('button', { name: 'Import 3 scenes' }).click();
  await choose(page, 'Bey County.fountain', FOUNTAIN);
  await expect(preview(page).getByText('Every scene in this script is on the board already, or its number is taken there.')).toBeVisible();
  await expect(preview(page).getByText('On the board', { exact: true })).toHaveCount(3);
  await expect(preview(page).getByRole('button', { name: 'Nothing to import' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveCount(0);
});

test('keeps a revision with no new scene as the script’s text, and one ⌘Z takes it back (7.7)', async ({ page }) => {
  await choose(page, 'Bey County.fountain', FOUNTAIN);
  await preview(page).getByRole('button', { name: 'Import 3 scenes' }).click();
  await expect(preview(page)).toHaveCount(0);

  // Other words under the same headings: no new scene, but the text is kept as the latest revision.
  const revised = FOUNTAIN.replace('A truck idles.', 'A truck idles in the rain.');
  await choose(page, 'Bey County v2.fountain', revised);
  await expect(preview(page).getByText('No new scenes. The script’s text will be kept as the latest revision.')).toBeVisible();
  await preview(page).getByRole('button', { name: 'Import the text' }).click();
  await expect(preview(page)).toHaveCount(0);
  const key = await undoKey(page);
  const keyWords = key.startsWith('Meta') ? '⌘Z' : 'Ctrl+Z';
  await expect(page.getByText(`Kept the text of “Bey County v2.fountain” as the script’s latest revision. ${keyWords} takes it back.`)).toBeVisible();
  await expect(scenesTile(page).getByText('INT. DINER — NIGHT')).toBeVisible();

  // The same revision again is the kept text: nothing to import.
  await choose(page, 'Bey County v2.fountain', revised);
  await expect(preview(page).getByRole('button', { name: 'Nothing to import' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveCount(0);

  // One undo takes the revision back, and the scenes stay: the revision is new text to keep again.
  await board(page).getByText('INT. DINER — NIGHT').click();
  await page.keyboard.press(key);
  await expect(scenesTile(page).getByText('INT. DINER — NIGHT')).toBeVisible();
  await choose(page, 'Bey County v2.fountain', revised);
  await expect(preview(page).getByRole('button', { name: 'Import the text' })).toBeEnabled();
});

test('reads a Final Draft file with its own scene numbers and lengths', async ({ page }) => {
  await choose(page, 'Bey County.fdx', FDX);
  const row = preview(page).getByRole('table', { name: 'Scenes in the script' }).locator('tbody tr');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('7');
  await expect(row).toContainText('1 3/8 pg');
  await preview(page).getByRole('button', { name: 'Import 1 scene' }).click();
  await expect(scenesTile(page).getByText('EXT. BRIDGE — DUSK')).toBeVisible();
});

test('reads a screenplay PDF by its layout: headings, scene numbers in the margins, speakers', async ({ page }) => {
  const pdf = screenplayPdf([
    [
      { row: 20, x: 250, text: 'BEY COUNTY' },
      { row: 23, x: 266, text: 'Written by Kevin Matos' },
    ],
    [
      { row: 0, x: 540, text: '2.' },
      { row: 2, x: 72, text: '4' },
      { row: 2, x: 108, text: 'INT. DINER - NIGHT' },
      { row: 2, x: 540, text: '4' },
      { row: 4, x: 108, text: 'Rain on the windows.' },
      { row: 6, x: 252, text: 'MARY' },
      { row: 7, x: 180, text: "We're closed." },
      { row: 9, x: 252, text: 'TOM (O.S.)' },
      { row: 10, x: 180, text: 'Door was open.' },
      { row: 12, x: 72, text: '5' },
      { row: 12, x: 108, text: 'EXT. COUNTY ROAD - DAY' },
      { row: 12, x: 540, text: '5' },
      { row: 14, x: 108, text: 'BANG! A truck backfires.' },
    ],
  ]);
  // Read in pdf.js's worker, under the workers' policy (src-tauri/worker-csp.txt; e2e/workerCsp.spec.ts checks its
  // script carries it): the page hands it the bytes and never parses them itself.
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(new URL(worker.url()).pathname));
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name: 'Bey County.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(preview(page).getByRole('heading', { name: 'Import BEY COUNTY' })).toBeVisible();
  expect(workers).toContain('/node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs');
  const rows = preview(page).getByRole('table', { name: 'Scenes in the script' }).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  // The scene number from the margins, in its own column.
  await expect(rows.nth(0).getByRole('cell').first()).toHaveText('4');
  await expect(rows.nth(1).getByRole('cell').first()).toHaveText('5');
  await expect(rows.nth(0)).toContainText('INT. DINER — NIGHT');
  await expect(rows.nth(0)).toContainText('MARY, TOM');
  await expect(rows.nth(1)).toContainText('EXT. COUNTY ROAD — DAY');
  await preview(page).getByRole('button', { name: 'Import 2 scenes' }).click();
  await expect(scenesTile(page).getByText('INT. DINER — NIGHT')).toBeVisible();
});

test('reads a PDF where a ReadableStream can’t be iterated with for await, as in Safari’s engine (6.27p)', async ({ page }) => {
  // macOS's webview has no async iteration of a ReadableStream; Chromium and Playwright's WebKit do. Taken away on the
  // page (not in the worker, which never needed it) before the app loads, then the project made above is reopened.
  await page.addInitScript(() => {
    for (const key of [Symbol.asyncIterator, 'values']) Reflect.deleteProperty(ReadableStream.prototype, key);
  });
  await page.reload();
  await page.getByRole('list', { name: 'Recent projects' }).getByRole('button', { name: /^Bey County/ }).click();
  expect(await page.evaluate(() => Symbol.asyncIterator in ReadableStream.prototype || 'values' in ReadableStream.prototype)).toBe(false);
  const pdf = screenplayPdf([
    [
      { row: 2, x: 72, text: '4' },
      { row: 2, x: 108, text: 'INT. DINER - NIGHT' },
      { row: 2, x: 540, text: '4' },
      { row: 6, x: 252, text: 'MARY' },
      { row: 7, x: 180, text: "We're closed." },
      { row: 12, x: 72, text: '5' },
      { row: 12, x: 108, text: 'EXT. COUNTY ROAD - DAY' },
      { row: 12, x: 540, text: '5' },
    ],
  ]);
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name: 'Bey County.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(preview(page)).toBeVisible();
  const rows = preview(page).getByRole('table', { name: 'Scenes in the script' }).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole('cell').first()).toHaveText('4');
  await expect(rows.nth(0)).toContainText('INT. DINER — NIGHT');
  await expect(rows.nth(0)).toContainText('MARY');
  await expect(rows.nth(1)).toContainText('EXT. COUNTY ROAD — DAY');
  await preview(page).getByRole('button', { name: 'Import 2 scenes' }).click();
  await expect(scenesTile(page).getByText('EXT. COUNTY ROAD — DAY')).toBeVisible();
});

test('a PDF that can’t be read says so, naming the file', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nnot really a pdf\n') });
  await expect(page.getByRole('alert')).toContainText('broken.pdf');
  await expect(preview(page)).toHaveCount(0);
});

test('a PDF with no text, such as a scan, says so', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: screenplayPdf([[]]) });
  await expect(page.getByRole('alert')).toContainText('A scanned PDF has no text to read');
});

test('a file with no scene headings says what a heading looks like', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Just some notes.\n') });
  await expect(page.getByRole('alert')).toContainText('No scene headings in “notes.txt”');
  await expect(preview(page)).toHaveCount(0);
});

test('a .txt whose INT. lines have no blank lines round them says what else a heading needs', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  const crammed = 'INT. DOCK - NIGHT\nRain.\nEXT. PIER - DAY\nFog.\n';
  await (await chooser).setFiles({ name: 'crammed.txt', mimeType: 'text/plain', buffer: Buffer.from(crammed) });
  await expect(page.getByRole('alert')).toContainText(
    'No scene headings in “crammed.txt”. A scene starts with INT. or EXT., as in “INT. DINER - NIGHT”, on a line of its own with a blank line before and after it.',
  );
  await expect(preview(page)).toHaveCount(0);
});

test('a .docx picked in the browser build says Word is read only in the desktop app, and opens no window', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  // Its bytes don't matter: the browser build has nothing to read a Word document with, so they are never read.
  const docx = { name: 'Harbor Lights.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  await (await chooser).setFiles({ ...docx, buffer: Buffer.from('PK\u0003\u0004') });
  await expect(page.getByRole('alert')).toContainText('Word documents are read only in the desktop app.');
  await expect(preview(page)).toHaveCount(0);
});

// More script formats (Kevin, Dec 12): Markdown with its marks taken off, and a plain text file that isn't UTF-8 read as
// Windows-1252, which the window and the status line say.
const MARKDOWN = `# Harbor Lights

**INT. HARBOR OFFICE - NIGHT**

Rain on the glass.

**MARA**
*(quietly)*
Six out. Five back.

## EXT. DOCK - DAWN
**TOM**
Then we wait.
`;

/** A Spanish script as an older Windows editor saves it: every character here is Latin-1, the same in Windows-1252. */
const WINDOWS_1252 = Buffer.from('INT. CAFETERÍA - NOCHE\n\nMARÍA\n¿Quién es?\n\nEXT. MUELLE - DÍA\n\nNiebla.\n', 'latin1');

async function chooseBytes(page: Page, name: string, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer });
  await expect(preview(page)).toBeVisible();
}

test('imports a Markdown script, its marks taken off', async ({ page }) => {
  await choose(page, 'Harbor Lights.md', MARKDOWN);
  const rows = preview(page).getByRole('table', { name: 'Scenes in the script' }).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('INT. HARBOR OFFICE — NIGHT');
  await expect(rows.nth(0)).toContainText('MARA');
  await expect(rows.nth(1)).toContainText('EXT. DOCK — DAWN');
  await expect(rows.nth(1)).toContainText('TOM');
  await expect(preview(page).getByText('From Google Docs: File, Download, Microsoft Word (.docx), then import that file.')).toBeVisible();
  await expect(preview(page).getByText('read as Windows-1252')).toHaveCount(0);
  await preview(page).getByRole('button', { name: 'Import 2 scenes' }).click();
  await expect(scenesTile(page).getByText('INT. HARBOR OFFICE — NIGHT')).toBeVisible();
  await expect(scenesTile(page).getByText('EXT. DOCK — DAWN')).toBeVisible();
});

test('reads a .txt that isn’t UTF-8 as Windows-1252, its accents right, and says so', async ({ page }) => {
  await chooseBytes(page, 'cafeteria.txt', WINDOWS_1252);
  await expect(
    preview(page).getByText('Its text isn’t UTF-8, so it was read as Windows-1252. Check the accents and quotes before you import.'),
  ).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '“cafeteria.txt” isn’t UTF-8, so it was read as Windows-1252.' })).toBeVisible();
  const rows = preview(page).getByRole('table', { name: 'Scenes in the script' }).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('CAFETERÍA');
  await expect(rows.nth(0)).toContainText('MARÍA');
  await expect(rows.nth(1)).toContainText('MUELLE');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the import preview with its Windows-1252 line passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await chooseBytes(page, 'cafeteria.txt', WINDOWS_1252);
    await expect(preview(page).getByText('so it was read as Windows-1252. Check the accents')).toBeVisible();
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    expect((await new AxeBuilder({ page }).include('dialog').withTags(tags).analyze()).violations).toEqual([]);
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`the import preview passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await choose(page, 'Bey County.fountain', FOUNTAIN);
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    expect((await new AxeBuilder({ page }).include('dialog').withTags(tags).analyze()).violations).toEqual([]);
  });
}
