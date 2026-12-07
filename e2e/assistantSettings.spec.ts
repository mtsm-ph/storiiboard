import { createHash } from 'node:crypto';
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

// Local HTTP (7.10, Phase 7 decision 15). The memory build keeps the switch's file in localStorage where the desktop
// app's Rust writes mcp-http.json (src/app/mcpHttp.ts), so the test reads exactly what would be on disk.
const HTTP_FILE = 'storiiboard.app-data.mcp-http.json';
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const httpFile = (page: Page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? 'null') as unknown, HTTP_FILE);

test('Local HTTP: on shows a new token once and stores only its hash; New token replaces it; off clears it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fresh(page);
  const panel = await openSettings(page, 'AI assistant');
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
  const http = window.getByRole('tabpanel', { name: 'Asistente de IA', exact: true }).locator('[data-local-http]');
  await expect(http).toContainText('Solo para asistentes en esta computadora');
  await http.getByRole('switch', { name: 'HTTP local' }).click();
  await expect(http).toContainText('Cópialo ahora: no se volverá a mostrar.');
  await expect(http.getByRole('button', { name: 'Nuevo token' })).toBeVisible();
  await closeSettings(page);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`Settings → AI assistant with Local HTTP on passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await fresh(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    const panel = await openSettings(page, 'AI assistant');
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
