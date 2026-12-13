import { expect, test, type Locator, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// Sharing in Assets (D.7 part 2a) in the memory build, by keyboard alone: a PDF filed in a folder of Wardrobe's, the
// folder marked Sensitive for Direction, a Wardrobe copy saved through Department copy…, then opened: its Assets shows
// Wardrobe's folder, but neither the Sensitive folder nor the PDF in it.

const COPY_NAME = 'Harbor Lights Wardrobe copy';
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const assets = (page: Page) => page.getByRole('region', { name: 'Assets', exact: true });
const folders = (page: Page) => assets(page).getByRole('region', { name: 'Folders', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });

/** Picks an option of a list: focus from the keyboard, then choose it. Not by type-ahead: WebKit's stops at a space (Space
 * opens the list there), so a label like "Wardrobe / Leads" can't be typed in full. */
async function pick(list: Locator, label: string) {
  await list.focus();
  await expect(list).toBeFocused();
  await list.selectOption({ label });
  await expect(list.locator('option:checked')).toHaveText(label);
}

/** Presses a control from the keyboard: focus, then Enter. */
async function press(control: Locator, key = 'Enter') {
  await control.focus();
  await expect(control).toBeFocused();
  await control.page().keyboard.press(key);
}

test('a folder marked Sensitive for Direction, and the PDF in it, stay out of a Wardrobe copy', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await press(page.getByRole('button', { name: 'New project…' }));
  await skipOnboarding(page);
  await press(sidebar(page).getByRole('button', { name: /^Assets/ }));

  // A PDF on the project.
  const chooser = page.waitForEvent('filechooser');
  await press(assets(page).getByRole('button', { name: 'Add PDF…' }));
  await (await chooser).setFiles([{ name: 'Lead casting notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% casting notes\n') }]);
  await expect(assets(page)).toContainText('1 attachment');

  // Wardrobe's folder, opened (made in the project), and a folder in it.
  await pick(folders(page).getByLabel('Department’s folder'), 'Wardrobe');
  await press(folders(page).getByRole('button', { name: 'Open Wardrobe’s folder' }));
  await expect(folders(page).locator('[data-folder-department="wardrobe"]')).toHaveText('Wardrobe');
  const name = folders(page).getByLabel('Folder name', { exact: true });
  await name.focus();
  await page.keyboard.type('Leads');
  await pick(folders(page).getByLabel('Inside'), 'Wardrobe');
  await press(folders(page).getByRole('button', { name: 'Add folder' }));
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Leads' })).toHaveValue('Leads');

  // The PDF moved into it.
  await pick(assets(page).getByLabel('Folder, Lead casting notes.pdf'), 'Wardrobe / Leads');
  await press(assets(page).getByRole('button', { name: 'Move, Lead casting notes.pdf' }));
  await expect(folders(page)).toContainText('1 file');

  // Leads marked Sensitive for Direction: the list, Direction's switch, then Set, which comes after the switches.
  await pick(folders(page).getByLabel('Sharing, Leads'), 'Sensitive');
  const forLeads = folders(page).getByRole('group', { name: 'Sensitive for, Leads' });
  await press(forLeads.getByRole('switch', { name: 'Direction' }), 'Space');
  await expect(forLeads.getByRole('switch', { name: 'Direction' })).toHaveAttribute('aria-checked', 'true');
  await forLeads.getByRole('switch').last().focus();
  await page.keyboard.press('Tab');
  await expect(folders(page).getByRole('button', { name: 'Set, Leads' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Sharing set for Leads.' })).toBeVisible();

  // A Wardrobe copy.
  await press(page.getByRole('button', { name: 'Project', exact: true }));
  await press(page.getByRole('button', { name: 'Department copy…', exact: true }));
  await press(copyWindow(page).getByRole('switch', { name: 'Wardrobe' }), 'Space');
  await expect(copyWindow(page).getByRole('switch', { name: 'Wardrobe' })).toHaveAttribute('aria-checked', 'true');
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await press(copyWindow(page).getByRole('button', { name: 'Save copy…' }));
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();

  // Opened: Wardrobe's folder is there, the Sensitive folder and its PDF aren't.
  await press(sidebar(page).getByRole('button', { name: /^Project:/ }));
  await press(page.getByRole('button', { name: 'All projects…' }));
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await press(page.getByRole('button', { name: 'Open…', exact: true }));
  await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' })).toBeVisible();
  await press(sidebar(page).getByRole('button', { name: /^Assets/ }));
  await expect(folders(page).locator('[data-folder-department="wardrobe"]')).toHaveText('Wardrobe');
  await expect(assets(page)).toContainText('0 attachments');
  await expect(folders(page).getByRole('textbox', { name: 'Folder name, Leads' })).toHaveCount(0);
  await expect(assets(page)).not.toContainText('Leads');
  await expect(assets(page)).not.toContainText('Lead casting notes');
});
