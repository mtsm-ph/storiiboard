import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CopyChoice } from '../model/departmentCopy';
import { apply, log } from '../ops/ops';
import { describeGroup } from '../../features/history/summary';
import { COPY_MADE, readCopyMeta, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile, SqlDriver } from './driver';
import { createMemoryDriver } from './memoryDriver';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { makeTestFolder, type TestFolder } from './testFolder';
import { nameVersion } from './versions';

// A department's copy as a file (D.1). The gate (Kevin, answer 1): a project holds a marker in each kind of thing a
// partial copy leaves out; the copy for one department is read as raw bytes, as UTF-8 and as UTF-16LE, and again after
// SQLite's VACUUM INTO, and no marker is anywhere in it. The same markers are found in the project file, so the search
// can see them at all. Then the copy opens as a project of its own: its records, its theme, one History step.

const at = () => new Date('2026-12-07T10:00:00.000Z');

/** Bytes that aren't a picture by their first bytes, so the picture door lets them through as they are. */
const PICTURE = new Uint8Array(256).map((_, i) => (i * 7 + 3) % 256);
/** Issued call sheets' PDFs, as stand-ins: the one for a day without wardrobe prints Teo's phone. */
const ISSUED_ON_DAY = new TextEncoder().encode('%PDF-1.7 Day 1 call sheet');
const ISSUED_OFF_DAY = new TextEncoder().encode('%PDF-1.7 Day 2 call sheet MARKER-ISSUED-OFF-DAY 555-0102');
const SCRIPT = new TextEncoder().encode('EXT. PIER – NIGHT\n\nMARKER-SCRIPT Mara waits by the water.\n');

/** Each kind of left-out thing, and the marker it holds. */
const MARKERS = {
  historyBefore: 'MARKER-HISTORY-BEFORE',
  historyAfter: 'MARKER-HISTORY-AFTER',
  trash: 'MARKER-TRASH',
  lookup: 'MARKER-LOOKUP',
  read: 'MARKER-READ',
  otherDepartment: 'MARKER-OTHER-DEPT',
  otherDepartmentGear: 'MARKER-CAMERA-GEAR',
  phoneOffDay: 'MARKER-PHONE-OFF-DAY',
  phoneOffSheet: 'MARKER-PHONE-OFF-SHEET',
  script: 'MARKER-SCRIPT',
  dialogue: 'MARKER-DIALOGUE',
  action: 'MARKER-ACTION',
  version: 'MARKER-VERSION',
  freeBoard: 'MARKER-FREE-BOARD',
  suggestion: 'MARKER-SUGGESTION',
  client: 'MARKER-CLIENT',
  issuedOffDay: 'MARKER-ISSUED-OFF-DAY',
} as const;

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function storeFile(id: string, sha: string, mime: string, bytes: Uint8Array) {
  const now = at().toISOString();
  return {
    sql: `INSERT INTO media_files (id, sha256, mime, width, height, byte_size, color_space, created_at, updated_at, bytes)
      VALUES (?, ?, ?, 0, 0, ?, 'srgb', ?, ?, ?)`,
    params: [id, sha, mime, bytes.length, now, now, bytes],
  };
}

/** Harbor Lights: a scene, frames, people, days, gear, boards, a kept script and a marker in every left-out place. */
async function fillProject(file: ProjectFile, root: string): Promise<void> {
  const picture = await sha256(PICTURE);
  const script = await sha256(SCRIPT);
  const onDay = await sha256(ISSUED_ON_DAY);
  const offDay = await sha256(ISSUED_OFF_DAY);
  await file.tx([
    storeFile('f1', picture, 'image/png', PICTURE),
    storeFile('f2', script, 'text/plain', SCRIPT),
    storeFile('f3', onDay, 'application/pdf', ISSUED_ON_DAY),
    storeFile('f4', offDay, 'application/pdf', ISSUED_OFF_DAY),
  ]);
  const create = (id: string, type: string, parentId: string, props: Record<string, unknown>, sortKey = 'a') =>
    ({ kind: 'create', record: { id, type, parentId, sortKey, props } }) as Parameters<typeof apply>[1][number];
  await apply(
    file,
    [
      { kind: 'update', id: root, set: { title: 'Harbor Lights', theme: { accent: '#2B6CB0', mode: 'image' }, client: { name: MARKERS.client, phone: '555-0109' } } },
      create('sc1', 'scene', root, { number: '1', heading: 'EXT. PIER – NIGHT', int_ext: 'EXT', day_night: 'NIGHT' }),
      create('s1', 'shot', 'sc1', {
        number: '1A',
        size: 'WS',
        lens_mm: 35,
        action: MARKERS.historyBefore,
        dialogue: MARKERS.dialogue,
        media_id: 'p1',
        department_status: { wardrobe: { working: true }, camera: { working: true, note: MARKERS.otherDepartment } },
      }),
      create('p1', 'media', 's1', { kind: 'image', file: picture, mime: 'image/png', width: 16, height: 16 }),
      create('s2', 'shot', 'sc1', { number: '1B', action: MARKERS.trash }, 'b'),
      create('mara', 'person', root, { name: 'Mara Vale', departments: ['wardrobe'], phone: '555-0101', email: 'mara@harbor.example' }),
      create('teo', 'person', root, { name: 'Teo Park', departments: ['camera'], phone: `${MARKERS.phoneOffDay} 555-0102` }, 'b'),
      create('rosa', 'person', root, { name: 'Rosa Diaz', departments: ['cast'], contact_on_sheet: false, phone: `${MARKERS.phoneOffSheet} 555-0103` }, 'c'),
      create('d1', 'shoot_day', root, { date: '2026-12-14', call_time: '06:00', people_ids: ['mara', 'rosa'] }),
      create('d2', 'shoot_day', root, { date: '2026-12-15', call_time: '07:00', people_ids: ['teo'] }, 'b'),
      create('cs1', 'callsheet', 'd1', { notes: 'Bring layers.' }),
      create('i1', 'media', 'cs1', { kind: 'pdf', file: onDay, mime: 'application/pdf', issue_version: 1, source_name: 'Day 1.pdf' }),
      create('cs2', 'callsheet', 'd2', {}),
      create('i2', 'media', 'cs2', { kind: 'pdf', file: offDay, mime: 'application/pdf', issue_version: 1, source_name: 'Day 2.pdf' }),
      create('loc', 'location', root, { name: 'Pier 9', address: '9 Harbor Walk', parking: 'Lot B', contact_name: 'Lou', contact_phone: '555-0104' }),
      create('coat', 'gear_item', root, { name: 'Rain coat', department: 'wardrobe', quantity: 2 }),
      create('cam', 'gear_item', root, { name: MARKERS.otherDepartmentGear, department: 'camera', quantity: 1 }, 'b'),
      create('wboard', 'board', root, { kind: 'board', department: 'wardrobe', name: null }),
      create('fboard', 'board', root, { kind: 'board', department: null, name: MARKERS.freeBoard }, 'b'),
      create('script', 'media', root, { kind: 'script', file: script, mime: 'text/plain', source_name: 'Harbor Lights.fountain', format: 'fountain' }, 'z'),
      create('sug', 'suggestion', root, { kind: 'update', status: 'pending', note: MARKERS.suggestion }, 'y'),
    ],
    { author: 'Kevin', now: at },
  );
  // A History step's before and after: the action as it was, then as it is now, which holds neither.
  await apply(file, [{ kind: 'update', id: 's1', set: { action: MARKERS.historyAfter } }], { author: 'Kevin', now: at });
  await apply(file, [{ kind: 'update', id: 's1', set: { action: `${MARKERS.action} Mara turns to the water.` } }], { author: 'Kevin', now: at });
  await apply(file, [{ kind: 'trash', id: 's2' }], { author: 'Kevin', now: at });
  const [newest] = await file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1');
  await nameVersion(file, { name: MARKERS.version, opGroupId: String(newest?.id), createdBy: 'Kevin' }, at());
  const now = at().toISOString();
  await file.tx([
    {
      sql: `INSERT INTO lookups (id, kind, query_key, query, result, fetched_at, created_at, updated_at) VALUES (?, 'address_search', ?, ?, ?, ?, ?, ?)`,
      params: ['l1', '12 harbor', '12 Harbor Street', JSON.stringify([{ name: `${MARKERS.lookup} 12 Harbor Street`, latitude: 1, longitude: 2 }]), now, now, now],
    },
    {
      sql: `INSERT INTO notification_reads (id, user_id, item_kind, item_id, read_at, created_at, updated_at) VALUES (?, ?, 'step', ?, ?, ?, ?)`,
      params: ['r1', 'local', MARKERS.read, now, now, now],
    },
  ]);
}

const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: true };

/** Where each marker is found in some bytes, as UTF-8 or UTF-16LE. */
function found(bytes: Buffer): string[] {
  return Object.values(MARKERS).filter((marker) => bytes.includes(Buffer.from(marker, 'utf8')) || bytes.includes(Buffer.from(marker, 'utf16le')));
}

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await fillProject(project.file, project.projectId);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('a department’s copy, read as raw bytes (the gate, answer 1)', () => {
  it('holds none of what it leaves out, in UTF-8 or UTF-16LE, before or after VACUUM INTO; the project holds every marker', async () => {
    const copyPath = folder.path('Harbor Lights Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Kevin', now: at });
    await project.close();

    // The project itself holds every marker, so the search below can see them.
    expect(found(readFileSync(folder.path('Harbor Lights.sbd')))).toEqual(Object.values(MARKERS));

    const copy = readFileSync(copyPath);
    expect(found(copy)).toEqual([]);
    // And the copy holds what it should, so it isn't empty by mistake.
    for (const kept of ['Rain coat', 'EXT. PIER', '555-0101', '9 Harbor Walk', 'Lot B', 'Pier 9']) expect(copy.includes(Buffer.from(kept, 'utf8')), kept).toBe(true);

    const vacuumed = folder.path('vacuumed.sbd');
    const db = new DatabaseSync(copyPath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    expect(found(readFileSync(vacuumed))).toEqual([]);
  });

  it('keeps the dialogue and action when the switch is off, and still leaves out every other marker', async () => {
    const copyPath = folder.path('With text.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: { ...WARDROBE, leaveOutText: false }, madeBy: null, author: 'Kevin', now: at });
    expect(found(readFileSync(copyPath))).toEqual([MARKERS.dialogue, MARKERS.action]);
  });

  it('writes a new file only: a path that is taken is refused, and nothing is written over it', async () => {
    const copyPath = folder.path('Taken.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const before = readFileSync(copyPath);
    await expect(writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow();
    expect(readFileSync(copyPath).equals(before)).toBe(true);
  });
});

describe('a department’s copy opened as a project', () => {
  async function openedCopy(driver: SqlDriver, path: string) {
    await writeDepartmentCopy(driver, path, project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Kevin', now: at });
    return openProject(path, { driver, backups: false, now: at });
  }

  it('opens in the page’s memory files with its records, its theme, one History step “Copy made” and its copy entry', async () => {
    const wasm = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm');
    const memory = await createMemoryDriver({ wasm });
    const copy = await openedCopy(memory, '/memory/Harbor Lights Wardrobe copy.sbd');
    try {
      expect(copy.projectId).toBe(project.projectId);
      const rows = await copy.file.query('SELECT id, type, props, trashed_at FROM records ORDER BY id');
      const ids = rows.map((r) => String(r.id));
      expect(ids).toEqual(['coat', 'cs1', 'cs2', 'd1', 'd2', 'i1', 'loc', 'mara', 'p1', project.projectId, 'rosa', 's1', 'sc1', 'teo', 'wboard'].sort());
      expect(rows.every((r) => r.trashed_at === null)).toBe(true);
      const props = (id: string) => JSON.parse(String(rows.find((r) => r.id === id)?.props)) as Record<string, unknown>;
      // Its theme travels; the client's contact doesn't.
      expect(props(project.projectId).theme).toEqual({ accent: '#2B6CB0', mode: 'image' });
      expect(props(project.projectId).client).toBeUndefined();
      // The frame: its shot data, its own department's entry only, no dialogue or action.
      expect(props('s1')).toEqual({ number: '1A', size: 'WS', lens_mm: 35, media_id: 'p1', department_status: { wardrobe: { working: true } } });
      // Contacts by the print rule: Mara (on the day, crew) keeps hers; Teo (not on a wardrobe day) and Rosa (cast, off on
      // sheets) don't. The location's contact, address and parking stay.
      expect(props('mara').phone).toBe('555-0101');
      expect(props('teo').phone).toBeUndefined();
      expect(props('rosa').phone).toBeUndefined();
      expect(props('loc')).toMatchObject({ address: '9 Harbor Walk', parking: 'Lot B', contact_phone: '555-0104' });
      // Only the picture its frame shows and the issued sheet of a wardrobe day: never the script's text, nor another day's sheet.
      const files = await copy.file.query('SELECT mime FROM media_files');
      expect(files.map((f) => f.mime).sort()).toEqual(['application/pdf', 'image/png']);

      // History: one step, "Copy made", by the person exporting, off the undo stack.
      const steps = await log(copy.file);
      expect(steps.map((s) => [s.kind, s.author, s.opCount])).toEqual([[COPY_MADE, 'Kevin', 0]]);
      expect(describeGroup(steps[0] as (typeof steps)[number], [], new Map(), new Set())).toEqual(['Copy made']);
      const [tops] = await copy.file.query('SELECT undo_top, redo_top FROM op_groups');
      expect(tops).toEqual({ undo_top: null, redo_top: null });
      for (const table of ['ops', 'versions', 'lookups', 'notification_reads', 'notification_cursors', 'shot_seen']) {
        expect((await copy.file.query(`SELECT count(*) AS n FROM ${table}`))[0]?.n, table).toBe(0);
      }

      // Its copy entry.
      const [newest] = await project.file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1');
      const meta = await readCopyMeta(copy.file);
      expect(meta).toMatchObject({
        format: 1,
        kind: 'partial',
        departments: ['wardrobe'],
        made_by: 'mara',
        made_at: at().toISOString(),
        project_id: project.projectId,
        made_from_step: String(newest?.id),
      });
      expect(meta?.copy_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      // A file of its own: never the project's file id, so its backups are its own.
      const fileId = async (file: ProjectFile) => (await file.query("SELECT value FROM meta WHERE key = 'file_id'"))[0]?.value;
      expect(await fileId(copy.file)).not.toBe(await fileId(project.file));
    } finally {
      await copy.close();
    }
  });

  it('takes edits as any project does, and ⌘Z never reaches past “Copy made”', async () => {
    const copy = await openedCopy(nodeDriver, folder.path('Edited copy.sbd'));
    try {
      await apply(copy.file, [{ kind: 'update', id: 's1', set: { size: 'MS' } }], { author: 'Mara', now: at });
      const steps = await log(copy.file);
      expect(steps.map((s) => s.kind)).toEqual([COPY_MADE, 'edit']);
      // The edit's undo leaves the copy as made; nothing is left on the stack below it.
      const [row] = await copy.file.query('SELECT stack_below FROM op_groups WHERE kind = ?', ['edit']);
      expect(row?.stack_below).toBeNull();
    } finally {
      await copy.close();
    }
  });
});
