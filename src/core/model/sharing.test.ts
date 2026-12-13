import { describe, expect, it } from 'vitest';
import type { Props, RecordType, SbdRecord } from './record';
import { reachedIds, whoGets } from './departmentCopy';
import { fileSharing, folderSharing, heldBackBy, inheritedSharing, NO_ONE, ownSharing, scriptSensitiveFor, sensitivePictureWarning, sharingOf } from './sharing';

// Sharing (D.7 part 2a): every file and folder reads its own value, else the nearest folder's above it, else
// `department`; a broken chain, a folder in the Trash or one that isn't there reads as Sensitive for no one. Who gets
// it is the departments whose copies would carry it, over the draft's cases.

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

/** Harbor Lights: wardrobe's and camera's roots, a project's own folder, a scene with a frame. */
function harbor(extra: SbdRecord[] = []): Record<string, SbdRecord> {
  return recordsOf([
    record('p', 'project', null, { title: 'Harbor Lights' }),
    record('wroot', 'folder', 'p', { name: null, department: 'wardrobe' }),
    record('croot', 'folder', 'p', { name: null, department: 'camera' }),
    record('own', 'folder', 'p', { name: 'Permits' }),
    record('sc', 'scene', 'p', { number: '1' }),
    record('s1', 'shot', 'sc', { number: '1A' }),
    ...extra,
  ]);
}

const pdf = (id: string, parentId: string, props: Props = {}) => record(id, 'media', parentId, { kind: 'pdf', source_name: `${id}.pdf`, ...props });

describe('the inherited value', () => {
  it('reads as `department` with no value all the way up, in its folder’s department or in none', () => {
    const records = harbor([pdf('loose', 'p'), pdf('fit', 'p', { folder_id: 'wroot' }), pdf('permit', 'p', { folder_id: 'own' })]);
    expect(fileSharing(records, 'p', records.loose as SbdRecord)).toMatchObject({ sharing: { value: 'department' }, department: null, own: false });
    expect(fileSharing(records, 'p', records.fit as SbdRecord)).toMatchObject({ sharing: { value: 'department' }, department: 'wardrobe' });
    expect(fileSharing(records, 'p', records.permit as SbdRecord)).toMatchObject({ sharing: { value: 'department' }, department: null });
    expect(folderSharing(records, 'p', 'wroot').sharing.value).toBe('department');
  });

  it('takes the nearest folder’s value, and a value of its own over any', () => {
    const records = harbor([
      record('a', 'folder', 'wroot', { name: 'Fittings', sharing: 'everybody' }),
      record('b', 'folder', 'a', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['direction', 'cast'] }),
      record('c', 'folder', 'b', { name: 'Notes' }),
      pdf('inC', 'p', { folder_id: 'c' }),
      pdf('inA', 'p', { folder_id: 'a' }),
      pdf('ownValue', 'p', { folder_id: 'c', sharing: 'everybody' }),
    ]);
    expect(sharingOf(records, 'p', records.inC as SbdRecord).sharing).toEqual({ value: 'sensitive', departments: ['direction', 'cast'] });
    expect(sharingOf(records, 'p', records.inA as SbdRecord).sharing.value).toBe('everybody');
    expect(sharingOf(records, 'p', records.ownValue as SbdRecord)).toMatchObject({ sharing: { value: 'everybody' }, own: true });
    // What it would read as with no value of its own: its folder's.
    expect(inheritedSharing(records, 'p', records.ownValue as SbdRecord).value).toBe('sensitive');
    expect(inheritedSharing(records, 'p', records.a as SbdRecord).value).toBe('department');
    // The Sensitive folder above holds it, whatever its own value says.
    expect(sharingOf(records, 'p', records.ownValue as SbdRecord).holds).toEqual([['direction', 'cast']]);
  });

  it('reads a broken chain, a trashed folder or a missing one as Sensitive for no one, and a value out of shape too', () => {
    const records = harbor([
      record('gone', 'folder', 'wroot', { name: 'Old' }, '2026-12-11T10:00:00.000Z'),
      record('loop1', 'folder', 'loop2', { name: 'Loop one' }),
      record('loop2', 'folder', 'loop1', { name: 'Loop two' }),
      pdf('inTrashed', 'p', { folder_id: 'gone', sharing: 'everybody' }),
      pdf('inMissing', 'p', { folder_id: 'nowhere' }),
      pdf('inScene', 'p', { folder_id: 'sc' }),
      pdf('inLoop', 'p', { folder_id: 'loop1' }),
      pdf('odd', 'p', { sharing: 'friends' }),
      pdf('oddList', 'p', { sharing: 'sensitive', sharing_departments: ['art', 3] }),
    ]);
    for (const id of ['inTrashed', 'inMissing', 'inScene', 'inLoop', 'odd']) expect(fileSharing(records, 'p', records[id] as SbdRecord).sharing, id).toEqual(NO_ONE);
    expect(folderSharing(records, 'p', 'loop1').sharing).toEqual(NO_ONE);
    expect(folderSharing(records, 'p', 'gone').sharing).toEqual(NO_ONE);
    expect(ownSharing((records.oddList as SbdRecord).props)).toEqual({ value: 'sensitive', departments: [] });
    expect(ownSharing({ sharing: 'sensitive', sharing_departments: ['art', 'art', 'grip'] })).toEqual({ value: 'sensitive', departments: ['art', 'grip'] });
    // Held from every copy.
    for (const id of ['inTrashed', 'inMissing', 'inLoop']) expect(whoGets(records, 'p', records[id] as SbdRecord), id).toEqual([]);
  });
});

describe('who gets it', () => {
  const records = harbor([
    record('secret', 'folder', 'wroot', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['direction'] }),
    record('csub', 'folder', 'croot', { name: 'Tests' }),
    pdf('camOwn', 'p', { folder_id: 'croot' }),
    pdf('forDirection', 'p', { folder_id: 'wroot', sharing: 'sensitive', sharing_departments: ['direction', 'hmu'] }),
    pdf('everyInSecret', 'p', { folder_id: 'secret', sharing: 'everybody' }),
    pdf('every', 'p', { folder_id: 'csub', sharing: 'everybody' }),
    pdf('onTrashedFrame', 's2', { folder_id: 'wroot', sharing: 'everybody' }),
    record('s2', 'shot', 'sc', { number: '1B' }, '2026-12-11T10:00:00.000Z'),
    pdf('loose', 'p'),
    record('script', 'media', 'p', { kind: 'script', source_name: 'Harbor Lights.fountain', sharing: 'everybody' }),
  ]);
  const get = (id: string) => whoGets(records, 'p', records[id] as SbdRecord);

  it('names the departments whose copies would carry a file', () => {
    expect(get('camOwn')).toEqual(['camera']);
    expect(get('forDirection')).toEqual(['direction', 'hmu']);
    // An Everybody file inside a Sensitive folder not for D: only the folder's departments.
    expect(get('everyInSecret')).toEqual(['direction']);
    expect(get('every')).toHaveLength(11);
    // On a frame in the Trash, in no department's folder, or the kept script: no copy.
    expect(get('onTrashedFrame')).toEqual([]);
    expect(get('loose')).toEqual([]);
    expect(get('script')).toEqual([]);
  });

  it('names, for a folder, everyone whose copy carries it or anything below it', () => {
    expect(get('secret')).toEqual(['direction']);
    // Camera's own, and every department for the Everybody file in its subfolder.
    expect(get('csub')).toHaveLength(11);
    expect(get('croot')).toHaveLength(11);
    // Wardrobe's root: its own, direction and hmu for the Sensitive file; the folder itself shows only to them.
    expect(get('wroot')).toEqual(['direction', 'hmu', 'wardrobe']);
    expect([...reachedIds(records, 'p', records.wroot as SbdRecord, new Set(['direction']))].sort()).toEqual(['everyInSecret', 'forDirection', 'secret', 'wroot']);
    expect([...reachedIds(records, 'p', records.wroot as SbdRecord, new Set(['art']))]).toEqual([]);
  });
});

describe('the script and pictures', () => {
  it('reads the kept script as Sensitive for a copy none of whose departments it names', () => {
    const records = harbor([record('script', 'media', 'p', { kind: 'script', source_name: 'Harbor Lights.fountain', sharing: 'sensitive', sharing_departments: ['direction'] })]);
    expect(scriptSensitiveFor(records, 'p', ['wardrobe'])).toBe(true);
    expect(scriptSensitiveFor(records, 'p', ['wardrobe', 'direction'])).toBe(false);
    expect(scriptSensitiveFor(harbor([record('script', 'media', 'p', { kind: 'script' })]), 'p', ['wardrobe'])).toBe(false);
    // Inherited from its folder.
    const filed = harbor([
      record('secret', 'folder', 'p', { name: 'Drafts', sharing: 'sensitive', sharing_departments: ['direction'] }),
      record('script', 'media', 'p', { kind: 'script', folder_id: 'secret' }),
    ]);
    expect(scriptSensitiveFor(filed, 'p', ['camera'])).toBe(true);
  });

  it('warns before a Sensitive file’s picture is placed on a frame or a board, in the draft’s words', () => {
    const records = harbor([
      record('secret', 'folder', 'wroot', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['direction'] }),
      record('pic', 'media', 'p', { kind: 'file', mime: 'image/jpeg', source_name: 'Lead.jpg', folder_id: 'secret' }),
      record('open', 'media', 'p', { kind: 'file', mime: 'image/jpeg', source_name: 'Coat.jpg', folder_id: 'wroot', sharing: 'everybody' }),
      record('doc', 'media', 'p', { kind: 'file', mime: 'application/pdf', source_name: 'Lead.pdf', sharing: 'sensitive' }),
      record('framePic', 'media', 's1', { kind: 'image', mime: 'image/jpeg', sharing: 'sensitive' }),
    ]);
    expect(sensitivePictureWarning(records, 'p', 'pic')).toBe('This picture is Sensitive in Assets. On a frame it goes in every copy that holds the frame.');
    for (const id of ['open', 'doc', 'framePic', 'nothing']) expect(sensitivePictureWarning(records, 'p', id), id).toBeNull();
  });
});

describe('review fixes (D.7 part 2a)', () => {
  it('reads the script as Sensitive for D when a Sensitive folder above holds it back, even in an Everybody subfolder (M3)', () => {
    const records = harbor([
      record('secret', 'folder', 'p', { name: 'Drafts', sharing: 'sensitive', sharing_departments: ['direction'] }),
      record('open', 'folder', 'secret', { name: 'Shared drafts', sharing: 'everybody' }),
      record('script', 'media', 'p', { kind: 'script', source_name: 'Harbor Lights.fountain', folder_id: 'open' }),
    ]);
    expect(fileSharing(records, 'p', records.script as SbdRecord).sharing.value).toBe('everybody');
    expect(scriptSensitiveFor(records, 'p', ['camera'])).toBe(true);
    expect(scriptSensitiveFor(records, 'p', ['camera', 'direction'])).toBe(false);
  });

  it('names the Sensitive folder above that holds back an Everybody or My department value (L8)', () => {
    const records = harbor([
      record('secret', 'folder', 'wroot', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['direction'] }),
      record('open', 'folder', 'secret', { name: 'Shared', sharing: 'everybody' }),
      pdf('mine', 'p', { folder_id: 'open', sharing: 'department' }),
      pdf('inherits', 'p', { folder_id: 'open' }),
      pdf('free', 'p', { folder_id: 'wroot', sharing: 'everybody' }),
    ]);
    const by = (id: string) => heldBackBy(records, 'p', records[id] as SbdRecord);
    expect([by('open'), by('mine')]).toEqual(['secret', 'secret']);
    // No value of its own, no holder above, or Sensitive itself: nothing to say.
    expect([by('inherits'), by('free'), by('secret')]).toEqual([null, null, null]);
  });
});
