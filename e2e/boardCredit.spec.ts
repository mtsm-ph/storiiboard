import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Download, type Locator, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { skipOnboarding } from './onboarding';
import { wholePixelCentre } from './wholePixels';

// A board picture's credit (Kevin, Dec 12) in the memory build: typed in the properties strip, kept when the board is
// closed and opened again, taken back by one undo, put back by Escape before it is saved; drawn at the picture's lower
// right, printed once as text in a deck's PDF and drawn in its PNG. Find on Unsplash opens unsplash.com's search with
// only the words typed (window.open stubbed in the page), and Cancel opens nothing. axe on the strip and the window.
// The canvas is pixels, so the board is read from its data.

test.use({ viewport: { width: 1440, height: 900 } });
test.use({ deviceScaleFactor: 1 });

const errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${message.text()} (${message.location().url})`);
  });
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

test.afterEach(() => {
  expect(errors).toEqual([]);
});

const CREDIT = 'Photo by Robin Vale on Unsplash';
const PAPER = [238, 233, 223];

const sections = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
const boardTile = (page: Page) => page.getByRole('region', { name: 'Moodboard', exact: true });
const boardCanvas = (page: Page) => boardTile(page).locator('[data-canvas]');
const properties = (page: Page) => boardTile(page).getByRole('group', { name: 'Properties of the selection' });
const creditField = (page: Page) => properties(page).getByRole('textbox', { name: 'Credit', exact: true });
const unsplash = (page: Page) => page.getByRole('dialog', { name: 'Find on Unsplash' });
const mod = async (page: Page) => ((await page.evaluate(() => /Mac/i.test(navigator.userAgent))) ? 'Meta' : 'Control');

interface Item {
  id: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
  credit: string;
}
const itemsOf = async (page: Page): Promise<Item[]> => JSON.parse((await boardTile(page).locator('[data-board-data]').getAttribute('data-board-data')) ?? '[]') as Item[];
const pictureOf = async (page: Page): Promise<Item> => {
  const found = (await itemsOf(page)).find((item) => item.kind === 'picture');
  if (!found) throw new Error('no picture');
  return found;
};

/** Where a world point is on screen, from the view the canvas reports. */
async function screen(canvas: Locator, x: number, y: number) {
  const box = await canvas.boundingBox();
  if (!box) throw new Error('no canvas');
  const attr = async (name: string) => Number(await canvas.getAttribute(name));
  const zoom = await attr('data-zoom');
  return { x: box.x + box.width / 2 + (x - (await attr('data-cx'))) * zoom, y: box.y + box.height / 2 + (y - (await attr('data-cy'))) * zoom };
}

/** A 400 by 300 picture made in the page, one mid grey, dropped at the canvas's middle. */
async function dropPicture(page: Page, into: Locator) {
  const transfer = await page.evaluateHandle(async () => {
    const canvas = new OffscreenCanvas(400, 300);
    const context = canvas.getContext('2d');
    if (context) {
      context.fillStyle = 'rgb(90, 110, 130)';
      context.fillRect(0, 0, 400, 300);
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const data = new DataTransfer();
    data.items.add(new File([blob], 'pier.png', { type: 'image/png' }));
    return data;
  });
  const box = await into.boundingBox();
  if (!box) throw new Error('no canvas');
  await boardTile(page).locator('[data-board-data]').dispatchEvent('drop', { dataTransfer: transfer, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
  await expect.poll(async () => (await pictureOf(page).catch(() => null))?.kind ?? null).toBe('picture');
  await expect.poll(async () => Object.values(JSON.parse((await boardTile(page).locator('[data-board-data]').getAttribute('data-picture-levels')) ?? '{}') as Record<string, string>).length).toBe(1);
}

/** Selects the picture by a click in its middle, so the strip shows its fields. */
async function selectPicture(page: Page, canvas: Locator) {
  const pic = await pictureOf(page);
  const middle = await screen(canvas, pic.x + pic.width / 2, pic.y + pic.height / 2);
  await page.mouse.click(middle.x, middle.y);
  await expect(creditField(page)).toBeVisible();
}

/** The camera board, open, with a picture dropped on it and selected. */
async function boardWithPicture(page: Page) {
  await sections(page).getByRole('button', { name: /^Moodboard/ }).click();
  await boardTile(page).locator('[data-department-board="camera"]').click();
  await expect(boardCanvas(page)).toBeVisible();
  await page.waitForTimeout(100);
  await wholePixelCentre(page, boardCanvas(page));
  await dropPicture(page, boardCanvas(page));
  await selectPicture(page, boardCanvas(page));
}

async function typeCredit(page: Page, text: string) {
  await creditField(page).fill(text);
  await creditField(page).press('Enter');
}

/** Waits for the project's edit queue: an empty edit queued now has its turn after every edit queued before it. */
async function settled(page: Page) {
  await page.evaluate(async (url) => {
    const { projectStore } = (await import(/* @vite-ignore */ url)) as typeof import('../src/app/projectStore');
    await projectStore.getState().applyWith(() => ({ changes: [] }));
  }, '/src/app/projectStore.ts');
}

test('a credit typed in the strip is kept when the board is closed and opened again, and one undo takes it back', async ({ page }) => {
  await boardWithPicture(page);
  await expect(creditField(page)).toHaveValue('');
  await typeCredit(page, `  ${CREDIT}  `);
  await expect.poll(async () => (await pictureOf(page)).credit).toBe(CREDIT);
  await expect(creditField(page)).toHaveValue(CREDIT);

  // Escape puts back what was saved: leaving the field afterwards saves nothing.
  await creditField(page).fill('Half typed');
  await creditField(page).press('Escape');
  await expect(creditField(page)).toHaveValue(CREDIT);
  await creditField(page).blur();
  // Read once the project's edit queue has come to an empty edit queued after the blur: a save the blur made is in.
  await settled(page);
  expect((await pictureOf(page)).credit).toBe(CREDIT);

  // Closed and opened again: still there, in the data and in the field.
  await boardTile(page).locator('[data-boards-back]').click();
  // The camera board, made when first opened, is now listed with the project's boards.
  await boardTile(page).locator('[data-board-open]').first().click();
  await expect(boardCanvas(page)).toBeVisible();
  await expect.poll(async () => (await pictureOf(page)).credit).toBe(CREDIT);
  await selectPicture(page, boardCanvas(page));
  await expect(creditField(page)).toHaveValue(CREDIT);

  // One undo takes it off, and the field shows it gone.
  await page.keyboard.press(`${await mod(page)}+z`);
  await expect.poll(async () => (await pictureOf(page)).credit).toBe('');
  await expect(creditField(page)).toHaveValue('');
});

test('Enter and Escape while an input method composes belong to the composition, not to the field', async ({ page }) => {
  await boardWithPicture(page);
  await typeCredit(page, CREDIT);
  await expect.poll(async () => (await pictureOf(page)).credit).toBe(CREDIT);
  await creditField(page).fill('港の灯り');
  // Japanese and Chinese input confirm and cancel a composition with these keys.
  await creditField(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  await expect(creditField(page)).toBeFocused();
  await creditField(page).dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
  await expect(creditField(page)).toHaveValue('港の灯り');
  await settled(page);
  expect((await pictureOf(page)).credit).toBe(CREDIT);
  // Once composing has ended, Enter saves.
  await creditField(page).press('Enter');
  await expect.poll(async () => (await pictureOf(page)).credit).toBe('港の灯り');
});

/** The credit's words on the board, as drawn: the widest line measured now, in the face the page has now, and its room. */
async function creditFit(page: Page): Promise<{ words: number; room: number }[]> {
  return page.evaluate((credit) => {
    interface TextNode {
      text: () => string;
      width: () => number;
      clone: () => TextNode;
      getTextWidth: () => number;
      destroy: () => void;
    }
    const konva = (window as unknown as { Konva?: { stages: { find: (selector: string) => TextNode[] }[] } }).Konva;
    if (!konva) throw new Error('no Konva');
    return konva.stages.flatMap((stage) =>
      stage
        .find('Text')
        .filter((node) => node.text().replace(/\n/g, ' ') === credit)
        .map((node) => {
          // A fresh copy measures with the fonts the page has now; the node drawn keeps what it measured when made.
          const fresh = node.clone();
          const words = fresh.getTextWidth();
          fresh.destroy();
          return { words, room: node.width() };
        }),
    );
  }, CREDIT);
}

/**
 * Whether Inter Tight's upright face has arrived, by the face's own state. Not document.fonts.check(): in WebKit it says
 * true of a face that is still on its way.
 */
const interTightIsHere = (page: Page) =>
  page.evaluate(() => [...document.fonts].some((face) => face.family.replace(/"/g, '') === 'Inter Tight' && face.style === 'normal' && face.status === 'loaded'));

test('a credit measured before Inter Tight arrived is laid out again once it has, so its words fit in their strip', async ({ page }) => {
  await boardWithPicture(page);
  await typeCredit(page, CREDIT);
  await expect.poll(async () => (await pictureOf(page)).credit).toBe(CREDIT);

  // Opened again with Inter Tight's upright file held back: the credit is drawn first in the browser's stand-in.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(/InterTight(\[|%5B)wght(\]|%5D)\.ttf/, async (route) => {
    await gate;
    await route.continue();
  });
  // Not waiting for the page's load event: WebKit asks for the font before it, and it would wait for the font held here.
  await page.reload({ waitUntil: 'commit' });
  await page.getByRole('list', { name: 'Recent projects' }).getByRole('button', { name: /^Harbor Lights/ }).click();
  if (!(await boardTile(page).isVisible())) await sections(page).getByRole('button', { name: /^Moodboard/ }).click();
  if (!(await boardCanvas(page).isVisible())) await boardTile(page).locator('[data-board-open]').first().click();
  await expect(boardCanvas(page)).toBeVisible();
  await expect.poll(async () => Object.values(JSON.parse((await boardTile(page).locator('[data-board-data]').getAttribute('data-picture-levels')) ?? '{}') as Record<string, string>).length).toBe(1);
  await expect.poll(async () => (await creditFit(page)).length).toBe(1);
  expect(await interTightIsHere(page)).toBe(false);

  release();
  await expect.poll(() => interTightIsHere(page)).toBe(true);
  // After the redraw: the words, measured in Inter Tight, within the strip less its two paddings (half a unit of play).
  // The strip is just as wide as its one line, so it is no wider either: a stand-in wider than Inter Tight (Chromium's on
  // Windows) leaves a strip too wide, one narrower a strip too narrow, and either is a layout kept from before the font.
  await expect
    .poll(async () => {
      const [fit] = await creditFit(page);
      return fit ? Math.abs(fit.words - fit.room) <= 0.5 : false;
    })
    .toBe(true);
  const [fit] = await creditFit(page);
  expect(fit?.words ?? Infinity).toBeLessThanOrEqual((fit?.room ?? 0) + 0.5);
  expect(fit?.words ?? 0).toBeGreaterThanOrEqual((fit?.room ?? 0) - 0.5);
});

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
test('a deck’s PDF holds the credit once as text, and its PNG draws it at the picture’s lower right', async ({ page }) => {
  await sections(page).getByRole('button', { name: /^Moodboard/ }).click();
  await boardTile(page).getByRole('button', { name: 'New deck' }).click();
  await boardTile(page).getByLabel('Deck name').fill('Look');
  await boardTile(page).getByLabel('Template').selectOption({ label: 'Blank' });
  await boardTile(page).getByRole('button', { name: 'Create deck' }).click();
  const deck = page.getByRole('application', { name: 'Look board' });
  await expect(deck).toBeVisible();
  await page.waitForTimeout(100);
  await wholePixelCentre(page, deck);
  await dropPicture(page, deck);
  await selectPicture(page, deck);
  await typeCredit(page, CREDIT);
  await expect.poll(async () => (await pictureOf(page)).credit).toBe(CREDIT);

  // The page drawn for export: the credit is one text, once.
  const texts = await page.evaluate(async () => {
    const load = (p: string) => import(/* @vite-ignore */ p);
    const { projectStore } = await load('/src/app/projectStore.ts');
    const print = await load('/src/features/moodboards/deckPrint.ts');
    const render = await load('/src/features/export/deckRender.tsx');
    const state = projectStore.getState();
    const boardId = Object.values(state.records as Record<string, { type: string; id: string }>).find((r) => r.type === 'board')?.id;
    const [scene] = print.printPages(state.records, boardId);
    await render.preparePage(scene, state.project.file, 'thumbnail');
    const rendered = await render.renderPage(scene);
    const ops = rendered.print().ops as { op: string; lines?: { text: string }[] }[];
    rendered.dispose();
    return ops.filter((o) => o.op === 'text').map((o) => (o.lines ?? []).map((line) => line.text).join(' '));
  });
  expect(texts).toEqual([CREDIT]);

  // The PDF itself: the words as text, once.
  await boardTile(page).getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog.getByRole('radio', { name: 'Deck as PDF' })).toBeChecked();
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Save…' }).click();
  const bytes = new Uint8Array(readFileSync(await (await downloaded).path()));
  const pdf = await getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false }).promise;
  const text = (await (await pdf.getPage(1)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join(' ');
  await pdf.destroy();
  expect(text.split(CREDIT)).toHaveLength(2);
  await page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click();

  // The PNG: just inside the picture's lower right corner is the credit's strip, the board's paper, not the picture's grey.
  const files: Uint8Array[] = [];
  const seen: Promise<void>[] = [];
  const listener = (download: Download) => {
    seen.push(
      (async () => {
        files.push(new Uint8Array(readFileSync(await download.path())));
      })(),
    );
  };
  page.on('download', listener);
  await boardTile(page).getByRole('button', { name: 'Export', exact: true }).click();
  await dialog.getByRole('radio', { name: 'Pages as PNG' }).click();
  await dialog.getByRole('button', { name: 'Choose folder…' }).click();
  await expect(page.getByText(/^Exported 1 page to “Look”\./)).toBeVisible();
  for (let tries = 0; tries < 20 && files.length < 1; tries += 1) await page.waitForTimeout(500);
  await Promise.all(seen);
  page.off('download', listener);
  expect(files).toHaveLength(1);
  const pic = await pictureOf(page);
  const first = (await itemsOf(page)).find((item) => item.kind === 'page');
  if (!first) throw new Error('no page');
  const probe = async (x: number, y: number) =>
    page.evaluate(
      async ({ base64, px, py, pageWidth }) => {
        const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        context?.drawImage(bitmap, 0, 0);
        // The page's units to the PNG's pixels.
        const scale = bitmap.width / pageWidth;
        return Array.from(context?.getImageData(Math.floor(px * scale), Math.floor(py * scale), 1, 1).data.slice(0, 3) ?? []);
      },
      { base64: Buffer.from(files[0] ?? []).toString('base64'), px: x, py: y, pageWidth: first.width },
    );
  const corner = { x: pic.x + pic.width - first.x, y: pic.y + pic.height - first.y };
  const strip = await probe(corner.x - 2, corner.y - 2);
  const grey = await probe(pic.x - first.x + pic.width / 4, pic.y - first.y + pic.height / 4);
  expect(strip.every((c, i) => Math.abs(c - (PAPER[i] ?? 0)) <= 3)).toBe(true);
  expect(grey.every((c, i) => Math.abs(c - (PAPER[i] ?? 0)) <= 3)).toBe(false);
});
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */

test('Find on Unsplash opens the search with only the words typed, and Cancel opens nothing', async ({ page }) => {
  await sections(page).getByRole('button', { name: /^Moodboard/ }).click();
  await boardTile(page).locator('[data-department-board="camera"]').click();
  await expect(boardCanvas(page)).toBeVisible();
  await page.evaluate(() => {
    const opened: string[] = [];
    (window as unknown as { opened: string[] }).opened = opened;
    window.open = (url?: string | URL) => {
      opened.push(String(url));
      return null;
    };
  });
  const opened = () => page.evaluate(() => (window as unknown as { opened: string[] }).opened);
  const button = boardTile(page).getByRole('button', { name: 'Find on Unsplash…' });

  await button.click();
  await expect(unsplash(page)).toBeVisible();
  const words = unsplash(page).getByRole('textbox', { name: 'Words to search for' });
  await expect(words).toHaveValue('');
  await expect(words).toBeFocused();
  const open = unsplash(page).getByRole('button', { name: 'Open in the browser' });
  await expect(open).toBeDisabled();
  await words.fill('harbor lights?');
  await unsplash(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(unsplash(page)).toBeHidden();
  await expect(button).toBeFocused();
  expect(await opened()).toEqual([]);

  await button.click();
  await expect(words).toHaveValue('');
  await words.fill('..');
  await expect(open).toBeDisabled();
  await words.fill('pier #9 at dawn');
  await open.click();
  await expect(unsplash(page)).toBeHidden();
  expect(await opened()).toEqual(['https://unsplash.com/s/photos/pier-%239-at-dawn']);
});

for (const theme of ['light', 'dark'] as const) {
  test(`the credit field and the Find on Unsplash window pass axe in the app’s ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.locator('html').evaluate((html, value) => {
      html.setAttribute('data-theme', value);
    }, theme);
    await boardWithPicture(page);
    await typeCredit(page, CREDIT);
    await expect.poll(async () => (await pictureOf(page)).credit).toBe(CREDIT);
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    const strip = await new AxeBuilder({ page }).include('[data-picture-credit]').withTags(tags).analyze();
    expect(strip.violations).toEqual([]);
    await boardTile(page).getByRole('button', { name: 'Find on Unsplash…' }).click();
    await expect(unsplash(page)).toBeVisible();
    await unsplash(page).getByRole('textbox', { name: 'Words to search for' }).fill('harbor');
    const asked = await new AxeBuilder({ page }).include('[data-unsplash-dialog]').withTags(tags).analyze();
    expect(asked.violations).toEqual([]);
  });
}
