import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// The tile accent (Kevin, Dec 6): each tile's own colour, a 3 px strip along the top of its title bar, chosen from the
// palette button among the tile's buttons. Kept with the layouts on this computer, so each test starts clean.

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.goto('/');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
});

const tile = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const strip = (page: Page, name: string) => tile(page, name).locator('[data-tile-accent-strip]');
const stripColour = (page: Page, name: string) => strip(page, name).evaluate((el) => getComputedStyle(el).backgroundColor);
const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el?.getAttribute('aria-label') ?? el?.textContent ?? '';
  });

// Paper light, as src/ui/theme/tileAccent.test.ts pins them: orange (Automatic on the kit), blue and green fitted.
const ORANGE = 'rgb(225, 93, 0)';
const BLUE = 'rgb(47, 123, 240)';
const GREEN = 'rgb(0, 155, 71)';

test('the palette button is reached by Tab, and the arrows and Enter choose a colour for that tile only', async ({ page }) => {
  await expect.poll(() => stripColour(page, 'Storyboard')).toBe(ORANGE);
  await expect.poll(() => stripColour(page, 'Frame inspector')).toBe(ORANGE);

  // From the tile's grip, the next Tab stop is its palette button.
  await page.getByRole('button', { name: 'Move Storyboard' }).focus();
  await page.keyboard.press('Tab');
  const button = page.getByRole('button', { name: 'Color of Storyboard' });
  await expect(button).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const list = page.getByRole('group', { name: 'Color of Storyboard' });
  // Focus starts on the choice in force: Automatic, read with its pick.
  await expect(list.getByRole('button', { name: 'Automatic (Orange)' })).toBeFocused();
  await expect(list.getByRole('button', { name: 'Automatic (Orange)' })).toHaveAttribute('aria-pressed', 'true');
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
  await expect(list.getByRole('button', { name: 'Blue', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(list.getByRole('button', { name: 'Purple' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');

  await expect(list).toBeHidden();
  await expect(button).toBeFocused();
  await expect.poll(() => stripColour(page, 'Storyboard')).toBe(BLUE);
  await expect.poll(() => stripColour(page, 'Frame inspector')).toBe(ORANGE);

  // Open again: the choice in force is marked and focused; Escape closes and gives focus back to the button.
  await page.keyboard.press('Enter');
  await expect(list.getByRole('button', { name: 'Blue', exact: true })).toBeFocused();
  await expect(list.getByRole('button', { name: 'Blue', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(list.getByRole('button', { name: 'Automatic (Orange)' })).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(button).toBeFocused();
  expect(await focusedName(page)).toContain('Color of Storyboard');

  // Tab leaves the list (one stop for the choices), and leaving closes it.
  await page.keyboard.press('Enter');
  await expect(list).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(list).toBeHidden();
});

test('a colour stays across a reload, Automatic takes it back, and a press chooses too', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Color of Storyboard' });
  await button.click();
  await page.getByRole('group', { name: 'Color of Storyboard' }).getByRole('button', { name: 'Blue', exact: true }).click();
  await expect.poll(() => stripColour(page, 'Storyboard')).toBe(BLUE);

  // Another tile, by the pointer: the list floats over the tile's edge rather than being cut off by it.
  await page.getByRole('button', { name: 'Color of Player' }).click();
  await page.getByRole('group', { name: 'Color of Player' }).getByRole('button', { name: 'Green' }).click();
  await expect.poll(() => stripColour(page, 'Player')).toBe(GREEN);

  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
  await expect.poll(() => stripColour(page, 'Storyboard')).toBe(BLUE);
  await expect.poll(() => stripColour(page, 'Player')).toBe(GREEN);

  await button.click();
  await page.getByRole('group', { name: 'Color of Storyboard' }).getByRole('button', { name: 'Automatic (Orange)' }).click();
  await expect.poll(() => stripColour(page, 'Storyboard')).toBe(ORANGE);
  await expect.poll(() => stripColour(page, 'Player')).toBe(GREEN);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`passes axe with the colour list open (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.getByRole('button', { name: 'Color of Storyboard' }).click();
    await expect(page.getByRole('group', { name: 'Color of Storyboard' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }))).toEqual([]);
  });
}
