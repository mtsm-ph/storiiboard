import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// Setups (6.0) in the memory build: made and named in the Setup workspace's Setups tile, frames put in from the board's
// context menu and from the Inspector, reordered with their numbers following, deleted and undone, all there after a
// reload; and the same from the keyboard alone.

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Bey County'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
  await page.getByRole('region', { name: 'Scenes', exact: true }).getByRole('button', { name: '+ New scene' }).click();
  const add = storyboard(page).getByRole('button', { name: '+ Frame in SC 01' });
  for (let i = 0; i < 3; i += 1) await add.click();
  await expect(storyboard(page).locator('[data-shot-id]')).toHaveCount(3);
});

const sections = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const toSection = (page: Page, name: string) => sections(page).getByRole('button', { name: new RegExp(`^${name}`) }).click();
const storyboard = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const setupsTile = (page: Page) => page.getByRole('region', { name: 'Setups', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Frame inspector', exact: true });
const frame = (page: Page, number: string) => storyboard(page).locator('[data-shot-id]').filter({ has: page.locator('[data-number]', { hasText: new RegExp(`^${number}$`) }) });
const rows = (page: Page) => setupsTile(page).locator('[data-setup-select]');
const setupField = (page: Page) => inspector(page).getByRole('combobox', { name: 'Setup', exact: true });
const undoKey = async (page: Page) => `${(await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta' : 'Control'}+z`;

test('setups made and named, filled from the board and the Inspector, reordered, deleted and undone, kept after a reload', async ({ page }) => {
  await toSection(page, 'Setup');
  await expect(setupsTile(page)).toContainText('No setups in this scene yet.');
  await expect(setupsTile(page)).toContainText('Pick a setup to see its frames.');
  const addSetup = setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' });
  await addSetup.click();
  await addSetup.click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText('Setup 1');
  await expect(rows(page).nth(1)).toContainText('Setup 2');
  // The new one is picked, and shows it has no frames yet.
  await expect(rows(page).nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(setupsTile(page)).toContainText('No frames in this setup yet.');

  // Named in place.
  await setupsTile(page).getByRole('button', { name: 'Edit name of Setup 2 in SC 01' }).click();
  await page.keyboard.type('Window side');
  await page.keyboard.press('Enter');
  await expect(setupsTile(page).locator('[data-setup-row]').nth(1)).toContainText('Window side');

  // 1A into Setup 2 from the board's context menu.
  await toSection(page, 'Storyboard');
  await frame(page, '1A').click({ button: 'right' });
  const menu = page.locator('[data-add-to-board-menu]');
  await menu.getByRole('button', { name: 'Add to setup' }).click();
  await menu.getByRole('button', { name: 'Setup 2 · Window side' }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByText('1A is in Setup 2 · Window side now.')).toBeVisible();
  // 1B into Setup 1 from the Inspector.
  await frame(page, '1B').click();
  await expect(setupField(page)).toHaveValue('');
  await setupField(page).selectOption({ label: 'Setup 1' });
  await frame(page, '1A').click();
  await expect(setupField(page).locator('option:checked')).toHaveText('Setup 2 · Window side');

  // The Setups tile reads them live: how many frames, and their numbers.
  await toSection(page, 'Setup');
  await expect(rows(page).nth(0)).toContainText('1 frame');
  await expect(rows(page).nth(0)).toContainText('1B');
  await expect(rows(page).nth(1)).toContainText('1A');
  await rows(page).nth(1).click();
  const picked = setupsTile(page).locator('[data-setup-frames]');
  await expect(picked.locator('[data-setup-frame]')).toHaveCount(1);
  await expect(picked).toContainText('Frames in SC 01 with no setup');
  // A frame added from the tile, and taken out again.
  await picked.getByRole('button', { name: 'Add 1C to Setup 2 · Window side' }).click();
  await expect(picked.locator('[data-setup-frame]')).toHaveCount(2);
  expect((await new AxeBuilder({ page }).include('[data-setups-tile]').analyze()).violations).toEqual([]);
  await picked.getByRole('button', { name: 'Take out of setup: 1C from Setup 2 · Window side' }).click();
  await expect(picked.locator('[data-setup-frame]')).toHaveCount(1);

  // Reordered: the named one becomes Setup 1, and the numbers follow.
  await setupsTile(page).getByRole('button', { name: 'Move Setup 2 · Window side in SC 01 up' }).click();
  await expect(setupsTile(page).locator('[data-setup-row]').nth(0)).toContainText('Window side');
  await expect(rows(page).nth(0)).toContainText('Setup 1');
  await expect(rows(page).nth(0)).toContainText('1A');
  await expect(rows(page).nth(1)).toContainText('1B');

  // Deleted: its frame reads No setup; undo brings it back with its frame in it.
  await setupsTile(page).getByRole('button', { name: 'Delete Setup 1 · Window side in SC 01' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText('1B');
  await toSection(page, 'Storyboard');
  await frame(page, '1A').click();
  await expect(setupField(page)).toHaveValue('');
  await expect(setupField(page).locator('option:checked')).toHaveText('No setup');
  await page.keyboard.press(await undoKey(page));
  await expect(setupField(page).locator('option:checked')).toHaveText('Setup 1 · Window side');

  // All of it is in the file.
  await page.reload();
  await page.getByRole('list', { name: 'Recent projects' }).getByRole('button', { name: /^Bey County/ }).click();
  await toSection(page, 'Setup');
  await expect(rows(page)).toHaveCount(2);
  await expect(setupsTile(page).locator('[data-setup-row]').nth(0)).toContainText('Window side');
  await expect(rows(page).nth(0)).toContainText('1A');
  await expect(rows(page).nth(1)).toContainText('Setup 2');
  await expect(rows(page).nth(1)).toContainText('1B');

  const results = await new AxeBuilder({ page }).include('[data-setups-tile]').analyze();
  expect(results.violations).toEqual([]);
});

test('a setup dragged by its handle to a new place, the numbers following', async ({ page }) => {
  await toSection(page, 'Setup');
  const addSetup = setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' });
  for (let i = 0; i < 3; i += 1) await addSetup.click();
  await expect(rows(page)).toHaveCount(3);
  await setupsTile(page).getByRole('button', { name: 'Edit name of Setup 1 in SC 01' }).click();
  await page.keyboard.type('Door');
  await page.keyboard.press('Enter');
  await expect(rows(page).nth(0)).toHaveAccessibleName('Setup 1, 0 frames, “Door”, in SC 01');

  // From the first row's handle to below the last row, with the mouse: Door becomes Setup 3.
  const handle = setupsTile(page).locator('[data-setup-handle]').first();
  // Adding a setup scrolls its row into view; the first one is scrolled to, as a person would, before it's pressed.
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const last = await setupsTile(page).locator('[data-setup-row]').nth(2).boundingBox();
  if (!from || !last) throw new Error('no rows');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, last.y + last.height - 4, { steps: 8 });
  await expect(page.locator('[data-setup-drop-bar]')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('[data-setup-drop-bar]')).toHaveCount(0);
  await expect(setupsTile(page).locator('[data-setup-row]').nth(2)).toContainText('Door');
  await expect(rows(page).nth(2)).toContainText('Setup 3');
  await expect(rows(page).nth(2)).toHaveAccessibleName('Setup 3, 0 frames, “Door”, in SC 01');
  await expect(setupsTile(page).locator('[data-setup-row]').nth(0)).not.toContainText('Door');

  // One undo puts it back.
  await page.keyboard.press(await undoKey(page));
  await expect(setupsTile(page).locator('[data-setup-row]').nth(0)).toContainText('Door');
  await expect(rows(page).nth(0)).toContainText('Setup 1');
});

test('a drag that ends outside its scene, on its own place, or with Escape writes no step', async ({ page }) => {
  await page.getByRole('region', { name: 'Scenes', exact: true }).getByRole('button', { name: '+ New scene' }).click();
  await toSection(page, 'Setup');
  const addSetup = setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' });
  for (let i = 0; i < 3; i += 1) await addSetup.click();
  await setupsTile(page).getByRole('button', { name: 'Add setup to SC 02' }).click();
  const scene1 = setupsTile(page).locator('[data-setups-scene]').nth(0);
  const scene2 = setupsTile(page).locator('[data-setups-scene]').nth(1);
  await expect(scene1.locator('[data-setup-row]')).toHaveCount(3);
  await expect(scene2.locator('[data-setup-row]')).toHaveCount(1);
  const order = async () => scene1.locator('[data-setup-row]').evaluateAll((all) => all.map((row) => row.getAttribute('data-setup-row')));
  const before = await order();

  // The step count, read in the Storyboard workspace so the Setup workspace keeps its room for the drags.
  const steps = page.getByRole('region', { name: 'History', exact: true }).getByRole('list', { name: 'Steps, newest first' }).getByRole('listitem');
  await toSection(page, 'Storyboard');
  await page.getByRole('banner').getByRole('button', { name: 'History', exact: true }).click();
  await expect(steps.first()).toContainText('SC 02');
  const count = await steps.count();
  await toSection(page, 'Setup');
  // Every row in view at once.
  await setupsTile(page).getByRole('button', { name: 'Maximize Setups' }).click();

  const bar = page.locator('[data-setup-drop-bar]');
  const press = async () => {
    const first = scene1.locator('[data-setup-handle]').first();
    await first.scrollIntoViewIfNeeded();
    const handle = await first.boundingBox();
    if (!handle) throw new Error('no handle');
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    return handle;
  };
  const lastRow = async () => {
    const box = await scene1.locator('[data-setup-row]').nth(2).boundingBox();
    if (!box) throw new Error('no row');
    return box;
  };

  // Released over another scene's setups: no bar there, and nothing moves.
  let handle = await press();
  await page.mouse.move(handle.x + handle.width / 2, (await lastRow()).y + 4, { steps: 6 });
  await expect(bar).toBeVisible();
  const other = await scene2.locator('[data-setup-row]').first().boundingBox();
  if (!other) throw new Error('no row in SC 02');
  await page.mouse.move(handle.x + handle.width / 2, other.y + other.height / 2, { steps: 6 });
  await expect(bar).toHaveCount(0);
  await page.mouse.up();

  // Released outside the tile, out over the sidebar.
  const tile = await setupsTile(page).boundingBox();
  if (!tile) throw new Error('no tile');
  handle = await press();
  await page.mouse.move(handle.x + handle.width / 2, (await lastRow()).y + 4, { steps: 6 });
  await expect(bar).toBeVisible();
  await page.mouse.move(tile.x - 60, (await lastRow()).y + 4, { steps: 6 });
  await expect(bar).toHaveCount(0);
  await page.mouse.up();

  // Escape mid-drag cancels it; the release after does nothing.
  handle = await press();
  await page.mouse.move(handle.x + handle.width / 2, (await lastRow()).y + (await lastRow()).height - 4, { steps: 6 });
  await expect(bar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await page.mouse.up();

  // Dropped on its own place: past the threshold, still above the next row's middle.
  handle = await press();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 8, { steps: 4 });
  await expect(bar).toBeVisible();
  await page.mouse.up();
  await expect(bar).toHaveCount(0);

  await page.waitForTimeout(300);
  expect(await order()).toEqual(before);
  await toSection(page, 'Storyboard');
  await expect(steps).toHaveCount(count);
  await expect(steps.first()).toContainText('SC 02');
});

test('a drag whose release never reached the window (it lost focus, or the button came up elsewhere) is cancelled', async ({ page }) => {
  await toSection(page, 'Setup');
  const addSetup = setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' });
  for (let i = 0; i < 3; i += 1) await addSetup.click();
  await expect(rows(page)).toHaveCount(3);
  const order = async () => setupsTile(page).locator('[data-setup-row]').evaluateAll((all) => all.map((row) => row.getAttribute('data-setup-row')));
  const before = await order();
  const bar = page.locator('[data-setup-drop-bar]');
  // Adding a setup scrolls its row into view; the first one is scrolled to, as a person would, before it's pressed.
  const first = setupsTile(page).locator('[data-setup-handle]').first();
  await first.scrollIntoViewIfNeeded();
  const handle = await first.boundingBox();
  const last = await setupsTile(page).locator('[data-setup-row]').nth(2).boundingBox();
  if (!handle || !last) throw new Error('no rows');
  const x = handle.x + handle.width / 2;
  const y = last.y + last.height - 4;
  for (const lose of ['blur', 'buttons up'] as const) {
    await page.mouse.move(x, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 6 });
    await expect(bar).toBeVisible();
    // What the window sees when the release happened while it wasn't listening.
    await page.evaluate(
      ({ lose, x, y }) => {
        if (lose === 'blur') window.dispatchEvent(new Event('blur'));
        else window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, buttons: 0, bubbles: true }));
      },
      { lose, x, y },
    );
    await expect(bar).toHaveCount(0);
    await page.mouse.up();
    await page.waitForTimeout(200);
    expect(await order()).toEqual(before);
  }
});

test('a frame moved from one named setup to another: its history names both, never an id', async ({ page }) => {
  await toSection(page, 'Setup');
  const addSetup = setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' });
  await addSetup.click();
  await addSetup.click();
  await setupsTile(page).getByRole('button', { name: 'Edit name of Setup 1 in SC 01' }).click();
  await page.keyboard.type('Door');
  await page.keyboard.press('Enter');
  await setupsTile(page).getByRole('button', { name: 'Edit name of Setup 2 in SC 01' }).click();
  await page.keyboard.type('Window side');
  await page.keyboard.press('Enter');
  await expect(setupsTile(page).locator('[data-setup-row]').nth(1)).toContainText('Window side');
  const ids = await setupsTile(page).locator('[data-setup-row]').evaluateAll((all) => all.map((row) => row.getAttribute('data-setup-row') ?? ''));

  await toSection(page, 'Storyboard');
  await frame(page, '1A').click();
  await setupField(page).selectOption({ label: 'Setup 1 · Door' });
  await expect(setupField(page).locator('option:checked')).toHaveText('Setup 1 · Door');
  await setupField(page).selectOption({ label: 'Setup 2 · Window side' });
  await expect(setupField(page).locator('option:checked')).toHaveText('Setup 2 · Window side');

  await page.getByRole('banner').getByRole('button', { name: 'History', exact: true }).click();
  const history = page.getByRole('region', { name: 'History', exact: true });
  await history.getByRole('switch', { name: 'Only frame 1A' }).click();
  const changes = history.getByRole('table', { name: 'Changes to frame 1A, newest first' });
  const newest = changes.getByRole('row').nth(1);
  await expect(newest).toContainText('setup “Door”');
  await expect(newest).toContainText('setup “Window side”');
  await expect(changes).not.toContainText('a setup');
  for (const id of ids) await expect(changes).not.toContainText(id);
});

test('the frame menu from the keyboard: arrows move through it, Right opens Add to setup and Left comes back', async ({ page }) => {
  await toSection(page, 'Setup');
  await setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' }).click();
  await toSection(page, 'Storyboard');
  await frame(page, '1A').click();
  await expect(setupField(page)).toHaveValue('');
  await frame(page, '1A').focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.locator('[data-add-to-board-menu]');
  await expect(menu.getByRole('button', { name: 'Add to board…' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'New setup from selection' })).toBeFocused();
  await page.keyboard.press('End');
  // Copy image prompt is the last command (7.9, Kevin, Dec 7); 1A is in no setup, so Add to setup is just above it.
  await expect(menu.getByRole('button', { name: 'Copy image prompt' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('button', { name: 'Add to setup' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(menu.getByRole('button', { name: 'Setup 1', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(menu.getByRole('button', { name: 'Add to setup' })).toBeFocused();
  await expect(menu.getByRole('button', { name: 'New setup from selection' })).toBeVisible();
  // And in again, Enter puts the frame in.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect(page.getByText('1A is in Setup 1 now.')).toBeVisible();
});

test('a deleted setup in the Trash, found with the type filter', async ({ page }) => {
  await toSection(page, 'Setup');
  await setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' }).click();
  await setupsTile(page).getByRole('button', { name: 'Delete Setup 1 in SC 01' }).click();
  await expect(rows(page)).toHaveCount(0);
  await toSection(page, 'Storyboard');
  await frame(page, '1C').click();
  await page.keyboard.press('Delete');
  await page.getByRole('button', { name: /^Layout/ }).click();
  await page.getByRole('button', { name: 'Trash', exact: true }).click();
  const trash = page.getByRole('region', { name: 'Trash', exact: true });
  await expect(trash.getByRole('button', { name: /^Restore/ })).toHaveCount(2);
  const type = trash.getByRole('combobox', { name: /^Type/ });
  await expect(type.getByRole('option', { name: 'Setups' })).toHaveCount(1);
  await type.selectOption({ label: 'Setups' });
  await expect(trash.getByRole('button', { name: /^Restore/ })).toHaveCount(1);
  await expect(trash.getByRole('row', { name: /Setup with no name/ })).toContainText('SC 01');
  await type.selectOption({ label: 'Frames' });
  await expect(trash.getByRole('button', { name: /^Restore/ })).toHaveCount(1);
  await expect(trash.getByRole('button', { name: 'Restore frame 1C' })).toBeVisible();
});

test('setups added, named and reordered from the keyboard alone', async ({ page }) => {
  await toSection(page, 'Setup');
  const addSetup = setupsTile(page).getByRole('button', { name: 'Add setup to SC 01' });
  await addSetup.focus();
  await page.keyboard.press('Enter');
  // Focus goes to the new setup.
  await expect(rows(page).nth(0)).toBeFocused();
  await addSetup.focus();
  await page.keyboard.press('Enter');
  await expect(rows(page).nth(1)).toBeFocused();

  // Tab from the setup reaches its name's pencil; Enter, type, Enter names it and gives the keys back to the pencil.
  await page.keyboard.press('Tab');
  const pencil = setupsTile(page).getByRole('button', { name: 'Edit name of Setup 2 in SC 01' });
  await expect(pencil).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Door');
  await page.keyboard.press('Enter');
  await expect(setupsTile(page).locator('[data-setup-row]').nth(1)).toContainText('Door');
  await expect(setupsTile(page).getByRole('button', { name: 'Edit name of Setup 2 · Door in SC 01' })).toBeFocused();

  // Up, from the keyboard: the numbers follow. First now, Up can't go further, so the keys go to the setup itself.
  await page.keyboard.press('Tab');
  await expect(setupsTile(page).getByRole('button', { name: 'Move Setup 2 · Door in SC 01 up' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(setupsTile(page).locator('[data-setup-row]').nth(0)).toContainText('Door');
  await expect(rows(page).nth(0)).toContainText('Setup 1');
  await expect(rows(page).nth(0)).toBeFocused();
  // Then Down puts it back, and again the keys land on the moved setup.
  await setupsTile(page).getByRole('button', { name: 'Move Setup 1 · Door in SC 01 down' }).focus();
  await page.keyboard.press('Enter');
  await expect(setupsTile(page).locator('[data-setup-row]').nth(1)).toContainText('Door');
  await expect(rows(page).nth(1)).toContainText('Setup 2');
  await expect(rows(page).nth(1)).toBeFocused();
});
