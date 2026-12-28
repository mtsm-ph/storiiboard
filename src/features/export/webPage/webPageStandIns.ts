import { readFileSync } from 'node:fs';
import { readOriginal } from '../../../core/media/store';
import type { PrintPage } from '../deckPdfWriter';
import { planPages, type Measure } from '../planPages';
import type { WebPageParts } from './run';
import type { WebPagePictures } from './pictures';

// Stand-ins for what the web page draws and what this computer holds (Export as a web page), so the whole run can be
// made in Node: pictures made of a counter (a JPEG's or a PNG's first bytes, then filler), the plans' pages laid out by
// the app's own planPages with a plain measure, maps for each place, every zone New York's. Each stand-in that would
// read a stored picture reads it (readOriginal) and then makes bytes of its own, as the real drawing does. Tests only:
// nothing in the app imports it.

const JPEG_START = [0xff, 0xd8, 0xff, 0xe0];
const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Bytes that start as a JPEG does, `size` long, filled from `seed`. */
export function fakeJpeg(seed: number, size = 64): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 8)).map((_, i) => (seed * 31 + i * 7) % 251);
  bytes.set(JPEG_START);
  return bytes;
}

/** Bytes that start as a PNG does, `size` long, filled from `seed`. */
export function fakePng(seed: number, size = 64): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 12)).map((_, i) => (seed * 17 + i * 5) % 251);
  bytes.set(PNG_START);
  return bytes;
}

/** A plain measure: half the type size a character. */
export const plainMeasure: Measure = (text, _face, size) => text.length * size * 0.5;

export interface StandInOptions {
  /** Each frame's picture's size in bytes. */
  frameBytes?: number;
  /** Frames (by shot id) whose drawing throws. */
  throwFor?: ReadonlySet<string>;
  /** Called after each frame is drawn, with the shot's id. */
  afterFrame?: (shotId: string) => void;
  /** Frames (by shot id) whose picture the file no longer holds: drawn, as renderFrame draws them, with `pictureMissing`. */
  missingFor?: ReadonlySet<string>;
}

/** What the stand-ins were asked to do. */
export interface StandInCalls {
  frames: string[];
  paints: number;
  stored: number;
}

/** Stand-in pictures, and what they were asked. */
export function standInPictures(options: StandInOptions = {}): { pictures: WebPagePictures; calls: StandInCalls } {
  const calls: StandInCalls = { frames: [], paints: 0, stored: 0 };
  const pictures: WebPagePictures = {
    frame: async (records, file, shot) => {
      calls.frames.push(shot.id);
      if (options.throwFor?.has(shot.id)) throw new Error('A damaged picture');
      // The stored picture is read, as renderFrame reads it, and never passed on.
      const mediaId = shot.props.media_id;
      const media = typeof mediaId === 'string' ? records[mediaId] : undefined;
      const sha = typeof media?.props.file === 'string' ? media.props.file : null;
      if (sha && (await readOriginal(file, sha).catch(() => null))) calls.stored += 1;
      options.afterFrame?.(shot.id);
      return { jpeg: fakeJpeg(calls.frames.length, options.frameBytes), pictureMissing: options.missingFor?.has(shot.id) === true };
    },
    plans: (args, views) => {
      const pages = planPages(args.records, args.projectId, views, { paper: args.paper ?? 'letter', unit: args.planUnit ?? 'metres', underlay: true, grid: true, title: args.title, now: new Date('2026-12-12T15:30:00Z'), zones: new Map(), measure: plainMeasure });
      const draw = (index: number): Promise<PrintPage> => {
        const page = pages[index];
        if (!page) throw new Error('No such page');
        return Promise.resolve({ format: 'letter', orientation: 'landscape', width: page.size.width, height: page.size.height, background: '#FFFFFF', ops: [] } as unknown as PrintPage);
      };
      return Promise.resolve({ pages, draw, unreadable: 0 });
    },
    paint: (page) => {
      calls.paints += 1;
      return Promise.resolve({ bytes: fakePng(1000 + calls.paints), unprintable: 0, type: 'image/png', width: Math.round((page.width * 200) / 72), height: Math.round((page.height * 200) / 72) });
    },
    logo: async (file, company) => {
      if (!file || !company?.logoSha256) return null;
      const stored = await readOriginal(file, company.logoSha256).catch(() => null);
      if (stored) calls.stored += 1;
      return stored ? fakePng(7) : null;
    },
  };
  return { pictures, calls };
}

const fileOf = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

/** Stand-ins for what this computer holds, and what they were asked. */
export function standInParts(pictures: WebPagePictures): { parts: WebPageParts; mapsAsked: string[] } {
  const mapsAsked: string[] = [];
  const parts: WebPageParts = {
    pictures,
    zones: () => Promise.resolve('America/New_York'),
    forecasts: () => Promise.resolve(new Map()),
    maps: (sheet, skip) => {
      const maps = new Map<string, { jpeg: Uint8Array; credit: string }>();
      for (const location of sheet.locations) {
        if (!location.place || skip.has(location.record.id)) continue;
        mapsAsked.push(location.record.id);
        maps.set(location.record.id, { jpeg: fakeJpeg(500 + mapsAsked.length), credit: '© OpenStreetMap contributors' });
      }
      return Promise.resolve(maps);
    },
    fonts: () =>
      Promise.resolve({
        // Stand-ins for the fonts' bytes: the page only carries them.
        fonts: { sans: new Uint8Array([1, 2, 3, 4]), mono: new Uint8Array([5, 6, 7, 8]) },
        licences: { interTight: fileOf('../../../ui/fonts/intertight/OFL.txt'), jetBrainsMono: fileOf('../../../ui/fonts/jetbrainsmono/OFL.txt') },
        icon: new Uint8Array(readFileSync(new URL('../../../../src-tauri/icons/32x32.png', import.meta.url))),
      }),
  };
  return { parts, mapsAsked };
}
