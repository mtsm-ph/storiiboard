import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// Suggest coverage (7.8, Phase 7 decision 11) in the memory build: a scene with two speaking characters, Suggest
// coverage from its heading's menu, the Suggestions tile on five suggestions, Apply the rest, and the board's five new
// frames: a master, a medium, two singles and an insert. Made-up project and people: "Harbor Lights", Mara and Theo.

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
});

const FOUNTAIN = `Title: Harbor Lights

INT. HARBOR OFFICE - NIGHT

Rain on the glass.

MARA
You came back.

THEO
For the ledger.
`;

const scenesTile = (page: Page) => page.getByRole('region', { name: 'Scenes', exact: true });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const tile = (page: Page) => page.locator('[data-suggestions-tile]');

test('Suggest coverage on a scene with two characters: five suggestions, Apply the rest, five frames', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name: 'Harbor Lights.fountain', mimeType: 'text/plain', buffer: Buffer.from(FOUNTAIN) });
  const preview = page.getByRole('dialog', { name: /^Import / });
  await preview.getByRole('button', { name: 'Import 1 scene' }).click();
  await expect(preview).toHaveCount(0);

  await board(page).locator('[data-heading-row]').first().click({ button: 'right' });
  const menu = page.locator('[data-add-to-board-menu]');
  await menu.getByRole('button', { name: 'Suggest coverage', exact: true }).click();
  await expect(page.locator('[data-notice]')).toContainText('Proposed 5 frames for SC 01');

  const group = tile(page).locator('[data-suggestion-group]');
  await expect(group).toHaveCount(1);
  await expect(group.locator('ol [data-suggestion-item]')).toHaveCount(5);
  await group.getByRole('button', { name: 'Apply the rest', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Apply the rest' });
  await expect(confirm).toContainText('This applies 5 suggestions in this order');
  await confirm.getByRole('button', { name: 'Apply the rest', exact: true }).click();
  await expect(page.locator('[data-notice]')).toContainText('Applied 5 suggestions.');

  const frames = board(page).getByRole('list', { name: 'Frames in SC 01' }).getByRole('button', { name: /Need to shoot$/ });
  await expect(frames).toHaveText([/1AWS/, /1BMS/, /1CMCU/, /1DMCU/, /1EINS/]);
});

test('a scene heading’s menu, opened near the window’s foot, is named by its scene and stays in the window', async ({ page }) => {
  // Eight scenes, so the last heading can be scrolled to the board's foot, at the window's.
  const places = ['HARBOR OFFICE', 'PIER', 'LIGHTHOUSE', 'BOAT SHED', 'FISH MARKET', 'CHAPEL', 'STATION', 'CLIFF ROAD'];
  const script = `Title: Harbor Lights\n\n${places.map((place) => `INT. ${place} - NIGHT\n\nRain on the glass.\n`).join('\n')}`;
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: 'Import script…' }).click();
  await (await chooser).setFiles({ name: 'Harbor Lights.fountain', mimeType: 'text/plain', buffer: Buffer.from(script) });
  const preview = page.getByRole('dialog', { name: /^Import / });
  await preview.getByRole('button', { name: 'Import 8 scenes' }).click();
  await expect(preview).toHaveCount(0);

  const heading = board(page).locator('[data-heading-row]').last();
  await heading.evaluate((element) => {
    element.scrollIntoView({ block: 'end' });
  });
  const box = await heading.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error('no heading or viewport');
  // Pressed at its lowest point inside the window.
  const y = Math.min(box.y + box.height, viewport.height) - 2;
  await heading.click({ button: 'right', position: { x: 20, y: y - box.y } });
  const menu = page.getByRole('group', { name: 'Menu for SC 08', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Suggest coverage', exact: true })).toBeVisible();
  const placed = await menu.boundingBox();
  if (!placed) throw new Error('no menu');
  expect(placed.y).toBeGreaterThanOrEqual(0);
  expect(placed.y + placed.height).toBeLessThanOrEqual(viewport.height);
});
