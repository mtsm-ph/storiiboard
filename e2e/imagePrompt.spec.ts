import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';
import { closeSettings, openSettings } from './settings';

// Copy image prompt and the AI-generated mark (7.9, Phase 7 decisions 12 and 13) in the memory build: a look line typed
// once in Project details, a frame's prompt copied from the Inspector and from its menu, and the picture's AI tag on
// the board, gone once the picture is replaced.

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/images/${name}`, import.meta.url));

test.beforeEach(async ({ page, context, browserName }) => {
  // Chromium asks; WebKit lets a click write to the clipboard as Safari does.
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Bey County'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
});

const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const scenesTile = (page: Page) => page.getByRole('region', { name: 'Scenes', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Frame inspector', exact: true });
const notice = (page: Page, text: string) => page.getByRole('status').getByText(text, { exact: true });

async function choosePicture(page: Page, button: string, name: string) {
  const chooser = page.waitForEvent('filechooser');
  await inspector(page).getByRole('button', { name: button }).click();
  await (await chooser).setFiles(fixture(name));
}

test('copies a frame’s image prompt with the look line, and marks its picture AI until the picture is replaced', async ({ page, browserName }) => {
  const LOOK = 'Kodak Vision3 500T, soft halation; avoid lens flares.';
  const project = await openSettings(page, 'Project');
  const look = project.getByRole('textbox', { name: 'Look line for image prompts' });
  await expect(look).toHaveAccessibleDescription(/ends every frame’s Copy image prompt/);
  await look.fill(LOOK);
  await look.press('Tab');
  await closeSettings(page);

  await scenesTile(page).getByRole('button', { name: '+ New scene' }).click();
  await board(page).getByRole('button', { name: '+ Frame in SC 01' }).click();
  const card = board(page).locator('[data-shot-id]').first();
  await card.click();
  await choosePicture(page, 'Choose picture…', 'srgb.jpg');
  await expect(card.locator('img').first()).toBeVisible();
  const lens = inspector(page).getByLabel('Lens (mm)');
  await lens.fill('35');
  await lens.press('Enter');
  await expect(lens).toHaveValue('35');
  const colour = inspector(page).getByLabel('Add a color');
  await colour.fill('#1F4E5A');
  await colour.press('Enter');
  await expect(inspector(page).getByRole('toolbar', { name: 'Palette for SC 01' }).getByRole('button')).toHaveCount(1);

  // From the Inspector: English, in its fixed order, the look line last.
  const expected = `35 mm lens. Palette: deep teal #1F4E5A. 16:9 frame. Look: ${LOOK}`;
  await inspector(page).getByRole('button', { name: 'Copy image prompt' }).click();
  await expect(notice(page, 'Image prompt copied.')).toBeVisible();
  if (browserName === 'chromium') expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);

  // From the frame's menu too: the clipboard emptied and the first notice dismissed, so this copy and its notice are seen.
  if (browserName === 'chromium') await page.evaluate(() => navigator.clipboard.writeText(''));
  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(notice(page, 'Image prompt copied.')).toHaveCount(0);
  await card.click({ button: 'right' });
  await page.locator('[data-add-to-board-menu]').getByRole('button', { name: 'Copy image prompt' }).click();
  await expect(page.locator('[data-add-to-board-menu]')).toHaveCount(0);
  await expect(notice(page, 'Image prompt copied.')).toBeVisible();
  if (browserName === 'chromium') await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);

  // The picture marked AI: a tag on the board's card, in words for a screen reader.
  const mark = inspector(page).getByRole('switch', { name: 'AI-generated image' });
  await expect(mark).toHaveAttribute('aria-checked', 'false');
  await expect(card.locator('[data-ai-tag]')).toHaveCount(0);
  await mark.click();
  await expect(mark).toHaveAttribute('aria-checked', 'true');
  await expect(card.locator('[data-ai-tag]')).toHaveText('AIAI-generated image');
  await expect(card.locator('[data-ai-tag] [aria-hidden="true"]')).toHaveText('AI');

  // Replaced, the picture is another: the mark went with the old one.
  await choosePicture(page, 'Replace…', 'p3-red.jpg');
  await expect(card.locator('[data-ai-tag]')).toHaveCount(0);
  await expect(mark).toHaveAttribute('aria-checked', 'false');
});
