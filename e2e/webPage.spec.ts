import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { skipOnboarding } from './onboarding';

// Export as a web page in the memory build: Harbor Lights made through the app's own store (two days sharing a
// setup, two locations, cast and crew with phones, a hospital, a frame with a picture, one with a sketch, one empty, a
// plan with an underlay, a company with a logo), exported through the Export window, then the file opened by file:// in
// a new page of the same browser: no request but the document, no console error or warning, no page error, no policy
// violation, no dialog; contents links by keyboard, the bundled fonts, the pictures; axe in the default theme and a
// generated one, light and dark; a phone's width; print; contacts left out and kept; a hostile project; the stored
// pictures' own bytes never in the page; and one day holding nothing of the other.

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Each stored picture holds its own marker in a PNG text chunk: none may reach the page. */
const MARKERS = { frame: 'MARKER-WEB-FRAME-BYTES', logo: 'MARKER-WEB-LOGO-BYTES', underlay: 'MARKER-WEB-UNDERLAY-BYTES' } as const;

// -- A PNG with a text chunk ---------------------------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
/** A 4 by 4 PNG of one colour, holding `marker` in a tEXt chunk when one is given. */
function markedPng(marker: string | null, rgb: readonly [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(4, 0);
  header.writeUInt32BE(4, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = [0, ...Array.from({ length: 4 }, () => rgb).flat()];
  const pixels = Uint8Array.from(Array.from({ length: 4 }, () => row).flat());
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(marker === null ? [] : [chunk('tEXt', Buffer.from(`Comment\u0000${marker}`, 'latin1'))]),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', new Uint8Array()),
  ]);
}

// -- Harbor Lights through the app's own store ---------------------------------------------------------------------------

async function start(page: Page, language: 'en' | 'es' = 'en') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?files=memory');
  await page.evaluate((lang) => {
    window.localStorage.clear();
    if (lang === 'es') window.localStorage.setItem('storiiboard.settings', JSON.stringify({ language: 'es' }));
  }, language);
  await page.reload();
  page.once('dialog', (dialog) => void dialog.accept('Harbor Lights'));
  await page.getByRole('button', { name: language === 'es' ? 'Nuevo proyecto…' : 'New project…' }).click();
  if (language === 'es') await page.getByRole('dialog', { name: /^Configurar / }).getByRole('button', { name: 'Saltar' }).click();
  else await skipOnboarding(page);
}

interface FillOptions {
  /** Words put in every typed field the page prints (the hostile project); plain words otherwise. */
  typed?: string;
  /** A generated theme's accent, light or dark. */
  theme?: { accent: string; mode: 'light' | 'dark' };
}

const COLOURS = { frame: [40, 90, 160], logo: [200, 80, 40], underlay: [120, 160, 90] } as const;

async function fill(page: Page, options: FillOptions = {}) {
  // Stored clean, as the app stores a picture (it refuses one holding more than a picture); markStoredPictures then puts
  // each marker in the stored bytes, as an old or hand-made file could hold them.
  const pictures = { frame: markedPng(null, COLOURS.frame), logo: markedPng(null, COLOURS.logo), underlay: markedPng(null, COLOURS.underlay) };
  const stored = Object.fromEntries(Object.entries(pictures).map(([name, bytes]) => [name, { base64: bytes.toString('base64'), sha: createHash('sha256').update(bytes).digest('hex') }]));
  await page.evaluate(
    async ({ stored, typed, theme }) => {
      // Paths in variables, so TypeScript leaves them to Vite's dev server.
      const urls = ['/src/app/projectStore.ts', '/src/core/model/plan.ts', '/src/core/model/planCamera.ts', '/src/features/birdseye/plan/planItems.ts', '/src/ui/theme/generator/generate.ts', '/src/ui/theme/projectTheme.ts'] as const;
      const [{ projectStore }, plan, camera, items, generate, projectTheme] = await Promise.all([
        import(/* @vite-ignore */ urls[0]) as Promise<typeof import('../src/app/projectStore')>,
        import(/* @vite-ignore */ urls[1]) as Promise<typeof import('../src/core/model/plan')>,
        import(/* @vite-ignore */ urls[2]) as Promise<typeof import('../src/core/model/planCamera')>,
        import(/* @vite-ignore */ urls[3]) as Promise<typeof import('../src/features/birdseye/plan/planItems')>,
        import(/* @vite-ignore */ urls[4]) as Promise<typeof import('../src/ui/theme/generator/generate')>,
        import(/* @vite-ignore */ urls[5]) as Promise<typeof import('../src/ui/theme/projectTheme')>,
      ]);
      const state = () => projectStore.getState();
      const open = state().project;
      if (!open) throw new Error('no project open');
      const p = open.projectId;
      const now = new Date().toISOString();
      for (const { base64, sha } of Object.values(stored)) {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        await open.file.tx([
          {
            sql: `INSERT INTO media_files (id, sha256, mime, width, height, byte_size, color_space, created_at, updated_at, bytes) VALUES (?, ?, 'image/png', 4, 4, ?, 'srgb', ?, ?, ?)`,
            params: [crypto.randomUUID(), sha, bytes.length, now, now, bytes],
          },
        ]);
      }
      const word = (plain: string) => typed ?? plain;
      const make = (id: string, type: string, parentId: string, props: Record<string, unknown>, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
      const changes = [
        {
          kind: 'update' as const,
          id: p,
          set: {
            title: word('Harbor Lights'),
            company: { profile_id: 'harbor', name: 'Harbor Films', logo_id: 'logo' },
            ...(theme ? { theme: projectTheme.themeProp(generate.themeFor(theme.accent), { source: 'manual', mode: theme.mode, imageId: null, candidates: [] }) } : {}),
          },
        },
        make('logo', 'media', p, { kind: 'image', role: 'company_logo', file: stored.logo?.sha, mime: 'image/png', width: 4, height: 4 }),
        make('pier', 'location', p, {
          name: word('Pier 9'),
          address: word('9 Harbor Walk'),
          parking: word('Lot B'),
          power: word('2 × 20 A'),
          latitude: 40.7003,
          longitude: -74.0121,
          time_zone: 'America/New_York',
          country_code: 'US',
          hospital_name: word('Bay General'),
          hospital_address: word('3 Bay Road'),
          hospital_phone: typed ?? '555-0111',
          contact_name: word('Lou'),
          contact_phone: typed ?? '555-0104',
        }),
        make('shed', 'location', p, { name: word('Boat shed'), address: word('2 Slip Lane'), contact_name: word('Ida'), contact_phone: typed ?? '555-0105' }, 'b'),
        make('robin', 'person', p, { name: word('Robin Vale'), role: 'dp', title: word('DP'), departments: ['camera'], phone: typed ?? '555-0101', email: typed ?? 'robin@harbor.example' }),
        make('teo', 'person', p, { name: word('Teo'), departments: ['grip-electric'], phone: typed ?? '555-0102', contact_on_sheet: true }, 'b'),
        make('mara', 'person', p, { name: word('Mara'), departments: ['cast'], phone: typed ?? '555-0103' }, 'c'),
        make('ana', 'character', p, { name: word('Ana'), cast_id: 'mara' }),
        make('d1', 'shoot_day', p, { date: '2026-12-14', call_time: '07:00', wrap_time: '19:00', people_ids: ['robin', 'mara', 'teo'] }),
        make('d2', 'shoot_day', p, { date: '2026-12-15', call_time: '06:30', wrap_time: '18:00', people_ids: ['robin', 'teo'] }, 'b'),
        make('cs1', 'callsheet', 'd1', { notes: word('Bring layers.'), safety_notes: word('Watch the pier edge.') }),
        make('cs2', 'callsheet', 'd2', { notes: word('Dawn fog on the slip.') }),
        make('sc1', 'scene', p, { number: typed ?? '1', name: word('Pier'), int_ext: 'EXT', day_night: 'NIGHT', location_id: 'pier', character_ids: ['ana'] }),
        make('sc2', 'scene', p, { number: typed ?? '2', name: word('Diner'), int_ext: 'INT', day_night: 'DAY', location_id: 'shed' }, 'b'),
        make('su1', 'setup', 'sc1', { name: word('Wide side') }),
        make('s1', 'shot', 'sc1', { number: typed ?? '1A', size: 'WS', lens_mm: 35, status: 'need', action: word('Ana walks the pier.'), dialogue: word('Where were you?'), media_id: 'pic1', shoot_day_id: 'd1', setup_id: 'su1' }),
        make('pic1', 'media', 's1', { kind: 'image', file: stored.frame?.sha, mime: 'image/png', width: 4, height: 4 }),
        make('s2', 'shot', 'sc1', { number: typed ?? '1B', size: 'CU', status: 'need', shoot_day_id: 'd1', setup_id: 'su1' }, 'b'),
        make('st1', 'stroke', 's2', { tool: 'pen', points: [0.1, 0.1, 0.5, 0.5, 0.9, 0.2], width: 0.01 }),
        make('s3', 'shot', 'sc1', { number: typed ?? '1C', size: 'MCU', status: 'need', action: word('Harbor gulls at dawn.'), shoot_day_id: 'd2', setup_id: 'su1' }, 'c'),
        make('s4', 'shot', 'sc2', { number: typed ?? '2A', size: 'MS', status: 'need', action: word('Ben waits.'), shoot_day_id: 'd2' }),
        make('n1', 'note', 'sc1', { text: word('A note on the board.') }, 'd'),
        make('body1', 'gear_item', p, { name: 'Sony FX3', kind: 'camera_body', camera_letter: 'A', sensor_mode: 'Full frame 16:9', sensor_width_mm: 35.6, sensor_height_mm: 20 }),
      ];
      await state().apply(changes as never);
      // The plan, by the app's own edits: a room with walls and an underlay, a camera on the FX3 shooting the setup's frames.
      const records = () => state().records;
      await state().apply(plan.startRoomChanges(records(), p, 'sc1', 'room1'));
      await state().apply(items.drawWallsChanges(records(), 'sc1', [{ x: -300, y: -200 }, { x: 300, y: -200 }]).changes);
      await state().apply([
        make('underlay1', 'plan_item', 'room1', { kind: 'underlay', media_id: 'underlayPic', x: -5, y: -4, width: 10, height: 8, rotation: 0 }, 'u'),
        make('underlayPic', 'media', 'underlay1', { kind: 'image', file: stored.underlay?.sha, mime: 'image/png', width: 4, height: 4 }),
      ] as never);
      await state().apply(items.placeIconChanges(records(), { sceneId: 'sc1', setupId: 'su1' }, 'camera/camera', { x: 0, y: 1 }, 'cam1', 'plan1'));
      await state().apply(camera.cameraBodyChanges(records(), 'cam1', 'body1'));
      for (const shot of ['s1', 's2', 's3']) await state().apply(camera.assignFrameChanges(records(), shot, 'cam1'));
    },
    { stored, typed: options.typed ?? null, theme: options.theme ?? null },
  );
}

/**
 * Puts a marker in each stored picture's own bytes (a PNG text chunk), under the same sha256: straight into the memory
 * build's saved file (src/core/storage/memoryDriver.ts), since the app itself never stores such bytes; then a reload and
 * a reopen. The page's pictures are drawn from these bytes by the app's real drawing.
 */
async function markStoredPictures(page: Page) {
  const key = 'storiiboard.memory-files';
  const saved = JSON.parse((await page.evaluate((k) => window.localStorage.getItem(k), key)) ?? '{}') as Record<string, string>;
  const path = Object.keys(saved).find((p) => p.endsWith('/Harbor Lights.sbd'));
  if (!path) throw new Error('no Harbor Lights.sbd in the memory build');
  const { default: initSqlJs } = await import('sql.js');
  const wasm = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm');
  const SQL = await initSqlJs({ locateFile: () => wasm });
  const db = new SQL.Database(Buffer.from(saved[path] ?? '', 'base64'));
  for (const name of ['frame', 'logo', 'underlay'] as const) {
    const clean = markedPng(null, COLOURS[name]);
    const sha = createHash('sha256').update(clean).digest('hex');
    const marked = markedPng(MARKERS[name], COLOURS[name]);
    db.run('UPDATE media_files SET bytes = ?, byte_size = ? WHERE sha256 = ?', [marked, marked.length, sha]);
    const count = db.prepare('SELECT count(*) AS n FROM media_files WHERE sha256 = ? AND byte_size = ?');
    count.bind([sha, marked.length]);
    count.step();
    expect(count.getAsObject().n, `${name}: stored picture marked`).toBe(1);
    count.free();
  }
  saved[path] = Buffer.from(db.export()).toString('base64');
  db.close();
  await page.evaluate(([k, v]) => {
    window.localStorage.setItem(k, v);
  }, [key, JSON.stringify(saved)] as const);
  await page.reload();
  await page.getByRole('list', { name: 'Recent projects' }).getByRole('button', { name: /^Harbor Lights/ }).click();
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Project: Harbor Lights/ })).toBeVisible();
}

// -- The export ----------------------------------------------------------------------------------------------------------

async function openWebPageWindow(page: Page, language: 'en' | 'es' = 'en') {
  await page.getByRole('button', { name: language === 'es' ? 'Proyecto' : 'Project', exact: true }).click();
  await page.getByRole('button', { name: language === 'es' ? 'Exportar proyecto…' : 'Export Project…', exact: true }).click();
  const window = page.getByRole('dialog', { name: language === 'es' ? 'Exportar' : 'Export' });
  await window.getByRole('radio', { name: language === 'es' ? 'Página web' : 'Web page' }).click();
  await expect(window.locator('[data-web-page-list]')).toBeVisible();
  return window;
}

interface Exported {
  path: string;
  name: string;
  html: string;
  bytes: number;
}

async function exportPage(page: Page, file: string, set: { day?: string; contacts?: 'left out' | 'kept' } = {}): Promise<Exported> {
  const window = await openWebPageWindow(page);
  if (set.day) await window.getByRole('combobox', { name: 'Days' }).selectOption({ label: set.day });
  const contacts = window.getByRole('switch', { name: 'Leave out every phone and email' });
  if (set.contacts) {
    const on = (await contacts.getAttribute('aria-checked')) === 'true';
    if (on !== (set.contacts === 'left out')) await contacts.click();
  }
  const downloaded = page.waitForEvent('download');
  await window.getByRole('button', { name: 'Save…' }).click();
  const download = await downloaded;
  const path = test.info().outputPath(file);
  await download.saveAs(path);
  await expect(window).toHaveCount(0);
  const raw = readFileSync(path);
  return { path, name: download.suggestedFilename(), html: raw.toString('utf8'), bytes: raw.length };
}

interface Opened {
  page: Page;
  requests: string[];
  logged: string[];
  errors: string[];
  dialogs: string[];
  /** The policy's violations seen, or null when the listener never ran (then nothing was checked). */
  violations: () => Promise<string[] | null>;
}

/** The exported file opened by file:// in a new page of the same browser, everything it does listened to. */
async function openFile(context: BrowserContext, path: string): Promise<Opened> {
  const page = await context.newPage();
  const requests: string[] = [];
  const logged: string[] = [];
  const errors: string[] = [];
  const dialogs: string[] = [];
  page.on('request', (request) => {
    // A `data:` address is no request.
    if (!request.url().startsWith('data:')) requests.push(request.url());
  });
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') logged.push(`${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { policyViolations: string[] }).policyViolations = seen;
    document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
  await page.goto(pathToFileURL(path).href);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  return {
    page,
    requests,
    logged,
    errors,
    dialogs,
    violations: () => page.evaluate(() => (window as unknown as { policyViolations?: string[] }).policyViolations ?? null),
  };
}

/** Nothing the page did but show itself. */
async function quietly(opened: Opened, path: string) {
  expect(opened.requests).toEqual([pathToFileURL(path).href]);
  expect(opened.logged).toEqual([]);
  expect(opened.errors).toEqual([]);
  expect(opened.dialogs).toEqual([]);
  expect(await opened.violations()).toEqual([]);
}

async function axe(page: Page, browser: Browser, path: string, colorScheme: 'light' | 'dark', where: string) {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  let result;
  try {
    result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  } catch {
    // The page's own policy stops axe's script: axe alone runs in a second context that bypasses it. The policy itself is
    // tested in the first context (quietly).
    const bypass = await browser.newContext({ bypassCSP: true, colorScheme });
    const other = await bypass.newPage();
    await other.goto(pathToFileURL(path).href);
    result = await new AxeBuilder({ page: other }).withTags(TAGS).analyze();
    await bypass.close();
  }
  expect(
    result.violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) })),
    `${where}, ${colorScheme}`,
  ).toEqual([]);
}

/** Every `data:` address in the page, decoded. */
function dataAddresses(html: string): Buffer[] {
  return [...html.matchAll(/data:[a-z/+.-]+;base64,([A-Za-z0-9+/=]+)/g)].map((match) => Buffer.from(match[1] ?? '', 'base64'));
}

/** The notice after a page is saved, whole: no warning after it. */
const DONE = /^Exported the web page, \d+(\.\d)? (KB|MB), to “Harbor Lights web page\.html”\.$/;

/** The file's own text: its HTML with the `data:` addresses and the style out (an alt, an aria-label, a closed details count). */
const fileText = (html: string): string => html.replace(/<style>[^<]*<\/style>/, '').replace(/data:[a-z/+.-]+;base64,[A-Za-z0-9+/=]+/g, '');

/** Words with no spaces and in one case, as a heading and its printed capitals are compared. */
const squeezed = (text: string): string => text.replace(/\s+/g, '').toLowerCase();

/** Each printed page's last line, squeezed: the words on its lowest baseline. */
async function lastLines(bytes: Buffer): Promise<string[]> {
  const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
  const lines: string[] = [];
  for (let at = 1; at <= pdf.numPages; at += 1) {
    const { items } = await (await pdf.getPage(at)).getTextContent();
    const words = items.flatMap((item) => ('str' in item && item.str.trim() !== '' ? [{ text: item.str, y: Number(item.transform[5]) }] : []));
    const lowest = Math.min(...words.map((word) => word.y));
    lines.push(squeezed(words.filter((word) => word.y - lowest < 2).map((word) => word.text).join('')));
  }
  return lines;
}

const phonesIn = (text: string): string[] => [...new Set(text.match(/\b\d{3}-\d{4}\b|\b911\b/g) ?? [])].sort();

test.describe.configure({ timeout: 180_000 });

test('exports the page through the window, and the file opens on its own: quiet, its links, fonts and pictures', async ({ page, context }) => {
  await start(page);
  await fill(page);
  // The window remembers the sections and the contacts switch on this computer.
  let window = await openWebPageWindow(page);
  await expect(window.getByRole('switch', { name: 'Leave out every phone and email' })).toHaveAttribute('aria-checked', 'true');
  await window.getByRole('switch', { name: 'Plans' }).click();
  await window.getByRole('switch', { name: 'Leave out every phone and email' }).click();
  await expect(window.locator('[data-web-page-line="plans"]')).toHaveCount(0);
  await window.getByRole('button', { name: 'Cancel' }).click();
  window = await openWebPageWindow(page);
  await expect(window.getByRole('switch', { name: 'Plans' })).toHaveAttribute('aria-checked', 'false');
  await expect(window.getByRole('switch', { name: 'Leave out every phone and email' })).toHaveAttribute('aria-checked', 'false');
  await window.getByRole('switch', { name: 'Plans' }).click();
  await window.getByRole('switch', { name: 'Leave out every phone and email' }).click();
  await expect(window.locator('[data-web-page-line="contacts"]')).toHaveText('No phone numbers or emails, except the nearest hospital’s (1 location) and the emergency numbers');
  await expect(window.locator('[data-web-page-line="readable"]')).toHaveText('Anyone who has this file can read everything in it.');
  await window.getByRole('button', { name: 'Cancel' }).click();

  const made = await exportPage(page, 'Harbor Lights web page.html');
  expect(made.name).toBe('Harbor Lights web page.html');
  // Harbor Lights' page stays small.
  expect(made.bytes).toBeLessThan(2 * 1024 * 1024);
  // Said whole, to its end: no warning (the plan PDF's words for a scene with no setup aren't said after a page, where
  // most scenes have no plan), so an underlay or a picture that couldn't be drawn would fail it.
  await expect(page.getByText(DONE)).toBeVisible();

  const opened = await openFile(context, made.path);
  const file = opened.page;
  await expect(file.locator('h1')).toContainText('Harbor Lights');
  // Contents links move to their section by keyboard.
  for (const [n, heading] of ['Schedule', 'Call sheets', 'Storyboard', 'Plans'].entries()) {
    const link = file.locator(`a[href="#section-${String(n + 1)}"]`).first();
    await expect(link).toHaveText(heading);
    await link.focus();
    await file.keyboard.press('Enter');
    await expect(file).toHaveURL(new RegExp(`#section-${String(n + 1)}$`));
    await expect(file.locator(`#section-${String(n + 1)}`)).toBeInViewport();
  }
  // The bundled fonts: each face's own status (never document.fonts.check, which WebKit answers early), and a heading's.
  // Polled, since WebKit can say `ready` early.
  await expect.poll(() => file.evaluate(() => [...document.fonts].map((face) => `${face.family.replace(/"/g, '')} ${face.status}`).sort())).toEqual(['Inter Tight loaded', 'JetBrains Mono loaded']);
  expect(await file.locator('h1').evaluate((h) => getComputedStyle(h).fontFamily)).toMatch(/^"?Inter Tight"?,/);
  // The pictures: the logo, the frame with a picture, the sketch and the plan, each with a natural size.
  const sizes = await file.evaluate(() => [...document.images].map((image) => (image.complete ? image.naturalWidth : 0)));
  expect(sizes.length).toBeGreaterThanOrEqual(4);
  expect(sizes.every((width) => width > 0)).toBe(true);
  await quietly(opened, made.path);

  // A phone's width and a desk's: nothing scrolls sideways.
  for (const width of [320, 1280]) {
    await file.setViewportSize({ width, height: 640 });
    expect(await file.evaluate(() => document.documentElement.scrollWidth), `${String(width)} wide`).toBe(width);
  }

  // Print: the light tokens, whatever the screen; in Chromium a PDF of at least a page a day.
  await file.emulateMedia({ media: 'print', colorScheme: 'dark' });
  expect(await file.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(238, 233, 223)');
  if (test.info().project.name === 'chromium') {
    const feet = await lastLines(await file.pdf({ format: 'Letter' }));
    expect(feet.length).toBeGreaterThanOrEqual(2);
    // A heading stays with what follows it: no page ends on one.
    const headings = await file.evaluate(() => [...document.querySelectorAll('h2,h3,h4')].map((heading) => heading.textContent));
    expect(headings.length).toBeGreaterThan(10);
    expect(feet.filter((line) => headings.some((heading) => squeezed(heading) === line))).toEqual([]);
  }
  await quietly(opened, made.path);
  // One positive control: a picture asked from a host is refused by the page's policy, seen in this engine.
  await file.evaluate(() => {
    const image = new Image();
    image.src = 'https://example.invalid/x.png';
  });
  await expect.poll(async () => ((await opened.violations()) ?? []).some((seen) => seen.startsWith('img-src'))).toBe(true);
});

test('no stored picture’s own bytes reach the page: the frame’s, the logo’s and the underlay’s', async ({ page }) => {
  await start(page);
  await fill(page);
  await markStoredPictures(page);
  const made = await exportPage(page, 'pictures.html');
  // Said whole: no picture that couldn't be drawn.
  await expect(page.getByText(DONE)).toBeVisible();
  // Each drawn from its marked bytes, none missing: the frame's picture, the logo, the plan's page over its underlay.
  expect(made.html).not.toContain('PICTURE MISSING');
  expect(made.html).toMatch(/<img src="data:image\/jpeg;base64,[^"]+" alt="1A, WS · 35MM"/);
  expect(made.html).toMatch(/<img src="data:image\/png;base64,[^"]+" alt="Harbor Films"/);
  const addresses = dataAddresses(made.html);
  // The icon, the fonts, the logo, the frames and the plan's page at least.
  expect(addresses.length).toBeGreaterThanOrEqual(6);
  for (const marker of Object.values(MARKERS)) {
    expect(made.html.includes(marker), marker).toBe(false);
    for (const bytes of addresses) expect(bytes.includes(Buffer.from(marker, 'latin1')), marker).toBe(false);
  }
});

for (const variant of [
  { name: 'the default theme', theme: undefined },
  { name: 'a generated theme', theme: { accent: '#2F6FDE', mode: 'light' as const } },
]) {
  test(`passes axe in ${variant.name}, light and dark`, async ({ page, context, browser }) => {
    await start(page);
    await fill(page, variant.theme ? { theme: variant.theme } : {});
    const made = await exportPage(page, 'axe.html');
    const opened = await openFile(context, made.path);
    for (const scheme of ['light', 'dark'] as const) await axe(opened.page, browser, made.path, scheme, variant.name);
    await quietly(opened, made.path);
  });
}

test('leaves out every phone but the hospital’s and the emergency numbers, then prints the sheet’s as tel: links', async ({ page, context }) => {
  await start(page);
  await fill(page);
  const out = await exportPage(page, 'no contacts.html', { contacts: 'left out' });
  const quiet = await openFile(context, out.path);
  expect(phonesIn(await quiet.page.locator('body').innerText())).toEqual(['555-0111', '911']);
  expect(phonesIn(fileText(out.html))).toEqual(['555-0111', '911']);
  expect(await quiet.page.locator('a[href^="tel:"], a[href^="mailto:"]').count()).toBe(0);
  await quietly(quiet, out.path);

  const kept = await exportPage(page, 'contacts.html', { contacts: 'kept' });
  const shown = await openFile(context, kept.path);
  const phones = phonesIn(await shown.page.locator('body').innerText());
  // Robin and Teo by the print rule, the pier's and the shed's contacts (each on a day), the hospital, the emergency number.
  // Mara is cast: off the sheet by the print rule.
  expect(phones).toEqual(['555-0101', '555-0102', '555-0104', '555-0105', '555-0111', '911']);
  expect(phonesIn(fileText(kept.html))).toEqual(['555-0101', '555-0102', '555-0104', '555-0105', '555-0111', '911']);
  await expect(shown.page.locator('a[href="tel:5550101"]').first()).toHaveText('555-0101');
  await expect(shown.page.locator('a[href="mailto:robin@harbor.example"]').first()).toBeVisible();
  await quietly(shown, kept.path);
});

test('a hostile project: no markup of its own, no script, no request, and the words read as typed', async ({ page, context }) => {
  const HOSTILE = `<script>alert(1)</script>"'><img src=x onerror=alert(1)><svg onload=alert(1)><iframe src="javascript:alert(1)"></iframe><a href="javascript:alert(1)">x</a><form><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example"><style>body{display:none}</style><object data="data:text/html,x"></object><embed src=x><link rel=stylesheet href=https://evil.example/s.css> javascript:alert(1) data:text/html;base64,PHNjcmlwdD4=`;
  await start(page);
  await fill(page, { typed: HOSTILE });
  const made = await exportPage(page, 'hostile.html', { contacts: 'kept' });
  const opened = await openFile(context, made.path);
  const file = opened.page;
  expect(await file.locator('script, iframe, object, embed, form, base, svg').count()).toBe(0);
  expect(await file.locator('link').evaluateAll((links) => links.map((l) => l.getAttribute('rel')))).toEqual(['icon']);
  // The page's own policy, its word against looking up linked hosts ahead, and its one style sheet; no other.
  expect(await file.locator('meta[http-equiv]').evaluateAll((all) => all.map((m) => m.getAttribute('http-equiv')))).toEqual(['Content-Security-Policy', 'x-dns-prefetch-control']);
  await expect(file.locator('style')).toHaveCount(1);
  const odd = await file.evaluate(() =>
    [...document.querySelectorAll('*')].flatMap((el) => [...el.attributes].filter((a) => a.name.toLowerCase().startsWith('on')).map((a) => `${el.tagName} ${a.name}`)),
  );
  expect(odd).toEqual([]);
  const hrefs = await file.locator('[href]').evaluateAll((all) => all.map((el) => `${el.tagName} ${el.getAttribute('href') ?? ''}`));
  for (const href of hrefs) expect(href, href).toMatch(/^(A (#|https:|tel:|mailto:)|LINK data:image\/png;base64,)/);
  // The words as typed: the scene's name and the frame's action, whole.
  const text = (await file.locator('body').textContent()) ?? '';
  expect(text).toContain(HOSTILE);
  await quietly(opened, made.path);
});

test('this day only holds nothing of the other day, the shared setup’s plan included', async ({ page, context }) => {
  await start(page);
  await fill(page);
  const made = await exportPage(page, 'day 1.html', { day: 'Day 1 · Mon, Dec 14' });
  expect(made.name).toBe('Harbor Lights Day 1 web page.html');
  const opened = await openFile(context, made.path);
  const text = await opened.page.locator('body').innerText();
  expect(text).toContain('Ana walks the pier.');
  expect(text).toContain('Wide side');
  for (const other of ['Harbor gulls at dawn.', 'Ben waits.', 'Dawn fog on the slip.', '1C', 'Diner', 'Day 2']) expect(text, other).not.toContain(other);
  await quietly(opened, made.path);
});

for (const language of ['en', 'es'] as const) {
  test(`the window fits the kit’s smallest size, ${language}`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 700 });
    await start(page, language);
    await fill(page);
    const window = await openWebPageWindow(page, language);
    // Seven formats, in rows of four: wider than the kit's 520, which every other Export window keeps (deckExport.spec.ts).
    expect((await window.boundingBox())?.width).toBeCloseTo(640, 0);
    const fits = await window.evaluate((dialog) => {
      const box = dialog.getBoundingClientRect();
      const out: string[] = [];
      if (box.right > document.documentElement.clientWidth + 0.5 || box.left < -0.5) out.push('the window runs off the screen');
      for (const el of dialog.querySelectorAll<HTMLElement>('*')) {
        // A label for screen readers only is 1px by design.
        if (el.classList.contains('sr-only')) continue;
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.push(`${el.tagName}.${el.className} "${el.textContent.slice(0, 30)}" scrolls sideways ${String(el.scrollWidth)}>${String(el.clientWidth)}`);
        const own = el.getBoundingClientRect();
        if (own.width > 0 && (own.right > box.right + 0.5 || own.left < box.left - 0.5)) out.push(`${el.tagName} ${el.textContent.slice(0, 24)} is cut off`);
      }
      // The format's row of names: every name whole.
      for (const radio of dialog.querySelectorAll<HTMLElement>('[role="radio"]')) if (radio.scrollWidth > radio.clientWidth + 1) out.push(`${radio.textContent} doesn't fit ${String(radio.scrollWidth)}>${String(radio.clientWidth)}`);
      // Each name's text (a Range over the cell's contents) no taller or wider than its cell.
      for (const radio of dialog.querySelectorAll<HTMLElement>('[role="radio"]')) {
        const range = document.createRange();
        range.selectNodeContents(radio);
        const words = range.getBoundingClientRect();
        const cell = radio.getBoundingClientRect();
        if (words.width > cell.width + 0.5 || words.height > cell.height + 0.5) out.push(`${radio.textContent} spills ${String(words.width)}×${String(words.height)} in ${String(cell.width)}×${String(cell.height)}`);
      }
      return out;
    });
    expect(fits).toEqual([]);
  });
}
