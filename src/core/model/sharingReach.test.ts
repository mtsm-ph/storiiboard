import { describe, expect, it } from 'vitest';
import { DEPARTMENTS, type Department } from './department';
import { copyContents } from './departmentCopy';
import { fileFolderId, folderSubtree, isFolderFile, isInSubtree, isRootFolder } from './folder';
import type { JsonValue, Props, SbdRecord } from './record';
import { subtreeReach, type Reach } from './sharing';

// subtreeReach (D.7 part 2b review, M5) against the copies' own reading: for a varied Harbor Lights (departments' roots, a
// second root, the project's own folders, Sensitive folders holding Everybody files, values this version doesn't know,
// a file on a frame in the Trash, a file in a folder in the Trash, the kept script, an issued call sheet's PDF), every
// change a copy could ask of a folder or a file (each sharing value, each move), for every department: what subtreeReach
// says the department's copy carries of the record and everything below it is exactly what copyContents carries of them,
// files, named folders and folders that go only as a path. Round 2 (L3): a chain past 32 deep, Cast's root, a root of a
// department this version doesn't know, and a link on a person. Made-up project: Harbor Lights.

const at = '2026-12-12T08:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, trashed = false, createdAt = at): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: trashed ? at : null,
  trashedBy: trashed ? 'Kevin' : null,
  createdAt,
  updatedAt: at,
});

const link = (id: string, parentId: string, folderId: string, props: Props = {}, trashed = false) =>
  record(id, 'media', parentId, { kind: 'link', url: `https://example.com/${id}`, title: id, folder_id: folderId, ...props }, trashed);

/** D2 to D33: 32 folders below Wardrobe's root, so D33 sits 33 deep. */
const DEEP = Array.from({ length: 32 }, (_, i) => `D${String(i + 2)}`);
/** The chain's folders a change reads, and goes to: its last few, so the run stays short. */
const DEEP_READ: ReadonlySet<string> = new Set(['D31', 'D32', 'D33']);
const skipped = (id: string): boolean => DEEP.includes(id) && !DEEP_READ.has(id);

function harbor(deep = false): Record<string, SbdRecord> {
  const list = [
    record('p', 'project', null, { name: 'Harbor Lights' }),
    record('sc1', 'scene', 'p', { number: '1', name: 'PIER' }),
    record('f1', 'shot', 'sc1', { number: '1A' }),
    record('f2', 'shot', 'sc1', { number: '1B' }, true),
    record('day', 'shoot_day', 'p', { date: '2026-12-20' }),
    record('sheet', 'callsheet', 'day', {}),
    record('loc', 'location', 'p', { name: 'Pier' }),
    // Roots: Wardrobe's (and a second, younger one), Camera's Sensitive for Camera and Art, Art's for everybody.
    record('W', 'folder', 'p', { name: null, department: 'wardrobe' }),
    record('W2', 'folder', 'p', { name: null, department: 'wardrobe' }, false, '2026-12-13T08:00:00.000Z'),
    record('C', 'folder', 'p', { name: null, department: 'camera', sharing: 'sensitive', sharing_departments: ['camera', 'art'] }),
    record('A', 'folder', 'p', { name: null, department: 'art', sharing: 'everybody' }),
    record('PO', 'folder', 'p', { name: 'Office' }),
    record('POE', 'folder', 'PO', { name: 'Shared', sharing: 'everybody' }),
    record('WF', 'folder', 'W', { name: 'Fittings' }),
    record('WFS', 'folder', 'WF', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['wardrobe', 'nope'] }),
    record('WFSE', 'folder', 'WFS', { name: 'Open', sharing: 'everybody' }),
    record('WE', 'folder', 'W', { name: 'Shared', sharing: 'everybody' }),
    record('WD', 'folder', 'W', { name: 'Director', sharing: 'sensitive', sharing_departments: ['direction'] }),
    record('WO', 'folder', 'W', { name: 'Odd', sharing: 'weird' }),
    record('WT', 'folder', 'W', { name: 'Binned' }, true),
    record('W2F', 'folder', 'W2', { name: 'Second' }),
    record('CF', 'folder', 'C', { name: 'Lenses' }),
    record('CFE', 'folder', 'CF', { name: 'Charts', sharing: 'everybody' }),
    record('AF', 'folder', 'A', { name: 'Looks', sharing: 'department' }),
    // Files.
    link('wl1', 'p', 'WF'),
    link('wl2', 'p', 'WF', { sharing: 'everybody' }),
    link('wl3', 'p', 'WFS', { sharing: 'everybody' }),
    link('wl4', 'p', 'WFSE'),
    link('wl5', 'sc1', 'WE'),
    link('wl6', 'f2', 'WE'),
    link('wl7', 'f1', 'WD', { sharing: 'everybody' }),
    link('wl8', 'p', 'WO'),
    link('wl9', 'p', 'WT'),
    link('wl10', 'loc', 'W2F', { sharing: 'sensitive', sharing_departments: ['camera'] }),
    link('wl11', 'p', 'WE', {}, true),
    link('cl1', 'p', 'CF'),
    link('cl2', 'p', 'CFE'),
    link('al1', 'p', 'AF', { sharing: 'sensitive', sharing_departments: ['wardrobe'] }),
    link('pl1', 'p', 'POE'),
    link('pl2', 'p', 'PO', { sharing: 'department' }),
    record('wpdf', 'media', 'p', { kind: 'pdf', file: 'a1'.repeat(32), source_name: 'Fittings.pdf', byte_size: 10, folder_id: 'WF', sharing: 'everybody' }),
    record('script', 'media', 'p', { kind: 'script', file: 'b2'.repeat(32), source_name: 'Harbor Lights.fountain', folder_id: 'WE' }),
    record('sheetpdf', 'media', 'sheet', { kind: 'pdf', file: 'c3'.repeat(32), source_name: 'Sheet.pdf', folder_id: 'WE' }),
    // Round 2, L3: Cast's root, a root of a department this version doesn't know, and a link on a person.
    record('K', 'folder', 'p', { name: null, department: 'cast', sharing: 'everybody' }),
    record('U', 'folder', 'p', { name: null, department: 'nope' }),
    record('mara', 'person', 'p', { name: 'Mara Vale', departments: ['wardrobe'] }),
    link('kl1', 'p', 'K'),
    link('ul1', 'p', 'U', { sharing: 'everybody' }),
    link('ml1', 'mara', 'WF', { sharing: 'everybody' }),
    // A chain 33 deep under Wardrobe's root (the root is 1): its last folder is past what the tree reads.
    ...(deep
      ? [
          ...DEEP.map((id, i) => record(id, 'folder', i === 0 ? 'W' : (DEEP[i - 1] ?? 'W'), { name: `Level ${String(i + 2)}` })),
          link('dl31', 'p', 'D32', { sharing: 'everybody' }),
          link('dl32', 'p', 'D33', { sharing: 'everybody' }),
        ]
      : []),
  ];
  return Object.fromEntries(list.map((r) => [r.id, r]));
}

const SHARINGS: (Props | null)[] = [
  null,
  { sharing: 'everybody' },
  { sharing: 'department' },
  { sharing: 'sensitive', sharing_departments: ['wardrobe'] },
  { sharing: 'sensitive', sharing_departments: ['camera', 'direction'] },
  { sharing: 'sensitive', sharing_departments: [] },
];

/** A record with its own sharing set to one of SHARINGS (null: taken off). */
function withSharing(target: SbdRecord, sharing: Props | null): SbdRecord {
  const props: Record<string, JsonValue> = Object.fromEntries(Object.entries(target.props).filter(([key]) => key !== 'sharing' && key !== 'sharing_departments'));
  return { ...target, props: { ...props, ...(sharing ?? {}) } };
}

/** Every change a copy could ask of a record: each sharing value, and each place it could go. */
function candidates(records: Record<string, SbdRecord>, target: SbdRecord): SbdRecord[] {
  const out = SHARINGS.map((sharing) => withSharing(target, sharing));
  const folders = Object.values(records).filter((r) => r.type === 'folder' && r.trashedAt === null && !skipped(r.id));
  if (target.type === 'folder' && !isRootFolder(target, 'p')) {
    for (const to of folders) if (to.id !== target.id && !isInSubtree(records, 'p', target.id, to.id)) out.push({ ...target, parentId: to.id });
    out.push({ ...target, parentId: 'p' });
  }
  if (target.type === 'media') {
    for (const to of folders) out.push({ ...target, props: { ...target.props, folder_id: to.id } });
    out.push({ ...target, props: Object.fromEntries(Object.entries(target.props).filter(([key]) => key !== 'folder_id')) });
  }
  return out;
}

/** What copyContents carries of a record and everything below it, for one department, on the records as changed. */
function fromContents(records: Record<string, SbdRecord>, target: SbdRecord, department: Department): Map<string, Reach> {
  const contents = copyContents(records, 'p', { departments: [department], leaveOutContacts: false, leaveOutText: false });
  const carried = new Set(contents.records.map((r) => r.id));
  const out = new Map<string, Reach>();
  if (target.type === 'media') {
    if (carried.has(target.id) && isFolderFile(records, target)) out.set(target.id, 'file');
    return out;
  }
  const tree = new Set(folderSubtree(records, 'p', target.id).map((f) => f.id));
  if (target.trashedAt !== null) return out;
  for (const id of tree) if (carried.has(id)) out.set(id, contents.pathFolders.has(id) ? 'path' : 'named');
  for (const media of Object.values(records)) {
    if (media.type !== 'media' || !carried.has(media.id)) continue;
    const folderId = fileFolderId(records, 'p', media);
    if (folderId !== null && tree.has(folderId) && isFolderFile(records, media)) out.set(media.id, 'file');
  }
  return out;
}

const sorted = (map: ReadonlyMap<string, Reach> | undefined) => [...(map ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

describe('subtreeReach, the copies’ own reading of a file’s or a folder’s sharing (M5)', () => {
  // In two halves, folders and files, so neither runs long; together they hold the run to over 10,000 comparisons and
  // over 6,000 carried (each half's own counts, measured: folders 4,191 and 4,636, files 6,006 and 1,721).
  it('carries what copyContents carries, for every department and every change of every folder', () => {
    compare(harbor(), (r) => r.type === 'folder', 4100, 4600);
  });

  it('carries what copyContents carries, for every department and every change of every file', () => {
    compare(harbor(), (r) => r.type === 'media', 6000, 1700);
  });

  it('reads no deeper than the tree: a chain 33 deep, its last folders and their files changed and moved (round 2, L3)', () => {
    compare(harbor(true), (r) => DEEP_READ.has(r.id) || r.id === 'dl31' || r.id === 'dl32' || r.id === 'WE' || r.id === 'wl2', 2100, 2700);
  });
});

/** Every change of every chosen record, for every department: subtreeReach against copyContents. */
function compare(records: Record<string, SbdRecord>, chosen: (r: SbdRecord) => boolean, comparisons: number, carried: number): void {
  {
    const targets = Object.values(records).filter((r) => chosen(r) && ((r.type === 'folder' && !skipped(r.id)) || (r.type === 'media' && isFolderFile(records, r))));
    let compared = 0;
    let reached = 0;
    for (const target of targets) {
      for (const after of [target, ...candidates(records, target)]) {
        const next: Record<string, SbdRecord> = { ...records, [after.id]: after };
        const quick = subtreeReach(records, 'p', after);
        for (const department of DEPARTMENTS) {
          const want = fromContents(next, after, department);
          expect(sorted(quick.get(department)), `${after.id} ${JSON.stringify(after.props)} under ${String(after.parentId)} for ${department}`).toEqual(sorted(want));
          compared += 1;
          reached += want.size;
        }
      }
    }
    // Enough to tell the rules apart: many changes, and many of them carried somewhere.
    expect(compared).toBeGreaterThan(comparisons);
    expect(reached).toBeGreaterThan(carried);
  }
}
