import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import type { CopyChoice } from '../model/departmentCopy';
import type { Props, SbdRecord } from '../model/record';
import { bringInAnyChangeFile } from '../ops/copyBringIn';
import { moveFolder, openDepartmentFolder, renameFolder } from '../ops/folderEdits';
import { apply, loadRecords, setCopyTrust, undo, type Change } from '../ops/ops';
import { readCopyMeta, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile } from './driver';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { copyChangeFile, type SendRead } from './sendChanges';
import { makeTestFolder, type TestFolder } from './testFolder';

// A copy's folder moves (docs/SBD_FORMAT.md, "A move", "To build, sent"; "Version 3: a copy's folder moves"): Send my
// changes… sends a folder's move within one department's folders as a `reorder` op in a version 3 file, and only then;
// a move into or out of them stays in the copy, counted. Brought in, a trusted copy's clean move applies on import, and
// a move of a folder the same file made stays pending; an untrusted copy's is reviewed. Made-up names: Harbor Lights,
// Mara Vale.

const at = () => new Date('2026-12-12T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const TWO: CopyChoice = { departments: ['wardrobe', 'art'], leaveOutContacts: false, leaveOutText: false };

let folder: TestFolder;
let project: Project;
let projectId: string;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const records = await recordsOf(project.file);
  await apply(project.file, openDepartmentFolder(records, projectId, 'wardrobe', { id: 'W' }), { now: at });
  await apply(project.file, openDepartmentFolder(await recordsOf(project.file), projectId, 'art', { id: 'A' }), { now: at });
  const create = (id: string, props: Props, parentId: string): Change => ({ kind: 'create', record: { id, type: 'folder', parentId, sortKey: id, props } });
  await apply(project.file, [create('WF', { name: 'Fittings' }, 'W'), create('WO', { name: 'Swatches' }, 'W'), create('AF', { name: 'Props' }, 'A')], { now: at });
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

async function recordsOf(file: ProjectFile): Promise<Record<string, SbdRecord>> {
  return Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));
}

/** A copy made with `choice`, the edits made in it, then its Send my changes…. */
async function sendFrom(choice: CopyChoice, edits: ((records: Record<string, SbdRecord>) => Change[])[], after?: (copy: Project) => Promise<void>): Promise<SendRead> {
  const path = folder.path('Copy.sbd');
  await writeDepartmentCopy(nodeDriver, path, project.file, { choice, madeBy: null, author: 'Kevin', now: at });
  const copy = await openProject(path, { driver: nodeDriver, backups: false });
  try {
    for (const make of edits) {
      const changes = make(await recordsOf(copy.file));
      expect(changes.length).toBeGreaterThan(0);
      await apply(copy.file, changes);
    }
    await after?.(copy);
    const entry = await readCopyMeta(copy.file);
    if (entry === null) throw new Error('Not a copy.');
    return await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
  } finally {
    await copy.close();
  }
}

/** A sent file's version and its changes' ops. */
function opened(read: SendRead): { version: unknown; ops: { kind: string; target: Record<string, unknown>; data?: unknown }[][] } {
  if (read.kind !== 'ready') throw new Error(`Not ready: ${read.kind}`);
  const file = JSON.parse(read.text) as { version: unknown; body: string };
  const body = JSON.parse(file.body) as { changes: { ops: { kind: string; target: Record<string, unknown>; data?: unknown }[] }[] };
  return { version: file.version, ops: body.changes.map((c) => c.ops) };
}

describe('Send my changes… with a folder’s move', () => {
  it('sends a move within the department’s folders as a reorder, in a version 3 file, and says the file needs this version', async () => {
    const read = await sendFrom(WARDROBE, [(r) => moveFolder(r, projectId, 'WF', 'WO')]);
    expect(read).toMatchObject({ kind: 'ready', changes: 1, kept: 0, needsNewer: true });
    const { version, ops } = opened(read);
    expect(version).toBe(3);
    expect(ops).toEqual([[{ kind: 'reorder', target: { id: 'WF', type: 'folder', label: 'Fittings', updated_at: expect.any(String) as string }, data: { parent_id: 'WO', after_id: null } }]]);
  });

  it('sends a step that moved and renamed a folder as a reorder, then an update, in one change', async () => {
    const read = await sendFrom(WARDROBE, [(r) => [...moveFolder(r, projectId, 'WF', 'WO'), ...renameFolder(r, projectId, 'WF', 'Fittings day 1')]]);
    const { ops } = opened(read);
    expect(ops.map((change) => change.map((op) => op.kind))).toEqual([['reorder', 'update']]);
    expect(ops[0]?.[1]).toMatchObject({ kind: 'update', target: { id: 'WF', label: 'Fittings day 1' }, data: { props: { name: 'Fittings day 1' }, before: { name: 'Fittings' } } });
  });

  it('writes version 2, saying nothing of a newer version, when no move is sent', async () => {
    const read = await sendFrom(WARDROBE, [(r) => renameFolder(r, projectId, 'WF', 'Fittings day 1')]);
    expect(read.kind === 'ready' && read.needsNewer).toBe(undefined);
    expect(opened(read).version).toBe(2);
  });

  it('keeps a move out of one department’s folders into another’s in the copy, counted, never sent', async () => {
    const read = await sendFrom(TWO, [(r) => moveFolder(r, projectId, 'WF', 'A')]);
    expect(read).toEqual({ kind: 'nothing', kept: 1, emptied: 0, untrashed: 0, tooLarge: 0 });
  });

  it('sends a move of a folder the copy made, inside its department’s folders', async () => {
    const made = '0a1b0000-0000-4000-8000-0000000000f3';
    const read = await sendFrom(WARDROBE, [
      () => [{ kind: 'create', record: { id: made, type: 'folder', parentId: 'W', sortKey: 'z', props: { name: 'Sketches' } } }],
      (r) => moveFolder(r, projectId, made, 'WF'),
    ]);
    const { version, ops } = opened(read);
    expect(version).toBe(3);
    expect(ops.map((change) => change.map((op) => `${op.kind} ${String(op.target.id)}`))).toEqual([[`create ${made}`], [`reorder ${made}`]]);
  });

  it('goes back to version 2 once the move is undone in the copy', async () => {
    const read = await sendFrom(WARDROBE, [(r) => moveFolder(r, projectId, 'WF', 'WO'), (r) => renameFolder(r, projectId, 'WO', 'Swatches day 2')], async (copy) => {
      await undo(copy.file);
      await undo(copy.file);
      await apply(copy.file, renameFolder(await recordsOf(copy.file), projectId, 'WO', 'Swatches day 3'));
    });
    expect(read.kind === 'ready' && read.needsNewer).toBe(undefined);
    const { version, ops } = opened(read);
    expect(version).toBe(2);
    expect(ops.flat().map((op) => op.kind)).toEqual(['update']);
  });
});

for (const trusted of [false, true]) {
  describe(`a copy’s folder move brought in (${trusted ? 'trusted' : 'not trusted'})`, () => {
    it(`comes in as a reorder under the department’s row, ${trusted ? 'applied on import' : 'pending for a person'}`, async () => {
      const path = folder.path('Copy.sbd');
      const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
      if (trusted) await setCopyTrust(project.file, meta.copy_id, true);
      const copy = await openProject(path, { driver: nodeDriver, backups: false });
      let text = '';
      try {
        await apply(copy.file, moveFolder(await recordsOf(copy.file), projectId, 'WF', 'WO'));
        await apply(copy.file, renameFolder(await recordsOf(copy.file), projectId, 'WO', 'Swatches day 2'));
        const entry = await readCopyMeta(copy.file);
        if (entry === null) throw new Error('Not a copy.');
        const read = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
        if (read.kind !== 'ready') throw new Error(`Not ready: ${read.kind}`);
        text = read.text;
      } finally {
        await copy.close();
      }
      const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(text), { author: 'Kevin' });
      expect(done).toMatchObject({ version: 2, ok: true, broughtIn: { added: 2 } });
      const now = await recordsOf(project.file);
      const made = Object.values(now).filter((r) => r.type === 'suggestion');
      const move = made.find((s) => s.props.kind === 'reorder');
      expect(move?.props).toMatchObject({ source: 'copy', scope: 'department:wardrobe', status: trusted ? 'approved' : 'pending', target_id: 'WF', target_type: 'folder' });
      expect(now.WF?.parentId).toBe(trusted ? 'WO' : 'W');
      // The rename beside it goes as its kind always has: applied on import when trusted.
      expect(made.find((s) => s.props.kind === 'update')?.props.status).toBe(trusted ? 'approved' : 'pending');
    });

    it('keeps pending a move of a folder the same file made, trusted or not', async () => {
      const path = folder.path('Copy.sbd');
      const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
      if (trusted) await setCopyTrust(project.file, meta.copy_id, true);
      const sketches = '0a1b0000-0000-4000-8000-0000000000f4';
      const copy = await openProject(path, { driver: nodeDriver, backups: false });
      let text = '';
      try {
        await apply(copy.file, [{ kind: 'create', record: { id: sketches, type: 'folder', parentId: 'W', sortKey: 'z', props: { name: 'Sketches' } } }]);
        await apply(copy.file, moveFolder(await recordsOf(copy.file), projectId, sketches, 'WO'));
        const entry = await readCopyMeta(copy.file);
        if (entry === null) throw new Error('Not a copy.');
        const read = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
        if (read.kind !== 'ready') throw new Error(`Not ready: ${read.kind}`);
        text = read.text;
      } finally {
        await copy.close();
      }
      const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(text), { author: 'Kevin' });
      expect(done).toMatchObject({ version: 2, ok: true, broughtIn: { added: 2, applied: trusted ? 1 : 0 } });
      const now = await recordsOf(project.file);
      const made = Object.values(now).filter((r) => r.type === 'suggestion');
      const create = made.find((s) => s.props.kind === 'create');
      const move = made.find((s) => s.props.kind === 'reorder');
      expect(move?.props).toMatchObject({ scope: 'department:wardrobe', status: 'pending', target_id: sketches, after_suggestion: create?.id });
      expect(now[sketches]?.parentId).toBe(trusted ? 'W' : undefined);
    });
  });
}
