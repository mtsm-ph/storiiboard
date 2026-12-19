import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import TABLE from '../../../src-tauri/testdata/backup-order.json';
import {
  BACKUP_CAP_BYTES,
  backupFileName,
  backupsOverCap,
  backupsToDelete,
  byNewest,
  datedAfter,
  isBackupName,
  newestComplete,
  startBackups,
} from './backups';
import type { BackupFile, ProjectFile } from './driver';
import { createMemoryDriver } from './memoryDriver';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { makeTestFolder, type TestFolder } from './testFolder';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

const wasm = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm');

// The one complete copy (docs/SBD_FORMAT.md, "Backups: the one complete copy"): the order and the choice, by the table
// Rust tests too (src-tauri/testdata/backup-order.json, sbd.rs's complete_copy_tests), and its protection from pruning
// and the hand rule. No backup is marked yet (brief 2 writes the mark), so these mark backups through the listing.

/** A stamp (`YYYY-MM-DD HH-mm`) as the local time it names. */
function local(stamped: string): Date {
  const [year, month, day, hours, minutes] = stamped.split(/[- ]/).map(Number) as [number, number, number, number, number];
  return new Date(year, month - 1, day, hours, minutes);
}

describe('the shared order and the complete copy (backup-order.json)', () => {
  it.each(TABLE.order)('orders $case', ({ stem, names, newestFirst }) => {
    expect(byNewest(stem, names).filter((name) => isBackupName(stem, name))).toEqual(newestFirst);
  });

  it.each(TABLE.complete)('finds the complete copy: $case', ({ stem, now, backups, complete, forWhole }) => {
    const listed: BackupFile[] = backups.map(({ name, marked }) => ({ name, bytes: 0, form: 'complete', marked }));
    const found = newestComplete(stem, listed, local(now));
    expect(found?.name ?? null).toBe(complete);
    expect(found?.forWhole ?? false).toBe(forWhole);
  });

  it('reads a name dated after now only past its minute, and never another project’s', () => {
    const now = '2026-12-18 09-05';
    expect(datedAfter('Harbor Lights', 'Harbor Lights 2026-12-18 09-05 (3).sbd', now)).toBe(false);
    expect(datedAfter('Harbor Lights', 'Harbor Lights 2026-12-18 09-06.sbd', now)).toBe(true);
    expect(datedAfter('Harbor Lights', 'Robin Vale 2027-12-18 09-06.sbd', now)).toBe(false);
  });

  it('takes no store-form, unknown or unmarked backup, and with no now leaves nothing out', () => {
    const name = (day: number) => `Harbor Lights 2026-12-${String(day)} 09-00.sbd`;
    const listed: BackupFile[] = [
      { name: name(15), bytes: 0, marked: true },
      { name: name(16), bytes: 0, form: 'store', marked: true },
      { name: name(17), bytes: 0, form: 'unknown', marked: true },
      { name: name(18), bytes: 0, form: 'complete', marked: false },
      { name: name(19), bytes: 0, form: 'other' },
    ];
    expect(newestComplete('Harbor Lights', listed)).toEqual({ name: name(15), forWhole: true });
    expect(newestComplete('Harbor Lights', listed.slice(1))).toBeNull();
    expect(newestComplete('Harbor Lights', [{ name: name(20), bytes: 0, marked: true }])).toEqual({ name: name(20), forWhole: true });
  });
});

describe('protection of the complete copy in the keep rules and the cap', () => {
  const GB = 1e9;
  const day = (n: number, hour = 9) => backupFileName('Harbor Lights', new Date(2026, 11, n, hour, 0));

  it('the keep rules never delete it, whatever its age', () => {
    const names = [day(1), day(10), day(17, 9), day(17, 10), day(17, 11)];
    const now = new Date(2026, 11, 17, 12, 0);
    const keep = { recent: 2, days: 1 };
    expect(backupsToDelete(names, 'Harbor Lights', now, keep)).toEqual([day(17, 9), day(10), day(1)]);
    expect(backupsToDelete(names, 'Harbor Lights', now, keep, day(1))).toEqual([day(17, 9), day(10)]);
    expect(backupsToDelete(names, 'Harbor Lights', now, keep, null)).toEqual([day(17, 9), day(10), day(1)]);
  });

  it('a 6 GB complete copy over the cap by itself leaves the newest 3 plus it', () => {
    const backups: BackupFile[] = [
      { name: day(1), bytes: 6 * GB, form: 'complete', marked: true },
      ...[2, 3, 4, 5, 6].map((n) => ({ name: day(n), bytes: 0.1 * GB })),
    ];
    expect(backupsOverCap(backups, 'Harbor Lights', BACKUP_CAP_BYTES, undefined, day(1))).toEqual([day(2), day(3)]);
    // Without protection it went first, as any oldest backup does.
    expect(backupsOverCap(backups, 'Harbor Lights')).toEqual([day(1)]);
  });

  it('weighs the oldest others first and counts the complete copy at its full size', () => {
    const backups: BackupFile[] = [
      { name: day(1), bytes: 1 * GB },
      { name: day(2), bytes: 3 * GB, marked: true },
      { name: day(3), bytes: 1 * GB },
      ...[4, 5, 6].map((n) => ({ name: day(n), bytes: 0.1 * GB })),
    ];
    // 5.3 GB: the oldest other goes, which is enough; the complete copy is counted, never chosen.
    expect(backupsOverCap(backups, 'Harbor Lights', BACKUP_CAP_BYTES, undefined, day(2))).toEqual([day(1)]);
  });

  it('never chooses a backup whose form is unknown, and keeps what it names in the store', () => {
    const backups: BackupFile[] = [
      { name: day(1), bytes: 2 * GB, form: 'unknown' },
      { name: day(2), bytes: 0.1 * GB, form: 'store' },
      { name: day(3), bytes: 3 * GB },
      ...[4, 5, 6].map((n) => ({ name: day(n), bytes: 0.1 * GB })),
    ];
    // 6.4 GB with the shared file. Reached first, the unknown backup comes off the total as if it had gone (2 GB; the
    // file stays named by day 2), which brings it under: nothing goes in its place.
    const store = { files: [{ sha256: 'a'.repeat(64), bytes: 1 * GB }], named: { [day(1)]: [0], [day(2)]: [0] } };
    expect(backupsOverCap(backups, 'Harbor Lights', BACKUP_CAP_BYTES, store)).toEqual([]);
  });

  it('an unknown backup over the cap by itself leaves every other backup in place', () => {
    const backups: BackupFile[] = [
      { name: day(1), bytes: 6 * GB, form: 'unknown' },
      ...[2, 3, 4, 5, 6].map((n) => ({ name: day(n), bytes: 0.1 * GB })),
    ];
    expect(backupsOverCap(backups, 'Harbor Lights')).toEqual([]);
    // Read as complete, it alone went.
    expect(backupsOverCap(backups.map((backup) => ({ ...backup, form: 'complete' as const })), 'Harbor Lights')).toEqual([
      day(1),
    ]);
  });

  it('an unknown backup in the middle: what went before it still goes, and nothing goes in its place', () => {
    const backups: BackupFile[] = [
      { name: day(1), bytes: 1 * GB },
      { name: day(2), bytes: 3 * GB, form: 'unknown' },
      { name: day(3), bytes: 1 * GB },
      { name: day(4), bytes: 1 * GB },
      ...[5, 6, 7].map((n) => ({ name: day(n), bytes: 0.1 * GB })),
    ];
    // 6.3 GB: day 1 goes (5.3), day 2 would have (2.3); day 3 and day 4 stay as they would have.
    expect(backupsOverCap(backups, 'Harbor Lights')).toEqual([day(1)]);
    expect(backupsOverCap(backups.map((backup) => ({ ...backup, form: 'complete' as const })), 'Harbor Lights')).toEqual([
      day(1),
      day(2),
    ]);
  });

  it('counts a stored file only an unknown backup names, so what v2 deletes still goes', () => {
    const backups: BackupFile[] = [
      { name: day(1), bytes: 1 * GB },
      { name: day(2), bytes: 1 * GB, form: 'unknown' },
      ...[3, 4, 5].map((n) => ({ name: day(n), bytes: 0.1 * GB })),
    ];
    const store = { files: [{ sha256: 'a'.repeat(64), bytes: 3 * GB }], named: { [day(2)]: [0] } };
    // 5.3 GB with the stored file: day 1 goes (4.3), as it does with every backup readable.
    expect(backupsOverCap(backups, 'Harbor Lights', BACKUP_CAP_BYTES, store)).toEqual([day(1)]);
    expect(
      backupsOverCap(backups.map((backup) => ({ ...backup, form: 'complete' as const })), 'Harbor Lights', BACKUP_CAP_BYTES, store),
    ).toEqual([day(1)]);
  });

  it('an unknown backup sharing a stored file with a later one: the later one goes as it would have', () => {
    const backups: BackupFile[] = [
      { name: day(2), bytes: 1 * GB, form: 'unknown' },
      { name: day(3), bytes: 1 * GB },
      ...[4, 5, 6].map((n) => ({ name: day(n), bytes: 0.1 * GB })),
    ];
    const store = { files: [{ sha256: 'a'.repeat(64), bytes: 4 * GB }], named: { [day(2)]: [0], [day(3)]: [0] } };
    // 6.3 GB. On v2 (every backup readable) day 2 goes (5.3, the file still named by day 3), then day 3 with the file
    // (0.3): [day 2, day 3]. With day 2 unknown it's weighed the same way, never chosen: [day 3].
    expect(
      backupsOverCap(backups.map((backup) => ({ ...backup, form: 'complete' as const })), 'Harbor Lights', BACKUP_CAP_BYTES, store),
    ).toEqual([day(2), day(3)]);
    expect(backupsOverCap(backups, 'Harbor Lights', BACKUP_CAP_BYTES, store)).toEqual([day(3)]);
  });
});

describe('pruning and the hand rule keep the complete copy', () => {
  let folder: TestFolder;
  let file: ProjectFile;
  let clock: Date;
  /** Backups the listing reads as marked, and as unknown: written by hand until brief 2 writes the mark. */
  let marked: Set<string>;
  let unknown: Set<string>;
  let listedWith: (Date | undefined)[];
  let deleted: string[];

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    folder = makeTestFolder();
    file = await nodeDriver.create(folder.path('Bey.sbd'));
    await file.tx([{ sql: 'CREATE TABLE shots (id TEXT)' }]);
    clock = new Date(2026, 11, 18, 9, 0);
    marked = new Set();
    unknown = new Set();
    listedWith = [];
    deleted = [];
  });

  afterEach(async () => {
    await file.close();
    folder.remove();
    vi.useRealTimers();
  });

  const edit = (id: string) => file.tx([{ sql: 'INSERT INTO shots VALUES (?)', params: [id] }]);
  const at = (minutes: number) => new Date(2026, 11, 18, 9, minutes);
  const name = (minutes: number) => backupFileName('Bey', at(minutes));
  const marking = (): ProjectFile => ({
    ...file,
    listBackups: async (now) => {
      listedWith.push(now);
      return (await file.listBackups(now)).map((backup) => ({
        ...backup,
        form: unknown.has(backup.name) ? 'unknown' : 'complete',
        marked: marked.has(backup.name),
      }));
    },
    deleteBackup: async (backup) => {
      deleted.push(backup);
      await file.deleteBackup(backup);
    },
  });
  const names = async () => (await file.listBackups()).map((backup) => backup.name);

  it('prunes by the keep rules around the complete copy and never deletes an unknown one, asking with its clock', async () => {
    const schedule = await startBackups(marking(), { intervalMs: 3_600_000, now: () => clock, keep: { recent: 1, days: 0 } });
    await edit('1A');
    clock = at(0);
    await schedule.runNow();
    marked.add(name(0));
    await edit('1B');
    clock = at(5);
    await schedule.runNow();
    unknown.add(name(5));
    await edit('1C');
    clock = at(10);
    await expect(schedule.runNow()).resolves.toEqual({ created: name(10), deleted: [] });
    expect(await names()).toEqual([name(0), name(5), name(10)]);
    // The list was asked with the run's own clock.
    expect(listedWith.at(-1)).toEqual(at(10));
    // Read again, the backup at 9:05 goes; the complete copy still stays.
    unknown.clear();
    await edit('1D');
    clock = at(15);
    await expect(schedule.runNow()).resolves.toEqual({ created: name(15), deleted: [name(10), name(5)] });
    expect(await names()).toEqual([name(0), name(15)]);
    schedule.stop();
  });

  it('an unknown backup the keep rules chose stays, and the cap weighs the rest as if it had gone', async () => {
    const dated = (day: number, hour: number, minutes = 0) => backupFileName('Bey', new Date(2026, 11, day, hour, minutes));
    const [unread, spare] = [dated(18, 8), dated(18, 8, 30)];
    for (const old of [dated(15, 9), dated(16, 9), dated(17, 9), unread, spare]) await file.backup('scheduled', old);
    unknown.add(unread);
    const size = (await file.listBackups()).find((backup) => backup.name === dated(15, 9))?.bytes ?? 0;
    expect(size).toBeGreaterThan(0);
    // Under the cap with four backups, over it with five: the unknown one must not tip it.
    const schedule = await startBackups(marking(), {
      intervalMs: 3_600_000,
      now: () => clock,
      keep: { recent: 1, days: 4 },
      capBytes: 4.5 * size,
    });
    await edit('1A');
    clock = at(0);
    await expect(schedule.runNow()).resolves.toEqual({ created: name(0), deleted: [spare] });
    expect(await names()).toEqual([dated(15, 9), dated(16, 9), dated(17, 9), unread, name(0)]);
    schedule.stop();
  });

  it('a press within 5 minutes of a hand copy that is the complete copy keeps it, and reports a new copy', async () => {
    const schedule = await startBackups(marking(), { intervalMs: 3_600_000, now: () => clock });
    await edit('1A');
    clock = at(0);
    await expect(schedule.backUpByHand()).resolves.toMatchObject({ kind: 'created', created: name(0) });
    marked.add(name(0));
    await edit('1B');
    clock = at(2);
    await expect(schedule.backUpByHand()).resolves.toEqual({ kind: 'created', created: name(2), deleted: [] });
    expect(await names()).toEqual([name(0), name(2)]);
    expect(deleted).toEqual([]);
    // The copy just made isn't the complete copy, so the next press within 5 minutes replaces it, as before.
    await edit('1C');
    clock = at(4);
    await expect(schedule.backUpByHand()).resolves.toEqual({ kind: 'replaced', created: name(4), replaced: name(2), deleted: [] });
    expect(await names()).toEqual([name(0), name(4)]);
    schedule.stop();
  });

  it('a press never replaces a hand copy it couldn’t read just now', async () => {
    const schedule = await startBackups(marking(), { intervalMs: 3_600_000, now: () => clock });
    await edit('1A');
    clock = at(0);
    await schedule.backUpByHand();
    unknown.add(name(0));
    await edit('1B');
    clock = at(2);
    await expect(schedule.backUpByHand()).resolves.toEqual({ kind: 'created', created: name(2), deleted: [] });
    expect(await names()).toEqual([name(0), name(2)]);
    schedule.stop();
  });
});

describe('the node and memory drivers', () => {
  it('list every backup as complete and unmarked, so none is protected there', async () => {
    const folder = makeTestFolder();
    try {
      const file = await nodeDriver.create(folder.path('Harbor Lights.sbd'));
      await file.tx([{ sql: 'CREATE TABLE shots (id TEXT)' }]);
      await file.backup('scheduled', 'Harbor Lights 2026-12-18 09-00.sbd');
      expect(await file.listBackups(new Date(2026, 11, 18, 9, 5))).toEqual([
        expect.objectContaining({ name: 'Harbor Lights 2026-12-18 09-00.sbd', form: 'complete', marked: false, complete: false }),
      ]);
      await file.close();
    } finally {
      folder.remove();
    }
    const memory = await (await createMemoryDriver({ wasm })).create('/memory/Harbor Lights.sbd');
    await memory.tx([{ sql: 'CREATE TABLE shots (id TEXT)' }]);
    await memory.backup('scheduled', 'Harbor Lights 2026-12-18 09-00.sbd');
    expect(await memory.listBackups(new Date(2026, 11, 18, 9, 5))).toEqual([
      expect.objectContaining({ name: 'Harbor Lights 2026-12-18 09-00.sbd', form: 'complete', marked: false, complete: false }),
    ]);
    await memory.close();
  });
});
