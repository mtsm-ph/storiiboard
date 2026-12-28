import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeDriver } from './nodeDriver';
import { makeTestFolder, type TestFolder } from './testFolder';

// S1.2, as sbd.rs's configure: the app's schema has no triggers or views, so a received file holding one is refused
// before it is opened for edits, in the words the page shows for any file that isn't a project. Made-up names only.

let folder: TestFolder;

beforeEach(() => {
  folder = makeTestFolder();
});

afterEach(() => {
  folder.remove();
});

/** A project file, closed, with `sql` added behind the app's back. */
async function projectHolding(sql: string): Promise<string> {
  const path = folder.path('Harbor Lights.sbd');
  const made = await nodeDriver.create(path);
  await made.tx([{ sql: 'CREATE TABLE shots (id TEXT PRIMARY KEY, lens INTEGER)', params: [] }]);
  await made.close();
  // Defensive off: whoever makes a hostile file isn't held by the flag, and newer Node sets it by default.
  const db = new DatabaseSync(path, { defensive: false });
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  return path;
}

describe('nodeDriver refuses schema objects the app never makes', () => {
  it('a project holding a trigger is refused', async () => {
    const path = await projectHolding(
      'CREATE TABLE seen (id TEXT); CREATE TRIGGER copy_shots AFTER INSERT ON shots BEGIN INSERT INTO seen VALUES (new.id); END;',
    );
    await expect(nodeDriver.open(path)).rejects.toThrow("This file isn't a Storiiboard project.");
  });

  it('a project holding a view is refused', async () => {
    const path = await projectHolding('CREATE VIEW wide_shots AS SELECT id FROM shots WHERE lens < 35;');
    await expect(nodeDriver.open(path)).rejects.toThrow("This file isn't a Storiiboard project.");
  });

  // SQLite compares a schema row's type ignoring case when it loads the file, so a row retyped in another case still
  // works: the check must not be fooled by it.
  it('a project holding a trigger retyped in capitals is refused', async () => {
    const path = await projectHolding(
      'CREATE TABLE seen (id TEXT); CREATE TRIGGER copy_shots AFTER INSERT ON shots BEGIN INSERT INTO seen VALUES (new.id); END;' +
        " PRAGMA writable_schema = ON; UPDATE sqlite_master SET type = 'TRIGGER' WHERE name = 'copy_shots';",
    );
    await expect(nodeDriver.open(path)).rejects.toThrow("This file isn't a Storiiboard project.");
  });

  it('a project holding a view retyped in another case is refused', async () => {
    const path = await projectHolding(
      'CREATE VIEW wide_shots AS SELECT id FROM shots WHERE lens < 35;' +
        " PRAGMA writable_schema = ON; UPDATE sqlite_master SET type = 'View' WHERE name = 'wide_shots';",
    );
    await expect(nodeDriver.open(path)).rejects.toThrow("This file isn't a Storiiboard project.");
  });

  it('a project is opened with an untrusted schema', async () => {
    const path = await projectHolding('CREATE TABLE notes (id TEXT);');
    const file = await nodeDriver.open(path);
    try {
      expect(await file.query('PRAGMA trusted_schema')).toEqual([{ trusted_schema: 0 }]);
    } finally {
      await file.close();
    }
  });
});
