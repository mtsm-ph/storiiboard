import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { lutStatements, prepareLut } from '../media/lut';
import { apply, undo } from '../ops/ops';
import type { ProjectFile, Row, SqlDriver } from './driver';
import { createMemoryDriver } from './memoryDriver';
import { MIGRATIONS } from './migrations';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import {
  importProjectJson,
  ProjectJsonChangedError,
  ProjectJsonError,
  projectJsonBytes,
  projectJsonChunks,
  projectJsonSize,
  projectJsonText,
  projectJsonTitle,
  readProjectJson,
  type JsonTable,
  type JsonValue,
  type ProjectJson,
} from './projectJson';
import { markSeenStatement } from './seen';
import { makeTestFolder, type TestFolder } from './testFolder';
import { nameVersion } from './versions';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// Project data as JSON (2.9): the whole project out and back with nothing lost, History, Trash, pictures, LUTs,
// versions and all. The test fills a project with one of everything the file holds, exports it, imports the JSON as a
// new project, and holds every table of the two files to each other, row for row and byte for byte.

let folder: TestFolder;
let project: Project;
const at = () => new Date('2026-11-07T12:00:00.000Z');

const bytes = (seed: number, length: number) => new Uint8Array(length).map((_, i) => (i * seed + 7) % 256);
/** The SHA-256 of bytes(3, 512), the project's picture: a stored file is named by its own hash (6.27b round 3). */
const PICTURE_SHA = 'e4546bbb050e861f8e5a54dff16ebccdcdc809c88220d2b3af6e0b6da3d2a5ff';

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Bey County.sbd'), { driver: nodeDriver, backups: false });
  const file = project.file;
  const root = project.projectId;
  // A picture and its thumbnail (bytes of every value 0 to 255), a LUT, frames, one in the Trash, an undone edit.
  // The picture's real SHA-256 (of bytes(3, 512)): an import leaves out a file whose bytes aren't the ones its name says.
  const sha = PICTURE_SHA;
  await file.tx([
    {
      sql: `INSERT INTO media_files (id, sha256, mime, width, height, byte_size, color_space, created_at, updated_at, bytes)
        VALUES (?, ?, 'image/png', 4, 4, 512, 'srgb', ?, ?, ?)`,
      params: ['m1', sha, at().toISOString(), at().toISOString(), bytes(3, 512)],
    },
    {
      sql: `INSERT INTO thumbnails (id, sha256, long_edge, mime, width, height, created_at, updated_at, bytes)
        VALUES (?, ?, 640, 'image/jpeg', 4, 4, ?, ?, ?)`,
      params: ['t1', sha, at().toISOString(), at().toISOString(), bytes(5, 300)],
    },
  ]);
  const lut = await prepareLut('SLog3 to 709.cube', 'TITLE "x"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
  if (!lut.ok) throw new Error('a good cube');
  await apply(
    file,
    [
      { kind: 'create', record: { id: 'sc4', type: 'scene', parentId: root, sortKey: 'a', props: { number: '4', heading: 'INT. DINER – NIGHT' } } },
      {
        kind: 'create',
        record: { id: 's1', type: 'shot', parentId: 'sc4', sortKey: 'a', props: { number: '4A', media_id: 'p1', lens_mm: 35, notes: 'Ñandú “quoted”   line' } },
      },
      { kind: 'create', record: { id: 'p1', type: 'media', parentId: 's1', sortKey: 'a', props: { kind: 'image', sha256: sha, width: 4, height: 4 } } },
      { kind: 'create', record: { id: 's2', type: 'shot', parentId: 'sc4', sortKey: 'b', props: { number: '4B' } } },
      // A person (3.5), contacts and all: the export is the whole project, private fields included.
      {
        kind: 'create',
        record: {
          id: 'pe1',
          type: 'person',
          parentId: root,
          sortKey: 'a',
          props: { name: 'Ana Ruiz', role: 'hmu', departments: ['hmu', 'vfx'], phone: '+1 212 555 0100', email: 'ana@example.com', custom: { Agent: 'Lou' } },
        },
      },
    ],
    { author: 'Kevin', now: at, alsoWrite: lutStatements('lut-1', lut.lut, at()) },
  );
  await apply(file, [{ kind: 'trash', id: 's2' }], { author: 'Kevin', now: at });
  await apply(file, [{ kind: 'update', id: 's1', set: { lens_mm: 50 } }], { author: 'Kevin', now: at });
  await undo(file, { author: 'Kevin', now: at });
  const [group] = await file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1');
  await nameVersion(file, { name: 'Lock', note: 'Before the recce', opGroupId: String(group?.id), createdBy: 'Kevin' }, at());
  await file.tx([
    markSeenStatement('s1', ['camera', 'art'], at().toISOString()),
    {
      sql: `INSERT INTO slate_numbers (id, scene_id, number, shot_id, created_at, updated_at) VALUES ('n1', 'sc4', '4B', 's2', ?, ?)`,
      params: [at().toISOString(), at().toISOString()],
    },
  ]);
});

afterEach(async () => {
  await project.close();
  folder.remove();
});

/**
 * Every table of a file, row for row in stored order, blobs as bytes. A query can't return bytes on the desktop
 * (sbd.rs), and the drivers refuse it too (B3, 6.14), so the query leaves out every value whose own type is blob (the
 * value's type counts, not the column's) and each of those is read with readBlob, as the app reads them.
 */
async function everything(file: ProjectFile): Promise<Record<string, Row[]>> {
  const tables = await file.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  const all: Record<string, Row[]> = {};
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
  for (const { name } of tables) {
    const table = quote(String(name));
    // table_xinfo, not table_info: it lists generated and hidden columns too, which `SELECT *` would have compared.
    const columns = (await file.query('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid', [String(name)])).map((c) => String(c.name));
    const selected = columns.flatMap((column, i) => [
      `CASE WHEN typeof(${quote(column)}) = 'blob' THEN NULL ELSE ${quote(column)} END AS ${quote(column)}`,
      `typeof(${quote(column)}) = 'blob' AS "__blob_${String(i)}"`,
    ]);
    const rows: Row[] = [];
    for (const found of await file.query(`SELECT rowid AS "__rowid", ${selected.join(', ')} FROM ${table} ORDER BY rowid`)) {
      const row: Row = {};
      for (const [i, column] of columns.entries()) {
        row[column] = found[column] ?? null;
        if (found[`__blob_${String(i)}`] !== 1) continue;
        // readBlob answers null for an empty blob, as the desktop does; it is still a blob, of no bytes.
        row[column] = (await file.readBlob(`SELECT ${quote(column)} FROM ${table} WHERE rowid = ?`, [found.__rowid ?? null])) ?? new Uint8Array(0);
      }
      rows.push(row);
    }
    all[String(name)] = rows;
  }
  return all;
}

/** What may differ in an imported copy: its own file id, and the app that last opened it. */
function withoutOwnIds(tables: Record<string, Row[]>): Record<string, Row[]> {
  return { ...tables, meta: (tables.meta ?? []).filter((row) => row.key !== 'file_id' && row.key !== 'app_version') };
}

describe('project data as JSON (2.9)', () => {
  it('carries the whole project out and back: every table, row for row, byte for byte', async () => {
    const text = new TextDecoder().decode(await projectJsonBytes(project.file, at()));
    const data = readProjectJson(text);
    expect(data.schema_version).toBe(MIGRATIONS.length);
    expect(projectJsonTitle(data)).toBe('Bey County');
    // A row to a line, so it reads and diffs a row at a time.
    expect(text.split('\n').some((line) => line.startsWith('["s1","shot",'))).toBe(true);
    expect(text).toContain('"rows":[\n[');

    const copy = folder.path('Bey County (imported).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const before = await everything(project.file);
      const after = await everything(imported.file);
      expect(withoutOwnIds(after)).toEqual(withoutOwnIds(before));
      // The pictures' bytes, the Trash, History, the version, Seen and slate numbers all came across.
      expect(after.media_files?.[0]?.bytes).toEqual(bytes(3, 512));
      expect(after.records?.find((r) => r.id === 's2')?.trashed_at).not.toBeNull();
      expect(after.ops?.length).toBe(before.ops?.length);
      expect(after.versions?.[0]?.name).toBe('Lock');
      expect(JSON.parse(String(after.records?.find((r) => r.id === 'pe1')?.props))).toMatchObject({ departments: ['hmu', 'vfx'], phone: '+1 212 555 0100', custom: { Agent: 'Lou' } });
      // Its own file id: a new file, whose backups are its own.
      const id = (rows: Row[] | undefined) => rows?.find((r) => r.key === 'file_id')?.value;
      expect(id(after.meta)).not.toBe(id(before.meta));
      // Out again, it's the same JSON but for the moment and the id.
      const again = new TextDecoder().decode(await projectJsonBytes(imported.file, at()));
      // (Opening a file writes its id if it has none and which app opened it last, as any open does: those rows aside.)
      const strip = (json: string) =>
        json
          .split('\n')
          .filter((line) => !line.includes('"file_id"') && !line.includes('"app_version",'))
          .join('\n');
      expect(strip(again)).toBe(strip(text));
    } finally {
      await imported.close();
    }
  });

  it('carries setups and the frames in them out and back, one in the Trash too (6.0)', async () => {
    const file = project.file;
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'u1', type: 'setup', parentId: 'sc4', sortKey: 'a', props: { name: 'Window side' } } },
        { kind: 'create', record: { id: 'u2', type: 'setup', parentId: 'sc4', sortKey: 'b', props: { name: '' } } },
        { kind: 'update', id: 's1', set: { setup_id: 'u1' } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'u2' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (setups).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('s1')?.props))).toMatchObject({ setup_id: 'u1' });
      expect(row('u1')?.type).toBe('setup');
      expect(JSON.parse(String(row('u1')?.props))).toEqual({ name: 'Window side' });
      expect(row('u2')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries a room, its walls and the scene pointing at it out and back, a wall in the Trash too (6.2a)', async () => {
    const file = project.file;
    const room = { kind: 'room', name: 'Diner', location_id: 'loc1' };
    const north = { kind: 'wall', x: 0, y: -0.05, width: 3.5, height: 0.1, rotation: 0, height_m: 2.4, name: 'North' };
    const east = { kind: 'wall', x: 1.595, y: 1.855, width: 3.81, height: 0.1, rotation: 90 };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'r1', type: 'plan', parentId: project.projectId, sortKey: 'a', props: room } },
        { kind: 'update', id: 'sc4', set: { room_id: 'r1' } },
        { kind: 'create', record: { id: 'w1', type: 'plan_item', parentId: 'r1', sortKey: 'a', props: north } },
        { kind: 'create', record: { id: 'w2', type: 'plan_item', parentId: 'r1', sortKey: 'b', props: east } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'w2' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (plan).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('sc4')?.props))).toMatchObject({ room_id: 'r1' });
      expect(JSON.parse(String(row('r1')?.props))).toEqual(room);
      expect(JSON.parse(String(row('w1')?.props))).toEqual(north);
      expect(JSON.parse(String(row('w2')?.props))).toEqual(east);
      expect(row('w2')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries a shared room, its copy, doors and windows, and a setup’s own plan out and back (6.2b)', async () => {
    const file = project.file;
    const room = { kind: 'room', name: 'Diner', location_id: 'loc1' };
    const copied = { kind: 'room', name: 'Diner (SC 04)', location_id: 'loc1' };
    const wall = { kind: 'wall', x: 0, y: -0.05, width: 4, height: 0.1, rotation: 0 };
    const door = { kind: 'door', wall_id: 'w1', along_m: 1, width_m: 0.9, hinge: 'end', swing: 'right', height_m: 2.1, name: 'Kitchen door' };
    const window = { kind: 'window', wall_id: 'w1', along_m: 2.8, width_m: 1.2 };
    const copiedDoor = { ...door, wall_id: 'w2' };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'r1', type: 'plan', parentId: project.projectId, sortKey: 'a', props: room } },
        { kind: 'create', record: { id: 'r2', type: 'plan', parentId: project.projectId, sortKey: 'b', props: copied } },
        { kind: 'update', id: 'sc4', set: { room_id: 'r2' } },
        { kind: 'create', record: { id: 'w1', type: 'plan_item', parentId: 'r1', sortKey: 'a', props: wall } },
        { kind: 'create', record: { id: 'd1', type: 'plan_item', parentId: 'r1', sortKey: 'b', props: door } },
        { kind: 'create', record: { id: 'n1', type: 'plan_item', parentId: 'r1', sortKey: 'c', props: window } },
        { kind: 'create', record: { id: 'w2', type: 'plan_item', parentId: 'r2', sortKey: 'a', props: wall } },
        { kind: 'create', record: { id: 'd2', type: 'plan_item', parentId: 'r2', sortKey: 'b', props: copiedDoor } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'n1' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (rooms).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('sc4')?.props))).toMatchObject({ room_id: 'r2' });
      expect(JSON.parse(String(row('r2')?.props))).toEqual(copied);
      expect(JSON.parse(String(row('d1')?.props))).toEqual(door);
      expect(JSON.parse(String(row('d2')?.props))).toEqual(copiedDoor);
      expect(JSON.parse(String(row('n1')?.props))).toEqual(window);
      expect(row('n1')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries library icons out and back: a set piece in the room, a setup’s own, one this version doesn’t know, one in the Trash (6.3)', async () => {
    const file = project.file;
    const room = { kind: 'room', name: 'Diner' };
    const sofa = { kind: 'icon', icon: 'set-art/sofa', x: -1, y: -0.45, width: 2, height: 0.9, rotation: 30, height_m: 0.8, name: 'Hero couch' };
    const stand = { kind: 'icon', icon: 'grip/c-stand', x: 1.55, y: -0.45, width: 0.9, height: 0.9, rotation: 0 };
    const piano = { kind: 'icon', icon: 'set-art/grand-piano', x: 3, y: 3, width: 1.6, height: 1.5, rotation: 0, finish: 'gloss' };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'r1', type: 'plan', parentId: project.projectId, sortKey: 'a', props: room } },
        { kind: 'update', id: 'sc4', set: { room_id: 'r1' } },
        { kind: 'create', record: { id: 'u1', type: 'setup', parentId: 'sc4', sortKey: 'a', props: { name: '' } } },
        { kind: 'create', record: { id: 'own', type: 'plan', parentId: 'u1', sortKey: 'a', props: { kind: 'setup', name: '' } } },
        { kind: 'create', record: { id: 'i1', type: 'plan_item', parentId: 'r1', sortKey: 'a', props: sofa } },
        { kind: 'create', record: { id: 'i2', type: 'plan_item', parentId: 'own', sortKey: 'a', props: stand } },
        { kind: 'create', record: { id: 'i3', type: 'plan_item', parentId: 'r1', sortKey: 'b', props: piano } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'i2' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (icons).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('i1')?.props))).toEqual(sofa);
      expect(JSON.parse(String(row('i2')?.props))).toEqual(stand);
      expect(row('i2')?.trashed_at).not.toBeNull();
      expect(JSON.parse(String(row('i3')?.props))).toEqual(piano);
      expect(row('i2')?.parent_id).toBe('own');
    } finally {
      await imported.close();
    }
  });

  it('carries cameras out and back: their body, frames, shown frame, typed lens, side and height (6.4)', async () => {
    const file = project.file;
    const room = { kind: 'room', name: 'Diner' };
    const cam = { kind: 'camera', icon: 'camera/dolly-track', x: 0.5, y: 0.5, width: 1, height: 3, rotation: 45, body_id: 'fx3', shot_ids: ['f1', 'f2'], shown_shot_id: 'f2', lens_mm: 50, lens_id: 'ana', on_side: true, height_m: 1.5, name: 'A cam' };
    const bare = { kind: 'camera', icon: 'camera/camera', x: 2, y: 2, width: 0.4, height: 0.4, rotation: 0 };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'r1', type: 'plan', parentId: project.projectId, sortKey: 'a', props: room } },
        { kind: 'update', id: 'sc4', set: { room_id: 'r1' } },
        { kind: 'create', record: { id: 'u1', type: 'setup', parentId: 'sc4', sortKey: 'a', props: { name: '' } } },
        { kind: 'create', record: { id: 'own', type: 'plan', parentId: 'u1', sortKey: 'a', props: { kind: 'setup', name: '' } } },
        { kind: 'create', record: { id: 'c1', type: 'plan_item', parentId: 'own', sortKey: 'a', props: cam } },
        { kind: 'create', record: { id: 'c2', type: 'plan_item', parentId: 'own', sortKey: 'b', props: bare } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'c2' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (cameras).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('c1')?.props))).toEqual(cam);
      expect(JSON.parse(String(row('c2')?.props))).toEqual(bare);
      expect(row('c2')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries lights, flags and diffusion out and back: their gear item, watts, beam and height, and a gear item’s watts (6.5)', async () => {
    const file = project.file;
    const light = { kind: 'light', icon: 'lighting/fresnel', x: 0.5, y: 0.5, width: 0.4, height: 0.4, rotation: 135, gear_id: 'k1', watts: 650, beam_deg: 25, height_m: 2.4, name: 'Key' };
    const flag = { kind: 'flag', icon: 'grip/floppy', x: 1, y: 1, width: 1.22, height: 0.05, rotation: 90, gear_id: 'k1', height_m: 1.8 };
    const frame = { kind: 'diffusion', icon: 'grip/overhead-8x8', x: 2, y: 2, width: 2.44, height: 2.44, rotation: 0, name: 'Overhead' };
    const gear = { name: 'Fresnel 1K', department: 'grip-electric', watts: 1200 };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'k1', type: 'gear_item', parentId: project.projectId, sortKey: 'a', props: gear } },
        { kind: 'create', record: { id: 'u1', type: 'setup', parentId: 'sc4', sortKey: 'a', props: { name: '' } } },
        { kind: 'create', record: { id: 'own', type: 'plan', parentId: 'u1', sortKey: 'a', props: { kind: 'setup', name: '' } } },
        { kind: 'create', record: { id: 'l1', type: 'plan_item', parentId: 'own', sortKey: 'a', props: light } },
        { kind: 'create', record: { id: 'f1', type: 'plan_item', parentId: 'own', sortKey: 'b', props: flag } },
        { kind: 'create', record: { id: 'd1', type: 'plan_item', parentId: 'own', sortKey: 'c', props: frame } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'd1' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (lights).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('l1')?.props))).toEqual(light);
      expect(JSON.parse(String(row('f1')?.props))).toEqual(flag);
      expect(JSON.parse(String(row('d1')?.props))).toEqual(frame);
      expect(JSON.parse(String(row('k1')?.props))).toEqual(gear);
      expect(row('d1')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries the room’s north and a sun path out and back: its rotation, its time, one in the Trash (6.6)', async () => {
    const file = project.file;
    const north = { kind: 'north', icon: 'production/north', x: 0.7, y: 0.7, width: 0.6, height: 0.6, rotation: 35 };
    const sun = { kind: 'sun', icon: 'lighting/sun-path', x: 1, y: 1, width: 0.8, height: 0.8, rotation: 0, time: '14:30' };
    const gone = { ...sun, time: '07:15' };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'room1', type: 'plan', parentId: project.projectId, sortKey: 'r', props: { kind: 'room', name: 'Diner' } } },
        { kind: 'create', record: { id: 'n1', type: 'plan_item', parentId: 'room1', sortKey: 'a', props: north } },
        { kind: 'create', record: { id: 'u6', type: 'setup', parentId: 'sc4', sortKey: 'a', props: { name: '' } } },
        { kind: 'create', record: { id: 'own6', type: 'plan', parentId: 'u6', sortKey: 'a', props: { kind: 'setup', name: '' } } },
        { kind: 'create', record: { id: 'sun1', type: 'plan_item', parentId: 'own6', sortKey: 'a', props: sun } },
        { kind: 'create', record: { id: 'sun2', type: 'plan_item', parentId: 'own6', sortKey: 'b', props: gone } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'sun2' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (sun).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('n1')?.props))).toEqual(north);
      expect(JSON.parse(String(row('sun1')?.props))).toEqual(sun);
      expect(JSON.parse(String(row('sun2')?.props))).toEqual(gone);
      expect(row('sun2')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries marks out and back: a character’s, a camera’s later position, a plain one, one in the Trash (6.7)', async () => {
    const file = project.file;
    const box = { x: 1, y: 1, width: 0.5, height: 0.5, rotation: 0 };
    const ana = { kind: 'mark', icon: 'cast/cast-mark', ...box, character_id: 'ch7' };
    const next = { kind: 'mark', icon: 'cast/next-position', ...box, x: 2, character_id: 'ch7' };
    const plain = { kind: 'mark', icon: 'cast/tape-mark', ...box, width: 0.3, height: 0.28 };
    const cam = { kind: 'camera', icon: 'camera/dolly-track', x: 0, y: 0, width: 1, height: 3, rotation: 90 };
    const later = { kind: 'mark', icon: 'cast/next-position', x: 3, y: 4, width: 1, height: 3, rotation: 90, camera_id: 'cam7' };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'ch7', type: 'character', parentId: project.projectId, sortKey: 'c', props: { name: 'ANA' } } },
        { kind: 'create', record: { id: 'blk7', type: 'plan', parentId: 'sc4', sortKey: 'b', props: { kind: 'blocking', name: '' } } },
        { kind: 'create', record: { id: 'm1', type: 'plan_item', parentId: 'blk7', sortKey: 'a', props: ana } },
        { kind: 'create', record: { id: 'm2', type: 'plan_item', parentId: 'blk7', sortKey: 'b', props: next } },
        { kind: 'create', record: { id: 'm3', type: 'plan_item', parentId: 'blk7', sortKey: 'c', props: plain } },
        { kind: 'create', record: { id: 'u7', type: 'setup', parentId: 'sc4', sortKey: 'g', props: { name: '' } } },
        { kind: 'create', record: { id: 'own7', type: 'plan', parentId: 'u7', sortKey: 'a', props: { kind: 'setup', name: '' } } },
        { kind: 'create', record: { id: 'cam7', type: 'plan_item', parentId: 'own7', sortKey: 'a', props: cam } },
        { kind: 'create', record: { id: 'm4', type: 'plan_item', parentId: 'own7', sortKey: 'b', props: later } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'm3' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (marks).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('m1')?.props))).toEqual(ana);
      expect(JSON.parse(String(row('m2')?.props))).toEqual(next);
      expect(JSON.parse(String(row('m3')?.props))).toEqual(plain);
      expect(JSON.parse(String(row('m4')?.props))).toEqual(later);
      expect(row('m3')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries a mark’s `order` out and back, a character’s and a camera’s (6.7 review)', async () => {
    const file = project.file;
    const box = { x: 1, y: 1, width: 0.5, height: 0.5, rotation: 0 };
    const ana = { kind: 'mark', icon: 'cast/cast-mark', ...box, character_id: 'ch8', order: 'V' };
    const later = { kind: 'mark', icon: 'cast/next-position', ...box, x: 3, camera_id: 'cam8', order: 'l' };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'ch8', type: 'character', parentId: project.projectId, sortKey: 'c', props: { name: 'ANA' } } },
        { kind: 'create', record: { id: 'blk8', type: 'plan', parentId: 'sc4', sortKey: 'b', props: { kind: 'blocking', name: '' } } },
        { kind: 'create', record: { id: 'o1', type: 'plan_item', parentId: 'blk8', sortKey: 'a', props: ana } },
        { kind: 'create', record: { id: 'u8', type: 'setup', parentId: 'sc4', sortKey: 'g', props: { name: '' } } },
        { kind: 'create', record: { id: 'own8', type: 'plan', parentId: 'u8', sortKey: 'a', props: { kind: 'setup', name: '' } } },
        { kind: 'create', record: { id: 'cam8', type: 'plan_item', parentId: 'own8', sortKey: 'a', props: { kind: 'camera', icon: 'camera/camera', ...box } } },
        { kind: 'create', record: { id: 'o2', type: 'plan_item', parentId: 'own8', sortKey: 'b', props: later } },
      ],
      { author: 'Kevin', now: at },
    );
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (order).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('o1')?.props))).toEqual(ana);
      expect(JSON.parse(String(row('o2')?.props))).toEqual(later);
    } finally {
      await imported.close();
    }
  });

  it('carries camera bodies, lenses and a frame’s lens out and back, every Phase 6 prop as written (6.1)', async () => {
    const file = project.file;
    const body = { name: 'FX3', kind: 'camera_body', sensor_mode: 'Full frame 16:9', sensor_width_mm: 35.6, sensor_height_mm: 20, camera_letter: 'A' };
    const phone = { name: 'Phone', kind: 'camera_body', sensor_mode: 'Focal lengths as full-frame equivalents', sensor_width_mm: 36, sensor_height_mm: 24, camera_letter: 'B', focal_equivalent: true };
    const zoom = { name: 'Angénieux', kind: 'lens', focal_min_mm: 24, focal_max_mm: 70, squeeze: 2 };
    const prime = { name: 'Cooke 35', kind: 'lens', focal_min_mm: 35, focal_max_mm: 35 };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'g1', type: 'gear_item', parentId: project.projectId, sortKey: 'a', props: body } },
        { kind: 'create', record: { id: 'g2', type: 'gear_item', parentId: project.projectId, sortKey: 'b', props: phone } },
        { kind: 'create', record: { id: 'g3', type: 'gear_item', parentId: project.projectId, sortKey: 'c', props: zoom } },
        { kind: 'create', record: { id: 'g4', type: 'gear_item', parentId: project.projectId, sortKey: 'd', props: prime } },
        { kind: 'update', id: 's1', set: { lens_id: 'g3', lens_mm: 50 } },
      ],
      { author: 'Kevin', now: at },
    );
    // A lens in the Trash goes out and comes back in the Trash, its frame's id kept.
    await apply(file, [{ kind: 'trash', id: 'g4' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Bey County (lenses).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(JSON.parse(String(row('s1')?.props))).toMatchObject({ lens_id: 'g3', lens_mm: 50 });
      expect(JSON.parse(String(row('g1')?.props))).toEqual(body);
      expect(JSON.parse(String(row('g2')?.props))).toEqual(phone);
      expect(JSON.parse(String(row('g3')?.props))).toEqual(zoom);
      expect(JSON.parse(String(row('g4')?.props))).toEqual(prime);
      expect(row('g4')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
  });

  it('carries unavailable dates out and back under their person, a removed one and one it can’t read too (7.3)', async () => {
    const file = project.file;
    const week = { from: '2026-11-24', to: '2026-11-28', state: 'unavailable', note: 'Family wedding' };
    const gone = { from: '2026-12-01', to: '2026-12-01', state: 'unavailable', note: '' };
    const odd = { from: 'soon', to: 'later', state: 'tentative' };
    await apply(
      file,
      [
        { kind: 'create', record: { id: 'av1', type: 'availability', parentId: 'pe1', sortKey: 'a', props: week } },
        { kind: 'create', record: { id: 'av2', type: 'availability', parentId: 'pe1', sortKey: 'b', props: gone } },
        { kind: 'create', record: { id: 'av3', type: 'availability', parentId: 'pe1', sortKey: 'c', props: odd } },
      ],
      { author: 'Kevin', now: at },
    );
    await apply(file, [{ kind: 'trash', id: 'av2' }], { author: 'Kevin', now: at });
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(file, at())));
    const copy = folder.path('Harbor Lights (availability).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const after = await everything(imported.file);
      expect(withoutOwnIds(after).records).toEqual(withoutOwnIds(await everything(file)).records);
      const row = (id: string) => after.records?.find((r) => r.id === id);
      expect(row('av1')).toMatchObject({ type: 'availability', parent_id: 'pe1' });
      expect(JSON.parse(String(row('av1')?.props))).toEqual(week);
      expect(JSON.parse(String(row('av3')?.props))).toEqual(odd);
      expect(row('av2')?.trashed_at).not.toBeNull();
    } finally {
      await imported.close();
    }
    // As Project data, the live stretches go with their person and the removed one stays out, as the Trash does.
    const text = new TextDecoder().decode(await projectJsonBytes(file, at(), undefined, undefined, 'project_data'));
    const records = readProjectJson(text).tables.records;
    const ids = (records?.rows ?? []).map((r) => r[records?.columns.indexOf('id') ?? -1]);
    expect(ids).toEqual(expect.arrayContaining(['pe1', 'av1', 'av3']));
    expect(ids).not.toContain('av2');
  });

  it('imports a project exported at an older schema, then upgrades it as on open', async () => {
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    // Schema 7 had no video tables: the same project without them, said to be at 7.
    const older: ProjectJson = { ...data, schema_version: 7, tables: { ...data.tables } };
    delete older.tables.luts;
    // Nor schema 10's notification read state.
    delete older.tables.notification_cursors;
    delete older.tables.notification_reads;
    // Nor schema 11's cached lookups.
    delete older.tables.lookups;
    const meta = older.tables.meta;
    if (!meta) throw new Error('meta');
    const value = meta.columns.indexOf('value');
    const key = meta.columns.indexOf('key');
    older.tables.meta = { ...meta, rows: meta.rows.map((row) => (row[key] === 'schema_version' ? row.map((cell, i) => (i === value ? '7' : cell)) : row)) };
    const copy = folder.path('Older.sbd');
    await importProjectJson(nodeDriver, copy, older, at());
    const opened = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      expect(opened.migration).toMatchObject({ from: 7, to: MIGRATIONS.length });
      expect((await opened.file.query("SELECT id FROM records WHERE id = 's1'")).length).toBe(1);
    } finally {
      await opened.close();
    }
  });

  it('refuses what isn’t a project it can read, naming why', () => {
    const problem = (text: string) => {
      try {
        readProjectJson(text);
        return null;
      } catch (error) {
        return error instanceof ProjectJsonError ? error.problem : 'other';
      }
    };
    expect(problem('{not json')).toBe('notJson');
    expect(problem('{"format":"something else"}')).toBe('notProject');
    expect(problem('{"format":"storiiboard-project","format_version":2,"schema_version":1,"tables":{}}')).toBe('formatNewer');
    expect(problem(`{"format":"storiiboard-project","format_version":1,"schema_version":${String(MIGRATIONS.length + 1)},"tables":{}}`)).toBe(
      'schemaNewer',
    );
    expect(problem('{"format":"storiiboard-project","format_version":1,"schema_version":1,"tables":{"meta":{"columns":["id"],"rows":[["a","b"]]}}}')).toBe(
      'tables',
    );
    // A number too large to be exact, a nested object.
    expect(problem('{"format":"storiiboard-project","format_version":1,"schema_version":1,"tables":{"meta":{"columns":["id"],"rows":[[1e300]]}}}')).toBe(
      'tables',
    );
    // A limit of its own here, so the test holds no 400 MB string.
    expect(() => readProjectJson(' '.repeat(101), 100)).toThrow(ProjectJsonError);
    expect(() => projectJsonText(new Uint8Array(101).buffer, 100)).toThrow(ProjectJsonError);
    // Not UTF-8: refused, never read with replacement characters.
    try {
      projectJsonText(new Uint8Array([0x7b, 0xff, 0x7d]).buffer);
      expect.unreachable();
    } catch (error) {
      expect(error instanceof ProjectJsonError && error.problem).toBe('notJson');
    }
  });

  it('refuses a JSON whose rows say another schema than its header', async () => {
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    const meta = data.tables.meta;
    if (!meta) throw new Error('meta');
    const key = meta.columns.indexOf('key');
    const said = (rows: typeof meta.rows) => JSON.stringify({ ...data, tables: { ...data.tables, meta: { ...meta, rows } } });
    expect(() => readProjectJson(said(meta.rows.filter((row) => row[key] !== 'schema_version')))).toThrow(ProjectJsonError);
    const value = meta.columns.indexOf('value');
    expect(() => readProjectJson(said(meta.rows.map((row) => (row[key] === 'schema_version' ? row.map((c, i) => (i === value ? '7' : c)) : row)))))
      .toThrow(ProjectJsonError);
  });

  it('puts rows back in any order, references checked once at commit; a row naming what isn’t there is refused in words', async () => {
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    const { thumbnails, media_files: pictures, op_groups: groups, ...rest } = data.tables;
    if (!thumbnails || !pictures || !groups) throw new Error('tables');
    // Every op group before the earlier ones it names (undo_top, stack_below): only checks deferred to the commit
    // take it. (Tables go in in the schema's order whatever the JSON's, so it's rows within a table that can be out.)
    const reordered: ProjectJson = { ...data, tables: { thumbnails, ...rest, op_groups: { ...groups, rows: [...groups.rows].reverse() }, media_files: pictures } };
    const copy = folder.path('Reordered.sbd');
    await importProjectJson(nodeDriver, copy, reordered, at());
    const opened = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      expect((await opened.file.query('SELECT count(*) AS n FROM op_groups'))[0]?.n).toBe(groups.rows.length);
    } finally {
      await opened.close();
    }
    // A thumbnail of a picture that isn't there: SQLite refuses it at commit, and it's said as data that doesn't fit.
    const orphan: ProjectJson = { ...data, tables: { ...data.tables, media_files: { ...pictures, rows: [] } } };
    await expect(importProjectJson(nodeDriver, folder.path('Orphan.sbd'), orphan, at())).rejects.toMatchObject({ problem: 'tables' });
  });

  it('says SQLite refusing a row as data that doesn’t fit, and anything else as it is', async () => {
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    const found = data.tables.records;
    if (!found) throw new Error('records');
    const records: JsonTable = found;
    const props = records.columns.indexOf('props');
    const type = records.columns.indexOf('type');
    const broken = (change: (row: JsonValue[]) => JsonValue[]): ProjectJson => ({
      ...data,
      tables: { ...data.tables, records: { ...records, rows: records.rows.map((row) => (row[0] === 's1' ? change(row) : row)) } },
    });
    // Props that aren't JSON (a CHECK), a record with no type (NOT NULL), the same id twice (UNIQUE).
    const cases: ProjectJson[] = [
      broken((row) => row.map((cell, i) => (i === props ? 'not json' : cell))),
      broken((row) => row.map((cell, i) => (i === type ? null : cell))),
      { ...data, tables: { ...data.tables, records: { ...records, rows: [...records.rows, records.rows[records.rows.length - 1] ?? []] } } },
    ];
    for (const [n, json] of cases.entries()) {
      await expect(importProjectJson(nodeDriver, folder.path(`Broken ${String(n)}.sbd`), json, at())).rejects.toMatchObject({ problem: 'tables' });
    }
    // The disk, not the data: said as it is.
    // The import writes through createWhole (whole or not there, Kevin Dec 8), so the fake wraps that, not create.
    const full: typeof nodeDriver = {
      ...nodeDriver,
      createWhole: (path, fill) =>
        nodeDriver.createWhole(path, (file) =>
          fill({
            ...file,
            path: file.path,
            tx: (statements, options) =>
              statements.some((s) => s.sql.startsWith('PRAGMA defer_foreign_keys'))
                ? Promise.reject(new Error('database or disk is full'))
                : file.tx(statements, options),
            query: (sql, params) => file.query(sql, params),
            close: () => file.close(),
          }),
        ),
    };
    await expect(importProjectJson(full, folder.path('Full.sbd'), data, at())).rejects.toThrow('database or disk is full');
  });

  it('reads one consistent project: an edit landing mid-read starts it again, and one that never stops is refused', async () => {
    let edits = 0;
    const edit = async () => {
      edits += 1;
      await apply(project.file, [{ kind: 'update', id: 's1', set: { notes: `take ${String(edits)}` } }], { now: at });
    };
    // Once, between tables: read again, and the JSON has the edit, its frame and its step together.
    let landed = false;
    let passes = 0;
    const pending: Promise<void>[] = [];
    const chunks = await projectJsonChunks(project.file, at(), (table) => {
      if (table === 'meta') passes += 1;
      if (table === 'ops' && !landed) {
        landed = true;
        pending.push(edit());
      }
    });
    await Promise.all(pending);
    const text = chunks.join('');
    expect(passes).toBe(2);
    // The frame and its step from the same read.
    const records = readProjectJson(text).tables.records;
    expect(records?.rows.some((row) => row[0] === 's1' && JSON.stringify(row).includes('take 1'))).toBe(true);
    expect(readProjectJson(text).tables.ops?.rows.some((row) => JSON.stringify(row).includes('take 1'))).toBe(true);
    // Every time: refused, rather than a JSON that might not import.
    const always: Promise<void>[] = [];
    await expect(
      projectJsonChunks(project.file, at(), (table) => {
        if (table === 'ops') always.push(edit());
      }),
    ).rejects.toBeInstanceOf(ProjectJsonChangedError);
    await Promise.all(always);
  });

  it('as Project data (3.14), leaves out the Trash and History, and imports back as exactly that', async () => {
    const file = project.file;
    // A second picture only a frame in the Trash shows: deleted material, so it stays out too.
    // SHA-256 of bytes(7, 4).
    const other = 'ec2e6853d5606e0ebca599ae54a4e0d35aaa8f96140e41ba4bed08e08fd67a9a';
    await file.tx([
      {
        sql: `INSERT INTO media_files (id, sha256, mime, width, height, byte_size, color_space, created_at, updated_at, bytes)
          VALUES ('m2', ?, 'image/png', 4, 4, 4, 'srgb', ?, ?, ?)`,
        params: [other, at().toISOString(), at().toISOString(), bytes(7, 4)],
      },
    ]);
    await apply(file, [
      { kind: 'create', record: { id: 's3', type: 'shot', parentId: 'sc4', sortKey: 'c', props: { number: '4C', media_id: 'p3' } } },
      { kind: 'create', record: { id: 'p3', type: 'media', parentId: 's3', sortKey: 'a', props: { kind: 'image', file: other } } },
    ]);
    await apply(file, [{ kind: 'trash', id: 's3' }], { author: 'Ana Ruiz' });
    await file.tx([markSeenStatement('s3', ['camera'], at().toISOString())]);
    // A stroke erased on a frame that stays (a kind Empty Trash doesn't take), and a third picture a live frame and a
    // trashed one both show, in the app's own shape (`file`).
    // SHA-256 of bytes(11, 4).
    const shared = '1f5fbdfc558d608aa5ce3bcf18400080ea4d5d9e13cf297b7dfcb38139b92ec6';
    await file.tx([
      {
        sql: `INSERT INTO media_files (id, sha256, mime, width, height, byte_size, color_space, created_at, updated_at, bytes)
          VALUES ('m3', ?, 'image/png', 4, 4, 4, 'srgb', ?, ?, ?)`,
        params: [shared, at().toISOString(), at().toISOString(), bytes(11, 4)],
      },
    ]);
    await apply(file, [
      { kind: 'create', record: { id: 'k1', type: 'stroke', parentId: 's1', sortKey: 'k', props: { tool: 'pen', points: [0, 0, 1, 1], width: 2 } } },
      { kind: 'create', record: { id: 's5', type: 'shot', parentId: 'sc4', sortKey: 'e', props: { number: '4E', media_id: 'p5' } } },
      { kind: 'create', record: { id: 'p5', type: 'media', parentId: 's5', sortKey: 'a', props: { kind: 'image', file: shared } } },
      { kind: 'create', record: { id: 's6', type: 'shot', parentId: 'sc4', sortKey: 'f', props: { number: '4F', media_id: 'p6' } } },
      { kind: 'create', record: { id: 'p6', type: 'media', parentId: 's6', sortKey: 'a', props: { kind: 'image', file: shared } } },
    ]);
    await apply(file, [{ kind: 'trash', id: 'k1' }, { kind: 'trash', id: 's6' }], { author: 'Ana Ruiz' });

    const text = new TextDecoder().decode(await projectJsonBytes(file, at(), undefined, undefined, 'project_data'));
    const data = readProjectJson(text);
    expect(data.contents).toBe('project_data');
    const ids = (table: string, column: string) => {
      const t = data.tables[table];
      const at2 = t?.columns.indexOf(column) ?? -1;
      return (t?.rows ?? []).map((row) => row[at2]);
    };
    // The Trash: neither trashed frame nor what's under it; Seen with them; only the pictures what's left shows.
    expect(ids('records', 'id')).not.toContain('s2');
    expect(ids('records', 'id')).not.toContain('s3');
    expect(ids('records', 'id')).not.toContain('p3');
    expect(ids('records', 'id')).not.toContain('k1');
    expect(ids('records', 'id')).not.toContain('s6');
    expect(ids('records', 'id')).toEqual(expect.arrayContaining(['sc4', 's1', 'p1', 'pe1', 's5', 'p5']));
    expect(ids('records', 'trashed_at').every((value) => value === null)).toBe(true);
    expect(ids('shot_seen', 'shot_id')).toEqual(['s1', 's1']);
    // A picture a live frame shows stays, though a trashed one shows it too.
    expect(ids('media_files', 'sha256')).toEqual([PICTURE_SHA, shared]);
    expect(ids('thumbnails', 'sha256')).toEqual([PICTURE_SHA]);
    // The estimate counts only what's written: close to the file (the bytes are checked again once written), and less
    // than the archive's.
    const estimate = await projectJsonSize(file, 'project_data');
    expect(estimate).toBeGreaterThan(text.length * 0.7);
    expect(estimate).toBeLessThan(text.length * 1.3);
    expect(estimate).toBeLessThan(await projectJsonSize(file));
    // History, the version (a point in it) and read state: every table there, none of their rows; no one's name.
    for (const table of ['op_groups', 'ops', 'versions', 'notification_cursors', 'notification_reads', 'lookups']) {
      expect(data.tables[table]?.rows).toEqual([]);
    }
    expect(text).not.toContain('Kevin');
    expect(text).not.toContain('"Ana Ruiz",');
    // Slate numbers stay: a number on a slate is never given again.
    expect(ids('slate_numbers', 'number')).toEqual(['4B']);

    const copy = folder.path('Bey County (data).sbd');
    await importProjectJson(nodeDriver, copy, data, at());
    const imported = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      // Exactly what it held: out again, the same JSON but for the file's own id and the app that opened it.
      const again = new TextDecoder().decode(await projectJsonBytes(imported.file, at(), undefined, undefined, 'project_data'));
      const strip = (json: string) =>
        json
          .split('\n')
          .filter((line) => !line.includes('"file_id"') && !line.includes('"app_version",'))
          .join('\n');
      expect(strip(again)).toBe(strip(text));
      // Nothing to undo: a project with no History.
      expect(await undo(imported.file)).toBeNull();
      // As Full archive it's the same project, History and Trash still out (it never had them).
      const archive = readProjectJson(new TextDecoder().decode(await projectJsonBytes(imported.file, at())));
      expect(archive.contents).toBe('full_archive');
      expect(archive.tables.ops?.rows).toEqual([]);
    } finally {
      await imported.close();
    }
  });

  it('reads a file from before the choice as a full archive, and estimates Project data no larger', async () => {
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    const old = JSON.stringify({ ...data, contents: undefined });
    expect(readProjectJson(old).contents).toBe('full_archive');
    expect(await projectJsonSize(project.file, 'project_data')).toBeLessThan(await projectJsonSize(project.file));
  });

  it('knows about how large the JSON will be before it reads it', async () => {
    const size = await projectJsonSize(project.file);
    const actual = (await projectJsonBytes(project.file, at())).length;
    // An estimate for the early refusal; the bytes themselves decide just before the file is written.
    expect(size).toBeGreaterThan(actual * 0.8);
    expect(size).toBeLessThan(actual * 1.6);
  });

  it('refuses tables or columns the schema doesn’t have, and a path that’s taken', async () => {
    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    const extra: ProjectJson = { ...data, tables: { ...data.tables, secrets: { columns: ['id'], rows: [['x']] } } };
    await expect(importProjectJson(nodeDriver, folder.path('Extra.sbd'), extra, at())).rejects.toBeInstanceOf(ProjectJsonError);
    const records = data.tables.records;
    if (!records) throw new Error('records');
    const injected: ProjectJson = {
      ...data,
      tables: { ...data.tables, records: { columns: [...records.columns.slice(0, -1), 'updated_at") VALUES (1); DROP TABLE ops; --'], rows: records.rows } },
    };
    await expect(importProjectJson(nodeDriver, folder.path('Injected.sbd'), injected, at())).rejects.toBeInstanceOf(ProjectJsonError);
    await expect(importProjectJson(nodeDriver, project.file.path, data, at())).rejects.toThrow();
  });
});

describe('a new project from JSON is whole or not there (Kevin, Dec 8)', () => {
  const exported = async () => readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
  /** A thumbnail of a picture that isn't there: rows SQLite refuses at commit. */
  const orphaned = (data: ProjectJson): ProjectJson => {
    const pictures = data.tables.media_files;
    if (!pictures) throw new Error('media_files');
    return { ...data, tables: { ...data.tables, media_files: { ...pictures, rows: [] } } };
  };
  /** The Node driver, its import's write failing as a full disk would, after the schema went in. */
  const fullDisk: SqlDriver = {
    ...nodeDriver,
    createWhole: (path, fill) =>
      nodeDriver.createWhole(path, (file) =>
        fill({ ...file, tx: (statements, options) => (options?.imported ? Promise.reject(new Error('database or disk is full')) : file.tx(statements, options)) }),
      ),
  };

  it('leaves nothing at the path, and nothing beside it, when SQLite refuses the rows or the disk fails partway', async () => {
    const data = await exported();
    const before = readdirSync(folder.dir).sort();
    const target = folder.path('Imported.sbd');
    await expect(importProjectJson(nodeDriver, target, orphaned(data), at())).rejects.toMatchObject({ problem: 'tables' });
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(folder.dir).sort()).toEqual(before);
    await expect(importProjectJson(fullDisk, target, data, at())).rejects.toThrow('database or disk is full');
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(folder.dir).sort()).toEqual(before);
    // Tables the schema doesn't have, found once the schema is in: nothing left either.
    await expect(importProjectJson(nodeDriver, target, { ...data, tables: { ...data.tables, secrets: { columns: ['id'], rows: [['x']] } } }, at())).rejects.toBeInstanceOf(ProjectJsonError);
    expect(readdirSync(folder.dir).sort()).toEqual(before);
    // Whole, it is there under its name alone, closed (no lock beside it), and opens with every record.
    await importProjectJson(nodeDriver, target, data, at());
    expect(readdirSync(folder.dir).sort()).toEqual([...before, 'Imported.sbd'].sort());
    const imported = await openProject(target, { driver: nodeDriver, backups: false });
    try {
      expect((await imported.file.query('SELECT count(*) AS n FROM records'))[0]?.n).toBe(data.tables.records?.rows.length);
    } finally {
      await imported.close();
    }
  });

  it('never writes over a file that appears at the path while it writes, and leaves no staged file', async () => {
    const before = readdirSync(folder.dir).sort();
    const target = folder.path('Arriving.sbd');
    await expect(
      nodeDriver.createWhole(target, async (file) => {
        await file.tx([{ sql: 'CREATE TABLE shots (number TEXT)' }]);
        // Beside the target, hidden, never named .sbd.
        expect(file.path).not.toBe(target);
        expect(file.path.endsWith('.sbd')).toBe(false);
        expect(existsSync(target)).toBe(false);
        writeFileSync(target, 'another computer’s project');
      }),
    ).rejects.toThrow('A file already exists at that path.');
    expect(readFileSync(target, 'utf8')).toBe('another computer’s project');
    expect(readdirSync(folder.dir).sort()).toEqual([...before, 'Arriving.sbd'].sort());
    // A path that's taken is refused before anything is made.
    await expect(nodeDriver.createWhole(target, () => Promise.resolve())).rejects.toThrow('A file already exists at that path.');
    expect(readdirSync(folder.dir).sort()).toEqual([...before, 'Arriving.sbd'].sort());
  });

  it('in the page’s memory files too: a failed import leaves no file, a whole one is there under its name alone', async () => {
    const stored = new Map<string, string>();
    const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
    const memory = await createMemoryDriver({ wasm: createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm'), storage });
    const names = () => Object.keys(JSON.parse(stored.get('storiiboard.memory-files') ?? '{}') as Record<string, string>);
    const data = await exported();
    const target = '/memory/Imported.sbd';
    await expect(importProjectJson(memory, target, orphaned(data), at())).rejects.toMatchObject({ problem: 'tables' });
    expect(names()).toEqual([]);
    await expect(memory.open(target)).rejects.toThrow("There's no project file at that path.");
    const failing: SqlDriver = {
      ...memory,
      createWhole: (path, fill) => memory.createWhole(path, (file) => fill({ ...file, tx: (statements, options) => (options?.imported ? Promise.reject(new Error('database or disk is full')) : file.tx(statements, options)) })),
    };
    await expect(importProjectJson(failing, target, data, at())).rejects.toThrow('database or disk is full');
    expect(names()).toEqual([]);
    await importProjectJson(memory, target, data, at());
    expect(names()).toEqual([target]);
    const imported = await openProject(target, { driver: memory, backups: false });
    try {
      expect((await imported.file.query('SELECT count(*) AS n FROM records'))[0]?.n).toBe(data.tables.records?.rows.length);
    } finally {
      await imported.close();
    }
  });
});
