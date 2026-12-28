import { createHash } from 'node:crypto';
import Konva from 'konva';
import { isValidElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectStore } from '../../app/projectStore';
import type { PreparedImage } from '../../core/media/store';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { setLocale } from '../../core/i18n';
import { loadSteps } from '../history/steps';
import { lineText } from '../history/summary';
import { PAPER_COLOURS } from '../../ui/canvas/paperColours';
import { canvasPalette } from '../../ui/canvas/canvasPalette';
import { duplicateSelection, pasteClipboard } from './boardActions';
import { boardFileChanges } from './boardFiles';
import { openDepartmentBoard } from './boards';
import { deckChanges } from './deckTemplates';
import { creditBox, CREDIT_MIN_SIZE, CREDIT_SIZE, withDrawing } from './drawing';
import { borderChanges, canvasItems, cleanCredit, clipOf, createItems, CREDIT_MAX, creditChanges, cropChanges, itemFields, itemsOf, BOARD_INK, BOARD_PAPER } from './items';
import { fontsStore } from './fonts';
import { moodboardStore } from './moodboardStore';
import { duplicatePageChanges, pageContents, pagesOf } from './pages';
import { moveChanges } from './sections';
import { measureCreditLine } from './textFit';

// A board picture's credit (Kevin, Dec 12; docs/SBD_FORMAT.md, "A board picture's credit"): read and written by one rule,
// one update to set, change or take off, kept by every copy, named in History, and laid out in the picture's box.

function image(seed: number): PreparedImage {
  const bytes = new Uint8Array(3000).map((_, i) => (i * seed) % 256);
  return {
    original: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes, mime: 'image/jpeg', width: 2000, height: 1500, colorSpace: 'srgb' },
    thumbnail: { bytes: bytes.slice(0, 300), mime: 'image/jpeg', width: 640, height: 480, longEdge: 640 },
  };
}

let folder: TestFolder;
let project: Project;
let store = createProjectStore();
let boardId = '';

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  store = createProjectStore();
  await store.getState().open(project);
  const opened = openDepartmentBoard(store.getState().records, project.projectId, 'camera');
  await store.getState().apply(opened.changes);
  boardId = opened.id;
});
afterEach(async () => {
  setLocale('en');
  await store.getState().close();
  folder.remove();
});

const records = () => store.getState().records;
const items = () => itemsOf(records(), boardId);
const fields = (id: string) => itemFields(records()[id]?.props ?? {});
const CREDIT = 'Photo by Robin Vale on Unsplash';

/** A picture dropped on the board, put at 100, 50, 400 by 300. */
async function picture(): Promise<string> {
  await store.getState().applyWith((now) => boardFileChanges(now, boardId, [{ kind: 'picture', picture: { image: image(3), source: { name: 'IMG_3.JPG', path: folder.path('refs/IMG_3.JPG') } } }], { x: 0, y: 0 }, project.file.path));
  const id = items()[0]?.id ?? '';
  await store.getState().apply([{ kind: 'update', id, set: { x: 100, y: 50, width: 400, height: 300, rotation: 0 } }]);
  return id;
}

describe('cleanCredit', () => {
  const a = (n: number) => 'a'.repeat(n);
  it.each([
    ['plain words', CREDIT, CREDIT],
    ['line ends', 'Photo by\nRobin Vale\r\non Unsplash', CREDIT],
    ['tabs', 'Photo\tby Robin Vale on\t\tUnsplash', CREDIT],
    ['a zero byte', 'Photo by\u0000Robin Vale on Unsplash', CREDIT],
    ['the line and paragraph separators', 'Photo by\u2028Robin Vale\u2029on Unsplash', CREDIT],
    ['runs of spaces and spaces at the ends', '   Photo   by Robin Vale on Unsplash  ', CREDIT],
    ['199 code points', a(199), a(199)],
    ['200 code points', a(200), a(200)],
    ['201 code points', a(201), a(200)],
    ['an emoji as the 200th', `${a(199)}\u{1F4F7}`, `${a(199)}\u{1F4F7}`],
    ['an emoji as the 201st', `${a(200)}\u{1F4F7}`, a(200)],
    ['an emoji across the cut', `${a(199)}\u{1F4F7}b`, `${a(199)}\u{1F4F7}`],
    ['a space at the cut', `${a(199)} b`, a(199)],
    ['spaces only', '   \t\n ', ''],
    ['a number', 42, ''],
    ['null', null, ''],
    ['an array', ['Robin Vale'], ''],
  ])('reads %s', (_name, value, expected) => {
    expect(cleanCredit(value)).toBe(expected);
    expect(Array.from(cleanCredit(value)).length).toBeLessThanOrEqual(CREDIT_MAX);
    // Read again, it is the same: the rule is a fixed point.
    expect(cleanCredit(cleanCredit(value))).toBe(cleanCredit(value));
  });

  it('is a picture’s alone, and none when it isn’t text', () => {
    const props = { kind: 'picture', x: 0, y: 0, width: 100, height: 100, rotation: 0 };
    expect(itemFields(props)?.credit).toBe('');
    expect(itemFields({ ...props, credit: ` ${CREDIT}\n` })?.credit).toBe(CREDIT);
    expect(itemFields({ ...props, credit: 7 })?.credit).toBe('');
    expect(itemFields({ ...props, kind: 'sticky', credit: CREDIT })?.credit).toBe('');
  });
});

describe('creditChanges', () => {
  it('sets it in one update, writes nothing when it reads the same, and takes it off when emptied', async () => {
    const id = await picture();
    expect(creditChanges(records(), id, `  ${CREDIT}\n`)).toEqual([{ kind: 'update', id, set: { credit: CREDIT } }]);
    expect(creditChanges(records(), id, '')).toEqual([]);
    await store.getState().apply(creditChanges(records(), id, CREDIT));
    expect(records()[id]?.props.credit).toBe(CREDIT);
    expect(creditChanges(records(), id, CREDIT)).toEqual([]);
    expect(creditChanges(records(), id, `${CREDIT}  `)).toEqual([]);
    expect(creditChanges(records(), id, ' \n ')).toEqual([{ kind: 'update', id, unset: ['credit'] }]);
    await store.getState().apply(creditChanges(records(), id, ''));
    expect(records()[id]?.props.credit).toBeUndefined();
  });

  it('is nothing for an item that isn’t a picture, or for no item', async () => {
    const made = createItems(records(), boardId, [{ kind: 'sticky', x: 0, y: 0, width: 100, height: 100, rotation: 0, text: 'Warm' }]);
    await store.getState().apply(made.changes);
    expect(creditChanges(records(), made.ids[0] ?? '', CREDIT)).toEqual([]);
    expect(creditChanges(records(), 'nothing-here', CREDIT)).toEqual([]);
  });

  it('is undone in one step, and a crop, a border and a resize leave it as it is', async () => {
    const id = await picture();
    await store.getState().apply(creditChanges(records(), id, CREDIT));
    await store.getState().apply(cropChanges(records(), id, { x: 140, y: 50, width: 320, height: 300, rotation: 0 }, { x: 0.1, y: 0, width: 0.8, height: 1 }));
    await store.getState().apply(borderChanges(records(), id, { border: true, width: 6 }));
    // A resize, as the canvas writes it on release (changeGeometry).
    await store.getState().apply(moveChanges(records(), [{ id, x: 140, y: 50, width: 160, height: 150, rotation: 0 }]));
    expect(fields(id)?.width).toBe(160);
    expect(fields(id)?.height).toBe(150);
    expect(fields(id)?.credit).toBe(CREDIT);
    await store.getState().apply(creditChanges(records(), id, 'Photo by Robin Vale'));
    await store.getState().undo();
    expect(fields(id)?.credit).toBe(CREDIT);
    // The resize undone: the size it had, the credit as it was.
    await store.getState().undo();
    expect(fields(id)?.width).toBe(320);
    expect(fields(id)?.height).toBe(300);
    expect(fields(id)?.credit).toBe(CREDIT);
    await store.getState().undo();
    await store.getState().undo();
    await store.getState().undo();
    expect(records()[id]?.props.credit).toBeUndefined();
  });

  it('says in History that a credit was set, changed and taken off, in both languages', async () => {
    const id = await picture();
    await store.getState().apply(creditChanges(records(), id, CREDIT));
    await store.getState().apply(creditChanges(records(), id, 'Photo by Robin Vale'));
    await store.getState().apply(creditChanges(records(), id, ''));
    const lines = async () => (await loadSteps(project.file, Number.MAX_SAFE_INTEGER)).steps.map((s) => lineText(s.line)).slice(0, 3).reverse();
    expect(await lines()).toEqual([`A picture: credit — → ${CREDIT}`, `A picture: credit ${CREDIT} → Photo by Robin Vale`, 'A picture: credit Photo by Robin Vale → —']);
    setLocale('es');
    expect(await lines()).toEqual([`Una imagen: crédito — → ${CREDIT}`, `Una imagen: crédito ${CREDIT} → Photo by Robin Vale`, 'Una imagen: crédito Photo by Robin Vale → —']);
  });
});

describe('copies', () => {
  async function credited(): Promise<string> {
    const id = await picture();
    await store.getState().apply(creditChanges(records(), id, CREDIT));
    return id;
  }

  it('Duplicate keeps it', async () => {
    const id = await credited();
    moodboardStore.getState().select(boardId, [id]);
    await duplicateSelection(boardId, store);
    const copy = items().find((r) => r.id !== id);
    expect(copy?.props.credit).toBe(CREDIT);
  });

  it('Copy and Paste keep it', async () => {
    const id = await credited();
    moodboardStore.getState().copy(clipOf(records(), boardId, [id]), { projectId: project.projectId, path: project.file.path });
    await pasteClipboard(boardId, null, moodboardStore.getState().clipboard, store);
    const copy = items().find((r) => r.id !== id);
    expect(copy?.props.credit).toBe(CREDIT);
  });

  it('a duplicated page keeps the credit of a picture on it', async () => {
    const made = deckChanges(records(), project.projectId, { template: 'blank', name: 'Harbor Lights look', paper: 'a4' });
    await store.getState().apply(made.changes);
    const [page] = pagesOf(records(), made.id);
    if (!page) throw new Error('the page');
    const pic = createItems(records(), made.id, [{ kind: 'picture', x: page.fields.x + 100, y: page.fields.y + 100, width: 400, height: 300, rotation: 0, credit: CREDIT }]);
    await store.getState().apply(pic.changes);
    const copy = duplicatePageChanges(records(), made.id, page.id);
    if (!copy) throw new Error('the copy');
    await store.getState().apply(copy.changes);
    const held = pageContents(records(), made.id, copy.id);
    expect(held.map((id) => records()[id]?.props.credit)).toEqual([CREDIT]);
  });
});

describe('creditBox', () => {
  // Every character half the size wide: a line's width is easy to work out by hand.
  const measure = (line: string, size: number) => Array.from(line).length * size * 0.5;

  it('sits at the lower right of a wide box, one line at 14, just as wide as the words', () => {
    const box = creditBox(CREDIT, 800, 600, 0, measure);
    if (!box) throw new Error('no box');
    expect(box.size).toBe(CREDIT_SIZE);
    expect(box.lines).toEqual([CREDIT]);
    expect(box.width).toBeCloseTo(31 * 7 + 2 * 5.6, 6);
    expect(box.height).toBeCloseTo(14 * 1.2 + 2 * 2.8, 6);
    expect(box.x + box.width).toBeCloseTo(800, 6);
    expect(box.y + box.height).toBeCloseTo(600, 6);
  });

  it('wraps to a narrow box’s width at spaces, never past its left edge', () => {
    // 120 wide: 108.8 for the words at 14, 15 characters a line; three lines, 56 high, well within 600 / 3.
    const box = creditBox(CREDIT, 120, 600, 0, measure);
    if (!box) throw new Error('no box');
    expect(box.size).toBe(CREDIT_SIZE);
    expect(box.lines).toEqual(['Photo by Robin', 'Vale on', 'Unsplash']);
    expect(box.height).toBeCloseTo(56, 6);
    expect(box.x).toBeGreaterThanOrEqual(0);
    for (const line of box.lines) expect(measure(line, box.size)).toBeLessThanOrEqual(box.width - 2 * box.padX + 1e-9);
  });

  it('leaves the picture in view: 60 characters on 120 by 90 are all there at 7, the strip at most 30 high', () => {
    const words = 'Photo by Robin Vale on Unsplash, Harbor Lights pier at dusk.';
    expect(Array.from(words)).toHaveLength(60);
    // At 14 to 8 the words take more than 90 / 3 = 30; at 7, 32 characters a line, two lines 19.6 high.
    const box = creditBox(words, 120, 90, 0, measure);
    if (!box) throw new Error('no box');
    expect(box.size).toBe(7);
    expect(box.lines).toEqual(['Photo by Robin Vale on Unsplash,', 'Harbor Lights pier at dusk.']);
    expect(box.lines.join(' ')).toBe(words);
    expect(box.lines.some((line) => line.includes('\u2026'))).toBe(false);
    expect(box.height).toBeCloseTo(19.6, 6);
    expect(box.height).toBeLessThanOrEqual(30);
    expect(box.y + box.height).toBeCloseTo(90, 6);
  });

  it('goes smaller in a narrow, tall box rather than break a word: 40 by 600 sets it at 8', () => {
    // At 9, 7 characters a line: "Unsplash" (8) would break. At 8, 8 characters a line, four lines 41.6 high.
    const box = creditBox(CREDIT, 40, 600, 0, measure);
    if (!box) throw new Error('no box');
    expect(box.size).toBe(8);
    expect(box.lines).toEqual(['Photo by', 'Robin', 'Vale on', 'Unsplash']);
    expect(box.height).toBeCloseTo(41.6, 6);
    expect(box.x).toBeGreaterThanOrEqual(0);
  });

  it('breaks a long address with no spaces only at 6: 57 characters on 120 by 600 in lines of 38 and 19', () => {
    const address = 'unsplash.com/photos/harbor-lights-pier-at-dawn-robin-vale';
    expect(Array.from(address)).toHaveLength(57);
    const box = creditBox(address, 120, 600, 0, measure);
    if (!box) throw new Error('no box');
    expect(box.size).toBe(CREDIT_MIN_SIZE);
    expect(box.lines.map((line) => Array.from(line).length)).toEqual([38, 19]);
    expect(box.lines.join('')).toBe(address);
  });

  it('ends in an ellipsis at 6 when the words don’t fit in the third: 200 by 30 holds one line of at most 65 characters', () => {
    const words = `${CREDIT}, Harbor Lights location scout, day two of five, pier nine at dawn`;
    expect(Array.from(words).length).toBeGreaterThan(65);
    // 30 / 3 = 10 high: one line at 6 (9.6); 195.2 for the words, 65 characters.
    const box = creditBox(words, 200, 30, 0, measure);
    if (!box) throw new Error('no box');
    expect(box.size).toBe(CREDIT_MIN_SIZE);
    expect(box.lines).toHaveLength(1);
    expect(box.lines[0]?.endsWith('\u2026')).toBe(true);
    expect(Array.from(box.lines[0] ?? '').length).toBeLessThanOrEqual(65);
    expect(box.height).toBeCloseTo(9.6, 6);
  });

  it('still gives a very low box its one line at 6, past the third: 200 by 12', () => {
    // 12 / 3 = 4, less than one line at 6 (9.6), which fits in the box's 12.
    const box = creditBox(CREDIT, 200, 12, 0, measure);
    if (!box) throw new Error('no box');
    expect(box.size).toBe(CREDIT_MIN_SIZE);
    expect(box.lines).toEqual([CREDIT]);
    expect(box.height).toBeCloseTo(9.6, 6);
    expect(box.y).toBeCloseTo(2.4, 6);
    // Too low for one line even at 6, or nothing to say: nothing.
    expect(creditBox(CREDIT, 10, 5, 0, measure)).toBeNull();
    expect(creditBox('', 800, 600, 0, measure)).toBeNull();
  });

  it('lays out 200 characters on a small picture with few measures: 120 by 40', () => {
    // A crop drag lays the credit out again on every pointer move (review C3): the ellipsis is found by halving.
    const long = 'Photo by Robin Vale on Unsplash, Harbor Lights location scout at the pier, day two of five. '.repeat(3).slice(0, 200);
    expect(Array.from(long)).toHaveLength(200);
    let measures = 0;
    const counting = (line: string, size: number) => {
      measures += 1;
      return measure(line, size);
    };
    const box = creditBox(long, 120, 40, 0, counting);
    if (!box) throw new Error('no box');
    // 307 when written (Dec 28): 432 before the halving.
    expect(measures).toBeLessThanOrEqual(650);
    expect(box.lines.at(-1)?.endsWith('\u2026')).toBe(true);
  });

  it('draws no credit when one character alone is wider than the line', () => {
    const wide = (line: string, size: number) => Array.from(line).reduce((w, c) => w + (c === '\u2026' ? 0.5 : 1) * size, 0);
    expect(creditBox('WWW', 10, 600, 0, wide)).toBeNull();
  });

  describe('every line fits its room, and no character is cut', () => {
    // Widths by kind of character, as a real font draws them: wide capitals, thin letters, CJK, marks with no width.
    const widthOf = (character: string): number => {
      if (/^\p{M}$/u.test(character)) return 0;
      if (/^[WMm@]$/.test(character)) return 1;
      if (/^[il.,' ]$/.test(character)) return 0.25;
      if (/^[\u3000-\u9fff]$/u.test(character)) return 1;
      if (/^\p{Regional_Indicator}$/u.test(character)) return 0.6;
      if ((character.codePointAt(0) ?? 0) > 0xffff || character === '\u200d') return 0.6;
      return 0.5;
    };
    const fontMeasure = (line: string, size: number) => Array.from(line).reduce((w, c) => w + widthOf(c) * size, 0);
    const graphemes = (text: string) => Array.from(new Intl.Segmenter().segment(text), (part) => part.segment);
    const FLAG = '\u{1F1EA}\u{1F1F8}';
    const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
    const ACCENT = 'Jose\u0301';
    const credits = [
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'illillillillillillillillillillillillillillillillill',
      '撮影者ロビン・ヴェイル港の灯り撮影所',
      `Photo by ${ACCENT} Ma\u0301rquez Ve\u0301lez de la Pen\u0303a Garci\u0301a`,
      `${FLAG}${FLAG}${FLAG}${FLAG}${FLAG}${FLAG}${FLAG}${FLAG}${FLAG}${FLAG} Harbor Lights`,
      `${FAMILY}${FAMILY}${FAMILY}${FAMILY}${FAMILY}${FAMILY}${FAMILY}${FAMILY}`,
      `Photo by Robin Vale ${FAMILY} on Unsplash ${FLAG} 撮影 ${ACCENT} unsplash.com/photos/harbor-lights-pier-at-dawn`,
    ];
    const sizes = [4, 6, 8, 10, 12, 16, 20, 24, 30, 40, 50, 64, 80, 100, 128, 160, 200, 256, 320, 400];
    it.each(credits)('%s', (credit) => {
      const whole = new Set(graphemes(credit));
      for (const width of sizes) {
        for (const height of [12, 40, 120, 400]) {
          const box = creditBox(credit, width, height, 0, fontMeasure);
          if (!box) continue;
          for (const line of box.lines) {
            expect(fontMeasure(line, box.size)).toBeLessThanOrEqual(box.width - 2 * box.padX + 1e-9);
            expect(/^\p{M}/u.test(line)).toBe(false);
            // Every character drawn is one of the credit's own, whole (an ellipsis aside): no flag or joined emoji cut.
            for (const character of graphemes(line)) if (character !== '\u2026' && character !== ' ') expect(whole.has(character)).toBe(true);
          }
        }
      }
    });
  });

  it('sits inside the border', () => {
    const box = creditBox(CREDIT, 800, 600, 8, measure);
    if (!box) throw new Error('no box');
    expect(box.x + box.width).toBeCloseTo(792, 6);
    expect(box.y + box.height).toBeCloseTo(592, 6);
  });
});

describe('measureCreditLine', () => {
  const real = Konva.Text;
  afterEach(() => {
    (Konva as { Text: unknown }).Text = real;
  });

  it('builds nothing new for a line it has measured, and measures again when the fonts change', () => {
    let built = 0;
    // A stand-in for Konva's Text: counts what is built, half the size wide a character.
    (Konva as { Text: unknown }).Text = function Counted(this: unknown, config: { text: string; fontSize: number }) {
      built += 1;
      return { getTextWidth: () => Array.from(config.text).length * config.fontSize * 0.5, destroy: () => undefined };
    };
    const line = `Harbor Lights ${String(Math.random())}`;
    const first = measureCreditLine(line, 9);
    expect(built).toBe(1);
    expect(measureCreditLine(line, 9)).toBe(first);
    expect(built).toBe(1);
    measureCreditLine(line, 10);
    expect(built).toBe(2);
    fontsStore.setState((s) => ({ version: s.version + 1 }));
    measureCreditLine(line, 9);
    expect(built).toBe(3);
  });
});

/** The elements a drawing holds, depth first. */
const allOf = (node: unknown): ReactElement<Record<string, unknown>>[] => {
  if (Array.isArray(node)) return node.flatMap(allOf);
  if (!isValidElement(node)) return [];
  const props = node.props as { children?: unknown };
  return [node as ReactElement<Record<string, unknown>>, ...allOf(props.children)];
};

describe('the drawing', () => {
  it('draws the credit once, the board’s ink on its paper, in the Dark view too, and none on the part cut away', async () => {
    const id = await picture();
    await store.getState().apply(creditChanges(records(), id, CREDIT));
    const draw = (colours: typeof PAPER_COLOURS, cutAway = false) => {
      const [item] = withDrawing(canvasItems(records(), boardId), (itemId) => itemFields(records()[itemId]?.props ?? {}), () => ({ sha256: 'abc', name: 'p.jpg', duration: '', missing: false, videoId: null }), () => null, null, 0);
      return allOf(item?.draw?.({ width: 400, height: 300, colours, zoom: 1, inView: true, ...(cutAway ? { cutAway } : {}) }));
    };
    for (const colours of [PAPER_COLOURS, canvasPalette('dark')]) {
      const drawn = draw(colours);
      const texts = drawn.filter((el) => typeof el.props.text === 'string' && el.props.text !== '');
      expect(texts.map((el) => el.props.text)).toEqual([CREDIT]);
      expect(texts[0]?.props.fill).toBe(BOARD_INK);
      expect(drawn.some((el) => el.props.fill === BOARD_PAPER)).toBe(true);
    }
    expect(draw(PAPER_COLOURS, true).some((el) => el.props.text === CREDIT)).toBe(false);
  });
});
