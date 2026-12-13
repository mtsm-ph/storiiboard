import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { COPIES_SEEN_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';

// What a department may change in its folder (D.7 part 2b) in the memory build, by keyboard: Harbor Lights makes a
// Wardrobe copy for Mara Vale (the window makes Wardrobe's folder first). In the copy Mara makes a folder in Wardrobe's,
// renames it, adds a link and files it there, and sends; Harbor Lights brings the file in through Import changes…,
// reviews the changes from the Wardrobe copy and applies each: the folder, its name and the link are the project's.
// Made-up project and people only.

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const people = (page: Page) => page.getByRole('region', { name: 'Cast and crew', exact: true });
const assets = (page: Page) => page.getByRole('region', { name: 'Assets', exact: true });
const folders = (page: Page) => assets(page).getByRole('region', { name: 'Folders', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const projectMenu = (page: Page) => page.getByRole('button', { name: 'Project', exact: true });
const notice = (page: Page) => page.locator('[data-notice]');
const tile = (page: Page) => page.locator('[data-suggestions-tile]');
const detail = (page: Page) => tile(page).locator('[data-suggestion-detail]');
const COPY_NAME = 'Harbor Lights Wardrobe folder';

/** Picks a list's option from the keyboard: the list focused first, then the option by its label (as sharing.spec does). */
async function pick(list: Locator, label: string) {
  await list.focus();
  await expect(list).toBeFocused();
  await list.selectOption({ label });
  await expect(list.locator('option:checked')).toHaveText(label);
}

/** Presses a control from the keyboard: focused, then Enter. */
async function press(page: Page, control: ReturnType<Page['getByRole']>) {
  await control.focus();
  await page.keyboard.press('Enter');
}

async function addPerson(page: Page, name: string, department: string) {
  await press(page, people(page).getByRole('button', { name: '+ New person' }));
  await expect(people(page).locator('[data-person-editor]').getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  const editor = people(page).locator('[data-person-editor]');
  await expect(editor.getByRole('heading', { name })).toBeVisible();
  await press(page, editor.getByRole('button', { name: department, exact: true }));
  await expect(editor.getByRole('button', { name: department, exact: true })).toHaveAttribute('aria-pressed', 'true');
}

/** Opens a project by name from the projects screen. */
async function openByName(page: Page, name: string) {
  await press(page, sidebar(page).getByRole('button', { name: /^Project:/ }));
  await press(page, page.getByRole('button', { name: 'All projects…' }));
  page.once('dialog', (dialog) => void dialog.accept(name));
  await press(page, page.getByRole('button', { name: 'Open…', exact: true }));
}

test('a Wardrobe copy’s new folder, its name and a link filed in it come back, and Apply makes them the project’s', async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await press(page, page.getByRole('button', { name: 'New project…' }));
  await skipOnboarding(page);

  // The Wardrobe copy, made for Mara: the window makes Wardrobe's folder in the project first.
  await press(page, sidebar(page).getByRole('button', { name: /^Production/ }));
  await addPerson(page, 'Mara Vale', 'Wardrobe');
  await press(page, projectMenu(page));
  await press(page, page.getByRole('button', { name: 'Department copy…', exact: true }));
  const wardrobe = copyWindow(page).getByRole('switch', { name: 'Wardrobe' });
  await wardrobe.focus();
  await page.keyboard.press('Space');
  await expect(wardrobe).toHaveAttribute('aria-checked', 'true');
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await press(page, copyWindow(page).getByRole('button', { name: 'Save copy…' }));
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();

  // As another computer opens it: Mara picks herself.
  await page.evaluate((key) => {
    window.localStorage.removeItem(key);
  }, COPIES_SEEN_KEY);
  await openByName(page, COPY_NAME);
  const sheet = page.getByRole('alertdialog', { name: 'About this copy' });
  await press(page, sheet.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Mara Vale', exact: true }));
  await expect(sheet).toHaveCount(0);

  // In the copy's Assets: a folder in Wardrobe's, then renamed.
  await press(page, sidebar(page).getByRole('button', { name: /^Assets/ }));
  await expect(folders(page).locator('[data-folder-department="wardrobe"]')).toHaveText('Wardrobe');
  await pick(folders(page).getByLabel('Inside'), 'Wardrobe');
  await folders(page).getByLabel('Folder name', { exact: true }).focus();
  await page.keyboard.type('Sketches');
  await page.keyboard.press('Enter');
  const named = folders(page).getByRole('textbox', { name: 'Folder name, Sketches' });
  await expect(named).toHaveValue('Sketches');
  await named.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Sketches day 2');
  await page.keyboard.press('Enter');
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Sketches day 2' })).toHaveValue('Sketches day 2');

  // A link, added, then filed in the new folder.
  await assets(page).getByLabel('Link', { exact: true }).focus();
  await page.keyboard.type('https://example.com/mood');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Mood board');
  await page.keyboard.press('Enter');
  await pick(assets(page).getByLabel('Folder, Mood board'), 'Wardrobe / Sketches day 2');
  await page.keyboard.press('Tab');
  await expect(assets(page).getByRole('button', { name: 'Move, Mood board' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(folders(page)).toContainText('1 file');

  // Send my changes…: the folder made, its new name, and the link, three changes.
  await press(page, projectMenu(page));
  const downloaded = page.waitForEvent('download');
  await press(page, page.getByRole('button', { name: 'Send my changes…', exact: true }));
  const download = await downloaded;
  await expect(page.getByRole('status').filter({ hasText: `3 changes saved to send, in “${download.suggestedFilename()}”.` })).toBeVisible();
  const buffer = Buffer.from(readFileSync(await download.path()));

  // Harbor Lights brings the file in under Wardrobe's row, and each change is applied from the Suggestions tile.
  await openByName(page, 'Harbor Lights');
  const chooser = page.waitForEvent('filechooser');
  await press(page, projectMenu(page));
  await press(page, page.getByRole('button', { name: 'Import changes…', exact: true }));
  await (await chooser).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await expect(notice(page)).toContainText('Brought in 3 changes from the Wardrobe copy.');
  await press(page, notice(page).getByRole('button', { name: 'Review', exact: true }));
  const rows = tile(page).getByRole('list', { name: /Suggestions from the Wardrobe copy/ }).getByRole('button');
  await expect(rows).toHaveCount(3);
  await press(page, rows.first());
  for (const left of [2, 1, 0]) {
    await expect(detail(page)).toContainText('From the Wardrobe copy');
    await press(page, detail(page).getByRole('button', { name: 'Apply', exact: true }));
    await expect(notice(page)).toContainText('Applied the suggestion.');
    await expect(rows).toHaveCount(left);
  }

  // The project's Assets: the folder, by its new name, in Wardrobe's, and the link filed in it.
  await press(page, sidebar(page).getByRole('button', { name: /^Assets/ }));
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Sketches day 2' })).toHaveValue('Sketches day 2');
  await expect(folders(page)).toContainText('1 file');
  await expect(assets(page).getByLabel('Folder, Mood board').locator('option:checked')).toHaveText('Wardrobe / Sketches day 2');
});
