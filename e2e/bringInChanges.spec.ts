import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { COPIES_SEEN_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';
import { closeSettings, openSettings } from './settings';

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
const departments = (page: Page) => sidebar(page).getByRole('list', { name: 'Departments' });
/** The review mark on a department in the sidebar (D.5a). */
const toReviewMark = (page: Page, name: string) => departments(page).getByRole('button', { name: new RegExp(`^${name}`) }).getByRole('img', { name: 'Changes to review' });
const copyGroup = (page: Page) => tile(page).locator('[data-suggestion-group]');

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

  // The Wardrobe copy, made for Mara. Wardrobe's workspace is in the sidebar's Departments, with nothing to review yet.
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await addPerson(page, 'Mara Vale', 'Wardrobe');
  await sidebar(page).getByRole('button', { name: /^Storyboard/ }).click();
  await board(page).locator('[data-shot-id]').first().click();
  await inspector(page).getByRole('grid', { name: 'Departments on this frame' }).getByRole('button', { name: 'Wardrobe: open its workspace' }).click();
  await expect(departments(page).getByRole('button', { name: /^Wardrobe/ })).toBeVisible();
  await expect(toReviewMark(page, 'Wardrobe')).toHaveCount(0);
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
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
  // Wardrobe in the sidebar carries the mark while its copy's changes wait (D.5a).
  await expect(toReviewMark(page, 'Wardrobe')).toBeVisible();

  // Reviewed from its line: the group is the copy's; each change says where it came from.
  await notice(page).getByRole('button', { name: 'Review', exact: true }).click();
  await expect(tile(page).getByRole('heading', { name: /^From the Wardrobe copy/ })).toBeVisible();
  // Named by its copy, counted, and to review (D.5a).
  await expect(copyGroup(page).locator('[data-copy-counts]')).toHaveText('2 changes brought in · 0 outside the scope · 0 decided');
  await expect(copyGroup(page).locator('[data-copy-status]')).toHaveText('Changes to review');
  const rows = tile(page).getByRole('list', { name: /Suggestions from the Wardrobe copy/ }).getByRole('button');
  await expect(rows).toHaveText(['Change SC 01 · 1A', 'Add Rain coat']);
  await rows.first().click();
  // The copy's steps carry its own log's author: none signed in there, so it reads as the copy alone.
  await expect(detail(page)).toContainText('From the Wardrobe copy');
  await expect(detail(page)).toContainText('Working on it, Done and its note');
  await expect(detail(page)).toContainText('SuggestedWardrobe: Working on it');
  await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(notice(page)).toContainText('Applied the suggestion.');
  await expect(detail(page).getByRole('heading')).toHaveText('Add Rain coat');
  await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(notice(page)).toContainText('Applied the suggestion.');
  await expect(rows).toHaveCount(0);
  // Every change decided: the group stays, applied with the last decision's date and a tick; the sidebar's mark goes.
  await expect(copyGroup(page).locator('[data-copy-status="applied"]')).toHaveText(/^Changes applied · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  await expect(copyGroup(page).locator('[data-copy-counts]')).toHaveText('2 changes brought in · 0 outside the scope · 2 decided');
  await expect(copyGroup(page)).not.toContainText('Approved');
  await expect(toReviewMark(page, 'Wardrobe')).toHaveCount(0);

  // The project now has the frame's tick and the coat, Wardrobe's.
  await sidebar(page).getByRole('button', { name: /^Storyboard/ }).click();
  await board(page).locator('[data-shot-id]').first().click();
  await expect(working(page)).toHaveAttribute('aria-checked', 'true');
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await expect(gear(page).getByRole('list', { name: 'Gear' }).getByRole('button').filter({ hasText: 'Rain coat' })).toContainText('Wardrobe');
});

// D.3b, the plan layer row: Harbor Lights places a camera on SC 01's Setup 1 and makes a Camera copy for Robin Vale. In the
// copy Robin moves the camera (its X typed in the Selection tile) and sends; Harbor Lights brings the file in, applies the
// one change from the Camera copy, and its camera has moved.
const setupsTile = (page: Page) => page.getByRole('region', { name: 'Setups', exact: true });
const planTile = (page: Page) => page.getByRole('region', { name: 'Set plan', exact: true });
const selectionTile = (page: Page) => page.getByRole('region', { name: 'Selection', exact: true });
const canvas = (page: Page) => planTile(page).locator('[data-canvas]');
const selection = async (page: Page): Promise<string[]> => JSON.parse((await canvas(page).getAttribute('data-selection')) ?? '[]') as string[];
interface PlanCamera {
  id: string;
  kind: string;
  centre: { x: number; y: number };
}
const cameras = async (page: Page): Promise<PlanCamera[]> =>
  (JSON.parse((await planTile(page).locator('[data-plan-data]').getAttribute('data-plan-data')) ?? '[]') as PlanCamera[]).filter((item) => item.kind === 'camera');
const CAMERA_COPY_NAME = 'Harbor Lights Camera copy';

/** Where a world point (canvas units: cm) is on screen, from the view the canvas reports. */
async function onScreen(page: Page, x: number, y: number) {
  const box = await canvas(page).boundingBox();
  if (!box) throw new Error('no canvas');
  const attr = async (name: string) => Number(await canvas(page).getAttribute(name));
  const zoom = await attr('data-zoom');
  return { x: box.x + box.width / 2 + (x - (await attr('data-cx'))) * zoom, y: box.y + box.height / 2 + (y - (await attr('data-cy'))) * zoom };
}

test('a Camera copy’s camera moved on a setup’s plan comes back as a suggestion, and Apply moves the project’s camera', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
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
  const app = await openSettings(page, 'App');
  await app.getByRole('combobox', { name: 'Plan units' }).selectOption({ label: 'Meters' });
  await closeSettings(page, 'apply');

  // A camera on SC 01's Setup 1, placed with the C tool.
  await sidebar(page).getByRole('button', { name: /^Setup/ }).click();
  await setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' }).click();
  await planTile(page).getByRole('button', { name: 'New room' }).click();
  await expect(canvas(page)).toBeVisible();
  await canvas(page).focus();
  await page.keyboard.press('c');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await cameras(page)).length).toBe(1);
  const [placed] = await cameras(page);
  if (!placed) throw new Error('no camera placed');

  // The Camera copy, made for Robin.
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await addPerson(page, 'Robin Vale', 'Camera');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await copyWindow(page).getByRole('switch', { name: 'Camera' }).click();
  page.once('dialog', (dialog) => void dialog.accept(CAMERA_COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Camera to “${CAMERA_COPY_NAME}.sbd”.` })).toBeVisible();

  // As another computer opens it: Robin picks himself, then moves the camera to X 3 m.
  await page.evaluate((key) => {
    window.localStorage.removeItem(key);
  }, COPIES_SEEN_KEY);
  await openByName(page, CAMERA_COPY_NAME);
  const sheet = page.getByRole('alertdialog', { name: 'About this copy' });
  await sheet.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Robin Vale', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await sidebar(page).getByRole('button', { name: /^Setup/ }).click();
  await setupsTile(page).locator('[data-setup-select]').first().click();
  await expect.poll(async () => (await cameras(page)).map((c) => c.id)).toEqual([placed.id]);
  const at = await onScreen(page, placed.centre.x * 100, placed.centre.y * 100);
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => selection(page)).toEqual([placed.id]);
  const x = selectionTile(page).getByRole('textbox', { name: 'X', exact: true });
  await x.fill('3');
  await x.press('Enter');
  await expect.poll(async () => (await cameras(page))[0]?.centre.x).toBeCloseTo(3, 4);

  // Send my changes…: the one move.
  await projectMenu(page).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Send my changes…', exact: true }).click();
  const download = await downloaded;
  await expect(page.getByRole('status').filter({ hasText: `1 change saved to send, in “${download.suggestedFilename()}”.` })).toBeVisible();
  const buffer = Buffer.from(readFileSync(await download.path()));

  // Harbor Lights brings it in under Camera's row and applies it: its camera has moved.
  await openByName(page, 'Harbor Lights');
  const chooser = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooser).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await expect(notice(page)).toContainText('Brought in 1 change from the Camera copy.');
  await notice(page).getByRole('button', { name: 'Review', exact: true }).click();
  const rows = tile(page).getByRole('list', { name: /Suggestions from the Camera copy/ }).getByRole('button');
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(detail(page)).toContainText('From the Camera copy');
  await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(notice(page)).toContainText('Applied the suggestion.');
  await expect(rows).toHaveCount(0);
  await sidebar(page).getByRole('button', { name: /^Setup/ }).click();
  await setupsTile(page).locator('[data-setup-select]').first().click();
  await expect.poll(async () => (await cameras(page))[0]?.centre.x).toBeCloseTo(3, 4);
  await expect.poll(async () => (await cameras(page))[0]?.centre.y).toBeCloseTo(placed.centre.y, 4);
});

// D.3c, the availability row: Harbor Lights makes a Wardrobe copy for Robin Vale (wardrobe). In the copy Robin marks
// dates unavailable in Cast and crew, with a note, and sends; Harbor Lights brings the file in, applies the one change
// from the Wardrobe copy, and the dates, note included, show in its Cast and crew.
const WARDROBE_DATES_NAME = 'Harbor Lights Wardrobe dates';
const unavailableOf = (page: Page) => people(page).locator('[data-person-editor]').getByRole('group', { name: 'Unavailable' });
const openPerson = async (page: Page, name: string) => {
  await people(page).getByRole('list', { name: 'Cast and crew' }).getByRole('button').filter({ hasText: name }).click();
  await expect(people(page).locator('[data-person-editor]').getByRole('heading', { name })).toBeVisible();
};

test('a Wardrobe copy’s unavailable dates for its own person come back as a suggestion, and Apply shows them in Cast and crew', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);

  // The Wardrobe copy, made for Robin.
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await addPerson(page, 'Robin Vale', 'Wardrobe');
  await expect(unavailableOf(page)).toContainText('No dates marked unavailable.');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  // The window says what of its people's dates goes (D.3c review, L5): none yet, and never notes or other people's.
  await expect(copyWindow(page).locator('[data-copy-availability]')).toHaveText('Unavailable dates: none of its own people’s. Notes, and other people’s dates, are left out');
  page.once('dialog', (dialog) => void dialog.accept(WARDROBE_DATES_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${WARDROBE_DATES_NAME}.sbd”.` })).toBeVisible();

  // As another computer opens it: Robin picks himself and marks Dec 14 to 16 unavailable.
  await page.evaluate((key) => {
    window.localStorage.removeItem(key);
  }, COPIES_SEEN_KEY);
  await openByName(page, WARDROBE_DATES_NAME);
  const sheet = page.getByRole('alertdialog', { name: 'About this copy' });
  await sheet.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Robin Vale', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await openPerson(page, 'Robin Vale');
  await unavailableOf(page).getByRole('button', { name: 'Add dates…' }).click();
  await unavailableOf(page).getByLabel('From').fill('2026-12-14');
  await unavailableOf(page).getByLabel('To').fill('2026-12-16');
  // Cast and crew's note takes at most 10,000 characters, the limit a copy's note is held to (L4).
  await expect(unavailableOf(page).getByLabel('Note')).toHaveAttribute('maxlength', '10000');
  await unavailableOf(page).getByLabel('Note').fill('Fitting in town');
  await unavailableOf(page).getByRole('button', { name: 'Add dates', exact: true }).click();
  await expect(unavailableOf(page).locator('[data-stretch]')).toContainText('Dec 14 – Dec 16, 2026');

  // Send my changes…: the one stretch.
  await projectMenu(page).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Send my changes…', exact: true }).click();
  const download = await downloaded;
  await expect(page.getByRole('status').filter({ hasText: `1 change saved to send, in “${download.suggestedFilename()}”.` })).toBeVisible();
  const buffer = Buffer.from(readFileSync(await download.path()));

  // Harbor Lights brings it in under Wardrobe's row and applies it.
  await openByName(page, 'Harbor Lights');
  const chooser = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooser).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer });
  await expect(notice(page)).toContainText('Brought in 1 change from the Wardrobe copy.');
  await notice(page).getByRole('button', { name: 'Review', exact: true }).click();
  const rows = tile(page).getByRole('list', { name: /Suggestions from the Wardrobe copy/ }).getByRole('button');
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(detail(page)).toContainText('From the Wardrobe copy');
  await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(notice(page)).toContainText('Applied the suggestion.');
  await expect(rows).toHaveCount(0);

  // The dates, and the note typed in the copy, are the project's.
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await openPerson(page, 'Robin Vale');
  const stretch = unavailableOf(page).locator('[data-stretch]');
  await expect(stretch).toHaveCount(1);
  await expect(stretch).toContainText('Dec 14 – Dec 16, 2026');
  await expect(stretch).toContainText('Fitting in town');
});
