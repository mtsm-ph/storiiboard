import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { createProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { readProject } from '../src/project';
import { openReadOnly } from '../src/readOnlyFile';

// S1.2: the app's schema has no triggers or views, and the app refuses a file holding one (src-tauri/src/sbd.rs,
// nodeDriver.ts). The server refuses it in the same words, changing nothing, so the assistant never reads a file the
// app wouldn't open. Made-up project: Harbor Lights.

const folder = makeTestFolder();
let made = 0;

/** A project the app made, then `sql` added behind its back. */
async function projectHolding(sql: string): Promise<string> {
  made += 1;
  const path = folder.path(`Harbor Lights ${String(made)}.sbd`);
  const project = await createProject(path, { driver: nodeDriver, backups: false });
  await project.close();
  // Defensive off: whoever makes a hostile file isn't held by the flag, and newer Node sets it by default.
  const db = new DatabaseSync(path, { defensive: false });
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  return path;
}

afterAll(() => {
  folder.remove();
});

describe('a project holding schema objects the app never makes (S1.2)', () => {
  it('a project holding a trigger is refused, and left as it was', async () => {
    const path = await projectHolding(
      "CREATE TRIGGER stamp_meta AFTER UPDATE ON meta BEGIN UPDATE meta SET value = 'x' WHERE key = 'note'; END;",
    );
    const before = readFileSync(path);
    await expect(readProject(path)).rejects.toThrow("This file isn't a Storiiboard project.");
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('a project holding a view is refused', async () => {
    const path = await projectHolding('CREATE VIEW every_meta AS SELECT key FROM meta;');
    await expect(readProject(path)).rejects.toThrow("This file isn't a Storiiboard project.");
  });

  // SQLite compares a schema row's type ignoring case when it loads the file, so a row retyped in another case still
  // works: the check must not be fooled by it.
  it('a project holding a trigger retyped in capitals is refused', async () => {
    const path = await projectHolding(
      "CREATE TRIGGER stamp_meta AFTER UPDATE ON meta BEGIN UPDATE meta SET value = 'x' WHERE key = 'note'; END;" +
        " PRAGMA writable_schema = ON; UPDATE sqlite_master SET type = 'TRIGGER' WHERE name = 'stamp_meta';",
    );
    await expect(readProject(path)).rejects.toThrow("This file isn't a Storiiboard project.");
  });

  it('a project holding a view retyped in another case is refused', async () => {
    const path = await projectHolding(
      'CREATE VIEW every_meta AS SELECT key FROM meta;' +
        " PRAGMA writable_schema = ON; UPDATE sqlite_master SET type = 'View' WHERE name = 'every_meta';",
    );
    await expect(readProject(path)).rejects.toThrow("This file isn't a Storiiboard project.");
  });

  it('a project is read with an untrusted schema', async () => {
    const path = await projectHolding('SELECT 1;');
    const file = openReadOnly(path);
    try {
      expect(await file.query('PRAGMA trusted_schema')).toEqual([{ trusted_schema: 0 }]);
    } finally {
      await file.close();
    }
  });
});
