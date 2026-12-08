import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { COPIES_SEEN_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';

// Send my changes… (D.4c) in the memory build: Harbor Lights with a frame and Mara (wardrobe), its Wardrobe copy saved
// through Department copy… (D.1) and opened as another computer would (D.2). Mara picks herself, ticks Wardrobe's
// Working on it on the frame, and sends: the change file downloads under its name, and Harbor Lights, which lists the
// copy and its key, reads it back through its own gate (readSignedChangeFile) with that one change. The menu item is
// the copy's alone: the project itself has none.

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const people = (page: Page) => page.getByRole('region', { name: 'Cast and crew', exact: true });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Frame inspector', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const projectMenu = (page: Page) => page.getByRole('button', { name: 'Project', exact: true });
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
  page.once('dialog', (dialog) => void dialog.accept(name));
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
}

test('in a Wardrobe copy, Working on it is sent as a signed change file that Harbor Lights reads back', async ({ page }) => {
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

  // The project itself sends nothing: the item is a copy's.
  await projectMenu(page).click();
  await expect(page.getByRole('button', { name: 'Department copy…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send my changes…' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await addPerson(page, 'Mara Vale', 'Wardrobe');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();
  await sidebar(page).getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('button', { name: 'All projects…' }).click();

  // As another computer opens it: Mara picks herself.
  await page.evaluate((key) => {
    window.localStorage.removeItem(key);
  }, COPIES_SEEN_KEY);
  await openByName(page, COPY_NAME);
  const sheet = page.getByRole('alertdialog', { name: 'About this copy' });
  await sheet.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Mara Vale', exact: true }).click();
  await expect(sheet).toHaveCount(0);

  // Wardrobe's Working on it on the frame: an edit in the copy.
  await sidebar(page).getByRole('button', { name: /^Storyboard/ }).click();
  await board(page).locator('[data-shot-id]').first().click();
  const working = inspector(page).getByRole('grid', { name: 'Departments on this frame' }).getByRole('checkbox', { name: 'Wardrobe: Working on it', exact: true });
  await working.click();
  await expect(working).toHaveAttribute('aria-checked', 'true');

  // Send my changes…, from the keyboard: the file downloads under the format's name.
  await projectMenu(page).click();
  const send = page.getByRole('button', { name: 'Send my changes…', exact: true });
  await send.focus();
  const downloaded = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  const download = await downloaded;
  expect(download.suggestedFilename()).toMatch(/^Harbor Lights Wardrobe changes \d{4}-\d{2}-\d{2} \d{2}-\d{2}\.sbdchanges$/);
  await expect(page.getByRole('status').filter({ hasText: `1 change saved to send, in “${download.suggestedFilename()}”.` })).toBeVisible();
  const bytes = [...readFileSync(await download.path())];
  const text = Buffer.from(bytes).toString('utf8');
  expect(JSON.parse(text)).toMatchObject({ format: 'storiiboard.changes', version: 2, project_name: 'Harbor Lights' });

  // Harbor Lights lists the copy and its key: its gate reads the file back, with the one change Mara made.
  await sidebar(page).getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('button', { name: 'All projects…' }).click();
  await openByName(page, 'Harbor Lights');
  await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' })).toHaveCount(0);
  const read = await page.evaluate(async (fileBytes) => {
    const storeUrl = '/src/app/projectStore.ts';
    const copyUrl = '/src/core/storage/departmentCopy.ts';
    const signedUrl = '/src/core/storage/signedChangeFile.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const { copiesOf } = (await import(/* @vite-ignore */ copyUrl)) as typeof import('../src/core/storage/departmentCopy');
    const { readSignedChangeFile } = (await import(/* @vite-ignore */ signedUrl)) as typeof import('../src/core/storage/signedChangeFile');
    const project = projectStore.getState().project;
    if (!project) return null;
    const result = await readSignedChangeFile(new Uint8Array(fileBytes), project.projectId, await copiesOf(project.file));
    return result.ok
      ? { ok: true, departments: result.file.departments, sender: result.file.sender.name, changes: result.file.changes.map((c) => ({ author: c.author, ops: c.ops })) }
      : { ok: false, refusal: result.refusal.kind };
  }, bytes);
  expect(read).toMatchObject({
    ok: true,
    departments: ['wardrobe'],
    sender: 'Mara Vale',
    changes: [
      {
        ops: [
          {
            kind: 'update',
            target: { type: 'shot', label: 'SC 01 · 1A' },
            data: { props: { department_status: { wardrobe: { working: true } } }, before: { department_status: { wardrobe: { working: false } } } },
          },
        ],
      },
    ],
  });
  // The copy's key signs the file and is nowhere in it.
  const key = await page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const rows = (await projectStore.getState().project?.file.query("SELECT value FROM meta WHERE key = 'copies'")) ?? [];
    return (JSON.parse(String(rows[0]?.value)) as { copies: { key: string }[] }).copies[0]?.key ?? '';
  });
  expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(text).not.toContain(key);
});
