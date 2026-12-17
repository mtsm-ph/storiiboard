import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// A trusted copy (D.5b) in the memory build: Harbor Lights makes a Wardrobe copy, trusts it in the Department copy…
// window, and brings in a file from it holding one clean change (Wardrobe's Working on it on the frame) and one outside
// the scope (the scene's name): the first is applied in the bring-in's own step, the second waits for review, and the
// notice says both. One ⌘Z takes the whole file back; Stop trusting takes the trust away. The file is signed in the page
// with the copy's key, as the copy's Send my changes… signs one. Made-up project and people only.

const board = (page: Page) => page.getByRole('region', { name: 'Storyboard', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const projectMenu = (page: Page) => page.getByRole('button', { name: 'Project', exact: true });
const notice = (page: Page) => page.locator('[data-notice]');
const copies = (page: Page) => copyWindow(page).getByRole('list', { name: 'Copies of this project' });
const COPY_NAME = 'Harbor Lights Wardrobe copy';

async function openCopyWindow(page: Page) {
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await expect(copyWindow(page)).toBeVisible();
}

/** The project's copy-made suggestions' statuses, and the frame's Wardrobe entry, as the store has them. */
async function state(page: Page): Promise<{ statuses: unknown[]; working: unknown }> {
  return page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const records = Object.values(projectStore.getState().records);
    const statuses = records
      .filter((r) => r.type === 'suggestion' && r.props.source === 'copy')
      .sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1))
      .map((r) => r.props.status);
    const frame = records.find((r) => r.type === 'shot');
    const status = frame?.props.department_status as Record<string, Record<string, unknown>> | undefined;
    return { statuses, working: status?.wardrobe?.working ?? null };
  });
}

test('Harbor Lights trusts its Wardrobe copy: a clean change applies as it comes in, the rest waits, and ⌘Z takes it back', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const undo = (await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta+z' : 'Control+z';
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
  await expect(board(page).locator('[data-shot-id]')).toHaveCount(1);

  // The Wardrobe copy.
  await openCopyWindow(page);
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();

  // Trust it: the window says what that means first.
  await openCopyWindow(page);
  const row = copies(page).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Trust this copy…' }).click();
  const question = page.getByRole('alertdialog', { name: 'Trust the Wardrobe copy?' });
  await expect(question).toContainText('Anyone who holds this copy, or an update or a backup of it');
  await expect(question).toContainText('An update keeps the copy’s trust. Changes already waiting aren’t applied by it.');
  await question.getByRole('button', { name: 'Trust this copy' }).click();
  await expect(row).toHaveAttribute('data-copy-trusted', '');
  await expect(row.locator('[data-copy-trust-state]')).toHaveText('Trusted');
  await expect(notice(page)).toContainText('Trusted the Wardrobe copy.');
  await copyWindow(page).getByRole('button', { name: 'Cancel' }).click();

  // A file from the copy, signed with its key: Wardrobe's tick on the frame, and the scene's name (no department's).
  const text = await page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const signedUrl = '/src/core/storage/signedChangeFile.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const { writeSignedChangeFile } = (await import(/* @vite-ignore */ signedUrl)) as typeof import('../src/core/storage/signedChangeFile');
    const project = projectStore.getState().project;
    if (!project) throw new Error('No project.');
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const listed = (JSON.parse(String(row?.value)) as { copies: { copy_id: string; key: string }[] }).copies[0];
    if (!listed) throw new Error('No copy.');
    const records = Object.values(projectStore.getState().records);
    const frame = records.find((r) => r.type === 'shot');
    const scene = records.find((r) => r.type === 'scene');
    if (!frame || !scene) throw new Error('No frame.');
    const at = new Date().toISOString();
    const group = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
    return writeSignedChangeFile(
      {
        id: crypto.randomUUID(),
        projectId: project.projectId,
        projectName: 'Harbor Lights',
        copyId: listed.copy_id,
        createdAt: at,
        sender: { name: 'Mara Vale' },
        changes: [
          {
            group: group(1),
            at,
            author: 'Mara Vale',
            ops: [{ kind: 'update', target: { id: frame.id, type: 'shot', label: '1A', updated_at: at }, data: { props: { department_status: { wardrobe: { working: true } } }, before: { department_status: {} } } }],
          },
          {
            group: group(2),
            at,
            author: 'Mara Vale',
            ops: [{ kind: 'update', target: { id: scene.id, type: 'scene', label: 'SC 01', updated_at: at }, data: { props: { name: 'PIER' }, before: { name: null } } }],
          },
        ],
      },
      listed.key,
    );
  });

  const chooser = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooser).setFiles({ name: 'Harbor Lights Wardrobe changes.sbdchanges', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(notice(page)).toContainText('Brought in 2 changes from the Wardrobe copy: 1 applied, 1 to review.');
  await expect.poll(() => state(page)).toEqual({ statuses: ['approved', 'pending'], working: true });

  // One ⌘Z takes the whole file back.
  await board(page).locator('[data-shot-id]').first().click();
  await page.keyboard.press(undo);
  await expect.poll(() => state(page)).toEqual({ statuses: [], working: null });

  // Stop trusting: asked, then the list no longer marks it.
  await openCopyWindow(page);
  await row.getByRole('button', { name: 'Stop trusting' }).click();
  await page.getByRole('alertdialog', { name: 'Stop trusting the Wardrobe copy?' }).getByRole('button', { name: 'Stop trusting' }).click();
  await expect(row).not.toHaveAttribute('data-copy-trusted', '');
  await expect(row.getByRole('button', { name: 'Trust this copy…' })).toBeVisible();
  await expect(notice(page)).toContainText('Stopped trusting the Wardrobe copy.');
});

// D.5b's redo words (Kevin, Dec 13): bringing back an undone trusted bring-in still applies it, and once the copy is no
// longer trusted, the step and its notice say so. Stop trusting is a step of its own, which clears ⌘⇧Z's stack, so the
// History tile's Bring back is how it comes back.
test('Harbor Lights brings back a trusted bring-in after Stop trusting: the step and the notice say the copy is no longer trusted', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const undo = (await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta+z' : 'Control+z';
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
  await expect(board(page).locator('[data-shot-id]')).toHaveCount(1);

  await openCopyWindow(page);
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();
  await openCopyWindow(page);
  const row = copies(page).getByRole('listitem');
  await row.getByRole('button', { name: 'Trust this copy…' }).click();
  await page.getByRole('alertdialog', { name: 'Trust the Wardrobe copy?' }).getByRole('button', { name: 'Trust this copy' }).click();
  await expect(row).toHaveAttribute('data-copy-trusted', '');
  await copyWindow(page).getByRole('button', { name: 'Cancel' }).click();

  // A file from the copy, signed with its key: Wardrobe's tick on the frame (applied) and the scene's name (to review).
  const text = await page.evaluate(async () => {
    const storeUrl = '/src/app/projectStore.ts';
    const signedUrl = '/src/core/storage/signedChangeFile.ts';
    const { projectStore } = (await import(/* @vite-ignore */ storeUrl)) as typeof import('../src/app/projectStore');
    const { writeSignedChangeFile } = (await import(/* @vite-ignore */ signedUrl)) as typeof import('../src/core/storage/signedChangeFile');
    const project = projectStore.getState().project;
    if (!project) throw new Error('No project.');
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const listed = (JSON.parse(String(row?.value)) as { copies: { copy_id: string; key: string }[] }).copies[0];
    if (!listed) throw new Error('No copy.');
    const records = Object.values(projectStore.getState().records);
    const frame = records.find((r) => r.type === 'shot');
    const scene = records.find((r) => r.type === 'scene');
    if (!frame || !scene) throw new Error('No frame.');
    const at = new Date().toISOString();
    const group = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
    return writeSignedChangeFile(
      {
        id: crypto.randomUUID(),
        projectId: project.projectId,
        projectName: 'Harbor Lights',
        copyId: listed.copy_id,
        createdAt: at,
        sender: { name: 'Mara Vale' },
        changes: [
          {
            group: group(1),
            at,
            author: 'Mara Vale',
            ops: [{ kind: 'update', target: { id: frame.id, type: 'shot', label: '1A', updated_at: at }, data: { props: { department_status: { wardrobe: { working: true } } }, before: { department_status: {} } } }],
          },
          {
            group: group(2),
            at,
            author: 'Mara Vale',
            ops: [{ kind: 'update', target: { id: scene.id, type: 'scene', label: 'SC 01', updated_at: at }, data: { props: { name: 'PIER' }, before: { name: null } } }],
          },
        ],
      },
      listed.key,
    );
  });
  const chooser = page.waitForEvent('filechooser');
  await projectMenu(page).click();
  await page.getByRole('button', { name: 'Import changes…', exact: true }).click();
  await (await chooser).setFiles({ name: 'Harbor Lights Wardrobe changes.sbdchanges', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(notice(page)).toContainText('Brought in 2 changes from the Wardrobe copy: 1 applied, 1 to review.');

  // Undone, then no longer trusted.
  await board(page).locator('[data-shot-id]').first().click();
  await page.keyboard.press(undo);
  await expect.poll(() => state(page)).toEqual({ statuses: [], working: null });
  await openCopyWindow(page);
  await row.getByRole('button', { name: 'Stop trusting' }).click();
  await page.getByRole('alertdialog', { name: 'Stop trusting the Wardrobe copy?' }).getByRole('button', { name: 'Stop trusting' }).click();
  await expect(row).not.toHaveAttribute('data-copy-trusted', '');
  await copyWindow(page).getByRole('button', { name: 'Cancel' }).click();

  // Brought back from History: applied again, as the person's own step, and said.
  await page.getByRole('banner').getByRole('button', { name: 'History', exact: true }).click();
  const history = page.getByRole('region', { name: 'History', exact: true });
  await history.getByRole('button', { name: 'Bring back what was undone' }).click();
  await expect.poll(() => state(page)).toEqual({ statuses: ['approved', 'pending'], working: true });
  await expect(notice(page)).toContainText('The Wardrobe copy is no longer trusted.');
  await expect(history.getByRole('list', { name: 'Steps, newest first' }).getByRole('listitem').first()).toContainText(
    'Brought back: Brought in 2 changes from the Wardrobe copy: 1 applied, 1 to review (this copy was no longer trusted)',
  );
});
