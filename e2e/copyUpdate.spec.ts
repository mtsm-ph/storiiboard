import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { COPIES_SEEN_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';

// Updates out, the project's side (D.6a) in the memory build: Harbor Lights with a frame and Mara Vale (wardrobe) makes a
// Wardrobe copy (D.1); in the copy Mara ticks Working on it and sends (D.4c); Harbor Lights brings the file in (D.4d).
// Then the Department copy… window lists the copy, Update copy… writes an update whose `copy` entry carries the copy's
// own id, its number and the change taken in; Revoke asks first and the list marks the copy revoked. Made-up project and
// people only.

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const people = (page: Page) => page.getByRole('region', { name: 'Cast and crew', exact: true });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Frame inspector', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const projectMenu = (page: Page) => page.getByRole('button', { name: 'Project', exact: true });
const notice = (page: Page) => page.locator('[data-notice]');
const copies = (page: Page) => copyWindow(page).getByRole('list', { name: 'Copies of this project' });
const COPY_NAME = 'Harbor Lights Wardrobe copy';
const UPDATE_NAME = 'Harbor Lights Wardrobe update 2';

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

async function openCopyWindow(page: Page) {
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await expect(copyWindow(page)).toBeVisible();
}

test('Harbor Lights updates its Wardrobe copy with the change taken in, then revokes it', async ({ page }) => {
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
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await addPerson(page, 'Mara Vale', 'Wardrobe');

  // No copies yet: the window says so.
  await openCopyWindow(page);
  await expect(copyWindow(page).locator('[data-department-copies]')).toContainText('No copies made yet.');
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();

  // In the copy, as another computer opens it: Mara ticks Working on it and sends.
  await page.evaluate((key) => {
    window.localStorage.removeItem(key);
  }, COPIES_SEEN_KEY);
  await openByName(page, COPY_NAME);
  const sheet = page.getByRole('alertdialog', { name: 'About this copy' });
  await sheet.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Mara Vale', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await sidebar(page).getByRole('button', { name: /^Storyboard/ }).click();
  await board(page).locator('[data-shot-id]').first().click();
  const working = inspector(page).getByRole('grid', { name: 'Departments on this frame' }).getByRole('checkbox', { name: 'Wardrobe: Working on it', exact: true });
  await working.click();
  await expect(working).toHaveAttribute('aria-checked', 'true');
  await projectMenu(page).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Send my changes…', exact: true }).click();
  const download = await downloaded;
  const buffer = Buffer.from(readFileSync(await download.path()));

  // Harbor Lights brings it in.
  await openByName(page, 'Harbor Lights');
  const chooser = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooser).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await expect(notice(page)).toContainText('Brought in 1 change from the Wardrobe copy.');
  const taken = await page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const found = Object.values(projectStore.getState().records).find((r) => r.type === 'suggestion' && r.props.source === 'copy');
    return { group: found?.props.copy_group, copyId: found?.props.copy_id };
  });
  expect(taken.group).toMatch(/^[0-9a-f-]{36}$/);

  // The window lists the copy: its department, when, by whom (nobody was This is me here), and Update copy… on it.
  await openCopyWindow(page);
  const row = copies(page).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/^Wardrobe, made .+ by someone/);
  // A save that fails (a name that's taken) still used its number, reserved first: the list, read again, counts it.
  page.once('dialog', (dialog) => {
    void dialog.accept(COPY_NAME);
  });
  await row.getByRole('button', { name: 'Update copy…' }).click();
  await expect(copyWindow(page).getByRole('alert')).toContainText('A file already exists at that path.');
  await expect(row.locator('[data-copy-state]')).toHaveText('1 update');
  page.once('dialog', (dialog) => {
    // The Save dialog suggests the update's own name (the memory build asks for one).
    void dialog.accept(UPDATE_NAME);
  });
  await row.getByRole('button', { name: 'Update copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported update 2 of the copy for Wardrobe to “${UPDATE_NAME}.sbd”.` })).toBeVisible();

  // The update's `copy` entry, read from the written file: the copy's own id, update 1, the change taken in.
  const entry = await page.evaluate(async (path) => {
    const url = '/src/app/fileAccess.ts';
    const { appDriver } = (await import(/* @vite-ignore */ url)) as typeof import('../src/app/fileAccess');
    const file = await appDriver.open(path);
    try {
      const rows = await file.query("SELECT key, value FROM meta WHERE key IN ('copy', 'copy_key')");
      const copy = JSON.parse(String(rows.find((r) => r.key === 'copy')?.value)) as Record<string, unknown>;
      return { copy, hasKey: typeof rows.find((r) => r.key === 'copy_key')?.value === 'string' };
    } finally {
      await file.close();
    }
  }, `/memory/${UPDATE_NAME}.sbd`);
  expect(entry.copy).toMatchObject({ format: 1, kind: 'partial', departments: ['wardrobe'], copy_id: taken.copyId, update: 2, taken_through: taken.group });
  expect(entry.hasKey).toBe(true);

  // The list counts it; Revoke asks first, from the keyboard, and the list marks the copy revoked with nothing to offer.
  await openCopyWindow(page);
  await expect(row).toContainText('2 updates');
  const revoke = row.getByRole('button', { name: 'Revoke', exact: true });
  await revoke.focus();
  await page.keyboard.press('Enter');
  const question = page.getByRole('alertdialog', { name: 'Revoke the Wardrobe copy?' });
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Revoke copy' }).click();
  await expect(row).toHaveAttribute('data-copy-revoked', '');
  await expect(row.locator('[data-copy-state]')).toHaveText(/^Revoked .+/);
  await expect(row.getByRole('button')).toHaveCount(0);

  // The copy's file is refused now.
  await copyWindow(page).getByRole('button', { name: 'Cancel' }).click();
  const chooserAgain = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooserAgain).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await expect(notice(page)).toContainText(/from the Wardrobe copy made on .+, which was revoked\. Nothing was brought in\./);
});
