import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { COPIES_SEEN_KEY, SETTINGS_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';

// Opening a department's copy (D.2) in the memory build: Harbor Lights with Mara (wardrobe) and Teo (camera), a
// Wardrobe copy saved through Department copy… (D.1), then opened. On the computer that made it, no sheet. On another
// computer (the seen list cleared, as a computer that never saw it has none), a sheet says what the copy is and asks
// "Who are you?" from Wardrobe's people; picking Mara makes her This is me and opens the Wardrobe workspace. Opened again,
// no sheet: the status bar's tag says what it is for, and says the rest on a press.

/** As another computer would open it: no copy described here yet. Memory files and settings stay. */
const anotherComputer = (page: Page) =>
  page.evaluate((key) => {
    window.localStorage.removeItem(key);
  }, COPIES_SEEN_KEY);

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const people = (page: Page) => page.getByRole('region', { name: 'Cast and crew', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const sheet = (page: Page, title = 'About this copy') => page.getByRole('alertdialog', { name: title });
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const COPY_NAME = 'Harbor Lights Wardrobe copy';

async function addPerson(page: Page, name: string, department: string, role?: string) {
  await people(page).getByRole('button', { name: '+ New person' }).click();
  await expect(people(page).locator('[data-person-editor]').getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  const editor = people(page).locator('[data-person-editor]');
  await expect(editor.getByRole('heading', { name })).toBeVisible();
  await editor.getByRole('button', { name: department, exact: true }).click();
  await expect(editor.getByRole('button', { name: department, exact: true })).toHaveAttribute('aria-pressed', 'true');
  if (role) await editor.getByRole('combobox', { name: 'Role' }).selectOption({ label: role });
}

/** Holds the double-press window at this many ms (a dev build's hook, `__sbSwallowMs`; the installed app uses 500). */
const holdSwallowWindow = (page: Page, ms: number) =>
  page.evaluate((held) => {
    (globalThis as unknown as { __sbSwallowMs?: number }).__sbSwallowMs = held;
  }, ms);

/** Sets This is me on the open project to this id, as Cast and crew's switch would (an id not in the copy included). */
const setSelf = (page: Page, personId: string) =>
  page.evaluate(async (id) => {
    const storeUrl = '/src/app/projectStore.ts';
    const roleUrl = '/src/app/settings/projectRole.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const { setProjectSelf } = (await import(/* @vite-ignore */ roleUrl)) as typeof import('../src/app/settings/projectRole');
    setProjectSelf(projectStore.getState().project?.projectId ?? '', id);
  }, personId);

/** Harbor Lights with Mara and Rosa (wardrobe) and Teo (camera), its Wardrobe copy saved, and the projects screen showing. */
async function wardrobeCopy(page: Page, colorScheme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await addPerson(page, 'Mara Vale', 'Wardrobe', 'Wardrobe');
  await addPerson(page, 'Rosa Paz', 'Wardrobe');
  await addPerson(page, 'Teo Lind', 'Camera');

  await page.getByRole('button', { name: 'Project', exact: true }).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();
  await sidebar(page).getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('button', { name: 'All projects…' }).click();
}

/** Opens the copy from the projects screen. */
async function openCopy(page: Page, open = 'Open…') {
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await page.getByRole('button', { name: open, exact: true }).click();
}

/** Today in the app's own long form, as the sheet writes the day the copy was made. */
const today = (page: Page) =>
  page.evaluate(async () => {
    const url = '/src/core/i18n/index.ts';
    const { formatDate } = (await import(/* @vite-ignore */ url)) as typeof import('../src/core/i18n');
    return formatDate(new Date(), { dateStyle: 'long' });
  });

/** Who "me" is on the open project (This is me, kept on this computer), by id; null for no one. */
const me = (page: Page) =>
  page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const roleUrl = '/src/app/settings/projectRole.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const { projectSelfStore } = (await import(/* @vite-ignore */ roleUrl)) as typeof import('../src/app/settings/projectRole');
    const projectId = projectStore.getState().project?.projectId ?? '';
    return projectSelfStore.getState()[projectId] ?? null;
  });

test('on the computer that made it, the copy opens with no sheet: its tag says what it is', async ({ page }) => {
  await wardrobeCopy(page);
  await openCopy(page);
  const tag = page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' });
  await expect(tag).toBeVisible();
  await expect(tag).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(sheet(page)).toHaveCount(0);
  expect(await me(page)).toBeNull();
});

test('a Wardrobe copy says what it is the first time it opens, Mara picks herself, and opened again its tag says it', async ({ page }) => {
  await wardrobeCopy(page);
  await anotherComputer(page);
  await openCopy(page);

  // The sheet: Harbor Lights, Wardrobe, the day; Wardrobe's people only (Mara, Rosa), and Someone else, which has focus.
  const first = sheet(page);
  await expect(first).toBeVisible();
  await expect(first.getByRole('button', { name: 'Someone else' })).toBeFocused();
  await expect(first.locator('[data-copy-what]')).toHaveText(`A copy of Harbor Lights for Wardrobe, made ${await today(page)}.`);
  await expect(first).toContainText('It holds what these departments work from. Changes you send back are checked against what these departments may change.');
  const who = first.getByRole('list', { name: 'Who are you?' });
  await expect(who.getByRole('button')).toHaveCount(3);
  await expect(who.getByRole('button').nth(0)).toHaveAccessibleName('Mara Vale, Wardrobe');
  await expect(who.getByRole('button').nth(1)).toHaveAccessibleName('Rosa Paz');
  await expect(who.getByRole('button').nth(2)).toHaveAccessibleName('Someone else');
  await expect(first).not.toContainText('Teo Lind');
  const mara = await who.getByRole('button', { name: 'Mara Vale, Wardrobe' }).getAttribute('data-copy-person');
  const rosa = await who.getByRole('button', { name: 'Rosa Paz' }).getAttribute('data-copy-person');
  expect(mara).toBeTruthy();
  expect(rosa).toBeTruthy();

  // Picking Mara: This is me is Mara on this project, and the Wardrobe workspace is open and in the sidebar.
  await who.getByRole('button', { name: 'Mara Vale, Wardrobe' }).click();
  await expect(first).toHaveCount(0);
  await expect.poll(() => me(page)).toBe(mara);
  await expect(page.getByRole('region', { name: 'Wardrobe workspace' })).toBeVisible();
  await expect(sidebar(page).getByRole('list', { name: 'Departments' }).getByRole('button', { name: 'Wardrobe' })).toHaveAttribute('aria-current', 'page');
  // In Cast and crew, This is me is on for Mara, as its own switch would set it.
  await sidebar(page).getByRole('button', { name: /^Production/ }).click();
  await people(page).locator(`[data-person-id="${mara ?? ''}"]`).click();
  await expect(people(page).locator('[data-person-editor]').getByRole('button', { name: 'This is me' })).toHaveAttribute('aria-pressed', 'true');

  // Opened again: no sheet; the status bar's tag says what the copy is for, and a press says the rest, read-only.
  await page.reload();
  await openCopy(page);
  const tag = page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' });
  await expect(tag).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await tag.click();
  const about = sheet(page);
  await expect(about.locator('[data-copy-what]')).toHaveText(`A copy of Harbor Lights for Wardrobe, made ${await today(page)}.`);
  await expect(about.getByRole('list', { name: 'Who are you?' })).toHaveCount(0);
  await about.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(about).toHaveCount(0);
  await expect(tag).toBeFocused();
  // Mara is still This is me: the description changes nothing.
  expect(await me(page)).toBe(mara);

  // Described again on a computer where This is me already names Mara: who you are, OK (with focus) and Change who I
  // am…, no "Who are you?". Changing lists the people and asks before changing anyone (Cancel first, with focus), since
  // it changes the project too.
  await anotherComputer(page);
  await page.reload();
  await openCopy(page);
  const again = sheet(page);
  await expect(again).toBeVisible();
  await expect(again.locator('[data-copy-you]')).toHaveText('You are Mara Vale here.');
  await expect(again.getByRole('button', { name: 'OK', exact: true })).toBeFocused();
  await expect(again.getByRole('list', { name: 'Who are you?' })).toHaveCount(0);
  await again.getByRole('button', { name: 'Change who I am…' }).click();
  await expect(again.getByRole('button', { name: 'Someone else' })).toBeFocused();
  const list = again.getByRole('list', { name: 'Who are you?' });
  await list.getByRole('button', { name: 'Rosa Paz' }).click();
  const change = page.getByRole('alertdialog', { name: 'Change who I am' });
  await expect(change).toContainText(
    'You are Mara Vale in Harbor Lights on this computer. Change to Rosa Paz? It changes who you are in Harbor Lights itself too, wherever it opens on this computer.',
  );
  await expect(change.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await change.getByRole('button', { name: 'Cancel' }).click();
  await expect(change).toHaveCount(0);
  await expect(again).toBeVisible();
  // Still Mara: Cancel changed nothing, though Rosa was picked.
  expect(await me(page)).toBe(mara);

  // The second press of a double click, a real one, right as the question opens, never answers and never takes focus
  // (M2, round 4's L1): the question stays up and Cancel keeps focus, so a reflex Enter answers Cancel.
  await list.getByRole('button', { name: 'Rosa Paz' }).click();
  await expect(change).toBeVisible();
  await expect(change.getByRole('button', { name: 'Cancel' })).toBeFocused();
  // The window held open (a dev build's test hook, src/ui/doublePress.ts), so a slow runner can't race the 500 ms.
  await holdSwallowWindow(page, 60_000);
  await change.getByRole('button', { name: 'Change', exact: true }).hover();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(change).toBeVisible();
  await expect(change.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(await me(page)).toBe(mara);
  // From the keyboard (a click with detail 0): Tab to Change, Enter.
  await page.keyboard.press('Tab');
  await expect(change.getByRole('button', { name: 'Change', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(change).toHaveCount(0);
  await expect(again).toHaveCount(0);
  await expect.poll(() => me(page)).toBe(rosa);
  await expect(page.getByRole('region', { name: 'Wardrobe workspace' })).toBeVisible();

  // Picking the person you already are asks nothing: the sheet closes and their department opens (L-c).
  await anotherComputer(page);
  await page.reload();
  await openCopy(page);
  await expect(sheet(page).locator('[data-copy-you]')).toHaveText('You are Rosa Paz here.');
  await sheet(page).getByRole('button', { name: 'Change who I am…' }).click();
  await sheet(page).getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Rosa Paz' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(change).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Wardrobe workspace' })).toBeVisible();
  expect(await me(page)).toBe(rosa);
});

test('the project closed while the change question is up: answering Change sets no one and opens nothing (L4)', async ({ page }) => {
  await wardrobeCopy(page);
  await openCopy(page);
  await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' })).toBeVisible();
  await setSelf(page, 'ida-added-later');
  await anotherComputer(page);
  await page.reload();
  await openCopy(page);
  const first = sheet(page);
  await first.getByRole('button', { name: 'Change who I am…' }).click();
  await first.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Mara Vale, Wardrobe' }).click();
  const change = page.getByRole('alertdialog', { name: 'Change who I am' });
  await expect(change).toBeVisible();
  // Closed underneath the question, as a switch or a close from elsewhere would.
  const projectId = await page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const id = projectStore.getState().project?.projectId ?? '';
    await projectStore.getState().close();
    return id;
  });
  expect(projectId).not.toBe('');
  await expect(first).toHaveCount(0);
  await change.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(change).toHaveCount(0);
  const self = await page.evaluate(async (id) => {
    const roleUrl = '/src/app/settings/projectRole.ts';
    const { projectSelfStore } = (await import(/* @vite-ignore */ roleUrl)) as typeof import('../src/app/settings/projectRole');
    return projectSelfStore.getState()[id] ?? null;
  }, projectId);
  expect(self).toBe('ida-added-later');
  await expect(page.getByRole('region', { name: 'Wardrobe workspace' })).toHaveCount(0);
  await expect(sidebar(page).getByRole('list', { name: 'Departments' })).toHaveCount(0);
});

test('This is me naming someone not in the copy: the sheet says someone else is you, and a pick is asked first (M1)', async ({ page }) => {
  await wardrobeCopy(page);
  // On this computer This is me names someone the copy doesn't hold (added to the project after the copy was made).
  await openCopy(page);
  await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' })).toBeVisible();
  await setSelf(page, 'ida-added-later');
  await anotherComputer(page);
  await page.reload();
  await openCopy(page);
  const first = sheet(page);
  await expect(first.locator('[data-copy-you]')).toHaveText('You’re someone this copy doesn’t list.');
  await expect(first.getByRole('button', { name: 'OK', exact: true })).toBeFocused();
  await expect(first.getByRole('list', { name: 'Who are you?' })).toHaveCount(0);
  await first.getByRole('button', { name: 'Change who I am…' }).click();
  const maraButton = first.getByRole('list', { name: 'Who are you?' }).getByRole('button', { name: 'Mara Vale, Wardrobe' });
  const mara = await maraButton.getAttribute('data-copy-person');
  await maraButton.click();
  const change = page.getByRole('alertdialog', { name: 'Change who I am' });
  await expect(change).toContainText(
    'On this computer you’re someone this copy doesn’t list in Harbor Lights. Change to Mara Vale? It changes who you are in Harbor Lights itself too, wherever it opens on this computer.',
  );
  expect(await me(page)).toBe('ida-added-later');
  // Past the window (held at 0 here, as if 500 ms had gone by), even a real double press answers: only the tail of the
  // double click that opened the question is swallowed, never a deliberate press later.
  await holdSwallowWindow(page, 0);
  await change.getByRole('button', { name: 'Change', exact: true }).hover();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(change).toHaveCount(0);
  await expect.poll(() => me(page)).toBe(mara);
  await expect(page.getByRole('region', { name: 'Wardrobe workspace' })).toBeVisible();
});

test('Escape on the sheet is Someone else: no one is picked, and the sheet doesn’t show again', async ({ page }) => {
  await wardrobeCopy(page);
  await anotherComputer(page);
  await openCopy(page);
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  expect(await me(page)).toBeNull();
  await expect(sidebar(page).getByRole('list', { name: 'Departments' })).toHaveCount(0);
  await page.reload();
  await openCopy(page);
  await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' })).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the copy’s sheet passes axe (${colorScheme})`, async ({ page }) => {
    await wardrobeCopy(page, colorScheme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await anotherComputer(page);
    await openCopy(page);
    await expect(sheet(page).getByRole('list', { name: 'Who are you?' }).getByRole('button')).toHaveCount(3);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const { violations } = await new AxeBuilder({ page }).include('dialog[open]').withTags(TAGS).analyze();
    expect(violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }))).toEqual([]);
  });

  test(`the copy’s sheet with someone already set passes axe (${colorScheme})`, async ({ page }) => {
    await wardrobeCopy(page, colorScheme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await openCopy(page);
    await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' })).toBeVisible();
    await setSelf(page, 'ida-added-later');
    await anotherComputer(page);
    await page.reload();
    await openCopy(page);
    await expect(sheet(page).locator('[data-copy-you]')).toHaveText('You’re someone this copy doesn’t list.');
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const { violations } = await new AxeBuilder({ page }).include('dialog[open]').withTags(TAGS).analyze();
    expect(violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }))).toEqual([]);
  });

  test(`the copy’s read-only description passes axe (${colorScheme})`, async ({ page }) => {
    await wardrobeCopy(page, colorScheme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await openCopy(page);
    await page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' }).click();
    await expect(sheet(page).getByRole('button', { name: 'OK', exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const { violations } = await new AxeBuilder({ page }).include('dialog[open]').withTags(TAGS).analyze();
    expect(violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }))).toEqual([]);
  });
}

test('the copy’s sheet and tag in Spanish', async ({ page }) => {
  await wardrobeCopy(page);
  await anotherComputer(page);
  // Another computer, in Spanish: the copy opens for the first time there.
  await page.evaluate((key) => {
    const stored = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
    window.localStorage.setItem(key, JSON.stringify({ ...stored, language: 'es' }));
  }, SETTINGS_KEY);
  await page.reload();
  await openCopy(page, 'Abrir…');
  const first = sheet(page, 'Sobre esta copia');
  await expect(first.locator('[data-copy-what]')).toHaveText(`Una copia de Harbor Lights para Vestuario, hecha el ${await today(page)}.`);
  await expect(first).toContainText('Contiene aquello con lo que trabajan estos departamentos.');
  const who = first.getByRole('list', { name: '¿Quién eres?' }).getByRole('button');
  await expect(who).toHaveCount(3);
  await expect(who.nth(0)).toHaveAccessibleName('Mara Vale, Vestuario');
  await expect(who.nth(1)).toHaveAccessibleName('Rosa Paz');
  await expect(who.nth(2)).toHaveAccessibleName('Otra persona');
  await first.getByRole('button', { name: 'Otra persona' }).click();
  await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copia para Vestuario' })).toBeVisible();
});
