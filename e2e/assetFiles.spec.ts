import { readFileSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// Files kept in Assets (D.7 part 3a) in the memory build, by keyboard alone: a document and a picture added to a folder,
// each line saying what it adds, the size line, Save a copy, then Delete to the Trash and ⌘Z bringing the file back.
// Made-up project: Harbor Lights.

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Assets/ }).click();
});

const assets = (page: Page) => page.getByRole('region', { name: 'Assets', exact: true });
const folders = (page: Page) => assets(page).getByRole('region', { name: 'Folders', exact: true });
/** The window that adds files: a dialog titled Add files. */
const addWindow = (page: Page) => page.locator('dialog:has([data-add-files])');
const photo = readFileSync(new URL('./fixtures/images/photo-a.jpg', import.meta.url));
/** A Word file's stand-in: a zip by its first bytes. */
const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('docProps Wardrobe fittings, Harbor Lights')]);

test('a document and a picture added to a folder, the size line, Save a copy, Delete and undo, by keyboard', async ({ page }) => {
  // A folder to put them in.
  const name = folders(page).getByLabel('Folder name', { exact: true });
  await name.focus();
  await page.keyboard.type('Fittings');
  await page.keyboard.press('Enter');
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Fittings' })).toHaveValue('Fittings');

  // The size line at the tile's foot, before anything is added.
  await expect(assets(page).locator('[data-size-line]')).toHaveText(/^This project: [\d.]+ (KB|MB), of which files 0 KB$/);

  const chooser = page.waitForEvent('filechooser');
  const addFiles = assets(page).getByRole('button', { name: 'Add files…' });
  await addFiles.focus();
  await page.keyboard.press('Enter');
  await (await chooser).setFiles([
    { name: 'Wardrobe fittings.docx', mimeType: 'application/octet-stream', buffer: docx },
    { name: 'Pier recce.jpg', mimeType: 'image/jpeg', buffer: photo },
  ]);
  const window = addWindow(page);
  await expect(window).toBeVisible();
  await expect(window.getByRole('heading', { name: 'Add files' })).toBeVisible();
  await expect(window.locator('[data-add-file="Wardrobe fittings.docx"] [data-file-line]')).toHaveText('Adds 1 KB');
  await expect(window.locator('[data-add-file="Pier recce.jpg"] [data-file-line]')).toHaveText(/^Adds [\d.]+ (KB|MB)$/);
  await expect(window).toContainText('Kept exactly as it is, including where and when it was made.');
  await expect(window.locator('[data-size-line]')).toHaveText(/^This project: [\d.]+ (KB|MB), of which files 0 KB$/);
  const results = await new AxeBuilder({ page }).include('[data-add-files]').analyze();
  expect(results.violations).toEqual([]);

  const folder = window.getByRole('combobox', { name: 'Folder', exact: true });
  await folder.focus();
  await folder.selectOption({ label: 'Fittings' });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(window.getByRole('button', { name: 'Add', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(window).toHaveCount(0);
  await expect(assets(page)).toContainText('2 attachments');
  await expect(folders(page)).toContainText('2 files');
  // The files now take space in the project.
  await expect(assets(page).locator('[data-size-line]')).not.toHaveText(/of which files 0 KB$/);

  // Out as a copy, byte for byte under its own name; the picture's copy is the stored picture.
  const download = page.waitForEvent('download');
  const save = assets(page).getByRole('button', { name: 'Save a copy…, Wardrobe fittings.docx' });
  await save.focus();
  await page.keyboard.press('Enter');
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('Wardrobe fittings.docx');
  expect(readFileSync(await saved.path())).toEqual(docx);
  // Only a PDF opens: a document or a picture is never opened outside the app.
  await expect(assets(page).getByRole('button', { name: 'Open, Wardrobe fittings.docx' })).toHaveCount(0);
  await expect(assets(page).getByRole('button', { name: 'Open, Pier recce.jpg' })).toHaveCount(0);

  // To the Trash, and back with ⌘Z.
  const remove = assets(page).getByRole('button', { name: 'Delete, Wardrobe fittings.docx' });
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(assets(page)).toContainText('1 attachment');
  await expect(folders(page)).toContainText('1 file');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(assets(page)).toContainText('2 attachments');
  await expect(assets(page).getByLabel('Folder, Wardrobe fittings.docx').locator('option:checked')).toHaveText('Fittings');
});

test('a file over 50 MB is refused, and nothing is added', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await assets(page).getByRole('button', { name: 'Add files…' }).click();
  // Written to the test's own output folder: a file this large can't be handed over from memory.
  const big = test.info().outputPath('Walkthrough.mov');
  writeFileSync(big, Buffer.alloc(50 * 1024 * 1024 + 1));
  await (await chooser).setFiles(big);
  const window = addWindow(page);
  await expect(window.locator('[data-add-file="Walkthrough.mov"] [data-file-line]')).toHaveText('Over 50 MB: files this large come in a later version');
  await window.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('None of these files can be added.')).toBeVisible();
  await window.getByRole('button', { name: 'Cancel' }).click();
  await expect(window).toHaveCount(0);
  await expect(assets(page)).toContainText('0 attachments');
});

test('Open only for bytes that are a PDF, and a kind that couldn’t be saved out is refused unread', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await assets(page).getByRole('button', { name: 'Add files…' }).click();
  await (await chooser).setFiles([
    { name: 'Call sheet.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% Harbor Lights day 1\n') },
    { name: 'Not a sheet.pdf', mimeType: 'application/pdf', buffer: Buffer.from('plain words, no PDF here') },
    { name: 'Old script.doc', mimeType: 'application/msword', buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) },
  ]);
  const window = addWindow(page);
  await expect(window.locator('[data-add-file="Old script.doc"] [data-file-line]')).toHaveText('Files of this kind can’t be added yet');
  await expect(window.locator('[data-add-file="Not a sheet.pdf"] [data-file-line]')).toHaveText(/^Adds /);
  await window.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(window).toHaveCount(0);
  await expect(assets(page)).toContainText('2 attachments');
  await expect(assets(page).getByRole('button', { name: 'Open, Call sheet.pdf' })).toHaveCount(1);
  await expect(assets(page).getByRole('button', { name: 'Open, Not a sheet.pdf' })).toHaveCount(0);
});

test('an .xml that is a web page is refused with its words, and a plain one is kept (Kevin, Dec 18)', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await assets(page).getByRole('button', { name: 'Add files…' }).click();
  await (await chooser).setFiles([
    { name: 'Page.xml', mimeType: 'application/xml', buffer: Buffer.from('<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>') },
    { name: 'Reel 1.xml', mimeType: 'application/xml', buffer: Buffer.from('<?xml version="1.0"?><!DOCTYPE xmeml><xmeml version="5"><name>Harbor Lights reel 1</name></xmeml>') },
  ]);
  const window = addWindow(page);
  await expect(window.locator('[data-add-file="Page.xml"] [data-file-line]')).toHaveText('This XML file could open as a web page, a drawing or an Office document that runs code, so Assets doesn’t keep it.');
  await expect(window.locator('[data-add-file="Reel 1.xml"] [data-file-line]')).toHaveText(/^Adds /);
  await window.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(window).toHaveCount(0);
  await expect(assets(page)).toContainText('1 attachment');
  await expect(assets(page).getByRole('button', { name: 'Save a copy…, Reel 1.xml' })).toHaveCount(1);
});

test('an .rtf is kept and saved out as a copy under its own name, byte for byte', async ({ page }) => {
  const rtf = Buffer.from('{\\rtf1\\ansi Harbor Lights call sheet, day 1}');
  const chooser = page.waitForEvent('filechooser');
  await assets(page).getByRole('button', { name: 'Add files…' }).click();
  await (await chooser).setFiles([{ name: 'Call sheet.rtf', mimeType: 'application/rtf', buffer: rtf }]);
  const window = addWindow(page);
  await expect(window.locator('[data-add-file="Call sheet.rtf"] [data-file-line]')).toHaveText(/^Adds /);
  await window.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(window).toHaveCount(0);
  await expect(assets(page)).toContainText('1 attachment');
  const download = page.waitForEvent('download');
  await assets(page).getByRole('button', { name: 'Save a copy…, Call sheet.rtf' }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('Call sheet.rtf');
  expect(readFileSync(await saved.path())).toEqual(rtf);
});
