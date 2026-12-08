import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createProjectStore } from '../../app/projectStore';
import { setLocale } from '../../core/i18n';
import { getRecord } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, openProject, type Project } from '../../core/storage/project';
import { importProjectJson, projectJsonBytes, readProjectJson } from '../../core/storage/projectJson';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { addShot } from '../storyboard/board';
import { storyboardPdf, type PdfFonts } from './pdfStoryboard';
import { scenesIn } from './scope';
import { shotListCsv } from './shotListCsv';

// The AI-generated mark (7.9, Phase 7 decision 13) in what goes out: a column in the shot list CSV, a tag in the
// storyboard PDF beside the frame's number, and kept through the project's JSON round trip with the look line.

const font = (name: string) => new Uint8Array(readFileSync(new URL(`./fonts/${name}.ttf`, import.meta.url)));
const fonts: PdfFonts = {
  sans: font('InterTight-Regular'),
  sansSemiBold: font('InterTight-SemiBold'),
  sansBold: font('InterTight-Bold'),
  mono: font('JetBrainsMono-Regular'),
  monoBold: font('JetBrainsMono-Bold'),
};
const jpeg = new Uint8Array(readFileSync(new URL('../../../e2e/fixtures/images/srgb.jpg', import.meta.url)));

/** Page one's text items with where each starts, in PDF points. */
async function pageItems(bytes: Uint8Array): Promise<{ str: string; x: number; y: number }[]> {
  const pdf = await getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false }).promise;
  const content = await (await pdf.getPage(1)).getTextContent();
  const items = content.items.flatMap((item) => ('str' in item ? [{ str: item.str, x: Number(item.transform[4]), y: Number(item.transform[5]) }] : []));
  await pdf.destroy();
  return items;
}

let folder: TestFolder;
let project: Project;
const store = createProjectStore();
let ids: string[] = [];
beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Bey County.sbd'), { driver: nodeDriver, backups: false });
  await store.getState().open(project);
  await store.getState().apply([
    { kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4', name: 'Diner', int_ext: 'INT', day_night: 'NIGHT' } } },
  ]);
  ids = [];
  for (let i = 0; i < 3; i += 1) {
    const added = addShot(store.getState().records, project.projectId, 'sc4');
    await store.getState().apply(added.changes);
    ids.push(added.shotId);
  }
});
afterEach(async () => {
  setLocale('en');
  await store.getState().close();
  folder.remove();
});

const records = () => store.getState().records;
/**
 * A picture record with no bytes is enough here: the mark reads a frame's `media_id`, that the picture is there and live
 * (round 2), and `picture_ai`.
 */
const markAi = (id: string) =>
  store.getState().apply([
    { kind: 'create', record: { id: `${id}-m`, type: 'media', parentId: id, sortKey: 'V', props: { kind: 'image' } } },
    { kind: 'update', id, set: { media_id: `${id}-m`, picture_ai: true } },
  ]);
/** A mark on a frame whose picture is missing: deleted for good by Empty Trash and named again by a History restore. */
const markMissing = (id: string) => store.getState().apply([{ kind: 'update', id, set: { media_id: `${id}-gone`, picture_ai: true } }]);

describe('the shot list CSV’s AI column', () => {
  // Past the byte-order mark every export starts with.
  const lines = (scope: Parameters<typeof shotListCsv>[2] = { kind: 'project' }) =>
    shotListCsv(records(), project.projectId, scope).slice(1).trimEnd().split('\r\n');
  /** The AI column's cell on each row (Kevin, Dec 7: the column is on every export). */
  const aiCells = (scope: Parameters<typeof shotListCsv>[2] = { kind: 'project' }) => {
    const [header = '', ...rows] = lines(scope);
    const column = header.split(',').indexOf('AI image');
    expect(column).toBeGreaterThan(-1);
    return rows.map((row) => row.split(',')[column]);
  };

  it('is on an unmarked board’s CSV, empty on every row, with the custom fields after it (Kevin, Dec 7)', async () => {
    expect(lines()[0]?.endsWith(',Departments,Scene approvals,AI image')).toBe(true);
    expect(aiCells()).toEqual(['', '', '']);
    await store.getState().apply([{ kind: 'update', id: ids[2] ?? '', set: { custom: { Drone: 'no', Rig: 'arm' } } }]);
    const [header = '', ...rows] = lines();
    expect(header.endsWith(',Departments,Scene approvals,AI image,Drone,Rig')).toBe(true);
    const column = header.split(',').indexOf('AI image');
    expect(header.split(',').indexOf('Drone')).toBe(column + 1);
    expect(rows.map((row) => row.split(',')[column])).toEqual(['', '', '']);
    expect(rows[2]?.split(',').slice(column)).toEqual(['', 'no', 'arm']);
  });

  it('says yes for a marked frame, empty for the rest, before the custom fields', async () => {
    expect(aiCells()).toEqual(['', '', '']);
    await store.getState().apply([{ kind: 'update', id: ids[2] ?? '', set: { custom: { Drone: 'no' } } }]);
    await markAi(ids[1] ?? '');
    const [header = '', ...rows] = lines();
    expect(header.endsWith(',Departments,Scene approvals,AI image,Drone')).toBe(true);
    const column = header.split(',').indexOf('AI image');
    expect(rows.map((row) => [row.split(',')[4], row.split(',')[column]])).toEqual([
      ['4A', ''],
      ['4B', 'yes'],
      ['4C', ''],
    ]);
    // In Spanish, its header and its yes as the other columns are.
    setLocale('es');
    const [spanish = '', , marked = ''] = lines();
    expect(spanish).toContain(',Imagen IA,');
    expect(marked.split(',')[spanish.split(',').indexOf('Imagen IA')]).toBe('sí');
  });

  it('reads no mark on a frame without a picture, and none from a scene not exported', async () => {
    await store.getState().apply([{ kind: 'update', id: ids[0] ?? '', set: { picture_ai: true } }]);
    expect(aiCells()).toEqual(['', '', '']);
    await store.getState().apply([
      { kind: 'create', record: { id: 'sc5', type: 'scene', parentId: project.projectId, sortKey: 'W', props: { number: '5' } } },
    ]);
    const added = addShot(records(), project.projectId, 'sc5');
    await store.getState().apply(added.changes);
    await markAi(added.shotId);
    expect(aiCells({ kind: 'scene', sceneId: 'sc4' })).toEqual(['', '', '']);
    expect(aiCells({ kind: 'scene', sceneId: 'sc5' })).toEqual(['yes']);
  });

  it('reads no mark on a frame whose picture is missing or in the Trash (round 2)', async () => {
    await markMissing(ids[0] ?? '');
    expect(aiCells()).toEqual(['', '', '']);
    await markAi(ids[1] ?? '');
    await store.getState().apply([{ kind: 'trash', id: `${ids[1] ?? ''}-m` }]);
    expect(aiCells()).toEqual(['', '', '']);
    await markAi(ids[2] ?? '');
    const [header = '', ...rows] = lines();
    const column = header.split(',').indexOf('AI image');
    expect(rows.map((row) => row.split(',')[column])).toEqual(['', '', 'yes']);
  });
});

describe('the storyboard PDF’s AI tag', () => {
  it('prints AI beside a marked frame’s number, on its line, and on no other frame', async () => {
    await markAi(ids[1] ?? '');
    const { bytes } = await storyboardPdf({
      title: 'Bey County',
      scenes: scenesIn(records(), project.projectId, { kind: 'project' }),
      aspect: 16 / 9,
      watermark: null,
      fonts,
      frame: () => Promise.resolve({ jpeg }),
      now: new Date('2026-12-06T12:00:00Z'),
      records: records(),
    });
    const items = await pageItems(bytes);
    const tags = items.filter((item) => item.str === 'AI');
    expect(tags).toHaveLength(1);
    const number = items.find((item) => item.str === '4B');
    expect(number).toBeDefined();
    expect(tags[0]?.y).toBeCloseTo(number?.y ?? 0, 1);
    expect(tags[0]?.x).toBeGreaterThan(number?.x ?? 0);
    // Its neighbours' numbers are on the same line, further off: the tag sits before 4C's.
    const next = items.find((item) => item.str === '4C');
    expect(tags[0]?.x).toBeLessThan(next?.x ?? 0);
  });

  it('prints no tag beside a frame whose picture is missing (round 2)', async () => {
    await markMissing(ids[1] ?? '');
    const { bytes } = await storyboardPdf({
      title: 'Bey County',
      scenes: scenesIn(records(), project.projectId, { kind: 'project' }),
      aspect: 16 / 9,
      watermark: null,
      fonts,
      frame: () => Promise.resolve({ jpeg }),
      now: new Date('2026-12-06T12:00:00Z'),
      records: records(),
    });
    const items = await pageItems(bytes);
    expect(items.some((item) => item.str === '4B')).toBe(true);
    expect(items.filter((item) => item.str === 'AI')).toHaveLength(0);
  });
});

describe('the mark and the look line in the project’s JSON', () => {
  it('come back as they were', async () => {
    await markAi(ids[0] ?? '');
    await store.getState().apply([{ kind: 'update', id: project.projectId, set: { look: 'Kodak 500T; avoid lens flares.' } }]);
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, new Date('2026-12-06T12:00:00Z'))));
    const copy = folder.path('Copy.sbd');
    await importProjectJson(nodeDriver, copy, data, new Date('2026-12-06T12:00:00Z'));
    const opened = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      expect((await getRecord(opened.file, ids[0] ?? ''))?.props.picture_ai).toBe(true);
      expect((await getRecord(opened.file, project.projectId))?.props.look).toBe('Kodak 500T; avoid lens flares.');
    } finally {
      await opened.close();
    }
  });
});
