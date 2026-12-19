import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isBackupName, isReplacedName, replacedFileName } from '../../core/storage/backups';
import { CHANGED_ON_DISK, NOT_REPLACED, type ProjectFile } from '../../core/storage/driver';
import { nodeDriver, nodeDriverFor, setSyncForTests } from '../../core/storage/nodeDriver';
import { createProject, openProject, type Project } from '../../core/storage/project';
import { arriveFromSync, makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { openProjectFile, reopenProjectFile } from '../openFiles';
import { createProjectStore } from '../projectStore';
import { changedReopenedNotice, keepReplacedVersion } from './changedNotice';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// What the reopen after a sync replaced the project says (file-swapped-words): the changes counted, the ones found in
// the newer file after all, and where the version being edited was kept. reopenChangedProject (actions.ts) runs these
// same steps on the app's own store.

let folder: TestFolder;
const store = createProjectStore();
beforeEach(() => {
  folder = makeTestFolder();
});
afterEach(async () => {
  await store.getState().close();
  folder.remove();
});

const REOPENED = 'This project changed on disk, most likely from another computer, so Storiiboard opened the newest version.';

/** Bey County on disk, open in the store; its project record's id. */
async function openBeyCounty(): Promise<{ path: string; projectId: string; old: Project }> {
  const path = folder.path('Bey County.sbd');
  const created = await createProject(path, { driver: nodeDriver, backups: false });
  await created.close();
  await openProjectFile(path, { store, driver: nodeDriver });
  const old = store.getState().project;
  if (!old) throw new Error('Bey County did not open');
  return { path, projectId: old.projectId, old };
}

/** A newer version of the file arriving from a sync, as the other computer left it. */
function syncReplaces(path: string): void {
  copyFileSync(path, folder.path('theirs.sbd'));
  arriveFromSync(folder.path('theirs.sbd'), path);
}

/** The reopen as reopenChangedProject makes it, and the notice it shows. */
async function reopenAndSay(path: string, old: Project, kept: string | null = null): Promise<string> {
  expect(await reopenProjectFile(path, { store, driver: nodeDriver }, { flush: false })).toBe(true);
  const lost = await store.getState().takeLost(old);
  const reopened = store.getState().project;
  if (!reopened || reopened === old) throw new Error('the newer version did not open');
  return changedReopenedNotice(reopened.file, lost, kept);
}

/** Makes the old file's writes land, then refuses them, as a share that stalls the stat after a commit does. */
function landThenRefuse(project: Project, landing: number): void {
  const file = project.file;
  const tx = file.tx.bind(file);
  let calls = 0;
  file.tx = async (statements, options) => {
    calls += 1;
    if (calls <= landing) await tx(statements, options);
    throw new Error(CHANGED_ON_DISK);
  };
}

describe('the notice after a sync replaced the open project', () => {
  it('counts every queued edit the replaced file refused', async () => {
    const { path, projectId, old } = await openBeyCounty();
    syncReplaces(path);
    // Three edits queued at once: the first refusal poisons the handle and the two behind it are refused too.
    await Promise.all(
      ['Golden hour on 4A', 'Rain cover for 4B', 'Company move at noon'].map((notes) => store.getState().apply([{ kind: 'update', id: projectId, set: { notes } }])),
    );
    expect(store.getState().changedOnDisk).toBe(true);
    expect(await reopenAndSay(path, old)).toBe(`${REOPENED} Your last 3 changes weren’t saved; please make them again.`);
  });

  it('says one change in the words it always had', async () => {
    const { path, projectId, old } = await openBeyCounty();
    syncReplaces(path);
    await store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Golden hour on 4A' } }]);
    expect(await reopenAndSay(path, old)).toBe(`${REOPENED} Your last change wasn’t saved; please make it again.`);
  });

  it('says a refused change is in the newer file when the reopen finds it there', async () => {
    const { path, projectId, old } = await openBeyCounty();
    landThenRefuse(old, 1);
    await store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Golden hour on 4A' } }]);
    expect(store.getState().changedOnDisk).toBe(true);
    const said = await reopenAndSay(path, old);
    expect(said).toBe('This project changed on disk, so Storiiboard opened the newest version. Your last change is in it.');
    expect(said).not.toContain('make it again');
    expect(store.getState().records[projectId]?.props.notes).toBe('Golden hour on 4A');
  });

  it('says several refused changes are in the newer file when every one is there', async () => {
    const { path, projectId, old } = await openBeyCounty();
    landThenRefuse(old, 2);
    await Promise.all(['Golden hour on 4A', 'Rain cover for 4B'].map((notes) => store.getState().apply([{ kind: 'update', id: projectId, set: { notes } }])));
    expect(await reopenAndSay(path, old)).toBe('This project changed on disk, so Storiiboard opened the newest version. Your last changes are in it.');
  });

  it('counts only the changes the newer file lacks when some are there', async () => {
    const { path, projectId, old } = await openBeyCounty();
    // The first lands before its refusal; the two behind it never do.
    landThenRefuse(old, 1);
    await Promise.all(
      ['Golden hour on 4A', 'Rain cover for 4B', 'Company move at noon'].map((notes) => store.getState().apply([{ kind: 'update', id: projectId, set: { notes } }])),
    );
    expect(await reopenAndSay(path, old)).toBe(`${REOPENED} Your last 2 changes weren’t saved; please make them again.`);
  });

  it('counts an edit made in the old project that the reopened one dropped', async () => {
    const { path, projectId, old } = await openBeyCounty();
    syncReplaces(path);
    await store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Golden hour on 4A' } }]);
    // The newer version takes the old one's place with an edit made in the old one queued behind it: never written.
    const newer = await openProject(path, { driver: nodeDriver, backups: false });
    const shown = store.getState().open(newer, { flush: false });
    const dropped = store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Rain cover for 4B' } }]);
    await Promise.all([shown, dropped]);
    const lost = await store.getState().takeLost(old);
    expect(lost).toEqual({ groups: [expect.any(String)], dropped: 1 });
    expect(await changedReopenedNotice(newer.file, lost, null)).toBe(`${REOPENED} Your last 2 changes weren’t saved; please make them again.`);
    // Taken once: the count starts again after.
    expect(await store.getState().takeLost(old)).toEqual({ groups: [], dropped: 0 });
  });

  it('keeps nothing lost when a switch the person made drops an edit', async () => {
    const { projectId, old } = await openBeyCounty();
    const pilot = await createProject(folder.path('Pilot.sbd'), { driver: nodeDriver, backups: false });
    const shown = store.getState().open(pilot);
    const dropped = store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Golden hour on 4A' } }]);
    await Promise.all([shown, dropped]);
    expect(await store.getState().takeLost(old)).toEqual({ groups: [], dropped: 0 });
  });

  it('keeps the version being edited in the backups folder, out of pruning, and says where', async () => {
    const { path, projectId, old } = await openBeyCounty();
    syncReplaces(path);
    await store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Golden hour on 4A' } }]);
    const at = new Date(2026, 11, 6, 14, 5);
    const kept = await keepReplacedVersion(old.file, at);
    // Round 2: Windows can only rewrite the open file in place (arriveFromSync), and then the connection reads the
    // newer file: nothing is kept, and nothing is written, rather than a copy called the version being edited.
    if (process.platform === 'win32') {
      expect(kept).toBeNull();
      expect(existsSync(folder.path('Backups'))).toBe(false);
      expect(await reopenAndSay(path, old, kept)).toBe(`${REOPENED} Your last change wasn’t saved; please make it again.`);
      return;
    }
    expect(kept).toBe('Bey County (replaced 2026-12-06 14-05).sbd');
    expect(existsSync(folder.path('Backups', 'Bey County (replaced 2026-12-06 14-05).sbd'))).toBe(true);
    // A second in the same minute takes the next name rather than fail or overwrite.
    expect(await keepReplacedVersion(old.file, at)).toBe('Bey County (replaced 2026-12-06 14-05) (2).sbd');
    // Named once whole: no draft is left beside them.
    expect(readdirSync(folder.path('Backups')).sort()).toEqual(['Bey County (replaced 2026-12-06 14-05) (2).sbd', 'Bey County (replaced 2026-12-06 14-05).sbd']);
    expect(await old.file.listBackups()).toEqual([]);
    await expect(old.file.deleteBackup('Bey County (replaced 2026-12-06 14-05).sbd')).rejects.toThrow();
    expect(await reopenAndSay(path, old, kept)).toBe(
      `${REOPENED} Your last change wasn’t saved; please make it again. The version you were editing was kept in Backups as Bey County (replaced 2026-12-06 14-05).sbd.`,
    );
  });

  it('keeps nothing and writes nothing when no other file took the project’s place', async () => {
    const { projectId, old } = await openBeyCounty();
    // Refused with the same file still at the path, as a share that stalls the check does.
    landThenRefuse(old, 0);
    await store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Golden hour on 4A' } }]);
    expect(store.getState().changedOnDisk).toBe(true);
    expect(await keepReplacedVersion(old.file, new Date(2026, 11, 6, 14, 5))).toBeNull();
    expect(existsSync(folder.path('Backups'))).toBe(false);
    // Asked directly, the driver says why, in sbd.rs's words.
    await expect(old.file.keepReplaced?.('Bey County (replaced 2026-12-06 14-05).sbd')).rejects.toThrow(NOT_REPLACED);
  });

  it('names a kept version so no other project’s backups can take it for one of theirs', () => {
    const name = replacedFileName('Bey County', new Date(2026, 11, 6, 14, 5));
    expect(name).toBe('Bey County (replaced 2026-12-06 14-05).sbd');
    expect(isReplacedName('Bey County', name)).toBe(true);
    expect(isReplacedName('Bey County', 'Bey County (replaced 2026-12-06 14-05) (2).sbd')).toBe(true);
    for (const wrong of ['Bey County replaced 2026-12-06 14-05.sbd', 'Bey County (replaced 2026-12-06 14-05) (1).sbd', 'Bey County (replaced 2026-12-06 14-05 (2)).sbd']) {
      expect(isReplacedName('Bey County', wrong)).toBe(false);
    }
    // Round 1's name was a backup of a project called "Bey County replaced"; this one is a backup of none.
    expect(isBackupName('Bey County replaced', 'Bey County replaced 2026-12-06 14-05.sbd')).toBe(true);
    for (const stem of ['Bey County replaced', 'Bey County (replaced', 'Bey County', 'Bey County (replaced 2026-12-06 14-05)']) {
      expect(isBackupName(stem, name)).toBe(false);
      expect(isBackupName(stem, 'Bey County (replaced 2026-12-06 14-05) (2).sbd')).toBe(false);
    }
  });

  it('counts an edit dropped when a copy opened at the lock question took the old project’s place', async () => {
    const { path, projectId, old } = await openBeyCounty();
    syncReplaces(path);
    await store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Golden hour on 4A' } }]);
    // "Open a copy": another path, not the file opened again, and the edit made in the old one is lost all the same.
    copyFileSync(path, folder.path('Bey County copy.sbd'));
    const copy = await openProject(folder.path('Bey County copy.sbd'), { driver: nodeDriver, backups: false });
    const shown = store.getState().open(copy, { flush: false });
    const dropped = store.getState().apply([{ kind: 'update', id: projectId, set: { notes: 'Rain cover for 4B' } }]);
    await Promise.all([shown, dropped]);
    expect(await store.getState().takeLost(old)).toEqual({ groups: [expect.any(String)], dropped: 1 });
  });

  it('keeps nothing when the file can’t be read for another reason than not found', async () => {
    // As sbd.rs: a stalled share or a denied read can't say whether another file took the project's place.
    const swapRead: { code: string | undefined } = { code: 'EIO' };
    const driver = nodeDriverFor({ id: 'laptop', name: 'Laptop', failSwapRead: () => swapRead.code });
    const project = await createProject(folder.path('Bey County.sbd'), { driver, backups: false });
    try {
      const name = 'Bey County (replaced 2026-12-06 14-05).sbd';
      await expect(project.file.keepReplaced?.(name)).rejects.toThrow(NOT_REPLACED);
      expect(existsSync(folder.path('Backups'))).toBe(false);
      // Not found is gone: the version this connection reads is kept.
      swapRead.code = 'ENOENT';
      await project.file.keepReplaced?.(name);
      expect(readdirSync(folder.path('Backups'))).toEqual([name]);
    } finally {
      await project.close();
    }
  });

  it('keeps a synced project’s replaced version in a local backups folder not made yet', async () => {
    const local = folder.path('app', 'Backups');
    const driver = nodeDriverFor({ id: 'laptop', name: 'Laptop', synced: () => true, localBackups: local, failSwapRead: () => 'ENOENT' });
    const project = await createProject(folder.path('Bey County.sbd'), { driver, backups: false });
    try {
      const backups = await project.file.placeBackups(false);
      expect(backups.startsWith(local)).toBe(true);
      expect(existsSync(folder.path('app'))).toBe(false);
      const name = 'Bey County (replaced 2026-12-06 14-05).sbd';
      await project.file.keepReplaced?.(name);
      expect(readdirSync(backups)).toEqual([name]);
      expect(existsSync(folder.path('Backups'))).toBe(false);
    } finally {
      await project.close();
    }
  });

  it('keeps nothing and says nothing of it where the driver has no file to keep', async () => {
    const { old } = await openBeyCounty();
    const memory: ProjectFile = { ...old.file };
    delete memory.keepReplaced;
    expect(await keepReplacedVersion(memory)).toBeNull();
  });
});
