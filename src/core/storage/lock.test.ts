import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CHANGED_ON_DISK } from './driver';
import { migrate } from './migrate';
import { nodeDriverFor, setSyncForTests } from './nodeDriver';
import { createProject, openProject } from './project';
import { arriveFromSync, makeTestFolder, type TestFolder } from './testFolder';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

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

  it('never lets a failed statement hide a later commit in place', async () => {
    const path = folder.path('Pilot.sbd');
    const made = await studio.create(path);
    await migrate(made, { isNew: true });
    await made.tx([insert('k1')]);
    await made.close();
    // A whole second for the file's time, so it can be put back exactly; the handle opened after takes it as it is.
    const at = Math.floor(Date.now() / 1000) - 60;
    utimesSync(path, at, at);
    const file = await studio.open(path);

    // An ordinary failure (a table that isn't there) rolls back without moving data_version.
    await expect(file.tx([{ sql: 'INSERT INTO nowhere VALUES (1)', params: [] }])).rejects.toThrow();
    // Another program writes in place, and the file's size and time read as this driver left them.
    const other = new DatabaseSync(path);
    other.prepare("UPDATE meta SET value = 'w' WHERE key = 'k1'").run();
    other.close();
    utimesSync(path, at, at);
    await expect(file.tx([insert('k2')])).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    expect(await keysAt(path)).toEqual(['k1']);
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

  it('refuses everything after a refused check, even once the file reads as it did again', async () => {
    const path = folder.path('Bey County.sbd');
    const made = await studio.create(path);
    await migrate(made, { isNew: true });
    await made.close();
    // A whole second for the file's time, so it can be put back exactly; the handle opened after takes it as it is.
    const at = Math.floor(Date.now() / 1000) - 60;
    utimesSync(path, at, at);
    const file = await studio.open(path);

    // A one-off misreading of the file, then the file as it was.
    utimesSync(path, at + 5, at + 5);
    await expect(file.backup('scheduled', 'Bey County 2026-11-03 09-00.sbd')).rejects.toThrow(CHANGED_ON_DISK);
    utimesSync(path, at, at);
    await expect(file.tx([insert('k1')])).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.compact()).rejects.toThrow(CHANGED_ON_DISK);
    // Nor does it refresh its lock any more: the handle the page reopens with keeps that.
    const held = readFileSync(lockFile('Bey County.sbd'), 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await file.refreshLock();
    expect(readFileSync(lockFile('Bey County.sbd'), 'utf8')).toBe(held);
    await file.close();
    expect(existsSync(folder.path('Backups', 'Bey County 2026-11-03 09-00.sbd'))).toBe(false);
    expect(await keysAt(path)).toEqual([]);
  });

  it('opens again when a sync replaces the file between its identity and its fingerprint', async () => {
    const path = folder.path('Bey County.sbd');
    const made = await laptop.create(path);
    await migrate(made, { isNew: true });
    await made.close();
    const incoming = await laptop.create(folder.path('incoming.sbd'));
    await migrate(incoming, { isNew: true });
    await incoming.close();
    let calls = 0;
    let renameError: NodeJS.ErrnoException | null = null;
    const driver = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      betweenOpenReads: (at) => {
        calls += 1;
        if (!existsSync(folder.path('incoming.sbd'))) return false;
        try {
          renameSync(folder.path('incoming.sbd'), at);
        } catch (error) {
          renameError = error as NodeJS.ErrnoException;
          rmSync(folder.path('incoming.sbd'));
        }
        return false;
      },
    });
    const file = await driver.open(path);
    await file.tx([insert('k1')]);
    await file.close();
    expect(await keysAt(path)).toEqual(['k1']);
    if (process.platform === 'win32') {
      // Windows can't rename over the file SQLite has open, so the one file there is opens at the first try.
      expect((renameError as NodeJS.ErrnoException | null)?.code).toMatch(/^(EPERM|EBUSY|EACCES)$/);
      expect(calls).toBe(1);
      return;
    }
    // The first try saw two files and went round again.
    expect(renameError).toBeNull();
    expect(calls).toBe(2);
  });

  it('opens again when the fingerprint can’t be read once at open, and refuses when it never can', async () => {
    const path = folder.path('Pilot.sbd');
    const made = await laptop.create(path);
    await migrate(made, { isNew: true });
    await made.close();
    let calls = 0;
    const once = nodeDriverFor({ id: 'studio', name: 'Studio iMac', betweenOpenReads: () => (calls += 1) === 1 });
    const file = await once.open(path);
    expect(calls).toBe(2);
    await file.tx([insert('k1')]);
    await file.close();
    expect(await keysAt(path)).toEqual(['k1']);

    const never = nodeDriverFor({ id: 'studio', name: 'Studio iMac', betweenOpenReads: () => true });
    await expect(never.open(path)).rejects.toThrow(CHANGED_ON_DISK);
  });

  it('never refuses its own edits, however many in a row, compactions among them', async () => {
    const path = folder.path('Pilot.sbd');
    const file = await studio.create(path);
    await migrate(file, { isNew: true });
    // Sixty: each commit syncs to disk in full, and the suite runs beside others.
    for (let n = 0; n < 60; n += 1) {
      const key = `k${String(n).padStart(3, '0')}`;
      await file.tx([insert(key), { sql: "UPDATE meta SET value = 'w' WHERE key = ?", params: [key] }]);
      if (n % 25 === 12) {
        await file.compact();
        await expect(file.tx([{ sql: 'INSERT INTO nowhere VALUES (1)' }])).rejects.toThrow();
        // One that works, then one that fails: the whole batch rolls back, and nothing after is refused.
        await expect(file.tx([insert(`kx${String(n)}`), { sql: 'INSERT INTO nowhere VALUES (1)' }])).rejects.toThrow();
      }
    }
    await file.close();
    expect(await keysAt(path)).toHaveLength(60);
  });

  it('takes data_version again when it can’t be read after a compaction, rather than refusing', async () => {
    const path = folder.path('Pilot.sbd');
    let failing = 0;
    const driver = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      failVersionRead: () => {
        if (failing === 0) return false;
        failing -= 1;
        return true;
      },
    });
    const file = await driver.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    // The first re-read fails, the second is kept.
    failing = 1;
    await file.compact();
    expect(failing).toBe(0);
    await file.tx([insert('k2')]);
    // Both fail: left unknown and taken at the next write, whose fingerprint matches.
    failing = 2;
    await file.compact();
    expect(failing).toBe(0);
    await file.tx([insert('k3')]);
    await file.compact();
    await file.tx([insert('k4')]);
    await file.close();
    expect(await keysAt(path)).toEqual(['k1', 'k2', 'k3', 'k4']);
  });

  // A failed write (here a journal that can't be deleted at commit, as when a sync tool or antivirus holds it) resets
  // SQLite's pager, which moves data_version though nobody else committed. As sbd.rs's twin
  // (a_failed_write_never_makes_the_next_edit_look_written_elsewhere), the project's folder is made read-only once the
  // journal is open. Not on Windows, where the Rust twin holds the journal open without sharing it for deletion: Node
  // opens every file sharing it for deletion, and its exclusive open (UV_FS_O_EXLOCK) can't open a journal SQLite has
  // open. Not as root, who can delete in a read-only folder.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'never makes the next edit look written elsewhere after a write that failed',
    async () => {
      const path = folder.path('Pilot.sbd');
      let failing = false;
      const driver = nodeDriverFor({
        id: 'studio',
        name: 'Studio iMac',
        midTx: () => {
          if (failing) chmodSync(folder.dir, 0o555);
        },
      });
      const file = await driver.create(path);
      await migrate(file, { isNew: true });
      await file.tx([insert('k1')]);
      failing = true;
      const failed = await file.tx([insert('k2'), insert('k3')]).then(
        () => null,
        (error: unknown) => error as Error,
      );
      chmodSync(folder.dir, 0o755);
      failing = false;
      expect(failed).not.toBeNull();
      expect(failed?.message).not.toBe(CHANGED_ON_DISK);
      await file.tx([insert('k4')]);
      await file.close();
      expect(await keysAt(path)).toEqual(['k1', 'k4']);
    },
  );

  it('refuses a write when another program commits just before its transaction begins', async () => {
    const path = folder.path('Pilot.sbd');
    let another = false;
    // At the last moment before BEGIN, after the check of size, time and identity: a comparison moved back out of the
    // transaction would run before this commit and pass.
    const driver = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      beforeBegin: (at) => {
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

    another = true;
    await expect(file.tx([insert('k2')])).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.tx([insert('k3')])).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    expect(await keysAt(path)).toEqual(['k1']);
  });

  it('refuses a compaction when another program commits just before its lock', async () => {
    const path = folder.path('Pilot.sbd');
    let another = false;
    const driver = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      beforeBegin: (at) => {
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

    another = true;
    await expect(file.compact()).rejects.toThrow(CHANGED_ON_DISK);
    await expect(file.tx([insert('k2')])).rejects.toThrow(CHANGED_ON_DISK);
    // The lock is given back: another program writes the file again, waiting on nothing.
    const other = new DatabaseSync(path, { timeout: 0 });
    other.prepare("UPDATE meta SET value = 'x' WHERE key = 'k1'").run();
    other.close();
    await file.close();
    expect(await keysAt(path)).toEqual(['k1']);
  });

  it('holds the lock from its check to its VACUUM, and gives it back with no journal left', async () => {
    const path = folder.path('Pilot.sbd');
    let checking = false;
    let refused: boolean | null = null;
    let refusedCode: unknown = null;
    let readable: boolean | null = null;
    // Just before the VACUUM, after data_version was compared: another program can't commit, refused as busy, but it
    // can still read. The lock held is a reserved one, not an exclusive one, so readers (the MCP server) aren't blocked
    // between the comparison and the VACUUM.
    const driver = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      midWrite: (at) => {
        if (!checking) return;
        checking = false;
        const other = new DatabaseSync(at, { timeout: 0 });
        try {
          other.prepare("UPDATE meta SET value = 'w' WHERE key = 'k1'").run();
          refused = false;
        } catch (error) {
          refused = true;
          refusedCode = (error as { errcode?: unknown }).errcode;
        }
        try {
          other.prepare('SELECT count(*) FROM meta').get();
          readable = true;
        } catch {
          readable = false;
        } finally {
          other.close();
        }
      },
    });
    const file = await driver.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    checking = true;
    await file.compact();
    expect(refused).toBe(true);
    expect(refusedCode).toBe(5);
    expect(readable).toBe(true);
    expect(existsSync(`${path}-journal`)).toBe(false);
    // Given back while the project is still open: another program writes the file, waiting on nothing, and this
    // driver's next write sees it.
    const other = new DatabaseSync(path, { timeout: 0 });
    other.prepare("UPDATE meta SET value = 'x' WHERE key = 'k1'").run();
    other.close();
    await expect(file.tx([insert('k2')])).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    // Reopened, it writes on.
    const again = await driver.open(path);
    await again.tx([insert('k3')]);
    await again.close();
    expect(await keysAt(path)).toEqual(['k1', 'k3']);
  });

  // SQLite checks that its file hasn't moved only on macOS and Linux, as sbd.rs's twin
  // (tells_sqlites_own_refusal_of_a_file_that_moved_in_the_apps_words) is unix-only for: Windows also refuses the rename.
  it.skipIf(process.platform === 'win32')('tells SQLite’s own refusal of a file that moved in the app’s words, by itself', async () => {
    const path = folder.path('Bey County.sbd');
    // No check after the write, so only node:sqlite's errcode 1032 mapped to the app's words can refuse it.
    const { arrive } = renamingOver();
    const seen = { renamed: false };
    const skipping = nodeDriverFor({
      id: 'studio',
      name: 'Studio iMac',
      skipSettle: true,
      midWrite: (at) => {
        if (!existsSync(folder.path('incoming.sbd'))) return;
        renameSync(folder.path('incoming.sbd'), at);
        seen.renamed = true;
      },
    });
    const file = await skipping.create(path);
    await migrate(file, { isNew: true });
    await file.tx([insert('k1')]);
    await arrive();

    const refused = await file.tx([insert('k2')]).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(seen.renamed).toBe(true);
    expect(refused?.message).toBe(CHANGED_ON_DISK);
    expect((refused?.cause as { errcode?: unknown } | undefined)?.errcode).toBe(1032);
    // Poisoned: every write after refuses too, and the newer file at the path is untouched.
    await expect(file.tx([insert('k3')])).rejects.toThrow(CHANGED_ON_DISK);
    await file.close();
    expect(await keysAt(path)).toEqual([]);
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
