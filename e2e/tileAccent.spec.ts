import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SETTINGS_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';
import { tileTitleProblems } from './tileTitles';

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

test('the strip is the fitted colour in dark too, and only dock tiles draw one', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // Orange on Paper dark, as src/ui/theme/tileAccent.test.ts pins it: #F26B1D.
  await expect.poll(() => stripColour(page, 'Storyboard')).toBe('rgb(242, 107, 29)');
  // The Catalogue's tiles have no palette button, so no strip.
  await page.goto('/#catalogue');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'UI catalogue' })).toBeVisible();
  await expect(page.locator('section').first()).toBeVisible();
  await expect(page.locator('[data-tile-accent-strip]')).toHaveCount(0);
});

test('the Projects screen’s tile draws no strip', async ({ page }) => {
  await page.goto('/?files=memory');
  await expect(page.getByRole('region', { name: 'Projects', exact: true })).toBeVisible();
  await expect(page.locator('[data-tile-accent-strip]')).toHaveCount(0);
});

test('in a narrow tile the palette gives way first, then maximize, and close stays', async ({ page }) => {
  const inspector = tile(page, 'Frame inspector');
  const palette = page.getByRole('button', { name: 'Color of Frame inspector' });
  const maximize = page.getByRole('button', { name: 'Maximize Frame inspector' });
  const close = page.getByRole('button', { name: 'Close Frame inspector' });
  const at = async (width: number) => {
    await inspector.evaluate((el, w) => {
      (el as HTMLElement).style.cssText += `;width:${String(w)}px;min-width:${String(w)}px;max-width:${String(w)}px;flex:none`;
    }, width);
    expect((await inspector.boundingBox())?.width).toBeCloseTo(width, 0);
  };
  // The widths src/ui/tileRoom.ts works out: all three buttons fit down to 162 px, two down to 138 px.
  await at(162);
  await expect(palette).toBeVisible();
  await at(161);
  await expect(palette).toBeHidden();
  await expect(maximize).toBeVisible();
  await at(138);
  await expect(maximize).toBeVisible();
  await at(137);
  await expect(maximize).toBeHidden();
  await expect(close).toBeVisible();
  await at(120);
  await expect(maximize).toBeHidden();
  await expect(close).toBeVisible();
  await at(80);
  await expect(close).toBeVisible();
});

test('a button hidden by a resize hands its focus to the next one shown, never to the page', async ({ page }) => {
  const inspector = tile(page, 'Frame inspector');
  const palette = page.getByRole('button', { name: 'Color of Frame inspector' });
  const maximize = page.getByRole('button', { name: 'Maximize Frame inspector' });
  const close = page.getByRole('button', { name: 'Close Frame inspector' });
  const at = async (width: number) => {
    await inspector.evaluate((el, w) => {
      (el as HTMLElement).style.cssText += `;width:${String(w)}px;min-width:${String(w)}px;max-width:${String(w)}px;flex:none`;
    }, width);
  };
  await at(200);
  await palette.focus();
  await at(161);
  await expect(palette).toBeHidden();
  await expect(maximize).toBeFocused();
  await at(137);
  await expect(maximize).toBeHidden();
  await expect(close).toBeFocused();

  // The colour list open, focus on a swatch: a window resize that narrows the tile closes the list and hides its
  // button, and focus goes to maximize.
  await page.setViewportSize({ width: 1280, height: 720 });
  await inspector.evaluate((el) => {
    (el as HTMLElement).style.cssText = '';
  });
  await expect(palette).toBeVisible();
  await palette.click();
  const list = page.getByRole('group', { name: 'Color of Frame inspector' });
  await expect(list.getByRole('button', { name: /^Automatic/ })).toBeFocused();
  // Narrower than 162 px at the default shares once the window is.
  await page.setViewportSize({ width: 880, height: 720 });
  await expect.poll(async () => (await inspector.boundingBox())?.width ?? 0).toBeLessThan(162);
  await expect(list).toBeHidden();
  await expect(palette).toBeHidden();
  await expect(maximize).toBeFocused();
});

test('the project switcher’s panel is the sidebar’s width, and the colour list its own', async ({ page }) => {
  const sidebar = await page.getByRole('navigation', { name: 'Sections' }).boundingBox();
  const switcher = page.getByRole('button', { name: /^Project:/ });
  await switcher.click();
  const panel = page.locator(`[id="${(await switcher.getAttribute('aria-controls')) ?? ''}"]`);
  await expect(panel).toBeVisible();
  const width = (await panel.boundingBox())?.width ?? 0;
  expect(Math.abs(width - (sidebar?.width ?? 0))).toBeLessThanOrEqual(2);
  await page.keyboard.press('Escape');

  // w-48, which replaces the menu's default w-64.
  await page.getByRole('button', { name: 'Color of Storyboard' }).click();
  const list = page.locator('[id]', { has: page.getByRole('group', { name: 'Color of Storyboard' }) }).last();
  expect((await list.boundingBox())?.width).toBeCloseTo(192, 0);
});

test('the chosen swatch is marked apart from the focused one, and Up and Down move a row', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Color of Storyboard' });
  const list = page.getByRole('group', { name: 'Color of Storyboard' });
  await button.click();
  await list.getByRole('button', { name: 'Blue', exact: true }).click();
  await button.focus();
  await page.keyboard.press('Enter');
  const blue = list.getByRole('button', { name: 'Blue', exact: true });
  await expect(blue).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const cyan = list.getByRole('button', { name: 'Cyan' });
  await expect(cyan).toBeFocused();
  const look = (el: Element) => {
    const style = getComputedStyle(el);
    return { outline: `${style.outlineStyle} ${style.outlineWidth}`, border: style.borderTopWidth, mark: el.textContent };
  };
  const chosen = await blue.evaluate(look);
  const focused = await cyan.evaluate(look);
  // Focus is the kit's ring outside the square; the choice a thicker border inside it, and its tick.
  expect(chosen.outline).not.toBe(focused.outline);
  expect(focused.outline).toBe('solid 2px');
  expect(chosen.border).toBe('3px');
  expect(chosen.mark).toBe('✓');
  expect(focused.mark).toBe('');

  // Blue ends the first row of five: Down goes to the second row's last, White; Up a row, then to Automatic.
  await page.keyboard.press('ArrowLeft');
  await expect(blue).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('button', { name: 'White' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(list.getByRole('button', { name: 'Purple' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(list.getByRole('button', { name: /^Automatic/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('button', { name: 'Orange', exact: true })).toBeFocused();
});

test('in a stack the tabs start under the strip', async ({ page }) => {
  const board = await tile(page, 'Storyboard').boundingBox();
  const bar = await tile(page, 'Player').locator('div').first().boundingBox();
  if (!board || !bar) throw new Error('not on screen');
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2, { steps: 12 });
  await page.mouse.up();
  const tabs = page.getByRole('tablist', { name: 'Player tabs' });
  await expect(tabs).toBeVisible();
  const stack = page.locator('section', { has: tabs });
  const stripBox = await stack.locator('[data-tile-accent-strip]').boundingBox();
  const openTab = await tabs.getByRole('tab', { selected: true }).boundingBox();
  const titleBar = await stack.locator('div').first().boundingBox();
  expect(stripBox?.height).toBeCloseTo(3, 1);
  expect(titleBar?.height).toBeCloseTo(26, 1);
  expect(openTab?.y ?? 0).toBeGreaterThanOrEqual((stripBox?.y ?? 0) + 3 - 0.01);
});

test('a press outside an open menu only closes it: no click on what is beneath', async ({ page }) => {
  const layout = page.getByRole('button', { name: /^Layout/ });
  await layout.click();
  const panel = page.getByRole('group', { name: 'Open tile' });
  await expect(panel).toBeVisible();
  // The Close button's own point, pressed through the layer (a locator click would wait for it to be uncovered).
  const close = await page.getByRole('button', { name: 'Close Frame inspector' }).boundingBox();
  if (!close) throw new Error('not on screen');
  const x = close.x + close.width / 2;
  const y = close.y + close.height / 2;
  // The press lands on the layer, not on the button: the test proves where it goes.
  expect(await page.evaluate(({ px, py }) => document.elementFromPoint(px, py)?.hasAttribute('data-menu-layer') ?? false, { px: x, py: y })).toBe(true);
  await page.mouse.click(x, y);
  await expect(panel).toBeHidden();
  await expect(tile(page, 'Frame inspector')).toBeVisible();
  await expect(layout).toBeFocused();
});

test('the rest of the gesture is swallowed with Shift held through it, and through a press held over 3 s', async ({ page }) => {
  const layout = page.getByRole('button', { name: /^Layout/ });
  const panel = page.getByRole('group', { name: 'Open tile' });
  const closeBox = await page.getByRole('button', { name: 'Close Frame inspector' }).boundingBox();
  if (!closeBox) throw new Error('not on screen');
  const x = closeBox.x + closeBox.width / 2;
  const y = closeBox.y + closeBox.height / 2;

  // Shift goes down before the press and repeats while it is held: neither ends the swallow.
  await layout.click();
  await expect(panel).toBeVisible();
  await page.keyboard.down('Shift');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(panel).toBeHidden();
  await expect(tile(page, 'Frame inspector')).toBeVisible();

  // A slow press: held 3.1 s on the same point, then released.
  await layout.click();
  await expect(panel).toBeVisible();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(3100);
  await page.mouse.up();
  await expect(panel).toBeHidden();
  await expect(tile(page, 'Frame inspector')).toBeVisible();
  await expect(layout).toBeFocused();
});

test('a resize with focus in the panel gives focus back to its button', async ({ page }) => {
  const layout = page.getByRole('button', { name: /^Layout/ });
  await layout.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('group', { name: 'Open tile' });
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BUTTON');
  await expect(layout).not.toBeFocused();
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(panel).toBeHidden();
  await expect(layout).toBeFocused();
});

test('a right-click outside an open menu only closes it: no frame menu opens', async ({ page }) => {
  await page.goto('/?files=memory');
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
  await page.getByRole('region', { name: 'Scenes', exact: true }).getByRole('button', { name: '+ New scene' }).click();
  const board = tile(page, 'Storyboard');
  await board.getByRole('button', { name: '+ Frame in SC 01' }).click();
  const frame = board.locator('[data-shot-id]').first();
  await expect(frame).toBeVisible();

  const layout = page.getByRole('button', { name: /^Layout/ });
  await layout.click();
  await expect(page.getByRole('group', { name: 'Open tile' })).toBeVisible();
  const at = await frame.boundingBox();
  if (!at) throw new Error('not on screen');
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2, { button: 'right' });
  await expect(page.getByRole('group', { name: 'Open tile' })).toBeHidden();
  await expect(layout).toBeFocused();
  // The gesture is over: nothing opened, and the next right-click is the frame's again.
  await expect(page.locator('[data-add-to-board-menu]')).toHaveCount(0);
  await frame.click({ button: 'right' });
  await expect(page.locator('[data-add-to-board-menu]')).toBeVisible();
});

test('panels stay in the window: upward from a low button, inside the left edge, and a resize closes them', async ({ page }) => {
  // A low button: the Frame inspector docked along the bottom of a short window.
  await page.setViewportSize({ width: 1280, height: 480 });
  const root = await page.locator('[data-dock-root]').boundingBox();
  const status = await page.getByRole('contentinfo').boundingBox();
  const bar = await tile(page, 'Frame inspector').locator('div').first().boundingBox();
  if (!root || !status || !bar) throw new Error('not on screen');
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(root.x + root.width / 2, status.y + status.height / 2, { steps: 12 });
  await page.mouse.up();
  const palette = page.getByRole('button', { name: 'Color of Frame inspector' });
  await palette.click();
  const group = page.getByRole('group', { name: 'Color of Frame inspector' });
  await expect(group).toBeVisible();
  const list = page.locator('[id]', { has: group }).last();
  const button = await palette.boundingBox();
  const low = await list.boundingBox();
  if (!button || !low) throw new Error('not on screen');
  expect(low.y).toBeGreaterThanOrEqual(0);
  expect(low.y + low.height).toBeLessThanOrEqual(480 - 24 + 0.5);
  // No room under it, so it opens upward, ending at the button's top.
  expect(low.y + low.height).toBeLessThanOrEqual(button.y + 0.5);
  await list.getByRole('button', { name: 'Green' }).click();
  await expect(group).toBeHidden();

  // A right-aligned panel by a button near the window's left edge: the sidebar hidden, the Scenes tile made narrow.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: /^Hide sidebar/ }).click();
  const splitter = await page.getByRole('separator', { name: 'Resize Scenes and Storyboard' }).boundingBox();
  const scenes = await tile(page, 'Scenes').boundingBox();
  if (!splitter || !scenes) throw new Error('not on screen');
  await page.mouse.move(splitter.x + splitter.width / 2, splitter.y + splitter.height / 2);
  await page.mouse.down();
  await page.keyboard.down('ControlOrMeta');
  // About 172 px wide: wide enough to keep its palette button (the narrow tile's widths are tested above).
  await page.mouse.move(scenes.x + 176, splitter.y + splitter.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  const scenesPalette = page.getByRole('button', { name: 'Color of Scenes' });
  const near = await scenesPalette.boundingBox();
  if (!near) throw new Error('not on screen');
  // Under the list's width from the edge, so lined up by its right edge it would start off screen.
  expect(near.x + near.width).toBeLessThan(192);
  await scenesPalette.click();
  const left = await page.locator('[id]', { has: page.getByRole('group', { name: 'Color of Scenes' }) }).last().boundingBox();
  expect(left?.x).toBe(0);

  // A resize closes an open menu.
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.getByRole('group', { name: 'Color of Scenes' })).toBeHidden();
  await page.getByRole('button', { name: /^Layout/ }).click();
  await expect(page.getByRole('group', { name: 'Open tile' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('group', { name: 'Open tile' })).toBeHidden();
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

// Kevin, Dec 8: the default side columns widened, so every default workspace's tile titles fit whole beside the palette
// button at the default window size, in English and in Spanish (longer); a department's workspace (Camera) too.
const SECTIONS = {
  en: { nav: 'Sections', names: ['Storyboard', 'Assets', 'Team', 'Setup', 'Production', 'Moodboard'], departments: 'Departments', camera: 'Camera' },
  es: {
    nav: 'Secciones',
    names: ['Storyboard', 'Recursos', 'Equipo', 'Planta', 'Producción', 'Moodboard'],
    departments: 'Departamentos',
    camera: 'Cámara',
  },
} as const;

for (const language of ['en', 'es'] as const) {
  test(`every default workspace’s tile titles show whole beside the palette button (${language})`, async ({ page }) => {
    await page.evaluate(
      ({ key, lang }) => {
        window.localStorage.setItem(key, JSON.stringify({ language: lang, departmentWorkspaces: ['camera'] }));
      },
      { key: SETTINGS_KEY, lang: language },
    );
    await page.reload();
    const { nav, names, departments, camera } = SECTIONS[language];
    const sidebar = page.getByRole('navigation', { name: nav });
    await expect(sidebar).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const buttons = [
      ...names.map((section) => ({ section, button: sidebar.getByRole('button', { name: new RegExp(`^${section}`) }) })),
      { section: camera, button: sidebar.getByRole('list', { name: departments }).getByRole('button', { name: camera, exact: true }) },
    ];
    for (const { section, button } of buttons) {
      await button.click();
      await expect(page.locator('[data-tile-accent-strip]').first()).toBeVisible();
      // Each dock tile: its palette button shown, its title not cut and clear of it (e2e/tileTitles.ts). Fonts first, so
      // a title is never measured in its fallback.
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await expect.poll(() => tileTitleProblems(page), { message: `${language} ${section}` }).toEqual([]);
    }
  });
}
