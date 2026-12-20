import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COPIES_META_KEY } from '../model/copyKeys';
import { trustRecordId } from '../model/copyTrust';
import type { CopyChoice } from '../model/departmentCopy';
import type { Props, SbdRecord } from '../model/record';
import { apply, loadRecords, redo, setCopyTrust, undo, type Change } from '../ops/ops';
import { canTrustHere, copyTrustOf, trustedCopies } from './copyTrust';
import { copiesOf, readCopyMeta, writeCopyUpdate, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile } from './driver';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { importProjectJson, projectJsonBytes, readProjectJson } from './projectJson';
import { copyChangeFile } from './sendChanges';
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

// A trusted copy's files (D.5b): trust lives only in the complete project's `copies` row and its log. A new copy for the
// same department starts untrusted; Update copy… of a trusted copy works and keeps its trust; no copy, update, change
// file or Project data holds the `"trusted"` key, either op kind or a `copy-trust:` id, in UTF-8 or UTF-16LE, before or
// after VACUUM INTO (as D.1's gate searches); Full archive keeps them as they are. In a copy, Trust isn't offered, and
// Send my changes and Take update ignore a trust op found in its log. Made-up names: Harbor Lights, Mara Vale.

const at = () => new Date('2026-12-09T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const MARKERS = ['"trusted"', 'copy_trusted', 'copy_untrusted', 'copy-trust:'];

/** Whether some bytes hold a text, as UTF-8 or as UTF-16LE. */
const holds = (bytes: Uint8Array, text: string): boolean => {
  const buffer = Buffer.from(bytes);
  return buffer.includes(Buffer.from(text, 'utf8')) || buffer.includes(Buffer.from(text, 'utf16le'));
};

/** A .sbd's bytes as they are, and again after SQLite's VACUUM INTO (free pages dropped, every page rewritten). */
function fileBytes(path: string, folder: TestFolder): Buffer[] {
  const vacuumed = folder.path(`vacuumed ${String(Math.random()).slice(2)}.sbd`);
  const db = new DatabaseSync(path);
  try {
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
  } finally {
    db.close();
  }
  return [readFileSync(path), readFileSync(vacuumed)];
}

const found = (bytes: Uint8Array): string[] => MARKERS.filter((marker) => holds(bytes, marker));

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  const create = (id: string, type: SbdRecord['type'], props: Props, parentId = project.projectId): Change => ({ kind: 'create', record: { id, type, parentId, sortKey: 'a', props } });
  await apply(
    project.file,
    [
      create('sc1', 'scene', { number: '1', heading: 'EXT. PIER – NIGHT' }),
      create('s1', 'shot', { number: '1A', size: 'WS' }, 'sc1'),
      create('mara', 'person', { name: 'Mara Vale', departments: ['wardrobe'] }),
      create('coat', 'gear_item', { name: 'Rain coat', department: 'wardrobe', quantity: 2 }),
    ],
    { now: at },
  );
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const recordsOf = async (file: ProjectFile) => Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));

/** A Wardrobe copy, trusted, with an undo and a redo of the trust step in the log too. */
async function trustedCopy(path = folder.path('Wardrobe copy.sbd')): Promise<string> {
  const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Kevin' });
  await setCopyTrust(project.file, meta.copy_id, true);
  await undo(project.file);
  await redo(project.file);
  await setCopyTrust(project.file, meta.copy_id, false);
  await setCopyTrust(project.file, meta.copy_id, true);
  expect((await copyTrustOf(project.file, meta.copy_id)).trusted).toBe(true);
  return meta.copy_id;
}

describe('trust is per copy (D.5b)', () => {
  it('a new copy for the same department starts untrusted; Update copy… of a trusted copy works and keeps its trust', async () => {
    const copyId = await trustedCopy();
    const { meta } = await writeDepartmentCopy(nodeDriver, folder.path('Wardrobe copy 2.sbd'), project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin' });
    expect((await copyTrustOf(project.file, meta.copy_id)).trusted).toBe(false);
    expect(await trustedCopies(project.file)).toEqual(new Set([copyId]));

    const update = await writeCopyUpdate(nodeDriver, folder.path('Wardrobe update 1.sbd'), project.file, { copyId, madeBy: null, author: 'Kevin' });
    expect(update.meta.update).toBe(1);
    const read = await copiesOf(project.file);
    const entry = read.kind === 'list' ? read.copies.find((e) => e.copy_id === copyId) : undefined;
    expect(entry?.trusted).toBe(true);
    expect(entry?.updates).toBe(1);
    expect((await copyTrustOf(project.file, copyId)).trusted).toBe(true);
  });
});

describe('trust never leaves the complete project but in a Full archive', () => {
  it('no copy, update, change file or Project data holds a trust marker; the project and a Full archive do', async () => {
    const copyPath = folder.path('Wardrobe copy.sbd');
    const copyId = await trustedCopy(copyPath);
    const updatePath = folder.path('Wardrobe update 1.sbd');
    await writeCopyUpdate(nodeDriver, updatePath, project.file, { copyId, madeBy: null, author: 'Kevin' });
    // The project holds every marker: the search would find them.
    await project.close();
    for (const bytes of fileBytes(folder.path('Harbor Lights.sbd'), folder)) expect(found(bytes)).toEqual(MARKERS);
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    for (const path of [copyPath, updatePath]) for (const bytes of fileBytes(path, folder)) expect(found(bytes)).toEqual([]);

    // A change file the copy sends.
    const copy = await openProject(copyPath, { driver: nodeDriver, backups: false });
    try {
      await apply(copy.file, [{ kind: 'update', id: 'coat', set: { quantity: 3 } }]);
      const entry = await readCopyMeta(copy.file);
      if (entry === null) throw new Error('Not a copy.');
      const sent = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
      if (sent.kind !== 'ready') throw new Error(`Not ready: ${sent.kind}`);
      expect(found(new TextEncoder().encode(sent.text))).toEqual([]);
    } finally {
      await copy.close();
    }

    // Project data leaves `copies` and History out; Full archive keeps both, and brings them back exactly.
    // In JSON the `copies` row is a text, so its key is there escaped.
    const escaped = '\\"trusted\\"';
    const projectData = await projectJsonBytes(project.file, at(), undefined, undefined, 'project_data');
    expect(found(projectData)).toEqual([]);
    expect(holds(projectData, escaped)).toBe(false);
    const archive = await projectJsonBytes(project.file, at());
    expect(found(archive)).toEqual(MARKERS.slice(1));
    expect(holds(archive, escaped)).toBe(true);
    const restored = folder.path('Harbor Lights archived.sbd');
    await importProjectJson(nodeDriver, restored, readProjectJson(new TextDecoder().decode(archive)), at());
    const back = await openProject(restored, { driver: nodeDriver, backups: false });
    try {
      const trustOps = async (file: ProjectFile) => file.query('SELECT id, seq, group_id, kind, before, after FROM ops WHERE record_id = ? ORDER BY seq', [trustRecordId(copyId)]);
      const copiesRow = async (file: ProjectFile) => (await file.query('SELECT value FROM meta WHERE key = ?', [COPIES_META_KEY]))[0]?.value;
      expect(await trustOps(back.file)).toEqual(await trustOps(project.file));
      // Every field as the project holds it, `trusted` included, but each entry's `file_id`, null: the identity is never in
      // an export (D.6b's additions). The imported file names another file, so it reads every copy as untrusted.
      const own = JSON.parse(String(await copiesRow(project.file))) as { copies: Record<string, unknown>[] };
      expect(await copiesRow(back.file)).toBe(JSON.stringify({ ...own, copies: own.copies.map((entry) => ({ ...entry, file_id: null })) }));
      expect((await copyTrustOf(back.file, copyId)).trusted).toBe(false);
      expect(await trustedCopies(back.file)).toEqual(new Set());
    } finally {
      await back.close();
    }
  });
});

describe('in a copy (D.5b)', () => {
  /** A trust op group as a raw row in the copy's log: no copy writes one, but a file can hold anything. */
  async function trustRow(file: ProjectFile, copyId: string): Promise<void> {
    const [top] = await file.query('SELECT undo_top, (SELECT max(seq) FROM op_groups) AS g, (SELECT coalesce(max(seq), 0) FROM ops) AS o FROM op_groups ORDER BY seq DESC LIMIT 1');
    const id = crypto.randomUUID();
    const stamp = new Date(Date.now() + 1000).toISOString();
    await file.tx([
      {
        sql: `INSERT INTO op_groups (id, seq, kind, target_group_id, restore_to, stack_below, undo_top, redo_top, author, timestamp, created_at, updated_at)
          VALUES (?, ?, 'edit', NULL, NULL, ?, ?, NULL, 'local', ?, ?, ?)`,
        params: [id, Number(top?.g) + 1, top?.undo_top ?? null, id, stamp, stamp, stamp],
      },
      {
        sql: `INSERT INTO ops (id, seq, group_id, record_id, kind, before, after, author, timestamp, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'copy_trusted', NULL, NULL, 'local', ?, ?, ?)`,
        params: [crypto.randomUUID(), Number(top?.o) + 1, id, trustRecordId(copyId), stamp, stamp, stamp],
      },
    ]);
  }

  it('offers no Trust, and Send my changes and Take update ignore a trust op found in its log', async () => {
    const copyPath = folder.path('Wardrobe copy.sbd');
    const copyId = await trustedCopy(copyPath);
    const updatePath = folder.path('Wardrobe update 1.sbd');
    await writeCopyUpdate(nodeDriver, updatePath, project.file, { copyId, madeBy: null, author: 'Kevin' });
    const copy = await openProject(copyPath, { driver: nodeDriver, backups: false });
    try {
      expect(await canTrustHere(copy.file)).toBe(false);
      await trustRow(copy.file, copyId);
      // Undone too: an undone step that touched a department's rows would be named as withdrawn.
      await undo(copy.file);
      await trustRow(copy.file, copyId);
      expect((await copyTrustOf(copy.file, copyId)).trusted).toBe(false);
      const entry = await readCopyMeta(copy.file);
      if (entry === null) throw new Error('Not a copy.');
      const sent = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
      expect(sent).toEqual({ kind: 'nothing', kept: 0, emptied: 0, untrashed: 0, tooLarge: 0 });

      const update = await nodeDriver.open(updatePath);
      try {
        const taken = await takeUpdate(copy.file, update, { author: 'Mara Vale' });
        expect(taken.ok).toBe(true);
      } finally {
        await update.close();
      }
    } finally {
      await copy.close();
    }
  });
});
