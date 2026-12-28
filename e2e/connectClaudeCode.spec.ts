import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';
import { applySettings, openSettings, settingsWindow } from './settings';

// Connect Claude Code (Kevin, Dec 8 and Dec 12): the window with the command for the open project, from the sidebar's
// foot (mouse and keyboard) and from Settings → AI assistant. The memory build says where the server is through a
// localStorage stand-in (src/app/mcpServer.ts), so a test can put it anywhere. The page is a Mac's here, so the command
// is written for zsh and bash on every system the suite runs on: on Windows the memory project's path (/memory/…)
// isn't absolute, and would get JSON. Made-up projects only.

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
test.use({ userAgent: MAC_UA });

const SERVER_KEY = 'storiiboard.app-data.mcp-server-path';
const MAC_SERVER = '/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs';
const PROJECT = '/memory/Harbor Lights.sbd';

test.beforeEach(async ({ page, context, browserName }) => {
  // Chromium asks; WebKit lets a click write to the clipboard as Safari does.
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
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

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const entry = (page: Page) => sidebar(page).getByRole('button', { name: 'Connect Claude Code', exact: true });
const connectWindow = (page: Page) => page.getByRole('dialog', { name: 'Connect Claude Code' });

/** The server's name as the window shows it, checked for its form. */
async function shownServer(page: Page): Promise<string> {
  const section = connectWindow(page).locator('[data-connect-server]');
  const name = (await section.getAttribute('data-connect-server')) ?? '';
  expect(name).toMatch(/^storiiboard-harbor-light-[0-9a-f]{8}$/);
  return name;
}

test('from the sidebar with the mouse: the project, the exact command, Copy puts exactly it on the clipboard, focus back', async ({ page, browserName }) => {
  await entry(page).click();
  const dialog = connectWindow(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-connect-name]')).toHaveText('Harbor Lights');
  await expect(dialog.locator('[data-connect-project]')).toContainText('For another project, open it and come back here.');
  await expect(dialog).toContainText('You need Claude Code and Node 22.16 or later on this computer.');
  await expect(dialog.getByText('Paste this in Terminal, once')).toBeVisible();
  const name = await shownServer(page);
  const add = `claude mcp add --scope user ${name} -- node '${MAC_SERVER}' '${PROJECT}'`;
  await expect(dialog.locator('[data-connect-text="command"]')).toHaveText(add);
  await expect(dialog).toContainText(`Then open Claude Code and type /mcp: it’s listed as ${name}.`);
  await expect(dialog.locator('[data-connect-text="remove"]')).toHaveText(`claude mcp remove --scope user ${name}`);
  await expect(dialog.locator('[data-assistant-tool]').first()).toBeVisible();

  const copy = dialog.locator('[data-connect-copy="command"]');
  await copy.click();
  await expect(copy).toHaveText('Copied');
  await expect(dialog.locator('[data-connect-copied="command"]')).toHaveText('Copied');
  if (browserName === 'chromium') expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(add);
  // Only the one copied says so.
  await expect(dialog.locator('[data-connect-copy="remove"]')).toHaveText('Copy');

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(entry(page)).toBeFocused();
});

test('a clipboard that refuses: the command is selected and has the focus, so the keyboard copies it', async ({ page, browserName }) => {
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
  });
  await entry(page).click();
  const dialog = connectWindow(page);
  const command = dialog.locator('[data-connect-text="command"]');
  await dialog.locator('[data-connect-copy="command"]').press('Enter');
  await expect(dialog.locator('[data-connect-copied="command"]')).toHaveText('It couldn’t be copied. It’s selected now: press ⌘C to copy it.');
  await expect(command).toBeFocused();
  const add = (await command.textContent()) ?? '';
  expect(add).toMatch(/^claude mcp add /);
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(add);
  // The keys themselves, where the test can read what was copied.
  if (browserName === 'chromium') {
    await page.keyboard.press('ControlOrMeta+C');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(add);
  }
  // Tab goes on from the text, inside the window.
  await page.keyboard.press('Tab');
  await expect(dialog.locator('[data-connect-copy="command"]')).toBeFocused();
});

test('from the keyboard: the arrow keys reach it above Web version, Enter opens, Escape gives focus back', async ({ page }) => {
  const web = sidebar(page).getByRole('button', { name: /^Web version/ });
  await web.focus();
  await page.keyboard.press('ArrowUp');
  await expect(entry(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(web).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(connectWindow(page)).toBeVisible();
  await expect(connectWindow(page).locator('[data-connect-project]')).toContainText('Harbor Lights');
  await page.keyboard.press('Escape');
  await expect(connectWindow(page)).toHaveCount(0);
  await expect(entry(page)).toBeFocused();
});

test('from Settings → AI assistant, and back to it from the window', async ({ page }) => {
  const panel = await openSettings(page, 'AI assistant');
  const button = panel.getByRole('button', { name: 'Connect Claude Code…' });
  await button.click();
  await expect(connectWindow(page)).toBeVisible();
  await expect(connectWindow(page).locator('[data-connect-text="command"]')).toContainText(`'${PROJECT}'`);
  await page.keyboard.press('Escape');
  await expect(connectWindow(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(settingsWindow(page)).toHaveCount(0);

  // The window's own button opens Settings at AI assistant.
  await entry(page).click();
  await connectWindow(page).getByRole('button', { name: 'AI assistant settings' }).click();
  await expect(connectWindow(page)).toHaveCount(0);
  await expect(settingsWindow(page).getByRole('tab', { name: 'AI assistant', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('a server path that isn’t plain gets JSON for .mcp.json; one a Mac takes away gets its line', async ({ page, browserName }) => {
  const odd = '/Applications/Storiiboard;1.app/Contents/Resources/mcp/server.mjs';
  await page.evaluate(([key, path]) => {
    window.localStorage.setItem(key, path);
  }, [SERVER_KEY, odd] as const);
  await entry(page).click();
  const dialog = connectWindow(page);
  await expect(dialog.locator('[data-connect-state="json"]')).toBeVisible();
  await expect(dialog).toContainText('can’t go into a command safely');
  const name = await shownServer(page);
  const json = (await dialog.locator('[data-connect-text="json"]').textContent()) ?? '';
  expect(json).not.toContain(';');
  expect(JSON.parse(json)).toEqual({ mcpServers: { [name]: { command: 'node', args: [odd, PROJECT] } } });
  await expect(dialog.locator('[data-connect-text="remove"]')).toHaveText(`claude mcp remove --scope project ${name}`);
  await expect(dialog.locator('[data-connect-text="command"]')).toHaveCount(0);
  await dialog.locator('[data-connect-copy="json"]').click();
  await expect(dialog.locator('[data-connect-copy="json"]')).toHaveText('Copied');
  // Windows' clipboard hands text back with its own line ends (CRLF): the same JSON.
  if (browserName === 'chromium') expect((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n')).toBe(json);
  await page.keyboard.press('Escape');

  await page.evaluate((key) => {
    window.localStorage.setItem(key, '/private/var/folders/ab/T/AppTranslocation/0A1B2C3D/d/Storiiboard.app/Contents/Resources/mcp/server.mjs');
  }, SERVER_KEY);
  await entry(page).click();
  await expect(dialog.locator('[data-connect-state="moved"]')).toHaveText(
    'Your Mac is running Storiiboard from a temporary place. Move Storiiboard to the Applications folder, open it from there and come back.',
  );
  await expect(dialog.locator('[data-connect-text]')).toHaveCount(0);
});

test('in Spanish', async ({ page }) => {
  const app = await openSettings(page, 'App');
  await app.getByLabel('Language').selectOption('es');
  await applySettings(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-tab]')).toHaveCount(0);
  // The sidebar's own name is in Spanish now: the entry by its mark.
  await page.locator('[data-sidebar-connect]').click();
  const dialog = page.getByRole('dialog', { name: 'Conectar Claude Code' });
  await expect(dialog).toContainText('Claude Code puede leer este proyecto y sugerir cambios.');
  await expect(dialog.locator('[data-connect-name]')).toHaveText('Harbor Lights');
  await expect(dialog.locator('[data-connect-project]')).toContainText('Para otro proyecto, ábrelo y vuelve aquí.');
  await expect(dialog).toContainText('Pega esto en Terminal, una vez');
  await expect(dialog.getByRole('button', { name: 'Obtener Node (nodejs.org)' })).toBeVisible();
  await expect(dialog.locator('[data-connect-copy="command"]')).toHaveText('Copiar');
  await expect(dialog).toContainText('Para quitarlo');
  await expect(dialog.getByRole('button', { name: 'Ajustes del asistente de IA' })).toBeVisible();
});

for (const scheme of ['light', 'dark'] as const) {
  test(`passes axe (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await entry(page).click();
    await expect(connectWindow(page).locator('[data-connect-text="command"]')).toBeVisible();
    await connectWindow(page).locator('[data-connect-copy="command"]').click();
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    const { violations } = await new AxeBuilder({ page }).withTags(tags).include('dialog[open]').analyze();
    expect(violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }))).toEqual([]);
  });
}
