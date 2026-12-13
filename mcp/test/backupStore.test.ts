import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { createProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { readProject } from '../src/project';
import { BACKUP_NEWER, BACKUP_STORE_FORM } from '../src/readOnlyFile';

// A backup in the store's form (D.7 part 4; docs/SBD_FORMAT.md, Backups: the store) has no `meta`: its rows are in
// `backup_meta`, with `backup_store`. The server looks for it before it reads the schema and refuses it in the app's
// words, changing nothing. Made-up project: Harbor Lights.

const folder = makeTestFolder();
let made = 0;

/** A project, then turned into a backup's store form as the app's writer leaves one, with `value` as its backup_store. */
async function storeFormBackup(value: string): Promise<string> {
  made += 1;
  const path = folder.path(`Harbor Lights 2026-12-13 09-0${String(made)}.sbd`);
  const project = await createProject(path, { driver: nodeDriver, backups: false });
  await project.close();
  const db = new DatabaseSync(path);
  try {
    db.exec('ALTER TABLE meta RENAME TO backup_meta');
    db.prepare("INSERT INTO backup_meta (id, key, value, created_at, updated_at) VALUES ('s', 'backup_store', ?, '', '')").run(value);
  } finally {
    db.close();
  }
  return path;
}

afterAll(() => {
  folder.remove();
});

describe('a backup in the store’s form (D.7 part 4)', () => {
  it('says the app’s words', () => {
    expect(BACKUP_STORE_FORM).toBe('This is a backup that keeps its files in its Backups folder. Use Open backup… so they are put back.');
    expect(BACKUP_NEWER).toBe('This backup was made by a newer version of Storiiboard. Update Storiiboard to open it.');
  });

  it('is refused before its schema is read, and left as it was', async () => {
    const path = await storeFormBackup('{"format":1}');
    const before = readFileSync(path);
    await expect(readProject(path)).rejects.toThrow(BACKUP_STORE_FORM);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('is refused as a newer version’s for format 2, or a value that can’t be read', async () => {
    for (const value of ['{"format":2}', 'not json', '{}']) {
      await expect(readProject(await storeFormBackup(value))).rejects.toThrow(BACKUP_NEWER);
    }
  });
});
