import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CHANGED_ON_DISK, type LockHolder, type SqlDriver } from '../../core/storage/driver';
import { nodeDriver, setSyncForTests } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { noticeStore } from '../notice';
import { openProjectFile, type LockedChoice } from '../openFiles';
import { projectStore } from '../projectStore';
import { files, recentStore, reopenChangedProject } from './actions';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// reopenChangedProject itself (file-swapped-words round 2), on the app's own store and options, with the Node driver in
// place of the desktop one: what it says when nothing was counted, when the newer version isn't opened, when the reopen
// fails, and that a refusal in the reopened project while it runs reopens again rather than stick.

const REOPENED = 'This project changed on disk, most likely from another computer, so Storiiboard opened the newest version.';
const NOT_REOPENED =
  'This project changed on disk, most likely from another computer, and wasn’t opened again. Storiiboard closed the old version, which can’t be saved to.';

let folder: TestFolder;
const original = { driver: files.driver, askWhenLocked: files.askWhenLocked };
/** What the driver's stand-ins do: fail every open, or say another computer has the file. */
const gate = { failOpen: false, locked: false };
const driver: SqlDriver = {
  ...nodeDriver,
  open: (path) => (gate.failOpen ? Promise.reject(new Error("This file isn't a Storiiboard project.")) : nodeDriver.open(path)),
  lockHolder: (path) => (gate.locked ? Promise.resolve<LockHolder>({ computer: 'Robin’s laptop', openedAt: Date.now() }) : nodeDriver.lockHolder(path)),
};

/** Every notice shown from here on, in order. */
let notices: string[] = [];
let stopHearing = (): void => undefined;

beforeEach(() => {
  folder = makeTestFolder();
  gate.failOpen = false;
  gate.locked = false;
  files.driver = driver;
  notices = [];
  stopHearing = noticeStore.subscribe((now, before) => {
    if (now.seq !== before.seq && now.message !== null) notices.push(now.message);
  });
});

afterEach(async () => {
  stopHearing();
  await projectStore.getState().close({ flush: false });
  files.driver = original.driver;
  if (original.askWhenLocked) files.askWhenLocked = original.askWhenLocked;
  else delete files.askWhenLocked;
  folder.remove();
});

/** Bey County on disk, open in the app's store; its project. */
async function openBeyCounty(): Promise<Project> {
  const path = folder.path('Bey County.sbd');
  const created = await createProject(path, { driver: nodeDriver, backups: false });
  await created.close();
  await openProjectFile(path, files);
  const project = projectStore.getState().project;
  if (!project) throw new Error('Bey County did not open');
  return project;
}

/** Every write of this project's file refused, as one a sync replaced. */
function refuseWrites(project: Project): void {
  project.file.tx = () => Promise.reject(new Error(CHANGED_ON_DISK));
}

/** A backup step refused as changed on disk, told to the app's own handler. */
function backupRefused(): void {
  const onError = files.backups?.onError;
  if (!onError) throw new Error('The app tells no one of a failed backup');
  onError(new Error(CHANGED_ON_DISK));
}

/** `count` edits made in the open project at once. */
async function edits(count: number): Promise<void> {
  const project = projectStore.getState().project;
  if (!project) throw new Error('No project is open');
  const notes = ['Golden hour on 4A', 'Rain cover for 4B', 'Company move at noon'].slice(0, count);
  await Promise.all(notes.map((text) => projectStore.getState().apply([{ kind: 'update', id: project.projectId, set: { notes: text } }])));
}

describe('the reopen after a sync replaced the open project', () => {
  it('says only that the newest version opened when no change of the person’s was refused', async () => {
    const old = await openBeyCounty();
    // A backup step refused: no edit was, so nobody is told to make one again.
    backupRefused();
    expect(projectStore.getState().changedOnDisk).toBe(true);
    await reopenChangedProject();
    expect(notices).toEqual([REOPENED]);
    expect(notices[0]).not.toContain('make it again');
    expect(projectStore.getState().project).not.toBe(old);
    expect(projectStore.getState().changedOnDisk).toBe(false);
  });

  it('counts the refused changes when the newer version isn’t opened, before the old one closes', async () => {
    const old = await openBeyCounty();
    refuseWrites(old);
    await edits(2);
    gate.locked = true;
    files.askWhenLocked = (): Promise<LockedChoice> => Promise.resolve('cancel');
    await reopenChangedProject();
    expect(notices).toEqual([`${NOT_REOPENED} Your last 2 changes weren’t saved.`]);
    expect(projectStore.getState().project).toBeNull();
  });

  it('says one refused change, or none, when the newer version isn’t opened', async () => {
    const old = await openBeyCounty();
    refuseWrites(old);
    await edits(1);
    gate.locked = true;
    files.askWhenLocked = (): Promise<LockedChoice> => Promise.resolve('cancel');
    await reopenChangedProject();
    // Open again, and this time only a backup step refused: none counted.
    gate.locked = false;
    await openProjectFile(folder.path('Bey County.sbd'), files);
    expect(projectStore.getState().project).not.toBeNull();
    backupRefused();
    gate.locked = true;
    await reopenChangedProject();
    expect(notices).toEqual([`${NOT_REOPENED} Your last change wasn’t saved.`, NOT_REOPENED]);
  });

  it('says where the version being edited was kept when the reopen fails', async () => {
    const old = await openBeyCounty();
    // Kept, as on macOS and Linux after a rename over the project; the words are what this checks.
    old.file.keepReplaced = () => Promise.resolve();
    refuseWrites(old);
    await edits(1);
    gate.failOpen = true;
    await reopenChangedProject();
    expect(projectStore.getState().project).toBeNull();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('Bey County.sbd');
    expect(notices[0]).toMatch(/ The version you were editing was kept in Backups as Bey County \(replaced \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.sbd\.$/);
  });

  it('reopens again when the reopened project refuses an edit before the first notice, and keeps each count to its own', async () => {
    const old = await openBeyCounty();
    refuseWrites(old);
    await edits(2);
    // The moment the newer version is on screen, before the old one's count is taken: an edit in it, refused too.
    let refusedOnce = false;
    const stop = projectStore.subscribe((now, before) => {
      const project = now.project;
      if (refusedOnce || !project || project === before.project || project === old) return;
      refusedOnce = true;
      refuseWrites(project);
      void projectStore.getState().apply([{ kind: 'update', id: project.projectId, set: { notes: 'Company move at noon' } }]);
    });
    try {
      await reopenChangedProject();
    } finally {
      stop();
    }
    expect(refusedOnce).toBe(true);
    // The first notice has the old project's two; the second reopen, its own one added to the two it carries, since its
    // notice replaces the first (file-swapped-words round 3).
    expect(notices).toEqual([
      `${REOPENED} Your last 2 changes weren’t saved; please make them again.`,
      `${REOPENED} Your last 3 changes weren’t saved; please make them again.`,
    ]);
    expect(projectStore.getState().changedOnDisk).toBe(false);
    expect(projectStore.getState().project?.file.path).toBe(folder.path('Bey County.sbd'));
    // The one notice left on screen says the whole of it.
    expect(noticeStore.getState().message).toBe(`${REOPENED} Your last 3 changes weren’t saved; please make them again.`);
  });

  it('keeps the first round’s kept version in the rerun’s notice', async () => {
    const old = await openBeyCounty();
    // Kept, as on macOS and Linux after a rename over the project; the reopened one keeps nothing (nothing replaced it).
    old.file.keepReplaced = () => Promise.resolve();
    refuseWrites(old);
    await edits(2);
    let refusedOnce = false;
    const stop = projectStore.subscribe((now, before) => {
      const project = now.project;
      if (refusedOnce || !project || project === before.project || project === old) return;
      refusedOnce = true;
      refuseWrites(project);
      void projectStore.getState().apply([{ kind: 'update', id: project.projectId, set: { notes: 'Company move at noon' } }]);
    });
    try {
      await reopenChangedProject();
    } finally {
      stop();
    }
    expect(refusedOnce).toBe(true);
    expect(notices).toHaveLength(2);
    const kept = / The version you were editing was kept in Backups as Bey County \(replaced \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.sbd\.$/;
    expect(notices[0]).toMatch(kept);
    expect(noticeStore.getState().message).toMatch(kept);
    expect(noticeStore.getState().message?.startsWith(`${REOPENED} Your last 3 changes weren’t saved; please make them again. `)).toBe(true);
  });

  it('counts the refused changes when the reopen fails', async () => {
    const old = await openBeyCounty();
    refuseWrites(old);
    await edits(2);
    gate.failOpen = true;
    await reopenChangedProject();
    expect(projectStore.getState().project).toBeNull();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/ Your last 2 changes weren’t saved\.$/);
    expect(notices[0]).not.toContain('make them again');
  });

  it('reopens again after a refusal during the reopen even when Recent can’t be read', async () => {
    const refresh = recentStore.getState().refresh;
    recentStore.setState({ refresh: () => Promise.reject(new Error('Recent is unreadable')) });
    try {
      const old = await openBeyCounty();
      refuseWrites(old);
      await edits(1);
      let refusedOnce = false;
      const stop = projectStore.subscribe((now, before) => {
        const project = now.project;
        if (refusedOnce || !project || project === before.project || project === old) return;
        refusedOnce = true;
        refuseWrites(project);
        void projectStore.getState().apply([{ kind: 'update', id: project.projectId, set: { notes: 'Company move at noon' } }]);
      });
      try {
        await reopenChangedProject();
      } finally {
        stop();
      }
      expect(refusedOnce).toBe(true);
      expect(notices).toEqual([
        `${REOPENED} Your last change wasn’t saved; please make it again.`,
        `${REOPENED} Your last 2 changes weren’t saved; please make them again.`,
      ]);
      expect(projectStore.getState().changedOnDisk).toBe(false);
    } finally {
      recentStore.setState({ refresh });
    }
  });
});
