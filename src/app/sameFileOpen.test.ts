import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ProjectFile, SqlDriver } from '../core/storage/driver';
import { nodeDriver } from '../core/storage/nodeDriver';
import { isSameFile } from '../core/storage/paths';
import { createProject, openProject } from '../core/storage/project';
import { makeTestFolder, type TestFolder } from '../core/storage/testFolder';
import { openProjectFile } from './openFiles';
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
    const pilot = folder.path('Pilot.sbd');
    const bey = folder.path('Bey County.sbd');
    await (await createProject(pilot, { driver: nodeDriver, backups: false })).close();
    await (await createProject(bey, { driver: nodeDriver, backups: false })).close();
    const { driver, sameFile } = aliasDriver(pilot, folder.path('PILOT.SBD'));
    await openProjectFile(pilot, { store, driver });
    await openProjectFile(bey, { store, driver });
    expect(sameFile).toHaveBeenCalledWith(pilot, bey);
    expect(store.getState().project?.file.path).toBe(bey);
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

describe('isSameFile', () => {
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
