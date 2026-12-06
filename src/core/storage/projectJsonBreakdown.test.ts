import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apply } from '../ops/ops';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { importProjectJson, projectJsonBytes, readProjectJson } from './projectJson';
import { makeTestFolder, type TestFolder } from './testFolder';

// Project data as JSON (2.9) with a scene's five breakdown lists (7.7): out and back with every line, in order.

let folder: TestFolder;
let project: Project;
const at = () => new Date('2026-12-06T12:00:00.000Z');

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
});

afterEach(async () => {
  await project.close();
  folder.remove();
});

describe('breakdown lists as JSON (7.7)', () => {
  it('carries the five lists out and back, line for line', async () => {
    const scene = {
      number: '4',
      name: 'Dock',
      breakdown_props: ['Brass lantern', 'Ticket stub', 'Rope “coil”'],
      breakdown_wardrobe: ['Yellow oilskin'],
      breakdown_vehicles: ['Rowing boat'],
      breakdown_stunts: ['Fall from the jetty'],
      breakdown_vfx: ['Sky replacement', `Harbour lights ${String.fromCodePoint(0x1f3ac)}`],
    };
    await apply(project.file, [{ kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'a', props: scene } }], { author: 'Robin Vale', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    const copy = folder.path('Harbor Lights (copy).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const rows = await imported.file.query('SELECT id, type, parent_id, props FROM records ORDER BY id');
      expect(JSON.parse(String(rows.find((r) => r.id === 'sc4')?.props))).toEqual(scene);
      expect(rows).toEqual(await project.file.query('SELECT id, type, parent_id, props FROM records ORDER BY id'));
    } finally {
      await imported.close();
    }
  });
});
