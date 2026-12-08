import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SETTINGS_KEY } from '../src/core/storage/settings';
import { skipOnboarding } from './onboarding';

// A department's copy as a file (D.1) in the memory build: Department copy… in the project menu, Wardrobe picked, the
// list of what will be in the file before it is written, Save copy… (a prompt stands in for the new-project Save
// dialog), then the copy opened as a project of its own: its storyboard, and a History of one step, "Copy made".

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function start(page: Page, language: 'en' | 'es' = 'en') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(
    ([key, lang]) => {
      window.localStorage.clear();
      if (lang === 'es') window.localStorage.setItem(key, JSON.stringify({ language: 'es' }));
    },
    [SETTINGS_KEY, language] as const,
  );
  await page.reload();
}

async function harborLights(page: Page) {
  await start(page);
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
  await sidebar(page).getByRole('button', { name: '+ Add Scene' }).click();
  for (let i = 0; i < 2; i += 1) await board(page).getByRole('button', { name: '+ Frame in SC 01' }).click();
  await expect(board(page).locator('[aria-label="Frames in SC 01"] [data-shot-id]')).toHaveCount(2);
}

async function openCopyWindow(page: Page, menu = 'Project', item = 'Department copy…') {
  await page.getByRole('button', { name: menu, exact: true }).click();
  await page.getByRole('button', { name: item, exact: true }).click();
}

test('Department copy… for Wardrobe lists what goes in, saves a new project, and the copy opens with one History step', async ({ page }) => {
  await harborLights(page);
  await openCopyWindow(page);
  const copy = copyWindow(page);
  await expect(copy).toBeVisible();
  // Nothing picked: nothing to save, and the list says why.
  const save = copy.getByRole('button', { name: 'Save copy…' });
  await expect(save).toBeDisabled();
  await expect(copy.getByText('Pick at least one department.')).toBeVisible();

  await copy.getByRole('switch', { name: 'Wardrobe' }).click();
  await expect(copy.getByRole('switch', { name: 'Wardrobe' })).toHaveAttribute('aria-checked', 'true');
  // The list, written before the file is: Wardrobe as its own, the rest as view only, and what never goes.
  const list = copy.locator('[data-department-copy-list]');
  await expect(list.locator('[data-copy-own]')).toHaveText('Own: Wardrobe');
  await expect(list.locator('[data-copy-view-only]')).toHaveText('View only (changes come back refused): 1 scene and 2 frames');
  await expect(list.locator('[data-copy-contacts]')).toHaveText('No phone numbers or emails');
  await expect(list.locator('[data-copy-other-departments]')).toHaveText('Other departments’ boards, notes and ticks: left out');
  await expect(list.locator('[data-copy-left-out]')).toHaveText('Left out always: History, the Trash, searched addresses, read marks');
  await expect(copy.getByRole('switch', { name: 'Leave out contact details' })).toHaveAttribute('aria-checked', 'false');
  const text = copy.getByRole('switch', { name: 'Leave out dialogue and action' });
  await text.click();
  await expect(text).toHaveAttribute('aria-checked', 'true');
  await expect(copy.getByText('The script file itself is never in a department’s copy unless chosen.', { exact: false })).toBeVisible();
  await expect(list.getByText('No dialogue or action')).toBeVisible();
  // Never "locked" or "protected" (decision 2).
  await expect(copy).not.toContainText(/locked|protected/i);

  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights Wardrobe copy'));
  await save.click();
  await expect(copy).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Exported a copy for Wardrobe to “Harbor Lights Wardrobe copy.sbd”.' })).toBeVisible();

  // Opened as a project of its own.
  await sidebar(page).getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('button', { name: 'All projects…' }).click();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights Wardrobe copy'));
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  await expect(sidebar(page).getByRole('button', { name: /^Project: Harbor Lights/ })).toBeVisible();
  await expect(sidebar(page).getByRole('list', { name: 'Scenes' }).getByRole('button', { name: /^SC 01/ })).toBeVisible();
  await expect(board(page).locator('[aria-label="Frames in SC 01"] [data-shot-id]')).toHaveCount(2);

  await page.getByRole('banner').getByRole('button', { name: 'History', exact: true }).click();
  const steps = page.getByRole('region', { name: 'History', exact: true }).getByRole('list', { name: 'Steps, newest first' }).getByRole('listitem');
  await expect(steps).toHaveCount(1);
  await expect(steps.first()).toContainText('Copy made');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the Department copy window passes axe (${colorScheme})`, async ({ page }) => {
    await harborLights(page);
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await openCopyWindow(page);
    await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
    await expect(copyWindow(page).locator('[data-copy-own]')).toHaveText('Own: Wardrobe');
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const { violations } = await new AxeBuilder({ page }).include('dialog[open]').withTags(TAGS).analyze();
    expect(violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }))).toEqual([]);
  });
}

test('the Department copy window in Spanish', async ({ page }) => {
  await start(page, 'es');
  page.once('dialog', (dialog) => void dialog.accept('El Muelle'));
  await page.getByRole('button', { name: 'Nuevo proyecto…' }).click();
  await page.getByRole('dialog', { name: /^Configurar / }).getByRole('button', { name: 'Saltar' }).click();
  await openCopyWindow(page, 'Proyecto', 'Copia de departamento…');
  const copy = page.getByRole('dialog', { name: 'Copia de departamento' });
  await expect(copy.getByText('Elige al menos un departamento.')).toBeVisible();
  await copy.getByRole('switch', { name: 'Vestuario' }).click();
  await expect(copy.locator('[data-copy-own]')).toHaveText('Propio: Vestuario');
  await expect(copy.locator('[data-copy-other-departments]')).toHaveText('Tableros, notas y marcas de otros departamentos: fuera');
  await expect(copy.locator('[data-copy-left-out]')).toHaveText('Siempre fuera: el Historial, la Papelera, las direcciones buscadas, las marcas de leído');
  await expect(copy.getByRole('switch', { name: 'Dejar fuera los datos de contacto' })).toBeVisible();
  await expect(copy.getByRole('switch', { name: 'Dejar fuera diálogos y acción' })).toBeVisible();
  await expect(copy.getByRole('button', { name: 'Guardar copia…' })).toBeEnabled();
});
