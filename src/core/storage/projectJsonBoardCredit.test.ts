import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { itemFields } from '../../features/moodboards/items';
import type { Props } from '../model/record';
import { apply } from '../ops/ops';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { importProjectJson, projectJsonBytes, readProjectJson } from './projectJson';
import { makeTestFolder, type TestFolder } from './testFolder';

// Project data as JSON (2.9) with a board picture's `credit` (Kevin, Dec 12): out and back exactly, a value over the cap
// or of another type kept as the file has it and read by the rule.

let folder: TestFolder;
let project: Project;
const at = () => new Date('2026-12-12T12:00:00.000Z');

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
});

afterEach(async () => {
  await project.close();
  folder.remove();
});

describe('a credited board picture as JSON', () => {
  it('carries its credit out and back, an odd one as it is, read by the rule', async () => {
    const file = project.file;
    const root = project.projectId;
    const base = { kind: 'picture', x: 140.25, y: 50, width: 320, height: 225, rotation: 0 };
    const credited = { ...base, credit: 'Photo by Robin Vale on Unsplash' };
    const long = { ...base, credit: `${'a'.repeat(199)}\u{1F4F7}${'b'.repeat(50)}` };
    const odd = { ...base, credit: 42 };
    const lines = { ...base, credit: 'Photo by\nRobin Vale' };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'b1', type: 'board', parentId: root, sortKey: 'a', props: { kind: 'moodboard', name: 'Look' } } },
        { kind: 'create', record: { id: 'i1', type: 'board_item', parentId: 'b1', sortKey: 'a', props: credited } },
        { kind: 'create', record: { id: 'i2', type: 'board_item', parentId: 'b1', sortKey: 'b', props: long } },
        { kind: 'create', record: { id: 'i3', type: 'board_item', parentId: 'b1', sortKey: 'c', props: odd } },
        { kind: 'create', record: { id: 'i4', type: 'board_item', parentId: 'b1', sortKey: 'd', props: lines } },
      ],
      { author: 'Robin Vale', now: at },
    );
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Harbor Lights (credit).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const rows = await imported.file.query('SELECT id, type, parent_id, props FROM records ORDER BY id');
      const props = (id: string) => JSON.parse(String(rows.find((r) => r.id === id)?.props)) as Props;
      expect([props('i1'), props('i2'), props('i3'), props('i4')]).toEqual([credited, long, odd, lines]);
      expect(rows).toEqual(await file.query('SELECT id, type, parent_id, props FROM records ORDER BY id'));
      expect(itemFields(props('i1'))?.credit).toBe('Photo by Robin Vale on Unsplash');
      expect(itemFields(props('i2'))?.credit).toBe(`${'a'.repeat(199)}\u{1F4F7}`);
      expect(itemFields(props('i3'))?.credit).toBe('');
      expect(itemFields(props('i4'))?.credit).toBe('Photo by Robin Vale');
    } finally {
      await imported.close();
    }
  });
});
