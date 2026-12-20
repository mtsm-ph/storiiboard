import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { besideState, keepCopyBesidePaths } from '../model/besideFile';
import type { Props, SbdRecord } from '../model/record';
import { apply, loadRecords } from '../ops/ops';
import type { BesideCopied, BesideCopier } from './besideFiles';
import type { ProjectFile } from './driver';
import { writeCopyUpdate, writeDepartmentCopy } from './departmentCopy';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { takeUpdate } from './takeUpdate';
import { makeTestFolder, type TestFolder } from './testFolder';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// A department's copy and its beside files (D.7 part 3b; docs/SBD_FORMAT.md, Files kept beside the project): a ticked
// file is copied beside the copy (here by a stand-in for Rust's beside.rs, which has its own tests of the folder, the
// partial names and the clean-up) and the copy's record points at it as `<Copy name> Files/<name>`, the one path the
// writer sets; one not ticked goes with its name and size and no path. The project's own path, relative or absolute,
// never reaches the copy's bytes. A failure after the files were copied takes them away again. Take update… keeps the
// copy's own path while the record names the same file. Made-up project and paths only: Harbor Lights.

const at = () => new Date('2026-12-13T10:00:00.000Z');
const GB = 1024 * 1024 * 1024;
const WARDROBE = { departments: ['wardrobe' as const], leaveOutContacts: false, leaveOutText: false };
/** Where the project's beside files are, as markers the copy's bytes must never hold. */
const ABSOLUTE = 'C:/Users/robin/MARKER-BESIDE-ABSOLUTE/Wardrobe fittings.mov';
const RELATIVE = 'MARKER-BESIDE-RELATIVE/Lookbook.mov';

let folder: TestFolder;
let project: Project;

/** Rust's copier as a stand-in: records what it was asked, answers a folder and names, and can fail. */
function standIn(fail?: string, after?: () => void): BesideCopier & { asked: string[][]; removed: string[]; stopped: number; left: string | null } {
  const copier = {
    asked: [] as string[][],
    removed: [] as string[],
    /** How many times Cancel stopped a copy. */
    stopped: 0,
    /** The folder's name when files had to stay, as Rust answers on a volume with no identity. */
    left: null as string | null,
    make: (_staged: ProjectFile, paths: readonly string[]): Promise<BesideCopied> => {
      copier.asked.push([...paths]);
      if (fail) return Promise.reject(new Error(fail));
      after?.();
      return Promise.resolve({ token: 't1', folder: 'Harbor Lights Wardrobe copy Files', names: paths.map((p) => p.split(/[/\\]/).pop() ?? '') });
    },
    remove: (token: string) => {
      copier.removed.push(token);
      return Promise.resolve(copier.left);
    },
    stop: () => {
      copier.stopped += 1;
      return Promise.resolve();
    },
  };
  return copier;
}

const file = (id: string, sortKey: string, props: Props) => ({ kind: 'create' as const, record: { id, type: 'media' as const, parentId: project.projectId, sortKey, props: { kind: 'file', mime: 'video/quicktime', sharing: 'everybody', ...props } } });

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [
    file('fit', 'a', { source_name: 'Wardrobe fittings.mov', source_path: ABSOLUTE, byte_size: Math.round(1.2 * GB) }),
    file('look', 'b', { source_name: 'Lookbook.mov', source_path: RELATIVE, byte_size: 2 * GB }),
  ]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const recordsOf = async (p: Project): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(p.file)).map((r) => [r.id, r]));

/** Whether a marker is in some bytes, as UTF-8 or UTF-16LE. */
const holds = (bytes: Buffer, marker: string) => bytes.includes(Buffer.from(marker, 'utf8')) || bytes.includes(Buffer.from(marker, 'utf16le'));

describe('a department’s copy with files beside the project (D.7 part 3b)', () => {
  it('copies a ticked file beside the copy and points at it there; one not ticked goes with no path, read "Not in this copy"', async () => {
    const copier = standIn();
    const copyPath = folder.path('Harbor Lights Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at, beside: { ids: ['fit'], copier } });
    // Rust is asked for the ticked file alone, by where it is on this computer.
    expect(copier.asked).toEqual([[ABSOLUTE]]);
    expect(copier.stopped).toBe(0);
    expect(copier.removed).toEqual([]);
    const copy = await openProject(copyPath, { driver: nodeDriver, backups: false, now: at });
    try {
      const records = await recordsOf(copy);
      expect(records.fit?.props).toMatchObject({ source_name: 'Wardrobe fittings.mov', byte_size: Math.round(1.2 * GB), source_path: 'Harbor Lights Wardrobe copy Files/Wardrobe fittings.mov' });
      expect(records.look?.props).toMatchObject({ source_name: 'Lookbook.mov', byte_size: 2 * GB });
      expect(records.look?.props.source_path).toBeUndefined();
      expect(besideState(records.look?.props ?? {}, undefined, true)).toBe('notInCopy');
    } finally {
      await copy.close();
    }
  });

  it('the raw-bytes gate: neither of the project’s paths is in the copy, before or after VACUUM INTO', async () => {
    const copyPath = folder.path('Harbor Lights Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at, beside: { ids: ['fit', 'look'], copier: standIn() } });
    await project.close();
    const markers = ['MARKER-BESIDE-ABSOLUTE', 'MARKER-BESIDE-RELATIVE', 'C:/Users/robin'];
    const projectBytes = readFileSync(folder.path('Harbor Lights.sbd'));
    for (const marker of markers) expect(holds(projectBytes, marker), marker).toBe(true);
    const copy = readFileSync(copyPath);
    for (const marker of markers) expect(holds(copy, marker), marker).toBe(false);
    expect(holds(copy, 'Harbor Lights Wardrobe copy Files/Wardrobe fittings.mov')).toBe(true);
    const vacuumed = folder.path('vacuumed.sbd');
    const db = new DatabaseSync(copyPath);
    try {
      db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
    for (const marker of markers) expect(holds(readFileSync(vacuumed), marker), marker).toBe(false);
  });

  it('stops with the file’s name when a file can’t be copied, and makes no copy', async () => {
    const copier = standIn('Copying Wardrobe fittings.mov failed, so no copy was made: the drive went away');
    const copyPath = folder.path('Harbor Lights Wardrobe copy.sbd');
    await expect(writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at, beside: { ids: ['fit'], copier } })).rejects.toThrow(
      'Copying Wardrobe fittings.mov failed',
    );
    await expect(openProject(copyPath, { driver: nodeDriver, backups: false })).rejects.toThrow();
  });

  it('copies nothing when the copy’s path is taken: the staged file is never made, so Rust is never asked', async () => {
    const copier = standIn();
    const copyPath = folder.path('Taken.sbd');
    const other = await createProject(copyPath, { driver: nodeDriver, backups: false });
    await other.close();
    const before = readFileSync(copyPath);
    await expect(writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at, beside: { ids: ['fit'], copier } })).rejects.toThrow();
    expect(copier.asked).toEqual([]);
    expect(readFileSync(copyPath).equals(before)).toBe(true);
  });

  it('takes away the files it copied when the copy then fails, and says where any that couldn’t go were left', async () => {
    const copyPath = folder.path('Harbor Lights Wardrobe copy.sbd');
    // Stopped once the files are copied (Cancel in the window): the copy isn't made, and the files go again.
    const stopper = new AbortController();
    const copier = standIn(undefined, () => {
      stopper.abort();
    });
    await expect(
      writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at, signal: stopper.signal, beside: { ids: ['fit'], copier } }),
    ).rejects.toThrow();
    expect(copier.removed).toEqual(['t1']);
    // Cancel reached Rust's copy too (beside_copy_stop).
    expect(copier.stopped).toBe(1);
    await expect(openProject(copyPath, { driver: nodeDriver, backups: false })).rejects.toThrow();
    // On a volume with no identity to check them by, Rust leaves the files: the message says where.
    const again = new AbortController();
    const leaving = standIn(undefined, () => {
      again.abort(new Error('The copy was stopped.'));
    });
    leaving.left = 'Harbor Lights Wardrobe copy Files';
    await expect(
      writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at, signal: again.signal, beside: { ids: ['fit'], copier: leaving } }),
    ).rejects.toThrow('The copy was stopped. Files that couldn’t be removed were left in Harbor Lights Wardrobe copy Files.');
  });
});

describe('an update and Take update… (D.7 part 3b)', () => {
  it('carries the record and never the file, and the copy keeps its own path while the file is the same one', async () => {
    const copyPath = folder.path('Copy.sbd');
    const written = await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at, beside: { ids: ['fit'], copier: standIn() } });
    const copyId = written.meta.copy_id;
    const inCopy = 'Harbor Lights Wardrobe copy Files/Wardrobe fittings.mov';
    // Update 1: the same file. Update 2: relinked in the project to another file (another size).
    await writeCopyUpdate(nodeDriver, folder.path('Update 1.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at });
    await apply(project.file, [{ kind: 'update', id: 'fit', set: { source_path: 'C:/Users/robin/Shuttle/Fittings v2.mov', byte_size: 3 * GB } }]);
    await writeCopyUpdate(nodeDriver, folder.path('Update 2.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at });
    for (const name of ['Update 1.sbd', 'Update 2.sbd']) {
      expect(holds(readFileSync(folder.path(name)), 'C:/Users/robin'), name).toBe(false);
    }
    const copy = await openProject(copyPath, { driver: nodeDriver, backups: false, now: at });
    try {
      const update1 = await nodeDriver.open(folder.path('Update 1.sbd'));
      expect((await takeUpdate(copy.file, update1, { author: 'Robin Vale' })).ok).toBe(true);
      await update1.close();
      expect((await recordsOf(copy)).fit?.props.source_path).toBe(inCopy);
      const update2 = await nodeDriver.open(folder.path('Update 2.sbd'));
      expect((await takeUpdate(copy.file, update2, { author: 'Robin Vale' })).ok).toBe(true);
      await update2.close();
      const fit = (await recordsOf(copy)).fit;
      expect(fit?.props.byte_size).toBe(3 * GB);
      expect(fit?.props.source_path).toBeUndefined();
    } finally {
      await copy.close();
    }
  });

  it('keeps a path only on a beside record whose name and size are unchanged', () => {
    const record = (props: Props): SbdRecord => ({ id: 'fit', type: 'media', parentId: 'p', sortKey: 'a', props: { kind: 'file', ...props }, createdAt: '', updatedAt: '', trashedAt: null, trashedBy: null });
    const mine = { fit: record({ source_name: 'Fittings.mov', byte_size: 60_000_000, source_path: 'Copy Files/Fittings.mov' }) };
    const same = { fit: record({ source_name: 'Fittings.mov', byte_size: 60_000_000 }) };
    expect(keepCopyBesidePaths(mine, same).fit?.props.source_path).toBe('Copy Files/Fittings.mov');
    expect(keepCopyBesidePaths(mine, { fit: record({ source_name: 'Fittings v2.mov', byte_size: 60_000_000 }) }).fit?.props.source_path).toBeUndefined();
    expect(keepCopyBesidePaths(mine, { fit: record({ source_name: 'Fittings.mov', byte_size: 70_000_000 }) }).fit?.props.source_path).toBeUndefined();
    // A stored file is never given a path this way.
    expect(keepCopyBesidePaths(mine, { fit: record({ source_name: 'Fittings.mov', byte_size: 60_000_000, file: 'a'.repeat(64) }) }).fit?.props.source_path).toBeUndefined();
  });
});
