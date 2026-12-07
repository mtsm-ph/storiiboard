import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ASSISTANT_TOOLS } from '../src/core/model/assistantTools';
import { skipOnboarding } from './onboarding';
import { applySettings, closeSettings, openSettings } from './settings';

// Settings → AI assistant (7.6, Phase 7 decision 14): every tool of the MCP server's one list with its line, in English
// and Spanish; what the assistant can suggest, from the scope row; that stored contact details are never read; and
// where its change files go. Axe, light and dark. Made-up projects only.

async function fresh(page: Page) {
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
}

test('lists every tool with its line, what the assistant can suggest, and that contact details are never read', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const panel = await openSettings(page, 'AI assistant');
  await expect(panel.locator('[data-assistant-tool]')).toHaveCount(ASSISTANT_TOOLS.length);
  for (const tool of ASSISTANT_TOOLS) await expect(panel.locator(`[data-assistant-tool="${tool.name}"]`)).toContainText(tool.name);
  await expect(panel.locator('[data-assistant-tool="get_plan"]')).toContainText('A setup’s bird’s-eye plan in metres');
  await expect(panel.locator('[data-assistant-tool="suggest_trash"]')).toContainText('Writes a change file suggesting frames, scenes or notes to move to the Trash.');
  // Counted from the list's own propose tools, so a new tool (7.7's suggest_breakdown) can't leave the number behind.
  const proposeTools = ASSISTANT_TOOLS.filter((tool) => tool.kind === 'propose');
  const suggests = panel.getByRole('region', { name: 'Suggests (writes a change file)' });
  await expect(suggests.locator('[data-assistant-tool]')).toHaveCount(proposeTools.length);
  for (const tool of proposeTools) await expect(suggests.locator(`[data-assistant-tool="${tool.name}"]`)).toHaveCount(1);
  await expect(panel.locator('[data-assistant-privacy]')).toContainText(
    'Stored contact details (phone numbers, emails, addresses, parking, coordinates) are never sent to the assistant; the server reads them only to keep them out of what it sends. Sun times worked out from a location’s place are sent. Text people type goes as typed, with phone numbers, emails, coordinates and map links taken out where they can be recognised.',
  );
  await expect(panel).toContainText('“Harbor Lights Suggestions” folder beside the project');
  const scope = panel.locator('[data-assistant-scope]');
  await expect(scope.getByRole('heading', { name: 'What the assistant can suggest' })).toBeVisible();
  await expect(scope).toContainText('Frames: move to the Trash, change, add and reorder.');
});

test('in Spanish: Asistente de IA, its tools and what it can suggest', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const app = await openSettings(page, 'App');
  await app.getByLabel('Language').selectOption('es');
  await applySettings(page);
  const window = page.getByRole('dialog', { name: 'Configuración' });
  await window.getByRole('tab', { name: 'Asistente de IA', exact: true }).click();
  const panel = window.getByRole('tabpanel', { name: 'Asistente de IA', exact: true });
  await expect(panel.locator('[data-assistant-tool]')).toHaveCount(ASSISTANT_TOOLS.length);
  await expect(panel.getByRole('heading', { name: 'Las herramientas del asistente' })).toBeVisible();
  await expect(panel.locator('[data-assistant-tool="suggest_trash"]')).toContainText('Escribe un archivo de cambios que sugiere cuadros, escenas o notas para enviar a la Papelera.');
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('Los datos de contacto guardados (teléfonos, correos, direcciones, estacionamiento, coordenadas) nunca se envían al asistente');
  await expect(panel.locator('[data-assistant-scope]').getByRole('heading', { name: 'Lo que el asistente puede sugerir' })).toBeVisible();
  await closeSettings(page);
});

const undoKey = async (page: Page) => `${(await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta' : 'Control'}+z`;
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test('the project’s "Let the assistant read contact details": off by default, a project edit, undone with ⌘Z (Kevin, Dec 6)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  let panel = await openSettings(page, 'AI assistant');
  const contacts = panel.getByRole('switch', { name: 'Let the assistant read contact details' });
  await expect(contacts).toHaveAttribute('aria-checked', 'false');
  await expect(contacts).toHaveAccessibleDescription(/phone numbers and emails, and locations’ addresses, contacts, parking and coordinates/);
  await expect(contacts).toHaveAccessibleDescription(/For this project only, saved in its file/);
  await contacts.click();
  // At once, never a draft: the privacy line says what is sent now.
  await expect(contacts).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-settings-apply]')).toBeDisabled();
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('This project lets the assistant read its stored contact details (phone numbers, emails, addresses, parking, coordinates)');
  expect((await new AxeBuilder({ page }).withTags(tags).include('[data-assistant-tab]').analyze()).violations).toEqual([]);
  await closeSettings(page);
  await page.keyboard.press(await undoKey(page));
  panel = await openSettings(page, 'AI assistant');
  await expect(panel.getByRole('switch', { name: 'Let the assistant read contact details' })).toHaveAttribute('aria-checked', 'false');
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('Stored contact details (phone numbers, emails, addresses, parking, coordinates) are never sent to the assistant');
  await closeSettings(page);
});

test('in Spanish: the contact switch and its line', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const app = await openSettings(page, 'App');
  await app.getByLabel('Language').selectOption('es');
  await applySettings(page);
  const window = page.getByRole('dialog', { name: 'Configuración' });
  await window.getByRole('tab', { name: 'Asistente de IA', exact: true }).click();
  const panel = window.getByRole('tabpanel', { name: 'Asistente de IA', exact: true });
  const contacts = panel.getByRole('switch', { name: 'Permitir que el asistente lea los datos de contacto' });
  await contacts.click();
  await expect(contacts).toHaveAttribute('aria-checked', 'true');
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('Este proyecto permite que el asistente lea sus datos de contacto guardados');
  await closeSettings(page);
});

test('a person’s "May let the assistant read every department" and a department’s "The assistant may read this department’s files" (Kevin, Dec 6)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const sections = page.getByRole('navigation', { name: 'Sections' });
  // Beside Full view in Cast and crew: off by default, one edit, one undo.
  await sections.getByRole('button', { name: /^Production/ }).click();
  const people = page.getByRole('region', { name: 'Cast and crew', exact: true });
  await people.getByRole('button', { name: '+ New person' }).click();
  await page.keyboard.type('Ana Ruiz');
  await page.keyboard.press('Enter');
  const editor = people.locator('[data-person-editor]');
  const every = editor.getByRole('switch', { name: 'May let the assistant read every department' });
  await expect(every).toHaveAttribute('aria-checked', 'false');
  await expect(every).toHaveAccessibleDescription(/The MCP server can’t, so a department’s files marked not for the assistant stay unread there/);
  await every.click();
  await expect(every).toHaveAttribute('aria-checked', 'true');
  expect((await new AxeBuilder({ page }).withTags(tags).include('[data-person-editor]').analyze()).violations).toEqual([]);
  await page.keyboard.press(await undoKey(page));
  await expect(every).toHaveAttribute('aria-checked', 'false');

  // The department's own view: on by default; off is one edit, said in its line, and one undo brings it back.
  await sections.getByRole('button', { name: /^Storyboard/ }).click();
  await page.getByRole('region', { name: 'Scenes', exact: true }).getByRole('button', { name: '+ New scene' }).click();
  const board = page.getByRole('region', { name: 'Storyboard', exact: true });
  await board.getByRole('button', { name: '+ Frame in SC 01' }).click();
  await board.locator('[data-shot-id]').first().click();
  await page.getByRole('region', { name: 'Frame inspector', exact: true }).getByRole('button', { name: 'Sound: open its workspace' }).click();
  const view = page.getByRole('region', { name: 'Department', exact: true });
  const mayRead = view.getByRole('switch', { name: 'The assistant may read this department’s files' });
  await expect(mayRead).toHaveAttribute('aria-checked', 'true');
  await expect(mayRead).toHaveAccessibleDescription(/An AI assistant may read the files and folders Sound keeps\. Departments don’t keep files and folders yet/);
  await mayRead.click();
  await expect(mayRead).toHaveAttribute('aria-checked', 'false');
  await expect(mayRead).toHaveAccessibleDescription(/An AI assistant may not read the files and folders Sound keeps\./);
  expect((await new AxeBuilder({ page }).withTags(tags).include('[data-department-assistant]').analyze()).violations).toEqual([]);
  await page.keyboard.press(await undoKey(page));
  await expect(mayRead).toHaveAttribute('aria-checked', 'true');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`Settings → AI assistant passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await fresh(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await openSettings(page, 'AI assistant');
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    expect((await new AxeBuilder({ page }).withTags(tags).include('[data-assistant-tab]').analyze()).violations).toEqual([]);
  });
}
