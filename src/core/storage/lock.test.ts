import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHANGED_ON_DISK } from './driver';
import { migrate } from './migrate';
import { nodeDriverFor } from './nodeDriver';
import { createProject, openProject } from './project';
import { arriveFromSync, makeTestFolder, type TestFolder } from './testFolder';

// Two computers sharing a synced folder, as two Node drivers with their own machine ids.
const studio = nodeDriverFor({ id: 'studio', name: 'Studio iMac' });
const laptop = nodeDriverFor({ id: 'laptop', name: 'Kevin’s MacBook Pro' });

let folder: TestFolder;
beforeEach(() => {
  folder = makeTestFolder();
});
afterEach(() => {
  folder.remove();
});

const lockFile = (name: string) => folder.path(`.${name}.lock`);

describe('the lock file next to an open project', () => {
  it('names the computer while the project is open, and goes when it closes', async () => {
    const project = await createProject(folder.path('Bey County.sbd'), { driver: studio, backups: false });
    expect(JSON.parse(readFileSync(lockFile('Bey County.sbd'), 'utf8'))).toMatchObject({
      app: 'Storiiboard',
      computer: 'Studio iMac',
      machine: 'studio',
    });
    expect(await laptop.lockHolder(folder.path('Bey County.sbd'))).toMatchObject({ computer: 'Studio iMac' });
    // A computer's own lock never warns it, even one left behind by a crash.
    expect(await studio.lockHolder(folder.path('Bey County.sbd'))).toBeNull();

    await project.close();
    expect(existsSync(lockFile('Bey County.sbd'))).toBe(false);
    expect(await laptop.lockHolder(folder.path('Bey County.sbd'))).toBeNull();
  });

  it('ignores a lock no one has refreshed for five minutes', async () => {
    writeFileSync(
      lockFile('Pilot.sbd'),
      JSON.stringify({ app: 'Storiiboard', computer: 'Studio iMac', machine: 'studio', session: 's', opened_at: 0, refreshed_at: Date.now() - 6 * 60 * 1000 }),
    );
    expect(await laptop.lockHolder(folder.path('Pilot.sbd'))).toBeNull();
  });

  it('leaves the lock alone when another computer took the project over', async () => {
    const path = folder.path('Pilot.sbd');
    const first = await createProject(path, { driver: studio, backups: false });
    const second = await laptop.open(path);
    await first.close();
    expect(await studio.lockHolder(path)).toMatchObject({ computer: 'Kevin’s MacBook Pro' });
    await second.close();
  });
});

describe('the check before every write', () => {
  it('refuses to write once a sync has put another file in its place, and writes nothing', async () => {
    const path = folder.path('Bey County.sbd');
    const file = await studio.create(path);
    await migrate(file, { isNew: true });
    await file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('a', 'k1', 'v', 't', 't')" }]);

    // The newer version arrives the way sync services deliver it: written beside, then renamed over.
    const incoming = await laptop.create(folder.path('incoming.sbd'));
    await migrate(incoming, { isNew: true });
    await incoming.close();
    arriveFromSync(folder.path('incoming.sbd'), path);

    const write = file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('b', 'k2', 'v', 't', 't')" }]);
    await expect(write).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.backup('scheduled', 'Bey County 2026-11-03 09-00.sbd')).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
  });

  it('keeps writing through its own edits', async () => {
    const file = await studio.create(folder.path('Pilot.sbd'));
    await migrate(file, { isNew: true });
    for (const key of ['a', 'b', 'c']) {
      await file.tx([{ sql: 'INSERT INTO meta (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', params: [key, key, 'v', 't', 't'] }]);
    }
    await expect(file.tx([{ sql: 'INSERT INTO nowhere VALUES (1)' }])).rejects.toThrow();
    await file.tx([{ sql: "DELETE FROM meta WHERE key = 'a'" }]);
    await file.close();
  });
});

describe('the file’s identity after every write', () => {
  const insert = (key: string) => ({
    sql: 'INSERT INTO meta (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    params: [key, key, 'v', 't', 't'],
  });

  /**
   * A computer whose next write, once its check has passed, finds `incoming.sbd` renamed over the project, as a sync
   * delivers a newer version. Windows refuses a rename over a file SQLite holds open: there the rename's error is kept,
   * so the test can say it failed rather than skip.
   */
  const renamingOver = (at: 'midWrite' | 'midTx' | 'midOpen' = 'midWrite') => {
    const incoming = folder.path('incoming.sbd');
    const seen: { renamed: boolean; error: NodeJS.ErrnoException | null } = { renamed: false, error: null };
    const driver = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      [at]: (path: string) => {
        if (!existsSync(incoming)) return;
        try {
          renameSync(incoming, path);
          seen.renamed = true;
        } catch (error) {
          seen.error = error as NodeJS.ErrnoException;
          rmSync(incoming);
        }
      },
    });
    const arrive = async () => {
      const file = await laptop.create(incoming);
      await migrate(file, { isNew: true });
      await file.close();
    };
    return { driver, seen, arrive };
  };

  /** The keys in the file now at the path, read by another computer. */
  const keysAt = async (path: string) => {
    const reader = await laptop.open(path);
    const rows = await reader.query("SELECT key FROM meta WHERE key LIKE 'k%' ORDER BY key");
    await reader.close();
    return rows.map((row) => row.key);
  };

  it('refuses a write that landed in a file a sync replaced meanwhile, and every write after it', async () => {
    const path = folder.path('Bey County.sbd');
    const { driver, seen, arrive } = renamingOver();
    const file = await driver.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    await arrive();

    const write = file.tx([insert('k2')]);
    if (process.platform === 'win32') {
      // Windows can't rename over the open project, so the write lands in the one file there is.
      await write;
      expect(seen.renamed).toBe(false);
      expect(seen.error?.code).toMatch(/^(EPERM|EBUSY|EACCES)$/);
      await file.tx([insert('k3')]);
      await file.close();
      expect(await keysAt(path)).toEqual(['k1', 'k2', 'k3']);
      return;
    }
    await expect(write).rejects.toThrow(CHANGED_ON_DISK);
    expect(seen.renamed).toBe(true);
    await expect(file.tx([insert('k3')])).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.compact()).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    // The newer file is untouched: neither edit went into it.
    expect(await keysAt(path)).toEqual([]);
  });

  it('refuses a compaction of a file a sync replaced meanwhile, and every write after it', async () => {
    const path = folder.path('Pilot.sbd');
    const { driver, seen, arrive } = renamingOver();
    const file = await driver.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    await arrive();

    const compacted = file.compact();
    if (process.platform === 'win32') {
      await compacted;
      expect(seen.renamed).toBe(false);
      expect(seen.error?.code).toMatch(/^(EPERM|EBUSY|EACCES)$/);
      await file.tx([insert('k2')]);
      await file.close();
      expect(await keysAt(path)).toEqual(['k1', 'k2']);
      return;
    }
    await expect(compacted).rejects.toThrow(CHANGED_ON_DISK);
    expect(seen.renamed).toBe(true);
    await expect(file.tx([insert('k2')])).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.compact()).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    expect(await keysAt(path)).toEqual([]);
  });

  it('keeps writing and compacting its own file', async () => {
    const path = folder.path('Pilot.sbd');
    const { driver, seen } = renamingOver();
    const file = await driver.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    await file.compact();
    await file.tx([insert('k2')]);
    await expect(file.tx([{ sql: 'INSERT INTO nowhere VALUES (1)' }])).rejects.toThrow();
    await file.compact();
    await file.tx([insert('k3')]);
    await file.close();
    expect(seen.renamed).toBe(false);
    expect(await keysAt(path)).toEqual(['k1', 'k2', 'k3']);
  });

  it('opens the file that is at the path when a sync replaces it while opening', async () => {
    const path = folder.path('Bey County.sbd');
    const made = await laptop.create(path);
    await migrate(made, { isNew: true });
    await made.close();
    const { driver, seen, arrive } = renamingOver('midOpen');
    await arrive();

    // Between SQLite's open and the identity: the open notices, and opens the newer file instead.
    const file = await driver.open(path);
    await file.tx([insert('k1')]);
    await file.close();
    expect(await keysAt(path)).toEqual(['k1']);
    if (process.platform === 'win32') {
      // Windows can't rename over the file SQLite has just opened, so the one file there is opens.
      expect(seen.renamed).toBe(false);
      expect(seen.error?.code).toMatch(/^(EPERM|EBUSY|EACCES)$/);
      return;
    }
    expect(seen.renamed).toBe(true);

    // Replaced again at every try: the open is refused rather than hand out a connection to an orphan.
    const template = folder.path('template.sbd');
    copyFileSync(path, template);
    let renames = 0;
    const replacing = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      midOpen: (at) => {
        copyFileSync(template, folder.path('incoming.sbd'));
        renameSync(folder.path('incoming.sbd'), at);
        renames += 1;
      },
    });
    await expect(replacing.open(path)).rejects.toThrow(CHANGED_ON_DISK);
    expect(renames).toBe(2);
  });

  it('refuses a write whose file a sync replaced after its journal opened, and every write after it', async () => {
    const path = folder.path('Bey County.sbd');
    const { driver, seen, arrive } = renamingOver('midTx');
    const file = await driver.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    await arrive();

    // Between two statements, so SQLite's own check before the journal is behind the write.
    const write = file.tx([insert('k2'), insert('k3')]);
    if (process.platform === 'win32') {
      await write;
      expect(seen.renamed).toBe(false);
      expect(seen.error?.code).toMatch(/^(EPERM|EBUSY|EACCES)$/);
      await file.close();
      expect(await keysAt(path)).toEqual(['k1', 'k2', 'k3']);
      return;
    }
    await expect(write).rejects.toThrow(CHANGED_ON_DISK);
    expect(seen.renamed).toBe(true);
    // The newer file at the path is untouched, and nothing more goes into the old one.
    expect(await keysAt(path)).toEqual([]);
    await expect(file.tx([insert('k4')])).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    expect(await keysAt(path)).toEqual([]);
  });

  it('refuses a write once another program has written the file in place, and every write after it', async () => {
    const path = folder.path('Pilot.sbd');
    let another = false;
    // After the check of size, time and identity, so only SQLite's data_version can tell.
    const driver = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      midWrite: (at) => {
        if (!another) return;
        another = false;
        const other = new DatabaseSync(at);
        other.prepare("UPDATE meta SET value = 'w' WHERE key = 'k1'").run();
        other.close();
      },
    });
    const file = await driver.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    await file.compact();
    await file.tx([insert('k2')]);

    another = true;
    await expect(file.tx([insert('k3')])).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.tx([insert('k4')])).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.compact()).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    expect(await keysAt(path)).toEqual(['k1', 'k2']);
  });

  it('leaves the lock of the handle the page reopens with alone, once its own file was replaced', async () => {
    const path = folder.path('Bey County.sbd');
    const first = await studio.create(path);
    await migrate(first, { isNew: true });
    // Something else rewrites the file (on every system; a sync's rename over it does the same on a Mac).
    appendFileSync(path, Buffer.alloc(4096));
    await expect(first.tx([insert('k1')])).rejects.toThrow(CHANGED_ON_DISK);

    // The page reopens the file with a new handle, which takes the lock, while the old one is still open.
    const second = await laptop.open(path);
    await first.refreshLock();
    await first.close();
    expect(JSON.parse(readFileSync(lockFile('Bey County.sbd'), 'utf8'))).toMatchObject({ machine: 'laptop' });
    await second.close();
    expect(existsSync(lockFile('Bey County.sbd'))).toBe(false);
  });
});

describe('backups of a project in a synced folder', () => {
  it('stay in a folder on this computer, one per file, unless the setting keeps them next to the project', async () => {
    const local = folder.path('app data', 'Backups');
    const synced = (path: string) => /[\\/]Dropbox[\\/]/.test(path);
    const here = nodeDriverFor({ id: 'laptop', name: 'Laptop', synced, localBackups: local });
    mkdirSync(folder.path('Dropbox'));
    mkdirSync(folder.path('Films'));

    const project = await createProject(folder.path('Dropbox', 'Bey County.sbd'), { driver: here, backups: false });
    const backupsAt = await project.file.backupsFolder();
    expect(backupsAt.startsWith(local)).toBe(true);
    await project.file.backup('scheduled', 'Bey County 2026-11-03 09-00.sbd');
    expect(existsSync(folder.path('Dropbox', 'Backups'))).toBe(false);
    expect(existsSync(`${backupsAt}/Bey County 2026-11-03 09-00.sbd`)).toBe(true);
    await project.close();

    // Opened again, the same file finds the same folder; with the setting on, backups go next to it.
    const again = await openProject(folder.path('Dropbox', 'Bey County.sbd'), { driver: here, backups: false });
    expect(await again.file.backupsFolder()).toBe(backupsAt);
    expect(await again.file.placeBackups(true)).toBe(folder.path('Dropbox', 'Backups'));
    await again.close();

    // A project in an ordinary folder keeps Backups/ next to it whatever the setting.
    const plain = await createProject(folder.path('Films', 'Pilot.sbd'), { driver: here, backups: false });
    expect(await plain.file.backupsFolder()).toBe(folder.path('Films', 'Backups'));
    await plain.close();
  });

  it('gives every file its own id', async () => {
    const one = await createProject(folder.path('One.sbd'), { driver: studio, backups: false });
    const two = await createProject(folder.path('Two.sbd'), { driver: studio, backups: false });
    const id = async (file: typeof one.file) => (await file.query("SELECT value FROM meta WHERE key = 'file_id'"))[0]?.value;
    expect(await id(one.file)).toMatch(/^[0-9a-f-]{36}$/);
    expect(await id(one.file)).not.toBe(await id(two.file));
    await one.close();
    await two.close();
  });
});
