import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale, t } from '../i18n';
import { copyEntry } from '../model/copyEntry';
import type { CopyChoice } from '../model/departmentCopy';
import type { Props, SbdRecord } from '../model/record';
import { bringInAnyChangeFile } from '../ops/copyBringIn';
import { COPY_KEY_META_KEY } from '../model/copyKeys';
import { moveFolder, openDepartmentFolder, renameFolder } from '../ops/folderEdits';
import { apply, loadRecords, type Change } from '../ops/ops';
import { applySuggestion } from '../ops/suggestions';
import { COPY_META_KEY, writeCopyUpdate, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile } from './driver';
import { nodeDriver } from './nodeDriver';
import { PENDING_GROUPS_META_KEY, type PendingGroups } from './pendingGroups';
import { createProject, openProject, type Project } from './project';
import { copyChangeFile, readCopyChanges } from './sendChanges';
import { writeSignedChangeFile } from './signedChangeFile';
import { takeUpdate } from './takeUpdate';
import { makeTestFolder, type TestFolder } from './testFolder';
import { pendingWords } from '../../features/export/departmentCopyFormat';
import { takenWords } from '../../features/department/takeUpdate';

// A copy's folder move waiting in the project and an update (docs/SBD_FORMAT.md, the copy-update section, "a step that
// both moved and edited a folder"): the step goes back with its `update` op alone, nothing is added to `pending_groups`,
// and Update copy… and Take update… each say the folder move doesn't go, Take update… reading it from the copy's own log.
// Made-up names: Harbor Lights, Mara Vale.

const at = () => new Date('2026-12-12T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const TWO: CopyChoice = { departments: ['wardrobe', 'camera'], leaveOutContacts: false, leaveOutText: false };

let folder: TestFolder;
let project: Project;
let projectId: string;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  await apply(project.file, openDepartmentFolder(await recordsOf(project.file), projectId, 'wardrobe', { id: 'W' }), { now: at });
  const create = (id: string, props: Props): Change => ({ kind: 'create', record: { id, type: 'folder', parentId: 'W', sortKey: id, props } });
  await apply(project.file, [create('WF', { name: 'Fittings' }), create('WO', { name: 'Swatches' })], { now: at });
  await apply(project.file, openDepartmentFolder(await recordsOf(project.file), projectId, 'camera', { id: 'C' }), { now: at });
  await apply(project.file, [{ kind: 'create', record: { id: 'CF', type: 'folder', parentId: 'C', sortKey: 'CF', props: { name: 'Lenses' } } }], { now: at });
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

async function recordsOf(file: ProjectFile): Promise<Record<string, SbdRecord>> {
  return Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));
}

/** The copy's own entry. */
async function entryOf(file: ProjectFile) {
  const [row] = await file.query('SELECT value FROM meta WHERE key = ?', [COPY_META_KEY]);
  const entry = copyEntry(row?.value);
  if (entry === null) throw new Error('Not a copy.');
  return entry;
}

/** Send my changes… in the copy, brought into the project (untrusted). */
async function sendAndBring(file: ProjectFile): Promise<void> {
  const sent = await copyChangeFile(file, await recordsOf(file), await entryOf(file), { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
  if (sent.kind !== 'ready') throw new Error(`Not ready: ${sent.kind}`);
  const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(sent.text), { author: 'Kevin' });
  if (!done.ok) throw new Error('Not brought in.');
}

/** Update copy… written, then taken in the copy: what the take did. */
async function updateAndTake(file: ProjectFile, copyId: string, name: string) {
  const updatePath = folder.path(name);
  await writeCopyUpdate(nodeDriver, updatePath, project.file, { copyId, madeBy: null, author: 'Kevin', now: at });
  const update = await nodeDriver.open(updatePath);
  try {
    const taken = await takeUpdate(file, update, { author: 'Mara Vale' });
    if (!taken.ok) throw new Error(`Refused: ${taken.refusal}`);
    return taken.done;
  } finally {
    await update.close();
  }
}

describe('a folder move waiting in the project, and an update', () => {
  it('a step that moved and renamed a folder goes back with its rename alone, and both sides say the move doesn’t go', async () => {
    const path = folder.path('Copy.sbd');
    const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const copy = await openProject(path, { driver: nodeDriver, backups: false });
    try {
      await apply(copy.file, [...moveFolder(await recordsOf(copy.file), projectId, 'WF', 'WO'), ...renameFolder(await recordsOf(copy.file), projectId, 'WF', 'Fittings day 1')]);
      const [row] = await copy.file.query('SELECT value FROM meta WHERE key = ?', [COPY_META_KEY]);
      const entry = copyEntry(row?.value);
      if (entry === null) throw new Error('Not a copy.');
      const sent = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
      if (sent.kind !== 'ready') throw new Error(`Not ready: ${sent.kind}`);
      const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(sent.text), { author: 'Kevin' });
      expect(done).toMatchObject({ ok: true, broughtIn: { added: 2 } });

      // Update copy…: the group goes with its rename; the move is counted in words of its own.
      const updatePath = folder.path('Update 1.sbd');
      const written = await writeCopyUpdate(nodeDriver, updatePath, project.file, { copyId: meta.copy_id, madeBy: null, author: 'Kevin', now: at });
      expect(written.pending).toEqual({ carried: 1, leftOut: 0, moves: 1 });
      expect(pendingWords(written.pending ?? { carried: 0, leftOut: 0 })).toBe('1 change waiting here goes with the update. 1 folder move waiting here doesn’t go with the update.');
      const update = await nodeDriver.open(updatePath);
      try {
        const [pendingRow] = await update.query('SELECT value FROM meta WHERE key = ?', [PENDING_GROUPS_META_KEY]);
        const pending = JSON.parse(String(pendingRow?.value)) as PendingGroups;
        // Nothing added to the row: one group, its `update` op alone, no field of its own for the move.
        expect(pending.left_out).toEqual([]);
        expect(pending.groups).toHaveLength(1);
        expect(pending.groups[0]?.ops.map((op) => `${op.kind} ${op.target.id}`)).toEqual(['update WF']);
        expect(Object.keys(pending).sort()).toEqual(['format', 'groups', 'left_out']);
        expect(Object.keys(pending.groups[0] ?? {}).sort()).toEqual(['at', 'group', 'ops']);

        // Take update…: the copy's own log says the step moved a folder its waiting ops don't move.
        const taken = await takeUpdate(copy.file, update, { author: 'Mara Vale' });
        if (!taken.ok) throw new Error(`Refused: ${taken.refusal}`);
        expect(taken.done.foldersMoved).toBe(1);
        expect(takenWords(taken.done)).toContain('1 folder move waiting in the project didn’t come with this update.');
        // A sent move is the project's to decide: never replayed here.
        expect(taken.done.replayed).toBe(0);
      } finally {
        await update.close();
      }
      // The update puts the folder where the project has it.
      expect((await recordsOf(copy.file)).WF?.parentId).toBe('W');
    } finally {
      await copy.close();
    }
  });

  it('replays a move a copy on an older version never sent (its file version 2), once the update shows the project doesn’t know it', async () => {
    const path = folder.path('Copy.sbd');
    const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const copy = await openProject(path, { driver: nodeDriver, backups: false });
    try {
      await apply(copy.file, moveFolder(await recordsOf(copy.file), projectId, 'WF', 'WO'));
      await apply(copy.file, renameFolder(await recordsOf(copy.file), projectId, 'WO', 'Swatches day 1'));
      // As an older version sends it: version 2, its move kept in the copy, only the rename, under the copy's own group id
      // and signed with the copy's key.
      const read = await readCopyChanges(copy.file, await recordsOf(copy.file), await entryOf(copy.file));
      const rename = read.changes.filter((change) => change.ops.every((op) => op.kind !== 'reorder'));
      expect(rename.map((change) => change.ops.map((op) => `${op.kind} ${JSON.stringify(op.target.id)}`))).toEqual([['update "WO"']]);
      const [keyRow] = await copy.file.query('SELECT value FROM meta WHERE key = ?', [COPY_KEY_META_KEY]);
      const text = await writeSignedChangeFile(
        { id: '9e0f3c52-5a0e-4c47-9a7e-000000000001', projectId, projectName: 'Harbor Lights', copyId: meta.copy_id, createdAt: at().toISOString(), sender: { name: 'Mara Vale' }, changes: rename, undone: [] },
        String(keyRow?.value),
      );
      expect(JSON.parse(text)).toMatchObject({ version: 2 });
      const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(text), { author: 'Kevin' });
      expect(done).toMatchObject({ ok: true, broughtIn: { added: 1 } });

      const taken = await updateAndTake(copy.file, meta.copy_id, 'Update 1.sbd');
      // The move is replayed, never dropped unseen.
      expect(taken.replayed).toBe(1);
      expect(taken.foldersMoved).toBeUndefined();
      expect((await recordsOf(copy.file)).WF?.parentId).toBe('WO');
    } finally {
      await copy.close();
    }
  });

  it('doesn’t count a move a two-department copy kept (between its departments) beside a rename in one step', async () => {
    const path = folder.path('Copy.sbd');
    const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: TWO, madeBy: null, author: 'Kevin', now: at });
    const copy = await openProject(path, { driver: nodeDriver, backups: false });
    try {
      // The move into Camera's folders stays in the copy; the rename of a Wardrobe folder in the same step goes.
      await apply(copy.file, [...moveFolder(await recordsOf(copy.file), projectId, 'WF', 'CF'), ...renameFolder(await recordsOf(copy.file), projectId, 'WO', 'Swatches day 1')]);
      await sendAndBring(copy.file);
      const taken = await updateAndTake(copy.file, meta.copy_id, 'Update 1.sbd');
      expect(taken.waiting).toMatchObject({ laid: 1 });
      expect(taken.foldersMoved).toBeUndefined();
    } finally {
      await copy.close();
    }
  });

  it('doesn’t count a move the project applied while the rename of the same step waits', async () => {
    const path = folder.path('Copy.sbd');
    const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const copy = await openProject(path, { driver: nodeDriver, backups: false });
    try {
      await apply(copy.file, [...moveFolder(await recordsOf(copy.file), projectId, 'WF', 'WO'), ...renameFolder(await recordsOf(copy.file), projectId, 'WF', 'Fittings day 1')]);
      await sendAndBring(copy.file);
      const move = (await loadRecords(project.file)).find((r) => r.type === 'suggestion' && r.props.kind === 'reorder');
      expect((await applySuggestion(project.file, projectId, move?.id ?? '')).applied).toBe(true);
      const taken = await updateAndTake(copy.file, meta.copy_id, 'Update 1.sbd');
      expect(taken.waiting).toMatchObject({ laid: 1 });
      expect(taken.foldersMoved).toBeUndefined();
      expect((await recordsOf(copy.file)).WF?.parentId).toBe('WO');
    } finally {
      await copy.close();
    }
  });

  it('says it in Spanish too, counted', () => {
    setLocale('es');
    expect(pendingWords({ carried: 0, leftOut: 0, moves: 2 })).toBe('2 movimientos de carpeta que esperan aquí no van con la actualización.');
    expect(t('takeUpdate.folderMoveNotCome.one', { count: 1 })).toBe('1 movimiento de carpeta que espera en el proyecto no llegó con esta actualización.');
  });
});
