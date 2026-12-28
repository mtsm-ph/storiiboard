import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';
import { applySettings, closeSettings, openSettings } from './settings';

// A revised script (7.11, Phase 7 decision 17) in the memory build: a script imported, two frames boarded in its scene
// 3, then a revision with one changed scene (a new character), one new scene (a new place) and scene 3 dropped. The
// preview counts them before anything is written; Send to Suggestions puts them in the Suggestions tile; each is
// applied (and, in a second run, Apply the rest takes the adds); the dropped scene and its frames are in the Trash, not
// deleted. Made-up script and people: "Harbor Lights", Mara and Teo.

const DRAFT = `Title: Harbor Lights

INT. TICKET OFFICE - DAWN #1#

MARA
Last run tonight.

EXT. DECK - NIGHT #2#

MARA
Hold on.

INT. ENGINE ROOM - NIGHT #3#

Steam everywhere.
`;

const REVISED = `Title: Harbor Lights

INT. TICKET OFFICE - DAWN #1#

MARA
Last run tonight.

EXT. DECK - NIGHT #2#

MARA
Hold on.

TEO
I've got her.

INT. HARBOR DINER - NIGHT #4#

MARA
Coffee, black.
`;

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const scenesTile = (page: Page) => page.getByRole('region', { name: /^(Scenes|Escenas)$/ });
const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const trashTile = (page: Page) => page.getByRole('region', { name: 'Trash', exact: true });
const tile = (page: Page) => page.locator('[data-suggestions-tile]');
const detail = (page: Page) => tile(page).locator('[data-suggestion-detail]');

async function start(page: Page, scheme: 'light' | 'dark' = 'light'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: 'New project…' }).click();
  await skipOnboarding(page);
}

/** Picks a script in Import script…'s dialog. */
async function choose(page: Page, name: string, text: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await scenesTile(page).getByRole('button', { name: /^(Import script…|Importar guion…)$/ }).click();
  await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
}

/** The draft imported, and two frames boarded in its scene 3. */
async function drafted(page: Page): Promise<void> {
  await choose(page, 'Harbor Lights.fountain', DRAFT);
  const preview = page.getByRole('dialog', { name: /^Import / });
  await preview.getByRole('button', { name: 'Import 3 scenes' }).click();
  await expect(preview).toHaveCount(0);
  await sidebar(page).getByRole('button', { name: /^SC 03/ }).click();
  for (let i = 0; i < 2; i += 1) await board(page).getByRole('button', { name: '+ Frame in SC 03' }).click();
  await expect(board(page).getByRole('list', { name: 'Frames in SC 03' }).locator('[data-shot-id]')).toHaveCount(2);
}

/** The revision's preview, open. */
async function revisionPreview(page: Page) {
  await choose(page, 'Harbor Lights v2.fountain', REVISED);
  const preview = page.getByRole('dialog', { name: /^(Import a revision of|Importar una revisión de) / });
  await expect(preview.locator('[data-testid="script-revision"]')).toBeVisible();
  return preview;
}

async function inTrash(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Layout/ }).click();
  await page.getByRole('button', { name: 'Trash', exact: true }).click();
  await expect(trashTile(page)).toBeVisible();
  await expect(trashTile(page).getByRole('row', { name: /SC 03/ })).toContainText('2 frames');
}

test('a revision: the preview counts it, Suggestions holds it, each applied, the dropped scene in the Trash with its frames', async ({ page }) => {
  await start(page);
  await drafted(page);
  const preview = await revisionPreview(page);
  await expect(preview.locator('[data-testid="script-revision"]')).toContainText('1 changed, 1 new, 1 dropped');
  await expect(preview).toContainText('No longer in the script: SC 03.');
  await expect(preview).toContainText('They go to Suggestions for review: nothing changes on the board until you apply them.');
  await expect(preview).toContainText('To see the board as it was, restore History to just before this step.');
  await preview.getByRole('button', { name: 'Send to Suggestions', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.locator('[data-notice]')).toContainText('Revised script imported: 1 changed, 1 new, 1 dropped.');
  // Nothing changed on the board yet: scene 3 and its frames are there, no scene 4.
  await expect(sidebar(page).getByRole('button', { name: /^SC 03/ })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: /^SC 04/ })).toHaveCount(0);

  const group = tile(page).locator('[data-suggestion-group]');
  await expect(group).toHaveCount(1);
  const rows = group.locator('ol [data-suggestion-item]');
  await expect(rows).toHaveCount(5);
  await expect(rows).toHaveText([/^Add the character TEO/, /^Add the location HARBOR DINER/, /^Change SC 02/, /^Add a scene after SC 02/, /^Move SC 03 .*to the Trash/]);

  // Each applied in turn, one by one.
  for (let i = 0; i < 5; i += 1) {
    await rows.first().click();
    await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.locator('[data-notice]')).toContainText('Applied the suggestion.');
    await expect(rows).toHaveCount(4 - i);
  }
  await expect(sidebar(page).getByRole('button', { name: /^SC 04/ })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: /^SC 03/ })).toHaveCount(0);
  await inTrash(page);
});

test('a revision’s adds by Apply the rest, the change and the trash one by one', async ({ page }) => {
  await start(page);
  await drafted(page);
  const preview = await revisionPreview(page);
  await preview.getByRole('button', { name: 'Send to Suggestions', exact: true }).click();
  const group = tile(page).locator('[data-suggestion-group]');
  const rows = group.locator('ol [data-suggestion-item]');
  await expect(rows).toHaveCount(5);
  await group.getByRole('button', { name: 'Apply the rest', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Apply the rest' });
  await expect(confirm).toContainText('This applies 3 suggestions in this order');
  await confirm.getByRole('button', { name: 'Apply the rest', exact: true }).click();
  await expect(page.locator('[data-notice]')).toContainText('Applied 3 suggestions.');
  await expect(rows).toHaveCount(2);
  for (let i = 0; i < 2; i += 1) {
    await rows.first().click();
    await detail(page).getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(rows).toHaveCount(1 - i);
  }
  await expect(sidebar(page).getByRole('button', { name: /^SC 04/ })).toBeVisible();
  await inTrash(page);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`the revision’s preview passes axe (${scheme})`, async ({ page }) => {
    await start(page, scheme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await drafted(page);
    const preview = await revisionPreview(page);
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    expect((await new AxeBuilder({ page }).withTags(tags).include('dialog[open]').analyze()).violations).toEqual([]);
    await expect(preview).toBeVisible();
  });
}

test('in Spanish: the revision’s preview', async ({ page }) => {
  await start(page);
  await drafted(page);
  const app = await openSettings(page, 'App');
  await app.getByLabel('Language').selectOption('es');
  await applySettings(page);
  await closeSettings(page);
  const preview = await revisionPreview(page);
  await expect(preview.getByRole('heading')).toHaveText('Importar una revisión de Harbor Lights');
  await expect(preview.locator('[data-testid="script-revision"]')).toContainText('Con cambios: 1, nuevas: 1, quitadas: 1');
  await expect(preview).toContainText('Van a Sugerencias para revisarlas: nada cambia en el storyboard hasta que las apliques.');
  await expect(preview).toContainText('Para ver el storyboard como estaba, restaura el Historial al punto justo antes de este paso.');
  await expect(preview).toContainText('Desde Google Docs: Archivo, Descargar, Microsoft Word (.docx), y luego importa ese archivo.');
  await expect(preview.getByRole('button', { name: 'Enviar a Sugerencias', exact: true })).toBeVisible();
});
