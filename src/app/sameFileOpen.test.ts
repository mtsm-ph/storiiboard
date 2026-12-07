import { mkdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ALREADY_OPEN, type ProjectFile, type SqlDriver } from '../core/storage/driver';
import { nodeDriver } from '../core/storage/nodeDriver';
import { isSameFile, SAME_FILE_WAIT_MS } from '../core/storage/paths';
import { createProject, openProject } from '../core/storage/project';
import { makeTestFolder, type TestFolder } from '../core/storage/testFolder';
import { OpenFileError, openProjectFile } from './openFiles';
import { isOpeningProject } from './openingProject';
import { createProjectStore } from './projectStore';

// One file reached by two spellings of its path is one file (Kevin, Dec 6): which project is open, and which is still
// closing, are compared by asking the system (`same_file` in the desktop app, sbd.rs), never by the paths' text.

let folder: TestFolder;
const store = createProjectStore();
beforeEach(() => {
  folder = makeTestFolder();
});
afterEach(async () => {
  await store.getState().close();
  folder.remove();
});

/** nodeDriver, with `alias` another spelling of `real`, as the system would say: opened as it, and the same file. */
type SameFile = Mock<(path: string, other: string) => Promise<boolean>>;

function aliasDriver(real: string, alias: string): { driver: SqlDriver; sameFile: SameFile } {
  const sameFile = vi.fn((path: string, other: string) =>
    Promise.resolve([path, other].every((p) => p === real || p === alias)),
  );
  const driver: SqlDriver = {
    ...nodeDriver,
    open: (path) => nodeDriver.open(path === alias ? real : path),
    sameFile,
  };
  return { driver, sameFile };
}

describe('the same file by another spelling', () => {
  it('is the project already open: openProjectFile asks the driver and opens nothing', async () => {
    const pilot = folder.path('Pilot.sbd');
    const alias = folder.path('PILOT.SBD');
    await (await createProject(pilot, { driver: nodeDriver, backups: false })).close();
    const { driver, sameFile } = aliasDriver(pilot, alias);
    const open = vi.spyOn(driver, 'open');
    await openProjectFile(pilot, { store, driver });
    const project = store.getState().project;
    open.mockClear();

    await expect(openProjectFile(alias, { store, driver })).resolves.toBe(true);
    expect(sameFile).toHaveBeenCalledWith(pilot, alias);
    expect(open).not.toHaveBeenCalled();
    expect(store.getState().project).toBe(project);
  });

  it('is another file when the driver says so, and that one opens', async () => {
    mkdirSync(folder.path('Scouting'));
    const pilot = folder.path('Pilot.sbd');
    const other = folder.path('Scouting', 'Pilot.sbd');
    await (await createProject(pilot, { driver: nodeDriver, backups: false })).close();
    await (await createProject(other, { driver: nodeDriver, backups: false })).close();
    const { driver, sameFile } = aliasDriver(pilot, folder.path('PILOT.SBD'));
    await openProjectFile(pilot, { store, driver });
    await openProjectFile(other, { store, driver });
    expect(sameFile).toHaveBeenCalledWith(pilot, other);
    expect(store.getState().project?.file.path).toBe(other);
  });

  it('is the project already open when the desktop app refuses it as open here: nothing happens', async () => {
    const pilot = folder.path('Pilot.sbd');
    const link = folder.path('Pilot linked.sbd');
    await (await createProject(pilot, { driver: nodeDriver, backups: false })).close();
    // A link of another name to the open file: the ask says "not the same" (the system can't tell a hard link), and
    // Rust's open refuses it by the file's identity.
    const sameFile: SameFile = vi.fn(() => Promise.resolve(false));
    const driver: SqlDriver = {
      ...nodeDriver,
      open: (path) => (path === link ? Promise.reject(new Error(ALREADY_OPEN)) : nodeDriver.open(path)),
      sameFile,
    };
    await openProjectFile(pilot, { store, driver });
    const project = store.getState().project;

    await expect(openProjectFile(link, { store, driver })).resolves.toBe(true);
    expect(sameFile).toHaveBeenCalledWith(pilot, link);
    expect(store.getState().project).toBe(project);
  });

  it('still says "still open here" for a refusal while another file is closing', async () => {
    const pilot = folder.path('Pilot.sbd');
    const bey = folder.path('Bey County.sbd');
    await (await createProject(pilot, { driver: nodeDriver, backups: false })).close();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Bey County's close is held, so the refusal may be about it rather than the project open now.
    const closing = (
      await createProject(bey, {
        driver: {
          ...nodeDriver,
          create: async (path) => {
            const file = await nodeDriver.create(path);
            return {
              ...file,
              close: async () => {
                await held;
                await file.close();
              },
            };
          },
        },
        backups: false,
      })
    ).close();
    const refused = folder.path('Bey link.sbd');
    const driver: SqlDriver = {
      ...nodeDriver,
      open: (path) => (path === refused ? Promise.reject(new Error(ALREADY_OPEN)) : nodeDriver.open(path)),
      sameFile: () => Promise.resolve(false),
    };
    try {
      await openProjectFile(pilot, { store, driver });
      await expect(openProjectFile(refused, { store, driver })).rejects.toThrow(OpenFileError);
    } finally {
      release();
      await closing;
    }
  });

  it('waits for its last close: the closing files are asked about through the driver', async () => {
    const real = folder.path('Bey County.sbd');
    const alias = folder.path('bey county.sbd');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The close is held, as one making its last hand backup on a share that stalls.
    const slowClose = (file: ProjectFile): ProjectFile => ({
      ...file,
      close: async () => {
        await held;
        await file.close();
      },
    });
    const first = await createProject(real, {
      driver: { ...nodeDriver, create: async (path) => slowClose(await nodeDriver.create(path)) },
      backups: false,
    });
    const closing = first.close();

    // Another file is never waited for.
    const other = folder.path('Pilot.sbd');
    const unrelated = vi.fn();
    const pilot = await createProject(other, {
      driver: aliasDriver(real, alias).driver,
      backups: false,
      closeWaitMs: 30,
      onStillClosing: unrelated,
    });
    expect(unrelated).not.toHaveBeenCalled();
    await pilot.close();

    // The same file by its other spelling waits, up to its limit, and says so.
    const { driver, sameFile } = aliasDriver(real, alias);
    const stillClosing = vi.fn();
    const again = await openProject(alias, { driver, backups: false, closeWaitMs: 30, onStillClosing: stillClosing });
    expect(sameFile).toHaveBeenCalledWith(real, alias);
    expect(stillClosing).toHaveBeenCalledTimes(1);
    release();
    await closing;
    await again.close();
  });
});

describe('a project on a share that has stopped answering', () => {
  /** nodeDriver whose `same_file` never answers, as one waiting on a stalled share would. */
  function stalledDriver(): { driver: SqlDriver; sameFile: SameFile } {
    const sameFile: SameFile = vi.fn(() => new Promise<boolean>(() => undefined));
    return { driver: { ...nodeDriver, sameFile }, sameFile };
  }

  // Round 3 (file-locks-3.md item 6): the open project is asked about whatever the names, since Rust answers for its
  // path from the key stored at open and never touches its share; an ask that never answers ends at its limit.
  it('opens another file when the ask about the open project never answers', async () => {
    const pilot = folder.path('Pilot.sbd');
    const bey = folder.path('Bey County.sbd');
    await (await createProject(pilot, { driver: nodeDriver, backups: false })).close();
    await (await createProject(bey, { driver: nodeDriver, backups: false })).close();
    const { driver, sameFile } = stalledDriver();
    await openProjectFile(pilot, { store, driver });
    await expect(openProjectFile(bey, { store, driver })).resolves.toBe(true);
    expect(sameFile).toHaveBeenCalledWith(pilot, bey);
    expect(store.getState().project?.file.path).toBe(bey);
  });

  it('holds up an open of a file of the same name for no longer than the close wait, asking included', async () => {
    mkdirSync(folder.path('Scouting'));
    const held = folder.path('Scouting', 'Bey County.sbd');
    const opening = folder.path('Bey County.sbd');
    await (await createProject(opening, { driver: nodeDriver, backups: false })).close();
    let release: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = await createProject(held, {
      driver: {
        ...nodeDriver,
        create: async (path) => {
          const file = await nodeDriver.create(path);
          return {
            ...file,
            close: async () => {
              await holding;
              await file.close();
            },
          };
        },
      },
      backups: false,
    });
    const closing = first.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { driver, sameFile } = stalledDriver();
      const stillClosing = vi.fn();
      let opened = false;
      // A limit under the ask's own (SAME_FILE_WAIT_MS): the open goes on at the close wait's end, the ask unanswered.
      const again = openProject(opening, { driver, backups: false, closeWaitMs: 500, onStillClosing: stillClosing });
      void again.then(() => {
        opened = true;
      });
      await vi.advanceTimersByTimeAsync(499);
      expect(opened).toBe(false);
      expect(sameFile).toHaveBeenCalledWith(held, opening);
      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();
      const project = await again;
      // Not known to be this file, so nothing is said to be still closing.
      expect(stillClosing).not.toHaveBeenCalled();
      await project.close();
    } finally {
      vi.useRealTimers();
      release();
      await closing;
    }
  });
});

describe('an open of a file of the same name in another folder, the ask unanswered', () => {
  it('opens once the ask runs out, shown as opening while it waits', async () => {
    mkdirSync(folder.path('Scouting'));
    const pilot = folder.path('Pilot.sbd');
    const other = folder.path('Scouting', 'Pilot.sbd');
    await (await createProject(pilot, { driver: nodeDriver, backups: false })).close();
    await (await createProject(other, { driver: nodeDriver, backups: false })).close();
    const sameFile: SameFile = vi.fn(() => new Promise<boolean>(() => undefined));
    const driver: SqlDriver = { ...nodeDriver, sameFile };
    await openProjectFile(pilot, { store, driver });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let opened = false;
      const opening = openProjectFile(other, { store, driver });
      void opening.then(() => {
        opened = true;
      });
      await vi.advanceTimersByTimeAsync(SAME_FILE_WAIT_MS - 1);
      expect(opened).toBe(false);
      expect(sameFile).toHaveBeenCalledWith(pilot, other);
      // The sidebar already waits for it, before the ask has answered.
      expect(isOpeningProject()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();
      await expect(opening).resolves.toBe(true);
      expect(store.getState().project?.file.path).toBe(other);
      expect(isOpeningProject()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('isSameFile', () => {
  it('answers by the paths’ text once the ask runs past its limit', async () => {
    const stalled = { sameFile: () => new Promise<boolean>(() => undefined) };
    await expect(isSameFile(stalled, '/Shoots/A.sbd', '/Scouting/A.sbd', 50)).resolves.toBe(false);
    await expect(isSameFile(stalled, 'Z:\\Shoots\\A.sbd', 'z:/shoots/a.sbd', 50)).resolves.toBe(true);
  });

  it('takes the same text as one file without asking', async () => {
    const sameFile = vi.fn(() => Promise.resolve(false));
    await expect(isSameFile({ sameFile }, '/Shoots/A.sbd', '/Shoots/A.sbd')).resolves.toBe(true);
    expect(sameFile).not.toHaveBeenCalled();
  });

  it('takes the system’s answer over the paths’ text', async () => {
    const no = { sameFile: () => Promise.resolve(false) };
    const yes = { sameFile: () => Promise.resolve(true) };
    await expect(isSameFile(no, 'Z:\\Shoots\\A.sbd', 'z:/shoots/a.sbd')).resolves.toBe(false);
    await expect(isSameFile(yes, '//nas/shoots/A.sbd', 'Z:/A.sbd')).resolves.toBe(true);
  });

  it('compares the paths’ text when the driver can’t ask, or the ask fails', async () => {
    await expect(isSameFile({}, 'Z:\\Shoots\\A.sbd', 'z:/shoots/a.sbd')).resolves.toBe(true);
    await expect(isSameFile({}, '/Shoots/A.sbd', '/shoots/a.sbd')).resolves.toBe(false);
    const failing = { sameFile: () => Promise.reject(new Error('Project storage is unavailable.')) };
    await expect(isSameFile(failing, 'Z:\\Shoots\\A.sbd', 'z:/shoots/a.sbd')).resolves.toBe(true);
    await expect(isSameFile(failing, '//nas/shoots/A.sbd', 'Z:/A.sbd')).resolves.toBe(false);
  });
});
