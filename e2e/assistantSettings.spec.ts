import { createHash } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ASSISTANT_TOOLS } from '../src/core/model/assistantTools';
import { skipOnboarding } from './onboarding';
import { applySettings, closeSettings, openSettings } from './settings';

// Settings → AI assistant (7.6, Phase 7 decision 14): every tool of the MCP server's one list with its line, in English
// and Spanish; what the assistant can suggest, from the scope row; that stored contact details are read only
// when the project's own switch, Let the assistant read contact details, allows it; and where its change files go. Axe, light and dark. Made-up projects only.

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
  // D.8: a frame's department notes go out with it (Kevin, Dec 12).
  await expect(panel.locator('[data-assistant-tool="list_shots"]')).toContainText('gear and each department’s notes.');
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
  await expect(panel.locator('[data-assistant-tool="list_shots"]')).toContainText('equipamiento y las notas de cada departamento.');
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('Los datos de contacto guardados (teléfonos, correos, direcciones, estacionamiento, coordenadas) nunca se envían al asistente');
  await expect(panel.locator('[data-assistant-scope]').getByRole('heading', { name: 'Lo que el asistente puede sugerir' })).toBeVisible();
  await closeSettings(page);
});

const undoKey = async (page: Page) => `${(await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta' : 'Control'}+z`;
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** The app's own question before the switch goes on (Kevin, Dec 7), never the system's box. */
const contactsQuestion = (page: Page) => page.getByRole('alertdialog', { name: 'Let the assistant read contact details?' });
/** The project record as the page holds it, so a question answered no can be seen to have written nothing. */
const projectRecord = (page: Page) =>
  page.evaluate(async () => {
    const url = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ url)) as typeof import('../src/app/projectStore');
    const { project, records, canUndo } = projectStore.getState();
    return { record: JSON.stringify(records[project?.projectId ?? ''] ?? null), canUndo };
  });

test('the project’s "Let the assistant read contact details": off by default, a project edit, undone with ⌘Z (Kevin, Dec 6)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  let panel = await openSettings(page, 'AI assistant');
  const contacts = panel.getByRole('switch', { name: 'Let the assistant read contact details' });
  await expect(contacts).toHaveAttribute('aria-checked', 'false');
  await expect(contacts).toHaveAccessibleDescription(/phone numbers and emails, and locations’ addresses, contacts, parking and coordinates/);
  await expect(contacts).toHaveAccessibleDescription(/For this project only, saved in its file/);
  await contacts.click();
  await contactsQuestion(page).getByRole('button', { name: 'Let it read them' }).click();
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
  await page.getByRole('alertdialog', { name: '¿Permitir que el asistente lea los datos de contacto?' }).getByRole('button', { name: 'Permitir', exact: true }).click();
  await expect(contacts).toHaveAttribute('aria-checked', 'true');
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('Este proyecto permite que el asistente lea sus datos de contacto guardados');
  await closeSettings(page);
});

test('turning contact details on asks first, Cancel focused; Enter, Escape, Close and Cancel write nothing (Kevin, Dec 7)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const panel = await openSettings(page, 'AI assistant');
  const contacts = panel.getByRole('switch', { name: 'Let the assistant read contact details' });
  const before = await projectRecord(page);
  const question = contactsQuestion(page);
  const cancel = question.getByRole('button', { name: 'Cancel', exact: true });
  const asks = async () => {
    await contacts.click();
    await expect(question).toBeVisible();
    await expect(cancel).toBeFocused();
  };

  await asks();
  await expect(question).toHaveAccessibleDescription(
    'The assistant will be sent the phone numbers and emails of the people in this project; the addresses, contacts, parking and coordinates of its locations (the nearest hospital’s too); and the client’s and the company’s contact details. Whatever it reads goes to the assistant’s maker. This is saved in this project’s file, so it holds for anyone who opens the file with an assistant, on any computer.',
  );
  // Cancel is drawn first, then the action.
  await expect(question.locator('[data-window-body] button')).toHaveText(['Cancel', 'Let it read them']);
  // Enter on the focused Cancel.
  await page.keyboard.press('Enter');
  await expect(question).toHaveCount(0);
  await expect(contacts).toHaveAttribute('aria-checked', 'false');

  await asks();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  // Escape closes the question only: Settings stays open.
  await expect(contacts).toHaveAttribute('aria-checked', 'false');

  await asks();
  await question.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(contacts).toHaveAttribute('aria-checked', 'false');

  await asks();
  await cancel.click();
  await expect(question).toHaveCount(0);
  await expect(contacts).toHaveAttribute('aria-checked', 'false');
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('Stored contact details (phone numbers, emails, addresses, parking, coordinates) are never sent to the assistant');
  // Nothing was written: the project record and the undo stack are as they were.
  expect(await projectRecord(page)).toEqual(before);
  await closeSettings(page);
});

test('the question’s action turns contact details on; off asks nothing; ⌘Z steps back through both (Kevin, Dec 7)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  let panel = await openSettings(page, 'AI assistant');
  let contacts = panel.getByRole('switch', { name: 'Let the assistant read contact details' });
  await contacts.click();
  await contactsQuestion(page).getByRole('button', { name: 'Let it read them' }).click();
  await expect(contactsQuestion(page)).toHaveCount(0);
  await expect(contacts).toHaveAttribute('aria-checked', 'true');
  await expect(panel.locator('[data-assistant-privacy]')).toContainText('This project lets the assistant read its stored contact details');
  // Off at once, without a question.
  await contacts.click();
  await expect(contacts).toHaveAttribute('aria-checked', 'false');
  await expect(contactsQuestion(page)).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await closeSettings(page);
  // ⌘Z undoes the off, then the on: each one project edit.
  await page.keyboard.press(await undoKey(page));
  panel = await openSettings(page, 'AI assistant');
  contacts = panel.getByRole('switch', { name: 'Let the assistant read contact details' });
  await expect(contacts).toHaveAttribute('aria-checked', 'true');
  await closeSettings(page);
  await page.keyboard.press(await undoKey(page));
  panel = await openSettings(page, 'AI assistant');
  await expect(panel.getByRole('switch', { name: 'Let the assistant read contact details' })).toHaveAttribute('aria-checked', 'false');
  await closeSettings(page);
});

test('in Spanish: the question before contact details go on', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const app = await openSettings(page, 'App');
  await app.getByLabel('Language').selectOption('es');
  await applySettings(page);
  const window = page.getByRole('dialog', { name: 'Configuración' });
  await window.getByRole('tab', { name: 'Asistente de IA', exact: true }).click();
  const panel = window.getByRole('tabpanel', { name: 'Asistente de IA', exact: true });
  await panel.getByRole('switch', { name: 'Permitir que el asistente lea los datos de contacto' }).click();
  const question = page.getByRole('alertdialog', { name: '¿Permitir que el asistente lea los datos de contacto?' });
  await expect(question).toHaveAccessibleDescription(
    'Se enviarán al asistente los teléfonos y correos de las personas de este proyecto; las direcciones, contactos, estacionamiento y coordenadas de sus locaciones (también los del hospital más cercano), y el contacto del cliente y de la productora. Todo lo que lee llega a la empresa que hizo el asistente. Queda guardado en el archivo de este proyecto, así que vale para cualquiera que abra el archivo con un asistente, en cualquier computadora.',
  );
  await expect(question.locator('[data-window-body] button')).toHaveText(['Cancelar', 'Permitir']);
  await expect(question.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
  await question.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(panel.getByRole('switch', { name: 'Permitir que el asistente lea los datos de contacto' })).toHaveAttribute('aria-checked', 'false');
  await closeSettings(page);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the question before contact details go on passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await fresh(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    const panel = await openSettings(page, 'AI assistant');
    await panel.getByRole('switch', { name: 'Let the assistant read contact details' }).click();
    await expect(contactsQuestion(page)).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(tags).include('[role="alertdialog"]').analyze()).violations).toEqual([]);
  });
}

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
  const mayRead = view.getByRole('switch', { name: 'The assistant may read this department’s files and notes' });
  await expect(mayRead).toHaveAttribute('aria-checked', 'true');
  await expect(mayRead).toHaveAccessibleDescription(/An AI assistant may read the files and folders Sound keeps, and its notes on frames\. This takes effect at once: the assistant’s server leaves them out of every answer\./);
  await mayRead.click();
  await expect(mayRead).toHaveAttribute('aria-checked', 'false');
  await expect(mayRead).toHaveAccessibleDescription(/An AI assistant may not read the files and folders Sound keeps, nor its notes on frames\./);
  expect((await new AxeBuilder({ page }).withTags(tags).include('[data-department-assistant]').analyze()).violations).toEqual([]);
  await page.keyboard.press(await undoKey(page));
  await expect(mayRead).toHaveAttribute('aria-checked', 'true');

  // D.8 (Kevin, Dec 12): the switch covers the department's notes on frames too, and says so in Spanish as well.
  const app = await openSettings(page, 'App');
  await app.getByLabel('Language').selectOption('es');
  await applySettings(page);
  await closeSettings(page);
  const switchEs = page.locator('[data-department-assistant="sound"]');
  await expect(switchEs).toHaveAccessibleName('El asistente puede leer los archivos y las notas de este departamento');
  await expect(switchEs).toHaveAccessibleDescription(
    'Un asistente de IA puede leer los archivos y carpetas que guarda Sonido, y sus notas en los cuadros. Tiene efecto de inmediato: el servidor del asistente los deja fuera de cada respuesta.',
  );
  await switchEs.click();
  await expect(switchEs).toHaveAccessibleDescription(/^Un asistente de IA no puede leer los archivos y carpetas que guarda Sonido, ni sus notas en los cuadros\./);
});

// Local HTTP (7.10, Phase 7 decision 15). The memory build keeps the switch's file in localStorage where the desktop
// app's Rust writes mcp-http.json (src/app/mcpHttp.ts), so the test reads exactly what would be on disk.
const HTTP_FILE = 'storiiboard.app-data.mcp-http.json';
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const httpFile = (page: Page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? 'null') as unknown, HTTP_FILE);

test('Local HTTP: on shows a new token once and stores only its hash; New token replaces it; off clears it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const panel = await openSettings(page, 'AI assistant');
  await panel.getByRole('button', { name: 'Advanced' }).click();
  const http = panel.locator('[data-local-http]');
  const toggle = http.getByRole('switch', { name: 'Local HTTP' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(http).toContainText('For assistants on this computer only');
  // A port picked at random (round 2: never a fixed default), from 20000 to 32767 (round 3: below every dynamic range).
  await expect(http.getByLabel('Port')).toHaveValue(/^[23]\d{4}$/);
  const port = Number(await http.getByLabel('Port').inputValue());
  expect(port).toBeGreaterThanOrEqual(20000);
  expect(port).toBeLessThanOrEqual(32767);
  expect(await httpFile(page)).toBeNull();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const shown = http.locator('[data-local-http-token]');
  await expect(shown).toHaveText(/^[A-Za-z0-9_-]{43}$/);
  const token = (await shown.textContent()) ?? '';
  await expect(http).toContainText('Copy it now: it won’t be shown again.');
  await expect(http.locator('[data-local-http-clipboard]')).toHaveText('Clear it from clipboard history after pasting.');
  await expect(http.locator('[data-local-http-url]')).toHaveText(`http://127.0.0.1:${String(port)}/mcp`);
  await expect(http.locator('[data-local-http-off-when-stopped]')).toHaveText(
    'The token goes to whatever answers at this address, so switch Local HTTP off when the server isn’t running.',
  );
  // Quoted (round 3: double quotes on Windows, single elsewhere), and the path shown only when every character is in the
  // safe set, so nothing in a project's path runs where the command is pasted.
  await expect(http.locator('[data-local-http-command]')).toContainText(/node mcp\/dist\/server\.js --http (["'])[^"']+\1$/);
  await expect(http.locator('[data-local-http-path-unsafe]')).toHaveCount(0);
  await expect(http.getByLabel('Port')).toBeDisabled();
  expect(await httpFile(page)).toEqual({ on: true, port, token_sha256: sha256(token) });
  // The token itself is nowhere the page keeps anything.
  const kept = await page.evaluate(() => Object.keys(window.localStorage).map((key) => `${key}=${window.localStorage.getItem(key) ?? ''}`));
  expect(kept.join('\n')).not.toContain(token);

  await http.getByRole('button', { name: 'New token' }).click();
  await expect(shown).not.toHaveText(token);
  const second = (await shown.textContent()) ?? '';
  expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // A new token comes with a new port, picked at random, shown in the address and the field.
  const secondPort = Number(await http.getByLabel('Port').inputValue());
  expect(secondPort).toBeGreaterThanOrEqual(20000);
  expect(secondPort).toBeLessThanOrEqual(32767);
  await expect(http.locator('[data-local-http-url]')).toHaveText(`http://127.0.0.1:${String(secondPort)}/mcp`);
  expect(await httpFile(page)).toEqual({ on: true, port: secondPort, token_sha256: sha256(second) });

  // Settings closed and opened again: still on, the token not shown again.
  await closeSettings(page);
  const again = (await openSettings(page, 'AI assistant')).locator('[data-local-http]');
  await expect(again.getByRole('switch', { name: 'Local HTTP' })).toHaveAttribute('aria-checked', 'true');
  await expect(again.locator('[data-local-http-token]')).toHaveCount(0);
  await expect(again).toContainText('The token was shown once, when Local HTTP was switched on.');

  await again.getByRole('switch', { name: 'Local HTTP' }).click();
  await expect(again.getByRole('switch', { name: 'Local HTTP' })).toHaveAttribute('aria-checked', 'false');
  expect(await httpFile(page)).toEqual({ on: false });
  await expect(again.locator('[data-local-http-on]')).toHaveCount(0);

  // A port out of range is refused in words, and nothing is written.
  await again.getByLabel('Port').fill('80');
  await again.getByRole('switch', { name: 'Local HTTP' }).click();
  await expect(again.getByRole('alert')).toHaveText('The port must be a whole number from 1024 to 65535.');
  expect(await httpFile(page)).toEqual({ on: false });
  await again.getByLabel('Port').fill('48000');
  await again.getByRole('switch', { name: 'Local HTTP' }).click();
  await expect(again.locator('[data-local-http-url]')).toHaveText('http://127.0.0.1:48000/mcp');
  await closeSettings(page);
});

test('Local HTTP in Spanish: HTTP local, its token and its words', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const app = await openSettings(page, 'App');
  await app.getByLabel('Language').selectOption('es');
  await applySettings(page);
  const window = page.getByRole('dialog', { name: 'Configuración' });
  await window.getByRole('tab', { name: 'Asistente de IA', exact: true }).click();
  await window.getByRole('tabpanel', { name: 'Asistente de IA', exact: true }).getByRole('button', { name: 'Avanzado' }).click();
  const http = window.getByRole('tabpanel', { name: 'Asistente de IA', exact: true }).locator('[data-local-http]');
  await expect(http).toContainText('Solo para asistentes en esta computadora');
  await http.getByRole('switch', { name: 'HTTP local' }).click();
  await expect(http).toContainText('Cópialo ahora: no se volverá a mostrar.');
  await expect(http.getByRole('button', { name: 'Nuevo token' })).toBeVisible();
  await closeSettings(page);
});

test('Local HTTP sits under Advanced: closed at first while off, open at first once it is on (Kevin, Dec 12)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  let panel = await openSettings(page, 'AI assistant');
  const advanced = panel.getByRole('button', { name: 'Advanced' });
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByRole('switch', { name: 'Local HTTP' })).toBeHidden();
  await advanced.click();
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await panel.getByRole('switch', { name: 'Local HTTP' }).click();
  await expect(panel.getByRole('switch', { name: 'Local HTTP' })).toHaveAttribute('aria-checked', 'true');
  // Folded away and back, the token just shown is still there.
  await advanced.click();
  await expect(panel.locator('[data-local-http-token]')).toBeHidden();
  await advanced.click();
  await expect(panel.locator('[data-local-http-token]')).toBeVisible();
  await closeSettings(page);
  panel = await openSettings(page, 'AI assistant');
  await expect(panel.getByRole('button', { name: 'Advanced' })).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('switch', { name: 'Local HTTP' })).toBeVisible();
  await closeSettings(page);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`Settings → AI assistant with Local HTTP on passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await fresh(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    const panel = await openSettings(page, 'AI assistant');
    await panel.getByRole('button', { name: 'Advanced' }).click();
    await panel.getByRole('switch', { name: 'Local HTTP' }).click();
    await expect(panel.locator('[data-local-http-token]')).toBeVisible();
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    expect((await new AxeBuilder({ page }).withTags(tags).include('[data-assistant-tab]').analyze()).violations).toEqual([]);
  });
}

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
