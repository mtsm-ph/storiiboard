import { readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SbdRecord } from '../../model/record';
import { apply, loadRecords, log } from '../../ops/ops';
import type { ProjectFile } from '../driver';
import { migrate, NewerProjectError } from '../migrate';
import { nodeDriver, setSyncForTests } from '../nodeDriver';
import { makeTestFolder, type TestFolder } from '../testFolder';
import { MIGRATIONS, SCHEMA_VERSION } from '.';
import { folders } from './017_folders';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// Schema 17 (D.7 part 1, folders): no table change and nothing rewritten. A schema 16 file is backed up before it
// migrates (the backup still reads 16), opens at 17 with every row as it was, and then takes folders and a file's
// folder_id through ops; a reader of schema 16 refuses a 17 file rather than stop on a record type it doesn't know.
// The project is made up: Harbor Lights.

let folder: TestFolder;
beforeEach(() => {
  folder = makeTestFolder();
});
afterEach(() => {
  folder.remove();
});

const at = '2026-12-12T10:00:00.000Z';
const late = '2026-12-13T09:00:00.000Z';

/** Every table's rows but meta's version, so "nothing else changed" can be compared exactly. */
async function everything(file: ProjectFile): Promise<Record<string, unknown[]>> {
  const tables = await file.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  const out: Record<string, unknown[]> = {};
  for (const { name } of tables) {
    const rows = await file.query(`SELECT * FROM "${String(name)}" ORDER BY rowid`);
    out[String(name)] = String(name) === 'meta' ? rows.filter((row) => row.key !== 'schema_version') : rows;
  }
  return out;
}

const create = (id: string, type: SbdRecord['type'], parentId: string | null, props: SbdRecord['props'], sortKey = id) => ({
  kind: 'create' as const,
  record: { id, type, parentId, sortKey, props },
});

/** A schema 16 project: a PDF and a link in Assets, a location with a photo. */
async function v16File(name = 'Harbor Lights.sbd'): Promise<string> {
  const path = folder.path(name);
  const file = await nodeDriver.create(path);
  await migrate(file, { isNew: true, migrations: MIGRATIONS.slice(0, 16), now: () => new Date(at) });
  await apply(
    file,
    [
      create('p', 'project', null, { name: 'Harbor Lights' }),
      create('pdf', 'media', 'p', { kind: 'pdf', file: 'a'.repeat(64), source_name: 'Pier permit.pdf', byte_size: 2048 }),
      create('link', 'media', 'p', { kind: 'link', url: 'https://example.com/recce', title: 'Recce' }),
      create('loc', 'location', 'p', { name: 'Pier 9' }),
      create('ph', 'media', 'loc', { kind: 'image', file: 'b'.repeat(64), mime: 'image/jpeg', width: 800, height: 600, color_space: 'srgb', source_name: 'pier.jpg' }),
    ],
    { now: () => new Date(at) },
  );
  await file.close();
  return path;
}

describe('schema 17: folders', () => {
  it('is the newest schema, after 16, with no table change and nothing rewritten', () => {
    expect(SCHEMA_VERSION).toBe(17);
    expect(MIGRATIONS[16]).toBe(folders);
    expect(folders.version).toBe(17);
    expect(MIGRATIONS[15]?.version).toBe(16);
    expect(folders.statements).toEqual([]);
    expect(folders.backfill).toBeUndefined();
  });

  it('backs a schema 16 file up first, then opens it at 17 with every row as it was', async () => {
    const path = await v16File();
    const file = await nodeDriver.open(path);
    try {
      const before = await everything(file);
      const steps = (await log(file)).length;
      const result = await migrate(file, { isNew: false, migrations: MIGRATIONS, now: () => new Date(late) });
      expect(result).toMatchObject({ from: 16, to: 17 });
      expect(result.backup).not.toBeNull();
      const backup = readdirSync(folder.dir).find((name) => name.startsWith('Harbor Lights.sbd.bak-v16-'));
      expect(backup).toBeDefined();
      const [version] = await file.query("SELECT value FROM meta WHERE key = 'schema_version'");
      expect(version?.value).toBe('17');
      expect(await everything(file)).toEqual(before);
      expect(await log(file)).toHaveLength(steps);
      // The backup was made before the migration ran: it still reads 16, with the same records.
      // Read as SQLite, read-only: the app opens only .sbd files, and a migration backup isn't one until renamed.
      const copy = new DatabaseSync(folder.path(String(backup)), { readOnly: true });
      try {
        const kept = copy.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
        expect(kept?.value).toBe('16');
        const rows = copy.prepare('SELECT id, type, parent_id, props FROM records ORDER BY id').all();
        expect(rows.map((row) => ({ ...row }))).toEqual(await file.query('SELECT id, type, parent_id, props FROM records ORDER BY id'));
      } finally {
        copy.close();
      }
    } finally {
      await file.close();
    }
  });

  it('then takes a folder and a file’s folder_id through ops, as any record', async () => {
    const path = await v16File();
    const file = await nodeDriver.open(path);
    try {
      await migrate(file, { isNew: false, migrations: MIGRATIONS, now: () => new Date(late) });
      await apply(file, [create('f1', 'folder', 'p', { name: 'Permits' }), { kind: 'update', id: 'pdf', set: { folder_id: 'f1' } }], { now: () => new Date(late) });
      const records = Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));
      expect(records.f1).toMatchObject({ type: 'folder', parentId: 'p', props: { name: 'Permits' } });
      expect(records.pdf?.props.folder_id).toBe('f1');
      expect(records.link?.props).toEqual({ kind: 'link', url: 'https://example.com/recce', title: 'Recce' });
    } finally {
      await file.close();
    }
  });

  it('is refused by a reader of schema 16, as made by a newer version', async () => {
    const path = folder.path('Harbor Lights 17.sbd');
    const made = await nodeDriver.create(path);
    await migrate(made, { isNew: true, migrations: MIGRATIONS, now: () => new Date(at) });
    await apply(made, [create('p', 'project', null, { name: 'Harbor Lights' }), create('f1', 'folder', 'p', { name: 'Permits' })], { now: () => new Date(at) });
    await made.close();
    const file = await nodeDriver.open(path);
    try {
      const refused = migrate(file, { isNew: false, migrations: MIGRATIONS.slice(0, 16), now: () => new Date(late) });
      await expect(refused).rejects.toBeInstanceOf(NewerProjectError);
      await expect(refused).rejects.toMatchObject({ fileVersion: 17, appVersion: 16 });
      await expect(refused).rejects.toThrow('file format 17; this version reads up to 16');
      // Nothing was written: no backup, and the file still reads 17.
      expect(readdirSync(folder.dir).some((name) => name.includes('.bak-'))).toBe(false);
      const [version] = await file.query("SELECT value FROM meta WHERE key = 'schema_version'");
      expect(version?.value).toBe('17');
    } finally {
      await file.close();
    }
  });
});
