import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// A scene's breakdown (7.7) in the memory build: two props typed in the scene's details, the last one undone with one
// ⌘Z, and after a reload the other is still on the list. Made-up project: "Harbor Lights".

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
  await page.getByRole('region', { name: 'Scenes', exact: true }).getByRole('button', { name: '+ New scene' }).click();
  await board(page).getByRole('button', { name: '+ Frame in SC 01' }).click();
});

const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Frame inspector', exact: true });
const frames = (page: Page) => board(page).locator('[data-shot-id]');
const props = (page: Page) => inspector(page).locator('[data-breakdown-list="props"]');
const undoKey = async (page: Page) => `${(await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta' : 'Control'}+z`;

test('two props typed on a scene, one undone, and the other kept after a reload', async ({ page }) => {
  await frames(page).nth(0).click();
  const newLine = props(page).getByRole('textbox', { name: 'New line for Props' });
  await newLine.fill('Brass lantern');
  await newLine.press('Enter');
  await expect(props(page).getByRole('textbox', { name: 'Props, line 1' })).toHaveValue('Brass lantern');
  await newLine.fill('Ticket stub');
  await newLine.press('Enter');
  await expect(props(page).getByRole('textbox', { name: 'Props, line 2' })).toHaveValue('Ticket stub');

  // Each line is one edit: one undo takes off the second only.
  await frames(page).nth(0).click();
  await page.keyboard.press(await undoKey(page));
  await expect(props(page).getByRole('textbox', { name: 'Props, line 2' })).toHaveCount(0);
  await expect(props(page).getByRole('textbox', { name: 'Props, line 1' })).toHaveValue('Brass lantern');

  await page.reload();
  await page.getByRole('list', { name: 'Recent projects' }).getByRole('button', { name: /^Harbor Lights/ }).click();
  await frames(page).nth(0).click();
  await expect(props(page).getByRole('textbox', { name: 'Props, line 1' })).toHaveValue('Brass lantern');
  await expect(props(page).locator('[data-breakdown-line]')).toHaveCount(1);
  await expect(inspector(page).locator('[data-breakdown-list="wardrobe"]')).toContainText('None yet');
});

test('Remove after editing a line removes the stored line, and a changed line keeps the focus in its row (round 3)', async ({ page }) => {
  await frames(page).nth(0).click();
  const newLine = props(page).getByRole('textbox', { name: 'New line for Props' });
  for (const line of ['Brass lantern', 'Ticket stub', 'Rope coil']) {
    await newLine.fill(line);
    await newLine.press('Enter');
  }
  await expect(props(page).locator('[data-breakdown-line]')).toHaveCount(3);

  // An edit typed into line 1, then its Remove pressed: the edit isn't saved, and the stored line goes.
  const first = props(page).getByRole('textbox', { name: 'Props, line 1' });
  await first.fill('Brass lamp');
  await props(page).getByRole('button', { name: 'Remove “Brass lantern” from Props' }).click();
  await expect(props(page).locator('[data-breakdown-line]')).toHaveCount(2);
  await expect(props(page).getByRole('textbox', { name: 'Props, line 1' })).toHaveValue('Ticket stub');
  await expect(props(page).getByRole('textbox', { name: 'Props, line 2' })).toHaveValue('Rope coil');
  await expect(props(page).getByRole('alert')).toHaveCount(0);

  // A line changed and left with Tab: once it lands, the focus is on its row's Remove.
  const second = props(page).getByRole('textbox', { name: 'Props, line 2' });
  await second.fill('Rope coil, wet');
  await second.press('Tab');
  await expect(props(page).getByRole('textbox', { name: 'Props, line 2' })).toHaveValue('Rope coil, wet');
  await expect(props(page).getByRole('button', { name: 'Remove “Rope coil, wet” from Props' })).toBeFocused();

  // Changed and left with Enter: the focus stays on its field.
  const again = props(page).getByRole('textbox', { name: 'Props, line 1' });
  await again.fill('Ticket stubs');
  await again.press('Enter');
  await expect(props(page).getByRole('textbox', { name: 'Props, line 1' })).toHaveValue('Ticket stubs');
  await expect(props(page).getByRole('textbox', { name: 'Props, line 1' })).toBeFocused();
});

/** Three props typed into the first scene's details. */
async function threeProps(page: Page) {
  await frames(page).nth(0).click();
  const newLine = props(page).getByRole('textbox', { name: 'New line for Props' });
  for (const line of ['Brass lantern', 'Ticket stub', 'Rope coil']) {
    await newLine.fill(line);
    await newLine.press('Enter');
  }
  await expect(props(page).locator('[data-breakdown-line]')).toHaveCount(3);
}

const lineValues = (page: Page) => props(page).locator('[data-breakdown-line] input').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

test('Remove on one line keeps an edit typed in another (round 4)', async ({ page }) => {
  await threeProps(page);
  await props(page).getByRole('textbox', { name: 'Props, line 3' }).fill('Rope coil, wet');
  await props(page).getByRole('button', { name: 'Remove “Brass lantern” from Props' }).click();
  await expect(props(page).locator('[data-breakdown-line]')).toHaveCount(2);
  await expect.poll(() => lineValues(page)).toEqual(['Ticket stub', 'Rope coil, wet']);
  await expect(props(page).getByRole('alert')).toHaveCount(0);
});

test('Remove pressed while its own line’s change is landing removes that line (round 4)', async ({ page }) => {
  await threeProps(page);
  // Left for its Remove and pressed in the same turn, before the change can land: the removal names the line as the
  // change writes it, so it lands after it.
  await props(page)
    .getByRole('textbox', { name: 'Props, line 2' })
    .evaluate((input) => {
      const field = input as HTMLInputElement;
      field.focus();
      field.value = 'Ticket stubs';
      const remove = field.closest('li')?.querySelector('button');
      remove?.focus();
      remove?.click();
    });
  await expect(props(page).locator('[data-breakdown-line]')).toHaveCount(2);
  await expect.poll(() => lineValues(page)).toEqual(['Brass lantern', 'Rope coil']);
  await expect(props(page).getByRole('alert')).toHaveCount(0);
});

test('Enter on a line left as it was keeps the focus on it (round 4)', async ({ page }) => {
  await threeProps(page);
  const second = props(page).getByRole('textbox', { name: 'Props, line 2' });
  await second.focus();
  await second.press('Enter');
  await expect(second).toBeFocused();
  await expect(second).toHaveValue('Ticket stub');
});
