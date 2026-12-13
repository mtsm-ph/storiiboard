import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CopyRow } from '../model/copyUpdate';
import { departmentRoot } from '../model/folder';
import type { Props, RecordType, SbdRecord } from '../model/record';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { apply, loadRecords, undo } from './ops';
import { copyRoot, missingRoots, setSharing, sharingNotes, withChanges } from './sharingEdits';
import { sharingNoteWords } from '../../features/assets/SharingControl';

// Sharing's edits (D.7 part 2a): a value set or taken off in one op; the roots a copy needs, made once, each its own
// step that ⌘Z takes back; and what a change says about copies that already hold something.

const record = (id: string, type: RecordType, parentId: string | null, props: Props = {}, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'local',
  createdAt: '2026-12-12T10:00:00.000Z',
  updatedAt: '2026-12-12T10:00:00.000Z',
});

const recordsOf = (list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));

const harbor = (extra: SbdRecord[] = []) =>
  recordsOf([
    record('p', 'project', null, { title: 'Harbor Lights' }),
    record('wroot', 'folder', 'p', { name: null, department: 'wardrobe' }),
    record('fit', 'media', 'p', { kind: 'pdf', source_name: 'Fittings.pdf', folder_id: 'wroot' }),
    record('pic', 'media', 'p', { kind: 'image' }),
    ...extra,
  ]);

const row = (copyId: string, departments: CopyRow['departments'], more: Partial<CopyRow> = {}): CopyRow => ({
  copyId,
  departments,
  madeAt: '2026-12-12T10:00:00.000Z',
  madeBy: null,
  made: true,
  revokedAt: null,
  revoked: false,
  updates: 0,
  leaveOutContacts: false,
  leaveOutText: false,
  ...more,
});

describe('setSharing', () => {
  it('sets a value, keeps Sensitive’s departments once each in the call sheet’s order, and takes it off', () => {
    const records = harbor();
    expect(setSharing(records, 'p', 'fit', { value: 'sensitive', departments: ['cast', 'direction', 'cast', 'later-dept'] })).toEqual([
      { kind: 'update', id: 'fit', set: { sharing: 'sensitive', sharing_departments: ['direction', 'cast', 'later-dept'] } },
    ]);
    expect(setSharing(records, 'p', 'wroot', { value: 'everybody', departments: ['art'] })).toEqual([{ kind: 'update', id: 'wroot', set: { sharing: 'everybody' } }]);
    const sensitive = harbor([record('fit', 'media', 'p', { kind: 'pdf', folder_id: 'wroot', sharing: 'sensitive', sharing_departments: ['art'] })]);
    expect(setSharing(sensitive, 'p', 'fit', { value: 'everybody', departments: [] })).toEqual([{ kind: 'update', id: 'fit', set: { sharing: 'everybody' }, unset: ['sharing_departments'] }]);
    expect(setSharing(sensitive, 'p', 'fit', null)).toEqual([{ kind: 'update', id: 'fit', unset: ['sharing', 'sharing_departments'] }]);
    // The same value: nothing. Not a file or a folder: nothing.
    expect(setSharing(sensitive, 'p', 'fit', { value: 'sensitive', departments: ['art'] })).toEqual([]);
    expect(setSharing(records, 'p', 'fit', null)).toEqual([]);
    expect(setSharing(records, 'p', 'pic', { value: 'everybody', departments: [] })).toEqual([]);
  });
});

describe('what a sharing change says about copies that exist', () => {
  it('counts listed, made, unrevoked copies that hold it now and won’t after, in the draft’s words', () => {
    const records = harbor();
    const changes = setSharing(records, 'p', 'fit', { value: 'sensitive', departments: ['direction'] });
    const copies = [row('a', ['wardrobe']), row('b', ['wardrobe', 'art']), row('c', ['direction']), row('d', ['wardrobe'], { revoked: true }), row('e', ['wardrobe'], { made: false })];
    const notes = sharingNotes(records, withChanges(records, changes), 'p', 'fit', copies);
    expect(notes).toEqual({ copiesHolding: 2, scriptSwitches: false });
    expect(sharingNoteWords(notes, false)).toEqual(['2 copies already hold this file. They keep it until they take their next update.']);
    expect(sharingNoteWords({ copiesHolding: 1, scriptSwitches: false }, true)).toEqual(['1 copy already holds this folder. It keeps it until it takes its next update.']);
    // Widening says nothing.
    const wider = setSharing(records, 'p', 'fit', { value: 'everybody', departments: [] });
    expect(sharingNotes(records, withChanges(records, wider), 'p', 'fit', copies).copiesHolding).toBe(0);
  });

  it('says existing copies keep their switches when the script turns Sensitive, while one carries dialogue and action', () => {
    const records = harbor([record('script', 'media', 'p', { kind: 'script', source_name: 'Harbor Lights.fountain', folder_id: 'wroot' })]);
    const changes = setSharing(records, 'p', 'wroot', { value: 'sensitive', departments: ['direction'] });
    const after = withChanges(records, changes);
    const notes = sharingNotes(records, after, 'p', 'wroot', [row('a', ['camera'])]);
    expect(notes.scriptSwitches).toBe(true);
    expect(sharingNoteWords(notes, true)).toContain('Existing copies keep their switches: their updates still carry the dialogue and action.');
    // Every copy already leaves them out: nothing to say.
    expect(sharingNotes(records, after, 'p', 'wroot', [row('a', ['camera'], { leaveOutText: true })]).scriptSwitches).toBe(false);
  });
});

describe('the roots a copy needs', () => {
  let folder: TestFolder;
  let project: Project;
  const at = () => new Date('2026-12-12T10:00:00.000Z');

  beforeEach(async () => {
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  });

  afterEach(async () => {
    await project.close().catch(() => undefined);
    folder.remove();
  });

  const recordsNow = async () => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));

  it('are made once each, before the copy, in a step of their own that ⌘Z takes back; never in a copy', async () => {
    const id = project.projectId;
    let records = await recordsNow();
    expect(missingRoots(records, id, ['wardrobe', 'camera'])).toEqual(['wardrobe', 'camera']);
    for (const department of missingRoots(records, id, ['wardrobe', 'camera'])) {
      await apply(project.file, copyRoot(await recordsNow(), id, department), { author: 'Robin Vale', now: at });
    }
    records = await recordsNow();
    expect(missingRoots(records, id, ['wardrobe', 'camera'])).toEqual([]);
    const wardrobe = departmentRoot(records, id, 'wardrobe');
    expect(wardrobe?.props).toEqual({ name: null, department: 'wardrobe' });
    // Not made twice: a second copy for the same departments makes nothing.
    expect(copyRoot(records, id, 'wardrobe')).toEqual([]);
    expect(copyRoot(records, id, 'art', { inCopy: true })).toEqual([]);
    // ⌘Z takes back the last one alone (camera's), then wardrobe's.
    await undo(project.file, { author: 'Robin Vale', now: at });
    records = await recordsNow();
    expect(missingRoots(records, id, ['wardrobe', 'camera'])).toEqual(['camera']);
    await undo(project.file, { author: 'Robin Vale', now: at });
    expect(missingRoots(await recordsNow(), id, ['wardrobe', 'camera'])).toEqual(['wardrobe', 'camera']);
  });

  it('brings one in the Trash back rather than making a second', async () => {
    const id = project.projectId;
    await apply(project.file, copyRoot(await recordsNow(), id, 'art', { id: 'aroot' }), { author: 'Robin Vale', now: at });
    await apply(project.file, [{ kind: 'trash', id: 'aroot' }], { author: 'Robin Vale', now: at });
    const changes = copyRoot(await recordsNow(), id, 'art');
    expect(changes).toEqual([{ kind: 'restore', id: 'aroot' }]);
    await apply(project.file, changes, { author: 'Robin Vale', now: at });
    expect(departmentRoot(await recordsNow(), id, 'art')?.id).toBe('aroot');
  });
});

describe('review fixes (D.7 part 2a)', () => {
  it('counts a copy as holding a record only if it was made by the copy’s last take-in (L6)', () => {
    const records = harbor([{ ...record('late', 'media', 'p', { kind: 'pdf', source_name: 'Late.pdf', folder_id: 'wroot' }), createdAt: '2026-12-14T10:00:00.000Z' }]);
    const copies = [row('a', ['wardrobe'], { madeAt: '2026-12-13T10:00:00.000Z' })];
    const changes = setSharing(records, 'p', 'late', { value: 'sensitive', departments: ['direction'] });
    const after = withChanges(records, changes);
    // Made after the copy: it can't hold it.
    expect(sharingNotes(records, after, 'p', 'late', copies).copiesHolding).toBe(0);
    // Taken in by an update since: it can.
    expect(sharingNotes(records, after, 'p', 'late', copies, new Map([['a', '2026-12-15T10:00:00.000Z']])).copiesHolding).toBe(1);
  });

  it('says a copy keeps its switches when a Sensitive folder above comes to hold the script back from it (M3)', () => {
    const records = harbor([
      record('drafts', 'folder', 'p', { name: 'Drafts' }),
      record('open', 'folder', 'drafts', { name: 'Shared drafts', sharing: 'everybody' }),
      record('script', 'media', 'p', { kind: 'script', source_name: 'Harbor Lights.fountain', folder_id: 'open' }),
    ]);
    const changes = setSharing(records, 'p', 'drafts', { value: 'sensitive', departments: ['direction'] });
    const notes = sharingNotes(records, withChanges(records, changes), 'p', 'drafts', [row('a', ['camera'])]);
    expect(notes.scriptSwitches).toBe(true);
    // A copy for direction still gets it: nothing changes for it.
    expect(sharingNotes(records, withChanges(records, changes), 'p', 'drafts', [row('a', ['direction'])]).scriptSwitches).toBe(false);
  });
});
