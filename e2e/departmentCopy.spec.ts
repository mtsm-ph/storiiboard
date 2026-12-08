import { createHash } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SCHEMA_VERSION } from '../src/core/storage/migrations';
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
  await expect(copy.getByText('The script file itself is never in a department’s copy.', { exact: false })).toBeVisible();
  // Nothing lets anyone choose it, so the window never says "unless chosen" (Kevin, Dec 8).
  await expect(copy).not.toContainText('unless chosen');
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

/**
 * Harbor Lights as Project data (JSON), for Import project data…: Mara (wardrobe, a phone) on day 1, a frame on that day at
 * Pier 9 (a contact) with its own fields, and day 1's issued call sheet. Made by hand, as the import reads any such file.
 */
const AT = '2026-12-07T10:00:00.000Z';
const PDF = Buffer.from('%PDF-1.7 Day 1 call sheet');
const PDF_SHA = createHash('sha256').update(PDF).digest('hex');
type JsonRecord = [string, string, string | null, string, string, null, null, string, string];
const record = (id: string, type: string, parent: string | null, props: Record<string, unknown>): JsonRecord => [id, type, parent, 'a', JSON.stringify(props), null, null, AT, AT];

/** Harbor Lights with every kind of contact the list counts. */
const HARBOR_LIGHTS: readonly JsonRecord[] = [
  record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
  record('loc', 'location', 'p', { name: 'Pier 9', address: '9 Harbor Walk', contact_name: 'Lou', contact_phone: '555-0104' }),
  record('sc1', 'scene', 'p', { number: '1', heading: 'EXT. PIER – NIGHT', location_id: 'loc' }),
  record('s1', 'shot', 'sc1', { number: '1A', shoot_day_id: 'd1', custom: { Owner: 'Ida' } }),
  record('mara', 'person', 'p', { name: 'Mara Vale', departments: ['wardrobe'], phone: '555-0101' }),
  record('d1', 'shoot_day', 'p', { date: '2026-12-14', call_time: '06:00', people_ids: ['mara'] }),
  record('cs1', 'callsheet', 'd1', {}),
  record('i1', 'media', 'cs1', { kind: 'pdf', file: PDF_SHA, mime: 'application/pdf', issue_version: 1, issued_at: AT, source_name: 'Day 1.pdf' }),
];

function harborLightsJson(records: readonly JsonRecord[] = HARBOR_LIGHTS): Buffer {
  const at = AT;
  const pdf = PDF;
  const sha = PDF_SHA;
  const json = {
    format: 'storiiboard-project',
    format_version: 1,
    schema_version: SCHEMA_VERSION,
    app_version: '0.1.0',
    exported_at: at,
    contents: 'project_data',
    tables: {
      meta: {
        columns: ['id', 'key', 'value', 'created_at', 'updated_at'],
        rows: [
          ['m1', 'schema_version', String(SCHEMA_VERSION), at, at],
          ['m2', 'file_id', '10000000-0000-4000-8000-000000000001', at, at],
        ],
      },
      media_files: {
        columns: ['id', 'sha256', 'mime', 'width', 'height', 'byte_size', 'color_space', 'created_at', 'updated_at', 'bytes'],
        rows: [['f1', sha, 'application/pdf', 0, 0, pdf.length, '', at, at, { base64: pdf.toString('base64') }]],
      },
      records: {
        columns: ['id', 'type', 'parent_id', 'sort_key', 'props', 'trashed_at', 'trashed_by', 'created_at', 'updated_at'],
        rows: records,
      },
    },
  };
  return Buffer.from(JSON.stringify(json));
}

test('the list says each thing that goes: a person’s contact, a location’s, custom fields and the issued sheet, in English and in Spanish', async ({ page }) => {
  await start(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import project data…' }).click();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await (await chooser).setFiles({ name: 'Harbor Lights project data.json', mimeType: 'application/json', buffer: harborLightsJson() });
  await expect(sidebar(page).getByRole('button', { name: /^Project: Harbor Lights/ })).toBeVisible();

  await openCopyWindow(page);
  const copy = copyWindow(page);
  await copy.getByRole('switch', { name: 'Wardrobe' }).click();
  const list = copy.locator('[data-department-copy-list]');
  await expect(list.locator('[data-copy-own]')).toHaveText('Own: Wardrobe');
  await expect(list.locator('[data-copy-view-only]')).toHaveText(
    'View only (changes come back refused): 1 scene, 1 frame, 1 location, 1 person, 1 shoot day and 1 issued call sheet',
  );
  await expect(list.locator('[data-copy-contacts]')).toHaveText('The phone, email, notes and custom fields of 1 person, by the call sheets’ rule');
  await expect(list.locator('[data-copy-location-contacts]')).toHaveText('The contact of 1 location on these days');
  await expect(list.locator('[data-copy-own-fields]')).toHaveText('Custom fields of 1 frame or location');
  await expect(list.locator('[data-copy-other-departments]')).toHaveText('Other departments’ boards, notes and ticks: left out');
  await expect(list.locator('[data-copy-issued]')).toHaveText('Issued call sheets go as they were issued, with the phones they printed then.');
  await expect(list.locator('[data-copy-left-out]')).toHaveText('Left out always: History, the Trash, searched addresses, read marks');
  // With the switch on, none of it goes, and the list says so.
  await copy.getByRole('switch', { name: 'Leave out contact details' }).click();
  await expect(list.locator('[data-copy-contacts]')).toHaveText('No phone numbers or emails');
  await expect(list.locator('[data-copy-location-contacts], [data-copy-own-fields], [data-copy-issued]')).toHaveCount(0);

  // In Spanish: the same project, reopened from Recent.
  await page.evaluate((key) => {
    const stored = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
    window.localStorage.setItem(key, JSON.stringify({ ...stored, language: 'es' }));
  }, SETTINGS_KEY);
  await page.reload();
  await page.getByRole('list', { name: 'Proyectos recientes' }).getByRole('button', { name: /^Harbor Lights/ }).first().click();
  await openCopyWindow(page, 'Proyecto', 'Copia de departamento…');
  const es = page.getByRole('dialog', { name: 'Copia de departamento' });
  await es.getByRole('switch', { name: 'Vestuario' }).click();
  await expect(es.locator('[data-copy-contacts]')).toHaveText('El teléfono, el correo, las notas y los campos personalizados de 1 persona, según la regla de las hojas de llamado');
});

/** Imports these records as Harbor Lights and opens Department copy… with Wardrobe picked; resolves to the list. */
async function listFor(page: Page, records: readonly JsonRecord[]) {
  await start(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import project data…' }).click();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await (await chooser).setFiles({ name: 'Harbor Lights project data.json', mimeType: 'application/json', buffer: harborLightsJson(records) });
  await expect(sidebar(page).getByRole('button', { name: /^Project: Harbor Lights/ })).toBeVisible();
  await openCopyWindow(page);
  await copyWindow(page).getByRole('switch', { name: 'Wardrobe' }).click();
  return copyWindow(page).locator('[data-department-copy-list]');
}

test('only a frame’s custom fields go: their line, and never “No phone numbers or emails”', async ({ page }) => {
  const list = await listFor(page, [
    record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
    record('sc1', 'scene', 'p', { number: '1' }),
    record('s1', 'shot', 'sc1', { number: '1A', custom: { Owner: 'Ida' } }),
  ]);
  await expect(list.locator('[data-copy-own-fields]')).toHaveText('Custom fields of 1 frame or location');
  await expect(list.locator('[data-copy-contacts], [data-copy-location-contacts], [data-copy-places]')).toHaveCount(0);
});

test('only a scout photo’s place and time go: their line, and never “No phone numbers or emails”', async ({ page }) => {
  const list = await listFor(page, [
    record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
    record('loc', 'location', 'p', { name: 'Pier 9' }),
    record('ph', 'media', 'loc', { kind: 'image', taken_at: '2026-12-01T16:00:00', gps_latitude: 41.88, gps_longitude: -87.62 }),
  ]);
  await expect(list.locator('[data-copy-places]')).toHaveText('The place and time of 1 scout photo');
  await expect(list.locator('[data-copy-contacts], [data-copy-location-contacts], [data-copy-own-fields]')).toHaveCount(0);
});

test('a phone or an email typed in a note that goes as typed: the list names where, never the value, and never says plain “No phone numbers or emails”', async ({ page }) => {
  const list = await listFor(page, [
    record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
    record('pier', 'location', 'p', { name: 'Harbor Pier', notes: 'Gate guard +1 555 0142 after dark' }),
    record('mill', 'location', 'p', { name: 'Old Mill', notes: 'Keys: gate@harbor.example' }),
    record('shed', 'location', 'p', { name: 'Net shed', notes: 'Low ceiling, 2.4 m.' }),
  ]);
  await copyWindow(page).getByRole('switch', { name: 'Leave out contact details' }).click();
  // In the copy's order: by sort key, then id.
  const line = list.locator('[data-copy-typed-contacts]');
  await expect(line).toHaveText('No phone numbers or emails, except as typed in 2 texts: Old Mill and Harbor Pier');
  await expect(list).not.toContainText('555');
  await expect(list).not.toContainText('gate@harbor.example');
  await expect(list).not.toContainText('Net shed');
  await expect(list.getByText('No phone numbers or emails', { exact: true })).toHaveCount(0);
});

test('the nearest hospital’s phone and texts typed with a phone: one line names both, five places at most', async ({ page }) => {
  const list = await listFor(page, [
    record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
    record('h', 'location', 'p', { name: 'Harbor Pier', hospital_name: 'Bay General', hospital_phone: '555-0111' }),
    ...['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((letter, n) => record(`l${letter}`, 'location', 'p', { name: `Yard ${letter}`, notes: `Gate +1 555 014${String(n)}` })),
  ]);
  await copyWindow(page).getByRole('switch', { name: 'Leave out contact details' }).click();
  await expect(list.locator('[data-copy-contacts]')).toHaveText(
    'No phone numbers or emails, except the nearest hospital’s (1 location) and as typed in 7 texts: Yard A, Yard B, Yard C, Yard D, Yard E and 2 more',
  );
  await expect(list.locator('[data-copy-hospital-phones][data-copy-typed-contacts]')).toHaveCount(1);
  await expect(list).not.toContainText('555');
});

test('an issued call sheet on a copy day goes with the phones it printed: never “No phone numbers or emails”', async ({ page }) => {
  const list = await listFor(page, [
    record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
    record('mara', 'person', 'p', { name: 'Mara Vale', departments: ['wardrobe'] }),
    record('d1', 'shoot_day', 'p', { date: '2026-12-14', call_time: '06:00', people_ids: ['mara'] }),
    record('cs1', 'callsheet', 'd1', {}),
    record('i1', 'media', 'cs1', { kind: 'pdf', file: PDF_SHA, mime: 'application/pdf', issue_version: 1, issued_at: AT, source_name: 'Day 1.pdf' }),
  ]);
  await expect(list.locator('[data-copy-issued]')).toHaveText('Issued call sheets go as they were issued, with the phones they printed then.');
  await expect(list.locator('[data-copy-contacts]')).toHaveCount(0);
  await expect(list).not.toContainText('No phone numbers or emails');
});

test('a hand-typed hospital address with a phone, and untitled places named once with how many', async ({ page }) => {
  const list = await listFor(page, [
    record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
    record('h', 'location', 'p', { name: 'Harbor Pier', hospital_address: '12 Bay Rd, ER desk 555-0111' }),
    ...['x1', 'x2', 'x3'].map((id) => record(id, 'location', 'p', { notes: 'Gate +1 555 0142' })),
  ]);
  await copyWindow(page).getByRole('switch', { name: 'Leave out contact details' }).click();
  await expect(list.locator('[data-copy-contacts]')).toHaveText('No phone numbers or emails, except the nearest hospital’s (1 location) and as typed in 3 texts: untitled (3)');
  await expect(list).not.toContainText('555');
});

test('texts typed with a phone are said beside the other contact lines, never only in place of the plain line', async ({ page }) => {
  const list = await listFor(page, [
    record('p', 'project', null, { title: 'Harbor Lights', state: 'active' }),
    record('pier', 'location', 'p', { name: 'Harbor Pier', notes: 'Gate guard +1 555 0142' }),
    record('sc1', 'scene', 'p', { number: '1' }),
    record('s1', 'shot', 'sc1', { number: '1A', custom: { Owner: 'Ida' } }),
  ]);
  await expect(list.locator('[data-copy-own-fields]')).toHaveText('Custom fields of 1 frame or location');
  await expect(list.locator('[data-copy-typed-contacts]')).toHaveText('Phone numbers or emails as typed in 1 text: Harbor Pier');
  await expect(list).not.toContainText('No phone numbers or emails');
  await expect(list).not.toContainText('555');
});
