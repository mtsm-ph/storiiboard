import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPIES_META_KEY, copySwitchesOf, readCopies } from '../model/copyKeys';
import type { CopySwitches } from '../model/departmentCopy';
import { bringInAnyChangeFile, copyHolds } from '../ops/copyBringIn';
import { apply, loadRecords } from '../ops/ops';
import { COPY_META_KEY, copiesOf, readCopyMeta, writeDepartmentCopy } from './departmentCopy';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { writeSignedChangeFile, type SignedBody } from './signedChangeFile';
import { makeTestFolder, type TestFolder } from './testFolder';

// A copy's switches (D.3b; docs/SBD_FORMAT.md, "The `copy` meta entry" and "A copy's key and the project's copies"):
// recorded in the copy's own entry and in the project's `copies` entry, and a change coming back held to the project's
// record of them, never to the copy's file. No field of a department's row is one the switches take out today
// (departmentRowsCopyPin.test.ts pins that), so the gate is proven here on a made-up rule: D.1's table read as if a gear
// item's notes were dialogue, out with "Leave out dialogue and action". Made-up project and people: Harbor Lights.

vi.mock('../model/departmentCopy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../model/departmentCopy')>();
  return {
    ...actual,
    copySendsProp: (type: string, prop: string, switches: CopySwitches) =>
      type === 'gear_item' && prop === 'notes' ? !switches.leaveOutText : actual.copySendsProp(type, prop, switches),
  };
});

const at = () => new Date('2026-12-09T10:00:00.000Z');

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [{ kind: 'create', record: { id: 'coat', type: 'gear_item', parentId: project.projectId, sortKey: 'a', props: { name: 'Pea coat', department: 'wardrobe', quantity: 1, source: 'owned' } } }], {
    author: 'Kevin',
  });
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

/** The project's entry for a copy, as stored. */
async function listed(copyId: string): Promise<Record<string, unknown> | undefined> {
  const read = await copiesOf(project.file);
  return read.kind === 'list' ? read.copies.find((entry) => entry.copy_id === copyId) : undefined;
}

/** A Wardrobe copy written to disk with these switches; its id and key. */
async function wardrobeCopy(name: string, leaveOutContacts: boolean, leaveOutText: boolean): Promise<{ copyId: string; key: string; path: string }> {
  const path = folder.path(name);
  const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: { departments: ['wardrobe'], leaveOutContacts, leaveOutText }, madeBy: null, author: 'Kevin', now: at });
  const entry = await listed(meta.copy_id);
  return { copyId: meta.copy_id, key: String(entry?.key), path };
}

/** A change from a copy to its own coat's notes, signed with its key, brought into Harbor Lights; the suggestion it made. */
async function notesFrom(copyId: string, key: string, n: number) {
  const body: SignedBody = {
    id: `9e0f3c52-5a0e-4c47-9a7e-00000000000${String(n)}`,
    projectId: project.projectId,
    projectName: 'Harbor Lights',
    copyId,
    createdAt: '2026-12-09T11:00:00.000Z',
    sender: { name: 'Robin Vale' },
    changes: [{ group: `0000000${String(n)}-3333-4333-8333-333333333333`, at: '2026-12-09T11:00:00.000Z', author: 'Robin Vale', ops: [{ kind: 'update', target: { id: 'coat', type: 'gear_item', label: 'Pea coat', updated_at: '' }, data: { props: { notes: 'Dry clean' }, before: { notes: '' } } }] }],
  };
  const done = await bringInAnyChangeFile(project.file, project.projectId, new TextEncoder().encode(await writeSignedChangeFile(body, key)), { author: 'Kevin' });
  expect(done.ok).toBe(true);
  return (await loadRecords(project.file)).find((r) => r.type === 'suggestion' && r.props.change_file_id === body.id);
}

describe('a copy’s switches', () => {
  it('are written as chosen into the copy’s own entry and into the project’s entry for it', async () => {
    const { copyId, path } = await wardrobeCopy('Wardrobe copy.sbd', true, false);
    expect(await listed(copyId)).toMatchObject({ copy_id: copyId, made: true, leave_out_contacts: true, leave_out_text: false });
    const copy = await openProject(path, { driver: nodeDriver, backups: false, now: at });
    try {
      expect(await readCopyMeta(copy.file)).toMatchObject({ copy_id: copyId, leave_out_contacts: true, leave_out_text: false });
    } finally {
      await copy.close();
    }
    const other = await wardrobeCopy('Wardrobe copy 2.sbd', false, true);
    expect(await listed(other.copyId)).toMatchObject({ leave_out_contacts: false, leave_out_text: true });
    expect(copyHolds(await copiesOf(project.file), other.copyId)).toMatchObject({ ok: true, switches: { leaveOutContacts: false, leaveOutText: true } });
  });

  it('read as both on for a copy listed before D.3b, or one whose entry holds anything but false', () => {
    expect(copySwitchesOf({ copy_id: 'c1' })).toEqual({ leaveOutContacts: true, leaveOutText: true });
    expect(copySwitchesOf({ leave_out_contacts: 'false', leave_out_text: 0 })).toEqual({ leaveOutContacts: true, leaveOutText: true });
    expect(copySwitchesOf({ leave_out_contacts: false, leave_out_text: false })).toEqual({ leaveOutContacts: false, leaveOutText: false });
    const read = readCopies(JSON.stringify({ format: 1, copies: [{ copy_id: 'c1', departments: ['wardrobe'], made_at: '2026-12-08T10:00:00.000Z', made_by: null, key: 'k', revoked_at: null, made: true }] }));
    expect(copyHolds(read, 'c1')).toMatchObject({ ok: true, switches: { leaveOutContacts: true, leaveOutText: true } });
  });

  it('hold a change to the project’s record: a field left out under them goes outside, and a forged copy can’t loosen them', async () => {
    // Made with "Leave out dialogue and action" on; the copy's own entry then forged to say off.
    const strict = await wardrobeCopy('Wardrobe copy.sbd', false, true);
    const copy = await openProject(strict.path, { driver: nodeDriver, backups: false, now: at });
    try {
      const [row] = await copy.file.query('SELECT value FROM meta WHERE key = ?', [COPY_META_KEY]);
      const forged = { ...(JSON.parse(String(row?.value)) as Record<string, unknown>), leave_out_text: false };
      await copy.file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: [JSON.stringify(forged), COPY_META_KEY] }]);
      expect(await readCopyMeta(copy.file)).toMatchObject({ leave_out_text: false });
    } finally {
      await copy.close();
    }
    // The project's entry still says on, and wins: the notes, which that copy never held, are outside.
    expect(await listed(strict.copyId)).toMatchObject({ leave_out_text: true });
    const refused = await notesFrom(strict.copyId, strict.key, 1);
    expect(refused?.props.scope).toBe('outside');

    // A copy made with it off held them: the same change is its department's.
    const loose = await wardrobeCopy('Wardrobe copy 2.sbd', false, false);
    const taken = await notesFrom(loose.copyId, loose.key, 2);
    expect(taken?.props.scope).toBe('department:wardrobe');

    // Its record taken off the project's entry (a copy listed before D.3b): read as on, so outside again.
    const read = await copiesOf(project.file);
    if (read.kind !== 'list') throw new Error('The project lists its copies.');
    const copies = read.copies.map((entry) => (entry.copy_id === loose.copyId ? { ...entry, leave_out_text: undefined, leave_out_contacts: undefined } : entry));
    await project.file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: [JSON.stringify({ ...read.row, copies }), COPIES_META_KEY] }]);
    expect((await notesFrom(loose.copyId, loose.key, 3))?.props.scope).toBe('outside');
  });
});
