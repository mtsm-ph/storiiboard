import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COPIES_META_KEY } from '../model/copyKeys';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, openProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { apply, log, stepAfter, type Change } from './ops';

// A step's time and the project's department copies (D.4d review 3): every new step is later than every step before it
// (6.24, stepTime.test.ts) and than every copy's `made_at` the `copies` entry lists, read with the newest step when the
// file opens, so a slow clock never stamps a step made after a copy before it. An entry this version can't read adds
// nothing. Made-up project only: Harbor Lights.

const T = Date.parse('2026-11-16T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const frozen = { now: () => new Date(T) };

let folder: TestFolder;
let project: Project;
const path = () => folder.path('Harbor Lights.sbd');

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(path(), { driver: nodeDriver, backups: false, ...frozen });
});
afterEach(async () => {
  await project.close();
  folder.remove();
});

const scene = (id: string): Change => ({ kind: 'create', record: { id, type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: id } } });
const entry = (madeAt: unknown) => ({ copy_id: 'c1', departments: ['wardrobe'], made_at: madeAt, made_by: null, key: 'k', revoked_at: null, made: true });

/** Writes the `copies` row as stored text, then opens the file again, as the app does, so its clock is read afresh. */
async function withCopies(value: string): Promise<void> {
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, value] }]);
  await project.close();
  project = await openProject(path(), { driver: nodeDriver, backups: false, ...frozen });
}

const newest = async () => (await log(project.file)).at(-1)?.timestamp ?? '';

describe('a step after a department copy', () => {
  it('is stamped after a copy made a day ahead of this clock', async () => {
    const ahead = T + 24 * 60 * 60_000;
    await withCopies(JSON.stringify({ format: 1, copies: [entry(iso(T - 60_000)), entry(iso(ahead))] }));
    await apply(project.file, [scene('sc1')], frozen);
    expect(await newest()).toBe(iso(ahead + 1));
    await apply(project.file, [scene('sc2')], frozen);
    expect(await newest()).toBe(iso(ahead + 2));
  });

  for (const [name, value] of [
    ['not JSON', 'copies'],
    ['another format', JSON.stringify({ format: 2, copies: [entry(iso(T + 60_000))] })],
    ['copies not a list', JSON.stringify({ format: 1, copies: { a: entry(iso(T + 60_000)) } })],
    ['a made_at that isn’t a time', JSON.stringify({ format: 1, copies: [entry('later'), entry(42)] })],
    ['entries that aren’t objects, and a made_at that’s a number', JSON.stringify({ format: 1, copies: ['x', 5, null, { made_at: 7 }] })],
    // More than a year ahead of this clock (review 4): adds nothing, and never throws past a Date's last time.
    ['the last time a Date can hold', JSON.stringify({ format: 1, copies: [entry('+275760-09-13T00:00:00.000Z')] })],
    ['a made_at two years ahead', JSON.stringify({ format: 1, copies: [entry(iso(Date.now() + 2 * 366 * 24 * 60 * 60_000))] })],
  ] as const) {
    it(`takes nothing from an entry this version can’t read: ${name}`, async () => {
      await withCopies(value);
      await apply(project.file, [scene('sc1')], frozen);
      expect(await newest()).toBe(iso(T));
    });
  }

  it('takes nothing from a copy listed more than a year ahead (stepAfter), and never throws', async () => {
    for (const madeAt of ['+275760-09-13T00:00:00.000Z', iso(Date.now() + 2 * 366 * 24 * 60 * 60_000), 'later']) await stepAfter(project.file, madeAt);
    await apply(project.file, [scene('sc1')], frozen);
    expect(await newest()).toBe(iso(T));
  });
});
