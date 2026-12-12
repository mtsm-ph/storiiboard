import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { COPIES_SEEN_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';

// Taking an update in a department's copy (D.6b) in the memory build: Harbor Lights with a frame, Mara Vale (wardrobe) and
// a coat makes a Wardrobe copy; in the copy Mara ticks Working on it, notes "Wet coats" and changes the coat's count; the
// project changes the frame's action, notes "Dry coats" for Wardrobe and moves the coat to Art, then writes Update copy….
// The copy takes it: the tick and the note replayed over the update (the note marked, the director having changed it too),
// the coat's count listed to look at, the frame's action the project's; then it sends, and the project brings the file in.
// The update file opened by itself is read-only. Made-up project and people only.

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const people = (page: Page) => page.getByRole('region', { name: 'Cast and crew', exact: true });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Frame inspector', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const review = (page: Page) => page.getByRole('dialog', { name: 'After the update' });
const projectMenu = (page: Page) => page.getByRole('button', { name: 'Project', exact: true });
const notice = (page: Page) => page.locator('[data-notice]');
const COPY_NAME = 'Harbor Lights Wardrobe copy';
const UPDATE_NAME = 'Harbor Lights Wardrobe update 1';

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

/** An edit made through the open project's store, as the tiles make them: one step. */
async function edit(page: Page, what: 'copy' | 'project') {
  await page.evaluate(async (who) => {
    const storeUrl = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const records = Object.values(projectStore.getState().records);
    const frame = records.find((r) => r.type === 'shot');
    const coat = records.find((r) => r.type === 'gear_item');
    if (!frame || !coat) throw new Error('No frame or coat.');
    const status = (frame.props.department_status ?? {}) as Record<string, Record<string, unknown>>;
    if (who === 'copy') {
      await projectStore.getState().apply([{ kind: 'update', id: frame.id, set: { department_status: { ...status, wardrobe: { ...status.wardrobe, note: 'Wet coats' } } } }]);
      await projectStore.getState().apply([{ kind: 'update', id: coat.id, set: { quantity: 3 } }]);
    } else {
      await projectStore.getState().apply([{ kind: 'update', id: frame.id, set: { action: 'Rain on the deck.', department_status: { ...status, wardrobe: { note: 'Dry coats' } } } }]);
      await projectStore.getState().apply([{ kind: 'update', id: coat.id, set: { department: 'art' } }]);
    }
  }, what);
}

test('a Wardrobe copy takes an update over its own work, sends, and Harbor Lights brings it in', async ({ page }) => {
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
  await page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const project = projectStore.getState().project;
    if (!project) throw new Error('No project.');
    await projectStore.getState().apply([
      { kind: 'create', record: { type: 'gear_item', parentId: project.projectId, sortKey: 'g', props: { name: 'Pea coat', department: 'wardrobe', quantity: 2 } } },
    ]);
  });

  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();

  // In the copy, as another computer opens it: Mara ticks Working on it, notes "Wet coats" and changes the coat's count.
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
  await edit(page, 'copy');

  // Harbor Lights changes the frame's action, notes "Dry coats" for Wardrobe and moves the coat to Art; then Update copy….
  await openByName(page, 'Harbor Lights');
  await edit(page, 'project');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  const row = copyWindow(page).getByRole('list', { name: 'Copies of this project' }).getByRole('listitem');
  page.once('dialog', (dialog) => void dialog.accept(UPDATE_NAME));
  await row.getByRole('button', { name: 'Update copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported update 1 of the copy for Wardrobe to “${UPDATE_NAME}.sbd”.` })).toBeVisible();

  // The update file opened by itself is read-only, and says so.
  await openByName(page, UPDATE_NAME);
  await expect(notice(page)).toContainText('This is update 1 of your copy: open your copy and take it with Take update….');
  await expect(sheet).toHaveCount(0);

  // The copy takes it, from the keyboard.
  await openByName(page, COPY_NAME);
  await projectMenu(page).click();
  const takeItem = page.getByRole('button', { name: 'Take update…', exact: true });
  await takeItem.focus();
  page.once('dialog', (dialog) => void dialog.accept(UPDATE_NAME));
  await page.keyboard.press('Enter');
  await expect(notice(page)).toContainText('Took update 1. 2 changes of yours were replayed on top. 1 change needs a look');
  await expect(notice(page)).toContainText('The director also changed 1 field you changed');

  // After the update… lists the note (theirs beside it) and the coat's count.
  await expect(review(page)).toBeVisible();
  const mark = review(page).locator('[data-update-mark]');
  await expect(mark).toHaveCount(1);
  await expect(mark).toContainText('Yours: Wet coats');
  await expect(mark).toContainText('Theirs: Dry coats');
  const look = review(page).locator('[data-update-look]');
  await expect(look).toHaveCount(1);
  await expect(look).toContainText('Pea coat');
  await expect(look).toContainText('It’s no longer your department’s in the update.');
  await mark.getByRole('button', { name: 'Keep yours for SC 01 · 1A · Wardrobe: Note' }).click();
  await expect(mark).toHaveCount(0);
  await look.getByRole('button', { name: 'Drop your change to Pea coat' }).click();
  await expect(review(page)).toContainText('Nothing from an update is left to decide.');
  await review(page).getByRole('button', { name: 'Close' }).click();

  // The tick is the copy's, replayed; the action is the project's.
  await sidebar(page).getByRole('button', { name: /^Storyboard/ }).click();
  await board(page).locator('[data-shot-id]').first().click();
  await expect(working).toHaveAttribute('aria-checked', 'true');
  const frame = await page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const found = Object.values(projectStore.getState().records).find((r) => r.type === 'shot');
    return { action: found?.props.action, status: found?.props.department_status, canUndo: projectStore.getState().canUndo };
  });
  expect(frame).toEqual({ action: 'Rain on the deck.', status: { wardrobe: { note: 'Wet coats', working: true } }, canUndo: true });

  // History: the update taken, as one step.
  await page.getByRole('button', { name: 'History', exact: true }).first().click();
  await expect(page.getByRole('list', { name: 'Steps, newest first' })).toContainText('Took update 1');

  // Send my changes…: the replay goes by its original, from update 1.
  await projectMenu(page).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Send my changes…', exact: true }).click();
  const download = await downloaded;
  const buffer = Buffer.from(readFileSync(await download.path()));
  const body = JSON.parse((JSON.parse(buffer.toString('utf8')) as { body: string }).body) as { update?: number; changes: unknown[] };
  expect(body.update).toBe(1);
  // The tick and the note, each by its original; the note kept over the director's (Keep mine), so sent over theirs.
  expect(body.changes).toHaveLength(2);
  expect(JSON.stringify(body.changes[1])).toContain('"before":{"department_status":{"wardrobe":{"note":"Dry coats"}}}');

  // Harbor Lights brings it in, judged from update 1.
  await openByName(page, 'Harbor Lights');
  const chooser = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooser).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await expect(notice(page)).toContainText(/Brought in \d+ changes? from the Wardrobe copy\./);
});
