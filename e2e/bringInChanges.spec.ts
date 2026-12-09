import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { COPIES_SEEN_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';

// A copy's changes brought in (D.4d) in the memory build: Harbor Lights with a frame and Mara Vale (wardrobe), its
// Wardrobe copy saved through Department copy… (D.1) and opened as another computer would (D.2). In the copy Mara ticks
// Wardrobe's Working on it on the frame and adds a rain coat to Wardrobe's gear, then sends (D.4c). Harbor Lights brings
// the file in through Import changes…: two suggestions from the Wardrobe copy, one step; each applied from the
// Suggestions tile; the frame's tick and the coat are then the project's. Made-up project and people only.

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const people = (page: Page) => page.getByRole('region', { name: 'Cast and crew', exact: true });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Frame inspector', exact: true });
const gear = (page: Page) => page.getByRole('region', { name: 'Gear', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const projectMenu = (page: Page) => page.getByRole('button', { name: 'Project', exact: true });
const notice = (page: Page) => page.locator('[data-notice]');
const tile = (page: Page) => page.locator('[data-suggestions-tile]');
const detail = (page: Page) => tile(page).locator('[data-suggestion-detail]');
const working = (page: Page) =>
  inspector(page).getByRole('grid', { name: 'Departments on this frame' }).getByRole('checkbox', { name: 'Wardrobe: Working on it', exact: true });
const COPY_NAME = 'Harbor Lights Wardrobe copy';

async function addPerson(page: Page, name: string, department: string) {
  await people(page).getByRole('button', { name: '+ New person' }).click();
  await expect(people(page).locator('[data-person-editor]').getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  const editor = people(page).locator('[data-person-editor]');
  await expect(editor.getByRole('heading', { name })).toBeVisible();
  await editor.getByRole('button', { name: department, exact: true }).click();
  await expect(editor.getByRole('button', { name: department, exact: true })).toHaveAttribute('aria-pressed', 'true');
}

/** Opens a project by name from the projects screen. */
async function openByName(page: Page, name: string) {
  await sidebar(page).getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('button', { name: 'All projects…' }).click();
  page.once('dialog', (dialog) => void dialog.accept(name));
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
}

test('a Wardrobe copy’s tick and new gear come back as suggestions, and Apply makes them the project’s', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
  await page.getByRole('region', { name: 'Scenes', exact: true }).getByRole('button', { name: '+ New scene' }).click();
  await board(page).getByRole('button', { name: '+ Frame in SC 01' }).click();
  await expect(board(page).locator('[data-shot-id]')).toHaveCount(1);

  // The Wardrobe copy, made for Mara.
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await addPerson(page, 'Mara Vale', 'Wardrobe');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();

  // As another computer opens it: Mara picks herself.
  await page.evaluate((key) => {
    window.localStorage.removeItem(key);
  }, COPIES_SEEN_KEY);
  await openByName(page, COPY_NAME);
  const sheet = page.getByRole('alertdialog', { name: 'About this copy' });
  await sheet.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Mara Vale', exact: true }).click();
  await expect(sheet).toHaveCount(0);

  // In the copy: Wardrobe's Working on it on the frame, and a rain coat in Wardrobe's gear.
  await sidebar(page).getByRole('button', { name: /^Storyboard/ }).click();
  await board(page).locator('[data-shot-id]').first().click();
  await working(page).click();
  await expect(working(page)).toHaveAttribute('aria-checked', 'true');
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await gear(page).getByRole('button', { name: '+ New item' }).click();
  const editor = gear(page).locator('[data-gear-editor]');
  await expect(editor.getByLabel('Name')).toBeFocused();
  await page.keyboard.type('Rain coat');
  await page.keyboard.press('Enter');
  await editor.getByLabel('Department').selectOption({ label: 'Wardrobe' });
  await expect(gear(page).getByRole('list', { name: 'Gear' }).getByRole('button').filter({ hasText: 'Rain coat' })).toContainText('Wardrobe');

  // Send my changes…: two changes, in a file that downloads.
  await projectMenu(page).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Send my changes…', exact: true }).click();
  const download = await downloaded;
  await expect(page.getByRole('status').filter({ hasText: `2 changes saved to send, in “${download.suggestedFilename()}”.` })).toBeVisible();
  const buffer = Buffer.from(readFileSync(await download.path()));

  // Harbor Lights brings the file in: one step, two suggestions from the Wardrobe copy.
  await openByName(page, 'Harbor Lights');
  const chooser = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooser).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await expect(notice(page)).toContainText('Brought in 2 changes from the Wardrobe copy.');

  // Reviewed from its line: the group is the copy's; each change says where it came from.
  await notice(page).getByRole('button', { name: 'Review', exact: true }).click();
  await expect(tile(page).getByRole('heading', { name: /^From the Wardrobe copy/ })).toBeVisible();
  const rows = tile(page).getByRole('list', { name: /Suggestions from the Wardrobe copy/ }).getByRole('button');
  await expect(rows).toHaveText(['Change SC 01 · 1A', 'Add Rain coat']);
  await rows.first().click();
  // The copy's steps carry its own log's author: none signed in there, so it reads as the copy alone.
  await expect(detail(page)).toContainText('From the Wardrobe copy');
  await expect(detail(page)).toContainText('Working on it and Done');
  await expect(detail(page)).toContainText('SuggestedWardrobe: Working on it');
  await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(notice(page)).toContainText('Applied the suggestion.');
  await expect(detail(page).getByRole('heading')).toHaveText('Add Rain coat');
  await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(notice(page)).toContainText('Applied the suggestion.');
  await expect(rows).toHaveCount(0);

  // The project now has the frame's tick and the coat, Wardrobe's.
  await sidebar(page).getByRole('button', { name: /^Storyboard/ }).click();
  await board(page).locator('[data-shot-id]').first().click();
  await expect(working(page)).toHaveAttribute('aria-checked', 'true');
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await expect(gear(page).getByRole('list', { name: 'Gear' }).getByRole('button').filter({ hasText: 'Rain coat' })).toContainText('Wardrobe');
});
