import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import { ATTACHMENT_KINDS, attachmentFields, projectAttachments } from '../../core/model/attachment';
import { locationPhotos } from '../../core/model/location';
import { approvalBasis, sceneApprovalSummary } from '../../core/model/sceneApprovals';
import { lightReferenceOf } from '../../core/model/scoutPhoto';
import type { Props, SbdRecord } from '../../core/model/record';
import type { LoggedOp } from '../../core/ops/ops';
import { describeEdit, lineText } from '../history/summary';
import { trashItems, trashKindOf } from '../trash/trash';

// The readers of D.7's `file` kind (docs/SBD_FORMAT.md, Folders (D.7, part 1), A file's folder): a file
// attached to a location is never one of its photos, a file in the Trash is never a "picture", and History names it as
// a file, by its name. And History's lines for folders. Made-up project: Harbor Lights.

const at = '2026-12-12T10:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props = {}, trashed = false): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: trashed ? at : null,
  trashedBy: trashed ? 'local' : null,
  createdAt: at,
  updatedAt: at,
});
const recordsOf = (...list: SbdRecord[]) => Object.fromEntries(list.map((r) => [r.id, r]));
let seq = 0;
const op = (kind: LoggedOp['kind'], before: SbdRecord | null, after: SbdRecord | null): LoggedOp => {
  seq += 1;
  return { id: `o${String(seq)}`, seq, groupId: 'g', groupKind: 'edit', recordId: (after ?? before)?.id ?? '', kind, before, after, author: 'local', timestamp: at };
};
const say = (ops: LoggedOp[], around: ReadonlyMap<string, SbdRecord> = new Map()) => lineText(describeEdit(ops, new Set(), around));

const project = record('p', 'project', null, { name: 'Harbor Lights' });
const pier = record('loc', 'location', 'p', { name: 'Pier 9' });
const photo = record('ph', 'media', 'loc', { kind: 'image', file: 'a'.repeat(64), mime: 'image/jpeg', source_name: 'pier.jpg' });
const video = record('mov', 'media', 'loc', { kind: 'file', source_name: 'Walkthrough.mov', mime: 'video/quicktime', byte_size: 2048 });
const heic = record('heic', 'media', 'loc', { kind: 'file', source_name: 'Recce.heic', mime: 'image/heic', file: 'b'.repeat(64), width: 800, height: 600 });

afterEach(() => {
  setLocale('en');
});

describe('the file kind (D.7)', () => {
  it('is an attachment kind, read by its file name', () => {
    expect(ATTACHMENT_KINDS).toContain('file');
    expect(attachmentFields(video.props)).toEqual({ kind: 'file', name: 'Walkthrough.mov', file: '', byteSize: 2048, url: '' });
    expect(projectAttachments(recordsOf(project, pier, photo, video), 'p').map((a) => a.record.id)).toEqual(['mov']);
  });

  it('is never one of a location’s photos, a picture’s mime and size notwithstanding', () => {
    expect(locationPhotos(recordsOf(project, pier, photo, video, heic), 'loc').map((r) => r.id)).toEqual(['ph']);
  });

  it('is never a "picture" in the Trash: it is an attachment, named by its file name', () => {
    const gone = { ...heic, trashedAt: at, trashedBy: 'local' };
    expect(trashKindOf(gone)).toBe('attachment');
    expect(trashKindOf({ ...photo, trashedAt: at })).toBe('picture');
    const items = trashItems(recordsOf(project, pier, gone), 'p');
    expect(items.map((item) => [item.kind, item.name])).toEqual([['attachment', 'Recce.heic (File)']]);
    const unnamed = record('u', 'media', 'p', { kind: 'file' }, true);
    expect(trashItems(recordsOf(project, unnamed), 'p').map((item) => item.name)).toEqual(['Untitled file (File)']);
  });

  it('is named in History as a file, by its name, never as a picture', () => {
    expect(say([op('create', null, heic)])).toBe('Attached Recce.heic');
    expect(say([op('trash', heic, { ...heic, trashedAt: at })])).toBe('Deleted attachment Recce.heic');
    const unnamed = record('u', 'media', 'p', { kind: 'file' });
    expect(say([op('create', null, unnamed)])).toBe('Attached Untitled file');
    setLocale('es');
    expect(say([op('create', null, unnamed)])).toBe('Se adjuntó Archivo sin título');
  });
});

describe('History’s lines for folders (D.7)', () => {
  const root = record('w', 'folder', 'p', { name: null, department: 'wardrobe' });
  const fittings = record('fit', 'folder', 'w', { name: 'Fittings' });
  const day1 = record('day1', 'folder', 'fit', { name: 'Day 1' });
  const pdf = record('m1', 'media', 'p', { kind: 'pdf', source_name: 'Sizes.pdf' });
  const around = new Map([root, fittings, day1, pdf].map((r) => [r.id, r]));

  it('names a folder made, a department’s folder opened, renamed, moved, deleted with what it held, and restored', () => {
    expect(say([op('create', null, fittings)])).toBe('Added folder Fittings');
    expect(say([op('create', null, root)])).toBe('Added folder Wardrobe');
    expect(say([op('update', fittings, { ...fittings, props: { name: 'Fits' } })])).toBe('Renamed folder Fittings to Fits');
    expect(say([op('move', day1, { ...day1, parentId: 'w', sortKey: 'z' })], around)).toBe('Moved folder Day 1 into Wardrobe');
    expect(say([op('move', day1, { ...day1, parentId: 'p', sortKey: 'z' })], around)).toBe('Moved folder Day 1 out to Assets');
    const gone = (r: SbdRecord) => ({ ...r, trashedAt: at, trashedBy: 'local' });
    const filed = { ...pdf, props: { ...pdf.props, folder_id: 'day1' } };
    expect(say([op('trash', filed, gone(filed)), op('trash', day1, gone(day1)), op('trash', fittings, gone(fittings))])).toBe('Deleted folder Fittings');
    expect(say([op('restore', gone(day1), day1), op('restore', gone(fittings), fittings)])).toBe('Restored folder Fittings');
    setLocale('es');
    expect(say([op('create', null, root)])).toBe('Se agregó la carpeta Vestuario');
  });

  it('names a file put in a folder, or taken out', () => {
    const filed = { ...pdf, props: { ...pdf.props, folder_id: 'day1' } };
    expect(say([op('update', pdf, filed)], around)).toBe('Put Sizes.pdf in folder Day 1');
    expect(say([op('update', filed, pdf)], around)).toBe('Took Sizes.pdf out of its folder');
  });
});

describe('the file kind never counts as a frame’s or a location’s picture (break-it review, M1)', () => {
  const scene = record('sc1', 'scene', 'p', { number: '1', heading: 'EXT. PIER – NIGHT' });
  const shot = record('s1', 'shot', 'sc1', { number: '1A', action: 'Mara waits.' });
  const sketch = record('st1', 'stroke', 's1', { tool: 'pen', points: [0, 0, 1, 1], width: 0.01 });
  const filed = record('f1', 'media', 's1', { kind: 'file', source_name: 'Blocking.mov', byte_size: 10 });

  it('leaves a scene’s approval fingerprint and its summary as they were when a file is attached to a frame', () => {
    const before = recordsOf(project, scene, shot, sketch);
    const after = recordsOf(project, scene, shot, sketch, filed);
    for (const department of ['camera', 'art', 'wardrobe', 'sound']) {
      expect(approvalBasis(after, 'sc1', department), department).toEqual(approvalBasis(before, 'sc1', department));
    }
    expect(sceneApprovalSummary(after, 'sc1')).toEqual(sceneApprovalSummary(before, 'sc1'));
    // A picture on the frame does change it, so the reader is looking.
    const picture = record('pic', 'media', 's1', { kind: 'image', file: 'c'.repeat(64) });
    expect(approvalBasis(recordsOf(project, scene, shot, sketch, picture), 'sc1', 'camera')).not.toEqual(approvalBasis(before, 'sc1', 'camera'));
  });

  it('is never a location’s light reference', () => {
    const named = (id: string) => ({ ...pier, props: { ...pier.props, light_photo_id: id } });
    expect(lightReferenceOf(recordsOf(project, named('heic'), heic), named('heic'))).toEqual({ kind: 'none' });
    expect(lightReferenceOf(recordsOf(project, named('ph'), photo), named('ph')).kind).not.toBe('none');
  });
});
