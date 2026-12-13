import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';
import { closeSettings, openSettings } from './settings';

// The project's identity for its copies (D.6b's additions) in the memory build: Harbor Lights makes a Wardrobe copy and
// trusts it, backs up, and opens the backup as a separate project. The backup's copy has a file id of its own, so its
// list of copies names another file: Update copy… is off there, the copy isn't trusted, and the one question is offered.
// Yes says what it means first, then this file updates the copies, and no copy stays trusted. Made-up project only.

const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const projectMenu = (page: Page) => page.getByRole('button', { name: 'Project', exact: true });
const notice = (page: Page) => page.locator('[data-notice]');
const copies = (page: Page) => copyWindow(page).getByRole('list', { name: 'Copies of this project' });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const COPY_NAME = 'Harbor Lights Wardrobe copy';

async function openCopyWindow(page: Page) {
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await expect(copyWindow(page)).toBeVisible();
}

test('a backup opened as a project asks once before it updates the copies, and takes trust off every copy', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
  await sidebar(page).getByRole('button', { name: '+ Add Scene' }).click();

  // The Wardrobe copy, trusted in the project.
  await openCopyWindow(page);
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();
  await openCopyWindow(page);
  const row = copies(page).getByRole('listitem');
  await row.getByRole('button', { name: 'Trust this copy…' }).click();
  await page.getByRole('alertdialog', { name: 'Trust the Wardrobe copy?' }).getByRole('button', { name: 'Trust this copy' }).click();
  await expect(row).toHaveAttribute('data-copy-trusted', '');
  // The project's own file: no question here.
  await expect(copyWindow(page).locator('[data-copy-update-off]')).toHaveCount(0);
  await expect(copyWindow(page).locator('[data-copy-adopt]')).toHaveCount(0);
  await copyWindow(page).getByRole('button', { name: 'Cancel' }).click();

  // Back up now, then open the backup as a separate project.
  const backups = await openSettings(page, 'Backups');
  await backups.getByRole('button', { name: 'Back up now' }).click();
  await expect(backups.getByRole('status')).toContainText('Backed up at');
  await backups.getByRole('list', { name: 'Backups' }).getByRole('button', { name: /^Open the/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Opened a backup as a separate project' })).toBeVisible();
  await closeSettings(page);

  // The backup's copy names another file: Update copy… is off, the copy isn't trusted, and the question is offered.
  await openCopyWindow(page);
  const off = copyWindow(page).locator('[data-copy-update-off]');
  await expect(off).toContainText('This file isn’t the one these copies are updated from');
  await expect(row).not.toHaveAttribute('data-copy-trusted', '');
  await expect(row.getByRole('button', { name: 'Trust this copy…' })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Update copy…' })).toHaveAttribute('aria-disabled', 'true');

  // The one question, in plain words; Cancel changes nothing.
  await copyWindow(page).getByRole('button', { name: 'Update copies from this file…' }).click();
  const question = page.getByRole('alertdialog', { name: 'Update copies from this file?' });
  await expect(question).toContainText('A copy that already has a newer update will refuse one from this file');
  await expect(question).toContainText('no copy stays trusted');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(off).toBeVisible();

  // Yes: this file updates the copies from now on, and no copy is trusted here.
  await copyWindow(page).getByRole('button', { name: 'Update copies from this file…' }).click();
  await page.getByRole('alertdialog', { name: 'Update copies from this file?' }).getByRole('button', { name: 'Update from this file' }).click();
  await expect(notice(page)).toContainText('This file now updates the project’s copies. No copy is trusted here.');
  await expect(off).toHaveCount(0);
  await expect(copyWindow(page).locator('[data-copy-adopt]')).toHaveCount(0);
  await expect(row).not.toHaveAttribute('data-copy-trusted', '');
  await expect(row.getByRole('button', { name: 'Trust this copy…' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Update copy…' })).not.toHaveAttribute('aria-disabled', 'true');
});
