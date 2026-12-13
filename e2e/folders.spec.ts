import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// Folders in Assets (D.7 part 1) in the memory build: a folder made, renamed, a PDF moved into it, the folder deleted to
// the Trash with the PDF, and ⌘Z bringing both back; once by pointer and once by keyboard alone. A list moves nothing
// until its Move button is pressed, so arrowing through it (a change on every key in WebView2) moves nothing. A
// department's folder is made when it's opened.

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
  // A PDF on the project, to file.
  const chooser = page.waitForEvent('filechooser');
  await assets(page).getByRole('button', { name: 'Add PDF…' }).click();
  await (await chooser).setFiles([{ name: 'Pier permit.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% a permit\n') }]);
  await expect(assets(page)).toContainText('1 attachment');
});

const assets = (page: Page) => page.getByRole('region', { name: 'Assets', exact: true });
const folders = (page: Page) => assets(page).getByRole('region', { name: 'Folders', exact: true });

test('a folder made, renamed, holding a PDF, deleted with it and brought back by undo', async ({ page }) => {
  await expect(folders(page)).toContainText('No folders yet.');
  // The PDF has no Folder list while there is no folder to put it in.
  await expect(assets(page).getByLabel('Folder, Pier permit.pdf')).toHaveCount(0);

  await folders(page).getByLabel('Folder name', { exact: true }).fill('Permits');
  await folders(page).getByRole('button', { name: 'Add folder' }).click();
  const named = folders(page).getByRole('textbox', { name: 'Folder name, Permits' });
  await expect(named).toHaveValue('Permits');
  await expect(folders(page).getByLabel('Folder name', { exact: true })).toBeFocused();

  await named.fill('Pier permits');
  await named.press('Enter');
  const renamed = folders(page).getByRole('textbox', { name: 'Folder name, Pier permits' });
  await expect(renamed).toHaveValue('Pier permits');

  await assets(page).getByLabel('Folder, Pier permit.pdf').selectOption({ label: 'Pier permits' });
  await expect(folders(page)).toContainText('0 files');
  await assets(page).getByRole('button', { name: 'Move, Pier permit.pdf' }).click();
  await expect(folders(page)).toContainText('1 file');

  // A department's folder is made when it's opened, and reads as the department.
  await folders(page).getByLabel('Department’s folder').selectOption({ label: 'Wardrobe' });
  await folders(page).getByRole('button', { name: 'Open Wardrobe’s folder' }).click();
  await expect(folders(page).locator('[data-folder-department="wardrobe"]')).toHaveText('Wardrobe');

  const results = await new AxeBuilder({ page }).include('[aria-label="Assets"]').analyze();
  expect(results.violations).toEqual([]);

  await folders(page).getByRole('button', { name: 'Delete, Pier permits' }).click();
  await expect(renamed).toHaveCount(0);
  await expect(assets(page)).toContainText('0 attachments');
  await expect(folders(page).getByLabel('Inside')).toBeFocused();

  await page.keyboard.press('ControlOrMeta+z');
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Pier permits' })).toHaveValue('Pier permits');
  await expect(assets(page)).toContainText('1 attachment');
  // Back in its folder.
  await expect(folders(page)).toContainText('1 file');
  await expect(assets(page).getByLabel('Folder, Pier permit.pdf').locator('option:checked')).toHaveText('Pier permits');
});

test('the same by keyboard alone', async ({ page }) => {
  const name = folders(page).getByLabel('Folder name', { exact: true });
  await name.focus();
  await page.keyboard.type('Permits');
  await page.keyboard.press('Enter');
  const named = folders(page).getByRole('textbox', { name: 'Folder name, Permits' });
  await expect(named).toHaveValue('Permits');

  await named.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Pier permits');
  await page.keyboard.press('Enter');
  const renamed = folders(page).getByRole('textbox', { name: 'Folder name, Pier permits' });
  await expect(renamed).toHaveValue('Pier permits');

  // Arrowing through the file's Folder list moves nothing; Move does.
  const pick = assets(page).getByLabel('Folder, Pier permit.pdf');
  await pick.focus();
  await page.keyboard.press('ArrowDown');
  await expect(folders(page)).toContainText('0 files');
  await pick.selectOption({ label: 'Pier permits' });
  await page.keyboard.press('Tab');
  await expect(assets(page).getByRole('button', { name: 'Move, Pier permit.pdf' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(folders(page)).toContainText('1 file');

  // A second folder, and Pier permits moved into it: arrowing through Move to moves nothing; Move does.
  await name.focus();
  await page.keyboard.type('Archive');
  await page.keyboard.press('Enter');
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Archive' })).toHaveValue('Archive');
  const inside = folders(page).getByLabel('Inside');
  await expect(inside.locator('option', { hasText: 'Archive / Pier permits' })).toHaveCount(0);
  const moveTo = folders(page).getByLabel('Move to, Pier permits');
  await moveTo.focus();
  await page.keyboard.press('ArrowDown');
  await expect(inside.locator('option', { hasText: 'Archive / Pier permits' })).toHaveCount(0);
  await moveTo.selectOption({ label: 'Archive' });
  await page.keyboard.press('Tab');
  await expect(folders(page).getByRole('button', { name: 'Move, Pier permits' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(inside.locator('option', { hasText: 'Archive / Pier permits' })).toHaveCount(1);

  // Tab from the name reaches the folder's Move to, its Move, then its Delete.
  await renamed.focus();
  await page.keyboard.press('Tab');
  await expect(folders(page).getByLabel('Move to, Pier permits')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(folders(page).getByRole('button', { name: 'Move, Pier permits' })).toBeFocused();
  await page.keyboard.press('Tab');
  const remove = folders(page).getByRole('button', { name: 'Delete, Pier permits' });
  await expect(remove).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(renamed).toHaveCount(0);
  await expect(assets(page)).toContainText('0 attachments');

  await page.keyboard.press('ControlOrMeta+z');
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Pier permits' })).toHaveValue('Pier permits');
  await expect(assets(page)).toContainText('1 attachment');
  await expect(folders(page)).toContainText('1 file');
});
