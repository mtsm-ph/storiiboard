import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { skipOnboarding } from './onboarding';

// Files kept beside the project (D.7 part 3b) in the memory build, as far as a page with no Rust can go. A beside file
// is a record pointing at a file on disk, and only the desktop app's Rust reaches one: here the record is put in through
// the project's own store (as an Add of a 1.2 GB file would make it), its row reads "Not checked: Relink…" (the memory
// build reaches no file) with no Open, no reveal and no Save a copy, and the Department copy… window lists it off by
// default; a Wardrobe copy saved with it unticked opens with its row reading "Not in this copy". What only the desktop
// covers: adding one by its path, "Not found", Relink by the Open dialog, Save a copy through Rust, and a ticked file
// copied into `<Copy name> Files/` (src-tauri/src/beside.rs and video.rs have those tests). Made-up project: Harbor
// Lights.

const COPY_NAME = 'Harbor Lights Wardrobe copy';
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const assets = (page: Page) => page.getByRole('region', { name: 'Assets', exact: true });
const copyWindow = (page: Page) => page.getByRole('dialog', { name: 'Department copy' });
const row = (page: Page) => assets(page).locator('[data-attachment="fittings"]');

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
  // The record an Add of Wardrobe fittings.mov (1.2 GB) inside the project's folder makes, shared with every department.
  await page.evaluate(async () => {
    const url = '/src/app/projectStore.ts';
    const { projectStore } = (await import(/* @vite-ignore */ url)) as typeof import('../src/app/projectStore');
    const projectId = projectStore.getState().project?.projectId ?? '';
    await projectStore.getState().apply([
      {
        kind: 'create',
        record: {
          id: 'fittings',
          type: 'media',
          parentId: projectId,
          sortKey: 'a',
          props: {
            kind: 'file',
            source_name: 'Wardrobe fittings.mov',
            source_path: 'Wardrobe/Wardrobe fittings.mov',
            byte_size: 1288490189,
            mime: 'video/quicktime',
            sharing: 'everybody',
          },
        },
      },
    ]);
  });
  await sidebar(page).getByRole('button', { name: /^Assets/ }).click();
});

test('a beside file’s row reads "Not checked: Relink…", with no Open, reveal or Save a copy', async ({ page }) => {
  await expect(row(page)).toContainText('Wardrobe fittings.mov');
  await expect(row(page).locator('[data-file-not-checked]')).toHaveText('Not checked:');
  const relink = row(page).getByRole('button', { name: 'Relink…, Wardrobe fittings.mov' });
  await expect(relink).toBeVisible();
  await expect(row(page).getByRole('button', { name: /^Open/ })).toHaveCount(0);
  await expect(row(page).getByRole('button', { name: /^Save a copy/ })).toHaveCount(0);
  await expect(row(page).getByRole('button', { name: /Show in/ })).toHaveCount(0);
  // Reached by keyboard.
  await relink.focus();
  await expect(relink).toBeFocused();
  const results = await new AxeBuilder({ page }).include('[data-attachment="fittings"]').analyze();
  expect(results.violations).toEqual([]);
});

test('the Department copy… window lists it off; a copy saved without it reads "Not in this copy"', async ({ page }) => {
  await page.getByRole('button', { name: 'Project', exact: true }).click();
  await page.getByRole('button', { name: 'Department copy…', exact: true }).click();
  await expect(copyWindow(page).locator('[data-copy-beside]')).toHaveCount(0);
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  const beside = copyWindow(page).locator('[data-copy-beside]');
  await expect(beside).toContainText('Files kept beside the project');
  const tick = beside.getByRole('switch', { name: 'Wardrobe fittings.mov, 1.2 GB' });
  await expect(tick).toHaveAttribute('aria-checked', 'false');
  // Where it stands, read with its switch: the memory build reaches no file, so not checked.
  await expect(beside.locator('[data-copy-beside-state]')).toHaveText('Not checked');
  const results = await new AxeBuilder({ page }).include('[data-copy-beside]').analyze();
  expect(results.violations).toEqual([]);

  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await copyWindow(page).getByRole('button', { name: 'Save copy…' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Exported a copy for Wardrobe to “${COPY_NAME}.sbd”.` })).toBeVisible();

  // The copy, opened: the record went with its name and size, and no path.
  await sidebar(page).getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('button', { name: 'All projects…' }).click();
  page.once('dialog', (dialog) => void dialog.accept(COPY_NAME));
  await page.getByRole('button', { name: 'Open…', exact: true }).click();
  await expect(page.getByRole('contentinfo').getByRole('button', { name: 'Copy for Wardrobe' })).toBeVisible();
  await sidebar(page).getByRole('button', { name: /^Assets/ }).click();
  await expect(row(page).locator('[data-file-not-in-copy]')).toHaveText('Not in this copy');
  await expect(row(page).getByRole('button', { name: /^Relink/ })).toHaveCount(0);
});
