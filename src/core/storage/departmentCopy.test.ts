import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { contactDetailsAllowed } from '../model/assistantView';
import { copyContents, type CopyChoice } from '../model/departmentCopy';
import type { SbdRecord } from '../model/record';
import { scriptSensitiveFor } from '../model/sharing';
import { apply, loadRecords, log, restoreTo } from '../ops/ops';
import { describeGroup } from '../../features/history/summary';
import { readCopyState } from '../../features/department/copyOpen';
import { MAX_COPY_ENTRY_LENGTH } from '../model/copyEntry';
import { COPY_MADE, COPY_PROJECT_ID_REFUSED, readCopyMeta, writeCopyUpdate, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile, SqlDriver, SqlValue } from './driver';
import { leftOutNote } from '../../app/projects/leftOutFiles';
import { addFilesEdit, prepareAssetFile, probeAssetFile } from '../../features/assets/assetFiles';
import { createMemoryDriver } from './memoryDriver';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { makeTestFolder, type TestFolder } from './testFolder';
import { nameVersion } from './versions';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// A department's copy as a file (D.1). The gate (Kevin, answer 1): a project holds a marker in each kind of thing a
// partial copy leaves out; the copy for one department is read as raw bytes, as UTF-8 and as UTF-16LE, and again after
// SQLite's VACUUM INTO, and no marker is anywhere in it. The same markers are found in the project file, so the search
// can see them at all. Then the copy opens as a project of its own: its records, its theme, one History step.

const at = () => new Date('2026-12-07T10:00:00.000Z');

/** Bytes that aren't a picture by their first bytes, so the picture door lets them through as they are. */
const PICTURE = new Uint8Array(256).map((_, i) => (i * 7 + 3) % 256);
/** Issued call sheets' PDFs, as stand-ins: the one for a day without wardrobe prints Teo's phone. */
const ISSUED_ON_DAY = new TextEncoder().encode('%PDF-1.7 Day 1 call sheet MARKER-ISSUED-ON-DAY 555-0101');
const ISSUED_OFF_DAY = new TextEncoder().encode('%PDF-1.7 Day 2 call sheet MARKER-ISSUED-OFF-DAY 555-0102');
/** A trashed frame's picture: bytes that aren't a picture by their first bytes, holding a marker. */
const TRASHED_PICTURE = new TextEncoder().encode('not a picture MARKER-TRASHED-PICTURE');
const SCRIPT = new TextEncoder().encode('EXT. PIER – NIGHT\n\nMARKER-SCRIPT Mara waits by the water.\n');

/** Each kind of left-out thing, and the marker it holds. */
const MARKERS = {
  historyBefore: 'MARKER-HISTORY-BEFORE',
  historyAfter: 'MARKER-HISTORY-AFTER',
  trash: 'MARKER-TRASH',
  lookup: 'MARKER-LOOKUP',
  read: 'MARKER-READ',
  otherDepartment: 'MARKER-OTHER-DEPT',
  // Round 2: another department's gear goes as view only (M3), so its marker moved to another department's board.
  otherDepartmentBoard: 'MARKER-OTHER-BOARD',
  emailOffDay: 'MARKER-EMAIL-OFF-DAY',
  notesOffDay: 'MARKER-NOTES-OFF-DAY',
  customOffDay: 'MARKER-CUSTOM-OFF-DAY',
  trashedPicture: 'MARKER-TRASHED-PICTURE',
  locationOffDay: 'MARKER-LOC-OFF-DAY',
  locationEmail: 'MARKER-LOC-EMAIL',
  companyPhone: 'MARKER-COMPANY-PHONE',
  sourcePath: 'MARKER-SOURCE-PATH',
  videoUrl: 'MARKER-VIDEO-URL',
  boardSourcePath: 'MARKER-BOARD-SOURCE-PATH',
  // Round 3: another department's view-only gear goes without its notes (F3); a day's notes only on the copy's days (F8).
  otherGearNotes: 'MARKER-CAMERA-GEAR-NOTES',
  dayNotesOffDay: 'MARKER-DAY-NOTES-OFF-DAY',
  sheetNotesOffDay: 'MARKER-SHEET-NOTES-OFF-DAY',
  safetyNotesOffDay: 'MARKER-SAFETY-OFF-DAY',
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

/** What goes in a copy unless "Leave out contact details" is on: the second raw-bytes run finds none of it. */
const SWITCH_MARKERS = {
  locationOnDay: 'MARKER-LOC-ON-DAY',
  phoneOnDay: 'MARKER-PHONE-ON-DAY',
  issuedOnDay: 'MARKER-ISSUED-ON-DAY',
  takenAt: 'MARKER-TAKEN-AT',
  gpsLatitude: '41.987654321',
  gpsLongitude: '-87.123456789',
  // Round 3 (F6): an on-day person's email, notes and own fields; a day's location's contact name and own fields; a frame's own fields.
  emailOnDay: 'MARKER-EMAIL-ON-DAY',
  notesOnDay: 'MARKER-NOTES-ON-DAY',
  customOnDay: 'MARKER-CUSTOM-ON-DAY',
  locationName: 'MARKER-LOC-CONTACT-NAME',
  locationCustom: 'MARKER-LOC-CUSTOM',
  frameCustom: 'MARKER-FRAME-CUSTOM',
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
  const trashedPicture = await sha256(TRASHED_PICTURE);
  await file.tx([
    storeFile('f5', trashedPicture, 'image/png', TRASHED_PICTURE),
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
      { kind: 'update', id: root, set: { title: 'Harbor Lights', theme: { accent: '#2B6CB0', mode: 'image' }, client: { name: MARKERS.client, phone: '555-0109' }, company: { name: 'Harbor Films', phone: MARKERS.companyPhone } } },
      create('sc1', 'scene', root, { number: '1', heading: 'EXT. PIER – NIGHT', int_ext: 'EXT', day_night: 'NIGHT', location_id: 'loc' }),
      create('s1', 'shot', 'sc1', {
        number: '1A',
        size: 'WS',
        lens_mm: 35,
        action: MARKERS.historyBefore,
        dialogue: MARKERS.dialogue,
        media_id: 'p1',
        shoot_day_id: 'd1',
        custom: { Owner: SWITCH_MARKERS.frameCustom },
        department_status: { wardrobe: { working: true }, camera: { working: true, note: MARKERS.otherDepartment } },
      }),
      create('p1', 'media', 's1', { kind: 'image', file: picture, mime: 'image/png', width: 16, height: 16, source_name: 'pier.png', source_path: `C:/Users/robin/${MARKERS.sourcePath}/pier.png` }),
      create('v1', 'media', 's1', { kind: 'video', source_name: 'take3.mov', url: `https://cloud.example/${MARKERS.videoUrl}` }, 'b'),
      create('s2', 'shot', 'sc1', { number: '1B', action: MARKERS.trash, media_id: 'p2' }, 'b'),
      create('p2', 'media', 's2', { kind: 'image', file: trashedPicture, mime: 'image/png', width: 16, height: 16 }),
      // Only on Teo's (camera) day, at the boat shed.
      create('f9', 'shot', 'sc1', { number: '1C', shoot_day_id: 'd2', location_id: 'loc2' }, 'c'),
      create('mara', 'person', root, {
        name: 'Mara Vale',
        departments: ['wardrobe'],
        phone: `${SWITCH_MARKERS.phoneOnDay} 555-0101`,
        email: `${SWITCH_MARKERS.emailOnDay}@harbor.example`,
        notes: SWITCH_MARKERS.notesOnDay,
        custom: { Size: SWITCH_MARKERS.customOnDay },
      }),
      create(
        'teo',
        'person',
        root,
        { name: 'Teo Park', departments: ['camera'], phone: `${MARKERS.phoneOffDay} 555-0102`, email: `${MARKERS.emailOffDay}@harbor.example`, notes: MARKERS.notesOffDay, custom: { Agent: MARKERS.customOffDay } },
        'b',
      ),
      create('rosa', 'person', root, { name: 'Rosa Diaz', departments: ['cast'], contact_on_sheet: false, phone: `${MARKERS.phoneOffSheet} 555-0103` }, 'c'),
      create('d1', 'shoot_day', root, { date: '2026-12-14', call_time: '06:00', people_ids: ['mara', 'rosa'] }),
      create('d2', 'shoot_day', root, { date: '2026-12-15', call_time: '07:00', people_ids: ['teo'], notes: MARKERS.dayNotesOffDay }, 'b'),
      create('cs1', 'callsheet', 'd1', { notes: 'Bring layers.' }),
      create('i1', 'media', 'cs1', { kind: 'pdf', file: onDay, mime: 'application/pdf', issue_version: 1, source_name: 'Day 1.pdf' }),
      create('cs2', 'callsheet', 'd2', { notes: MARKERS.sheetNotesOffDay, safety_notes: MARKERS.safetyNotesOffDay }),
      create('i2', 'media', 'cs2', { kind: 'pdf', file: offDay, mime: 'application/pdf', issue_version: 1, source_name: 'Day 2.pdf' }),
      create('loc', 'location', root, {
        name: 'Pier 9',
        address: '9 Harbor Walk',
        parking: 'Lot B',
        contact_name: `Lou ${SWITCH_MARKERS.locationName}`,
        contact_phone: `${SWITCH_MARKERS.locationOnDay} 555-0104`,
        custom: { Gate: SWITCH_MARKERS.locationCustom },
        contact_email: `${MARKERS.locationEmail}@harbor.example`,
      }),
      create('scout', 'media', 'loc', { kind: 'image', taken_at: SWITCH_MARKERS.takenAt, gps_latitude: Number(SWITCH_MARKERS.gpsLatitude), gps_longitude: Number(SWITCH_MARKERS.gpsLongitude) }),
      create('loc2', 'location', root, { name: 'Boat shed', address: '2 Slip Lane', contact_name: 'Ida', contact_phone: `${MARKERS.locationOffDay} 555-0106` }, 'b'),
      create('coat', 'gear_item', root, { name: 'Rain coat', department: 'wardrobe', quantity: 2 }),
      create('cam', 'gear_item', root, { name: 'Alexa Mini', department: 'camera', quantity: 1, notes: MARKERS.otherGearNotes }, 'b'),
      create('cboard', 'board', root, { kind: 'board', department: 'camera', name: null }, 'c'),
      create('cnote', 'board_item', 'cboard', { kind: 'sticky', text: MARKERS.otherDepartmentBoard }),
      create('wboard', 'board', root, { kind: 'board', department: 'wardrobe', name: null }),
      // A picture on wardrobe's own board: it goes, but never its original's path on the computer it came from.
      create('wpic', 'board_item', 'wboard', { kind: 'picture', x: 0, y: 0, width: 200, height: 150, source_name: 'coat-ref.jpg', source_path: `C:/Users/robin/${MARKERS.boardSourcePath}/coat-ref.jpg` }),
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
function found(bytes: Buffer, markers: Readonly<Record<string, string>> = MARKERS): string[] {
  return Object.values(markers).filter((marker) => bytes.includes(Buffer.from(marker, 'utf8')) || bytes.includes(Buffer.from(marker, 'utf16le')));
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
    const projectBytes = readFileSync(folder.path('Harbor Lights.sbd'));
    expect(found(projectBytes)).toEqual(Object.values(MARKERS));
    expect(found(projectBytes, SWITCH_MARKERS)).toEqual(Object.values(SWITCH_MARKERS));

    const copy = readFileSync(copyPath);
    expect(found(copy)).toEqual([]);
    // And the copy holds what it should, so it isn't empty by mistake: with the switch off, what it lets through is there.
    for (const kept of ['Rain coat', 'Alexa Mini', 'EXT. PIER', '555-0101', '9 Harbor Walk', 'Lot B', 'Pier 9', 'Boat shed', 'pier.png', 'coat-ref.jpg']) {
      expect(copy.includes(Buffer.from(kept, 'utf8')), kept).toBe(true);
    }
    expect(found(copy, SWITCH_MARKERS)).toEqual(Object.values(SWITCH_MARKERS));

    const vacuumed = folder.path('vacuumed.sbd');
    const db = new DatabaseSync(copyPath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    expect(found(readFileSync(vacuumed))).toEqual([]);
  });

  it('carries its own department’s folders and files, and never the project’s own folders or another department’s (D.7 part 2a)', async () => {
    // What goes: wardrobe's own root, its folder by name, the PDF and the file in it.
    const GOES = { ownFolder: 'MARKER-FOLDER-OWN', pdfName: 'MARKER-FOLDER-PDF-NAME', pdfBytes: 'MARKER-FOLDER-PDF-BYTES', file: 'MARKER-FOLDER-FILE' } as const;
    // What stays out: the project's own folder and its subfolder, a link in it, and camera's folder and the file in it.
    const FOLDERS = {
      projectFolder: 'MARKER-FOLDER-PROJECT',
      subfolder: 'MARKER-FOLDER-SUB',
      link: 'MARKER-FOLDER-LINK',
      cameraFolder: 'MARKER-FOLDER-CAMERA',
      cameraFile: 'MARKER-FOLDER-CAMERA-FILE',
    } as const;
    const bytes = new TextEncoder().encode(`%PDF-1.7 fitting sizes ${GOES.pdfBytes}`);
    const sha = await sha256(bytes);
    await project.file.tx([storeFile('ff', sha, 'application/pdf', bytes)]);
    const create = (id: string, type: string, parentId: string, props: Record<string, unknown>) =>
      ({ kind: 'create', record: { id, type, parentId, sortKey: id, props } }) as Parameters<typeof apply>[1][number];
    const root = project.projectId;
    await apply(
      project.file,
      [
        // Wardrobe's own root and a folder in it, the project's own folder and a subfolder, a PDF, a link and a file.
        create('wroot', 'folder', root, { name: null, department: 'wardrobe' }),
        create('wfit', 'folder', 'wroot', { name: GOES.ownFolder }),
        create('pf', 'folder', root, { name: FOLDERS.projectFolder }),
        create('psub', 'folder', 'pf', { name: FOLDERS.subfolder }),
        create('croot', 'folder', root, { name: null, department: 'camera' }),
        create('cfold', 'folder', 'croot', { name: FOLDERS.cameraFolder }),
        create('fpdf', 'media', root, { kind: 'pdf', file: sha, source_name: `${GOES.pdfName}.pdf`, byte_size: bytes.length, folder_id: 'wfit' }),
        create('flink', 'media', 'sc1', { kind: 'link', url: `https://example.com/${FOLDERS.link}`, title: 'Coat', folder_id: 'psub' }),
        create('ffile', 'media', 's1', { kind: 'file', source_name: `${GOES.file}.mov`, byte_size: 10, folder_id: 'wfit' }),
        create('cfile', 'media', 's1', { kind: 'file', source_name: `${FOLDERS.cameraFile}.mov`, byte_size: 10, folder_id: 'cfold' }),
      ],
      { author: 'Robin Vale', now: at },
    );
    const copyPath = folder.path('Harbor Lights Wardrobe folders.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at });
    await project.close();
    expect(found(readFileSync(folder.path('Harbor Lights.sbd')), { ...GOES, ...FOLDERS })).toEqual([...Object.values(GOES), ...Object.values(FOLDERS)]);
    const copy = readFileSync(copyPath);
    expect(found(copy, FOLDERS)).toEqual([]);
    expect(found(copy, GOES)).toEqual(Object.values(GOES));
    const vacuumed = folder.path('folders vacuumed.sbd');
    const db = new DatabaseSync(copyPath);
    try {
      // Wardrobe's root and its folder, by name; its PDF with its bytes and its file; nothing of the project's own folders
      // or of camera's.
      expect(db.prepare("SELECT id, json_extract(props, '$.name') AS name FROM records WHERE type = 'folder' ORDER BY id").all().map((r) => ({ ...r }))).toEqual([
        { id: 'wfit', name: GOES.ownFolder },
        { id: 'wroot', name: null },
      ]);
      expect(db.prepare("SELECT id FROM records WHERE id IN ('fpdf', 'flink', 'ffile', 'cfile') ORDER BY id").all().map((r) => ({ ...r }))).toEqual([{ id: 'ffile' }, { id: 'fpdf' }]);
      expect({ ...db.prepare('SELECT count(*) AS n FROM media_files WHERE sha256 = ?').get(sha) }).toEqual({ n: 1 });
      db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
    expect(found(readFileSync(vacuumed), FOLDERS)).toEqual([]);
  });

  it('holds none of what sharing leaves out of a wardrobe copy, nor of its update (D.7 part 2a, the gate’s new cases)', async () => {
    const pdf = (marker: string) => new TextEncoder().encode(`%PDF-1.7 ${marker}`);
    const FILES = {
      cameraOwn: 'MARKER-SHARE-CAMERA-OWN',
      sensitiveDirection: 'MARKER-SHARE-SENSITIVE-DIRECTION',
      insideSensitive: 'MARKER-SHARE-INSIDE-SENSITIVE',
      onTrashedFrame: 'MARKER-SHARE-ON-TRASHED-FRAME',
      onCameraBoard: 'MARKER-SHARE-ON-CAMERA-BOARD',
    } as const;
    const markers: Record<string, string> = {};
    const stores = [];
    const shas: Record<string, string> = {};
    for (const [key, marker] of Object.entries(FILES)) {
      const bytes = pdf(`${marker}-BYTES`);
      const sha = await sha256(bytes);
      shas[key] = sha;
      stores.push(storeFile(`f-${key}`, sha, 'application/pdf', bytes));
      // Its name, a marker in its bytes, and its SHA-256 in hex.
      markers[`${key}Name`] = `${marker}-NAME`;
      markers[`${key}Bytes`] = `${marker}-BYTES`;
      markers[`${key}Sha`] = sha;
    }
    markers.sensitiveFolder = 'MARKER-SHARE-SENSITIVE-FOLDER';
    markers.cameraSubfolder = 'MARKER-SHARE-CAMERA-SUBFOLDER';
    markers.dialogue = MARKERS.dialogue;
    await project.file.tx(stores);
    const create = (id: string, type: string, parentId: string, props: Record<string, unknown>) =>
      ({ kind: 'create', record: { id, type, parentId, sortKey: id, props } }) as Parameters<typeof apply>[1][number];
    const file = (id: string, key: keyof typeof FILES, parentId: string, props: Record<string, unknown>) =>
      create(id, 'media', parentId, { kind: 'pdf', file: shas[key], source_name: `${FILES[key]}-NAME.pdf`, byte_size: 30, ...props });
    const root = project.projectId;
    await apply(
      project.file,
      [
        create('wroot', 'folder', root, { name: null, department: 'wardrobe' }),
        create('croot', 'folder', root, { name: null, department: 'camera' }),
        create('csub', 'folder', 'croot', { name: markers.cameraSubfolder }),
        create('secret', 'folder', 'wroot', { name: markers.sensitiveFolder, sharing: 'sensitive', sharing_departments: ['direction'] }),
        // A camera file left at My department.
        file('g1', 'cameraOwn', root, { folder_id: 'croot' }),
        // A Sensitive file for direction only, in wardrobe's own folder.
        file('g2', 'sensitiveDirection', root, { folder_id: 'wroot', sharing: 'sensitive', sharing_departments: ['direction'] }),
        // An Everybody file inside the Sensitive folder.
        file('g3', 'insideSensitive', root, { folder_id: 'secret', sharing: 'everybody' }),
        // Everybody files on a frame in the Trash and on a record the copy doesn't hold (camera's board).
        file('g4', 'onTrashedFrame', 's2', { folder_id: 'wroot', sharing: 'everybody' }),
        file('g5', 'onCameraBoard', 'cboard', { folder_id: 'wroot', sharing: 'everybody' }),
        // An Everybody link in camera's subfolder: it goes, the subfolder's name doesn't.
        create('g6', 'media', root, { kind: 'link', url: 'https://example.com/lookbook', title: 'Camera lookbook', folder_id: 'csub', sharing: 'everybody' }),
        // The script Sensitive for direction: its dialogue stays out with the switch left on.
        { kind: 'update', id: 'script', set: { sharing: 'sensitive', sharing_departments: ['direction'] } },
      ],
      { author: 'Robin Vale', now: at },
    );
    const records = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    expect(scriptSensitiveFor(records, root, WARDROBE.departments)).toBe(true);
    const written = await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Wardrobe shared.sbd'), project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at });
    await apply(project.file, [{ kind: 'update', id: 'coat', set: { name: 'Rain coat, lined' } }], { author: 'Robin Vale', now: at });
    await writeCopyUpdate(nodeDriver, folder.path('Harbor Lights Wardrobe shared update 1.sbd'), project.file, { copyId: written.meta.copy_id, madeBy: null, author: 'Robin Vale', now: at });
    await project.close();
    expect(found(readFileSync(folder.path('Harbor Lights.sbd')), markers)).toEqual(Object.values(markers));
    for (const name of ['Harbor Lights Wardrobe shared.sbd', 'Harbor Lights Wardrobe shared update 1.sbd']) {
      const path = folder.path(name);
      const bytes = readFileSync(path);
      expect(found(bytes, markers), name).toEqual([]);
      // Not empty by mistake: the link in camera's subfolder went, with the subfolder unnamed on its path.
      expect(bytes.includes(Buffer.from('Camera lookbook', 'utf8')), name).toBe(true);
      const db = new DatabaseSync(path);
      const vacuumed = folder.path(`${name} vacuumed.sbd`);
      try {
        expect({ ...db.prepare("SELECT props FROM records WHERE id = 'csub'").get() }).toEqual({ props: '{}' });
        db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
      } finally {
        db.close();
      }
      expect(found(readFileSync(vacuumed), markers), name).toEqual([]);
    }
  });

  it('takes stored files only from the props that name one, never a hash typed in a link’s address (D.7 part 2a, review L3)', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.7 MARKER-HASH-IN-URL-BYTES');
    const sha = await sha256(bytes);
    await project.file.tx([storeFile('fh', sha, 'application/pdf', bytes)]);
    const create = (id: string, type: string, parentId: string, props: Record<string, unknown>) =>
      ({ kind: 'create', record: { id, type, parentId, sortKey: id, props } }) as Parameters<typeof apply>[1][number];
    const root = project.projectId;
    await apply(
      project.file,
      [
        create('croot', 'folder', root, { name: null, department: 'camera' }),
        // Camera's own file, held back from a wardrobe copy, and an Everybody link whose address holds its SHA-256.
        create('held', 'media', root, { kind: 'pdf', file: sha, source_name: 'Lens chart.pdf', byte_size: bytes.length, folder_id: 'croot' }),
        create('hashLink', 'media', root, { kind: 'link', url: `https://example.com/files/${sha}`, title: 'Hash link', sharing: 'everybody', folder_id: 'croot' }),
      ],
      { author: 'Robin Vale', now: at },
    );
    const copyPath = folder.path('Harbor Lights Wardrobe hash.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at });
    await project.close();
    const copy = readFileSync(copyPath);
    expect(found(copy, { bytes: 'MARKER-HASH-IN-URL-BYTES', name: 'Lens chart' })).toEqual([]);
    const db = new DatabaseSync(copyPath);
    try {
      // The link went, as typed; no stored file and no thumbnail is named by the hash in it.
      expect(db.prepare("SELECT id FROM records WHERE id IN ('held', 'hashLink') ORDER BY id").all().map((r) => ({ ...r }))).toEqual([{ id: 'hashLink' }]);
      expect({ ...db.prepare('SELECT count(*) AS n FROM media_files WHERE sha256 = ?').get(sha) }).toEqual({ n: 0 });
      expect({ ...db.prepare('SELECT count(*) AS n FROM thumbnails WHERE sha256 = ?').get(sha) }).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('carries the bytes of Wardrobe’s real file and never a Sensitive-for-Direction file’s (D.7 part 3a, the gate with stored files)', async () => {
    const root = project.projectId;
    await apply(project.file, [{ kind: 'create', record: { id: 'wroot', type: 'folder', parentId: root, sortKey: 'w', props: { name: null, department: 'wardrobe' } } }], { author: 'Robin Vale', now: at });
    const doc = (marker: string) => new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new TextEncoder().encode(`docProps ${marker}`)]);
    const goes = doc('MARKER-REAL-WARDROBE-FILE-BYTES');
    const held = doc('MARKER-REAL-SENSITIVE-FILE-BYTES');
    const gif = new Uint8Array([...new TextEncoder().encode('GIF89a'), 1, 0, 1, 0, 0x3b]);
    const file = (name: string, bytes: Uint8Array) => ({ name, read: () => Promise.resolve(new Blob([bytes as Uint8Array<ArrayBuffer>])) });
    const prepared = await Promise.all([
      prepareAssetFile(await probeAssetFile(file('Wardrobe fittings.docx', goes))),
      prepareAssetFile(await probeAssetFile(file('MARKER-REAL-SENSITIVE-NAME.docx', held))),
      prepareAssetFile(await probeAssetFile(file('Fabric swatch.gif', gif))),
    ]);
    const records = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    const edit = addFilesEdit(records, root, root, 'wroot', prepared, folder.path('Harbor Lights.sbd'), at());
    await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite, author: 'Robin Vale', now: at });
    const [goesId, heldId] = edit.changes.flatMap((c) => (c.kind === 'create' ? [c.record.id] : []));
    await apply(project.file, [{ kind: 'update', id: heldId ?? '', set: { sharing: 'sensitive', sharing_departments: ['direction'] } }], { author: 'Robin Vale', now: at });
    const markers = { heldBytes: 'MARKER-REAL-SENSITIVE-FILE-BYTES', heldName: 'MARKER-REAL-SENSITIVE-NAME', heldSha: prepared[1].sha256 };
    // With "Leave out contact details" on, the window names the GIF kept as it came, never the Word file.
    const after = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    expect(copyContents(after, root, { ...WARDROBE, leaveOutContacts: true }).keptAsCame).toEqual(['Fabric swatch.gif']);
    const copyPath = folder.path('Harbor Lights Wardrobe real files.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at });
    await project.close();
    expect(found(readFileSync(folder.path('Harbor Lights.sbd')), markers)).toEqual(Object.values(markers));
    const copy = readFileSync(copyPath);
    expect(found(copy, markers)).toEqual([]);
    expect(copy.includes(Buffer.from('MARKER-REAL-WARDROBE-FILE-BYTES', 'utf8'))).toBe(true);
    const db = new DatabaseSync(copyPath);
    const vacuumed = folder.path('real files vacuumed.sbd');
    try {
      expect(db.prepare('SELECT id FROM records WHERE id IN (?, ?)').all(goesId ?? '', heldId ?? '').map((r) => ({ ...r }))).toEqual([{ id: goesId }]);
      expect({ ...db.prepare('SELECT count(*) AS n FROM media_files WHERE sha256 = ?').get(prepared[0].sha256) }).toEqual({ n: 1 });
      db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
    expect(found(readFileSync(vacuumed), markers)).toEqual([]);
  });

  it('with "Leave out contact details" on, holds no contact either: a location’s, an on-day crew phone, the on-day issued sheet, a scout photo’s place and time', async () => {
    const copyPath = folder.path('No contacts.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: { ...WARDROBE, leaveOutContacts: true }, madeBy: null, author: 'Kevin', now: at });
    await project.close();
    const copy = readFileSync(copyPath);
    expect(found(copy, SWITCH_MARKERS)).toEqual([]);
    expect(found(copy)).toEqual([]);
    for (const kept of ['9 Harbor Walk', 'Lot B', 'Pier 9']) expect(copy.includes(Buffer.from(kept, 'utf8')), kept).toBe(true);
    const vacuumed = folder.path('no contacts vacuumed.sbd');
    const db = new DatabaseSync(copyPath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    const again = readFileSync(vacuumed);
    expect([...found(again), ...found(again, SWITCH_MARKERS)]).toEqual([]);
  });

  it('holds its own people’s unavailable dates without their notes, and nobody else’s dates (D.3c)', async () => {
    // A note's text, and another department's person's dates (unique in the file), as markers.
    const AWAY = { note: 'MARKER-STRETCH-NOTE', otherDates: '2031-03-17', otherTo: '2031-03-19' } as const;
    const stretch = (id: string, parentId: string, from: string, to: string, note: string) =>
      ({ kind: 'create', record: { id, type: 'availability', parentId, sortKey: 'a', props: { from, to, state: 'unavailable', note } } }) as Parameters<typeof apply>[1][number];
    await apply(project.file, [stretch('away-mara', 'mara', '2029-06-11', '2029-06-12', AWAY.note), stretch('away-teo', 'teo', AWAY.otherDates, AWAY.otherTo, 'Wedding')], { author: 'Kevin', now: at });
    const copyPath = folder.path('Harbor Lights Wardrobe dates.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    await project.close();
    expect(found(readFileSync(folder.path('Harbor Lights.sbd')), AWAY)).toEqual(Object.values(AWAY));
    const copy = readFileSync(copyPath);
    expect(found(copy, AWAY)).toEqual([]);
    // Mara's own dates are there, so the copy isn't empty of them by mistake.
    expect(copy.includes(Buffer.from('2029-06-11', 'utf8'))).toBe(true);
    const vacuumed = folder.path('dates vacuumed.sbd');
    const db = new DatabaseSync(copyPath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    const again = readFileSync(vacuumed);
    expect(found(again, AWAY)).toEqual([]);
    expect(again.includes(Buffer.from('2029-06-11', 'utf8'))).toBe(true);
  });

  it('an update (D.6a) holds none of what it leaves out either, before or after VACUUM INTO, under the switches the project recorded', async () => {
    const written = await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Wardrobe copy.sbd'), project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Robin Vale', now: at });
    // A step after the copy, so the update holds something the copy didn't.
    await apply(project.file, [{ kind: 'update', id: 'coat', set: { name: 'Rain coat, lined' } }], { author: 'Robin Vale', now: at });
    const updatePath = folder.path('Harbor Lights Wardrobe update 1.sbd');
    await writeCopyUpdate(nodeDriver, updatePath, project.file, { copyId: written.meta.copy_id, madeBy: 'mara', author: 'Robin Vale', now: at });
    await project.close();
    const update = readFileSync(updatePath);
    expect(found(update)).toEqual([]);
    expect(update.includes(Buffer.from('Rain coat, lined', 'utf8'))).toBe(true);
    expect(found(update, SWITCH_MARKERS)).toEqual(Object.values(SWITCH_MARKERS));
    const vacuumed = folder.path('update vacuumed.sbd');
    const db = new DatabaseSync(updatePath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    expect(found(readFileSync(vacuumed))).toEqual([]);
  });

  it('an update with changes waiting in the project (D.6b’s additions) carries only its own copy’s, and nothing it wasn’t sent rides inside them', async () => {
    const written = await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Wardrobe copy.sbd'), project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Robin Vale', now: at });
    const copyId = written.meta.copy_id;
    const PENDING = {
      ownNote: 'PENDING-OWN-NOTE',
      cameraNote: 'MARKER-PENDING-CAMERA',
      action: 'MARKER-PENDING-ACTION',
      otherCopy: 'MARKER-PENDING-OTHER-COPY',
      outside: 'MARKER-PENDING-OUTSIDE',
      decided: 'MARKER-PENDING-DECIDED',
    } as const;
    const waiting = (id: string, copy: string, group: string, props: Record<string, unknown>, scope = 'department:wardrobe', status = 'pending') =>
      ({
        kind: 'create',
        record: {
          id,
          type: 'suggestion',
          parentId: project.projectId,
          sortKey: id,
          props: { kind: 'update', target_id: 's1', target_type: 'shot', status, source: 'copy', scope, copy_id: copy, copy_group: group, suggested_at: at().toISOString(), data: { props, before: { department_status: { wardrobe: { working: true } } } } },
        },
      }) as Parameters<typeof apply>[1][number];
    await apply(
      project.file,
      [
        // This copy's own change, with a field its row can't change and another department's entry riding inside it.
        waiting('w1', copyId, 'g-0001', { department_status: { wardrobe: { working: true, note: PENDING.ownNote }, camera: { note: PENDING.cameraNote } }, action: PENDING.action }),
        waiting('w2', '7a2d1e3f-9b5c-4d4e-8f30-2b1cad9e8f70', 'g-0002', { department_status: { wardrobe: { note: PENDING.otherCopy } } }),
        waiting('w3', copyId, 'g-0003', { department_status: { wardrobe: { note: PENDING.outside } } }, 'outside'),
        waiting('w4', copyId, 'g-0004', { department_status: { wardrobe: { note: PENDING.decided } } }, 'department:wardrobe', 'rejected'),
      ],
      { author: 'Robin Vale', now: at },
    );
    const updatePath = folder.path('Harbor Lights Wardrobe update 1.sbd');
    const done = await writeCopyUpdate(nodeDriver, updatePath, project.file, { copyId, madeBy: 'mara', author: 'Robin Vale', now: at });
    expect(done.pending).toEqual({ carried: 1, leftOut: 1 });
    await project.close();
    const update = readFileSync(updatePath);
    const leftOut = { cameraNote: PENDING.cameraNote, action: PENDING.action, otherCopy: PENDING.otherCopy, outside: PENDING.outside, decided: PENDING.decided };
    expect(found(update, leftOut)).toEqual([]);
    expect(found(update)).toEqual([]);
    expect(update.includes(Buffer.from(PENDING.ownNote, 'utf8'))).toBe(true);
    const vacuumed = folder.path('pending vacuumed.sbd');
    const db = new DatabaseSync(updatePath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    const again = readFileSync(vacuumed);
    expect([...found(again), ...found(again, leftOut)]).toEqual([]);
  });

  it('an update after another department’s copy holds neither that copy’s key nor the project’s list, nor any switch marker (D.6a review, L7)', async () => {
    await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Art copy.sbd'), project.file, { choice: { departments: ['art'], leaveOutContacts: false, leaveOutText: true }, madeBy: null, author: 'Robin Vale', now: at });
    const wardrobe = await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Wardrobe copy.sbd'), project.file, { choice: { ...WARDROBE, leaveOutContacts: true }, madeBy: null, author: 'Robin Vale', now: at });
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const listed = (JSON.parse(String(row?.value)) as { copies: { copy_id: string; key: string }[] }).copies;
    const artKey = listed.find((c) => c.copy_id !== wardrobe.meta.copy_id)?.key ?? '';
    expect(artKey).toHaveLength(43);
    const updatePath = folder.path('Harbor Lights Wardrobe update 1.sbd');
    await writeCopyUpdate(nodeDriver, updatePath, project.file, { copyId: wardrobe.meta.copy_id, madeBy: null, author: 'Robin Vale', now: at });
    await project.close();
    const absent = { artKey, copies: 'copies', ...SWITCH_MARKERS };
    expect(found(readFileSync(folder.path('Harbor Lights.sbd')), { artKey })).toEqual([artKey]);
    expect(found(readFileSync(updatePath), absent)).toEqual([]);
    const vacuumed = folder.path('update after art vacuumed.sbd');
    const db = new DatabaseSync(updatePath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    expect(found(readFileSync(vacuumed), absent)).toEqual([]);
  });

  it('keeps the dialogue and action when the switch is off, and still leaves out every other marker', async () => {
    const copyPath = folder.path('With text.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: { ...WARDROBE, leaveOutText: false }, madeBy: null, author: 'Kevin', now: at });
    expect(found(readFileSync(copyPath))).toEqual([MARKERS.dialogue, MARKERS.action]);
  });

  it('holds gear with no department as view only, without its day rate, owner or notes, and the assistant’s contact switch off (Kevin, Dec 8)', async () => {
    // A day rate is a number: its marker is one no other value in the project holds.
    const DAY_RATE = 86421.97;
    const NO_DEPARTMENT = { owner: 'MARKER-NO-DEPT-OWNER', notes: 'MARKER-NO-DEPT-NOTES', dayRate: String(DAY_RATE) } as const;
    const SWITCH_ON = '"assistant_contact_details":true';
    // The key itself, so the copy holds no trace of the switch, on or off (round 2).
    const SWITCH_KEY = { key: 'assistant_contact_details' } as const;
    await apply(
      project.file,
      [
        { kind: 'update', id: project.projectId, set: { assistant_contact_details: true } },
        {
          kind: 'create',
          record: { id: 'stinger', type: 'gear_item', parentId: project.projectId, sortKey: 'd', props: { name: 'Stinger 25ft', quantity: 4, owner: NO_DEPARTMENT.owner, notes: NO_DEPARTMENT.notes, day_rate: DAY_RATE } },
        },
      ],
      { author: 'Kevin', now: at },
    );
    const before = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    expect(contactDetailsAllowed(before, project.projectId)).toBe(true);
    // In as view only, as another department's gear is.
    expect(copyContents(before, project.projectId, WARDROBE).viewOnly.has('stinger')).toBe(true);
    const copyPath = folder.path('No department gear.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    await project.close();

    // The project holds each marker and the switch on, so the search can see them.
    const projectBytes = readFileSync(folder.path('Harbor Lights.sbd'));
    expect(found(projectBytes, NO_DEPARTMENT)).toEqual(Object.values(NO_DEPARTMENT));
    expect(found(projectBytes, { on: SWITCH_ON })).toEqual([SWITCH_ON]);
    expect(found(projectBytes, SWITCH_KEY)).toEqual([SWITCH_KEY.key]);

    const copy = readFileSync(copyPath);
    expect(found(copy, NO_DEPARTMENT)).toEqual([]);
    expect(found(copy, { on: SWITCH_ON })).toEqual([]);
    expect(found(copy, SWITCH_KEY)).toEqual([]);
    expect(copy.includes(Buffer.from('Stinger 25ft', 'utf8'))).toBe(true);
    const vacuumed = folder.path('no department vacuumed.sbd');
    const db = new DatabaseSync(copyPath);
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
    db.close();
    const again = readFileSync(vacuumed);
    expect([...found(again, NO_DEPARTMENT), ...found(again, { on: SWITCH_ON }), ...found(again, SWITCH_KEY)]).toEqual([]);

    // Opened, the copy reads the switch off, and the gear item holds only what view only keeps.
    const opened = await openProject(copyPath, { driver: nodeDriver, backups: false, now: at });
    try {
      const records = Object.fromEntries((await loadRecords(opened.file)).map((r) => [r.id, r]));
      expect(Object.hasOwn(records[opened.projectId]?.props ?? {}, 'assistant_contact_details')).toBe(false);
      expect(contactDetailsAllowed(records, opened.projectId)).toBe(false);
      expect(records.stinger?.props).toEqual({ name: 'Stinger 25ft', quantity: 4 });
    } finally {
      await opened.close();
    }
  });

  it('keeps a page’s name, format and background on the copy’s own board, through the writer (D.1’s follow-up, Dec 8)', async () => {
    const page = { kind: 'page', x: 0, y: 0, width: 210, height: 297, name: 'Act one', format: 'A4', background: '#112233' };
    await apply(project.file, [{ kind: 'create', record: { id: 'wpage', type: 'board_item', parentId: 'wboard', sortKey: 'b', props: page } }], { author: 'Kevin', now: at });
    const copyPath = folder.path('Pages.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const opened = await openProject(copyPath, { driver: nodeDriver, backups: false, now: at });
    try {
      const records = Object.fromEntries((await loadRecords(opened.file)).map((r) => [r.id, r]));
      expect(records.wpage?.props).toEqual(page);
    } finally {
      await opened.close();
    }
  });

  it('leaves out a stored picture whose bytes aren’t the ones its name says, and the notice says where (round 2, L5)', async () => {
    const wrong = 'b'.repeat(64);
    await project.file.tx([storeFile('bad', wrong, 'image/png', new TextEncoder().encode('not the bytes its name says'))]);
    await apply(project.file, [{ kind: 'create', record: { id: 'p3', type: 'media', parentId: 's1', sortKey: 'c', props: { kind: 'image', file: wrong, mime: 'image/png' } } }], {
      author: 'Kevin',
      now: at,
    });
    const { report } = await writeDepartmentCopy(nodeDriver, folder.path('Damaged.sbd'), project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    expect(report.leftOut).toEqual([{ sha256: wrong, picture: true }]);
    const records = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    expect(leftOutNote(records, project.projectId, report)).toBe('1 of 2 pictures was damaged and left out. It shows as missing in: SC 01 · Frame 1A.');
  });

  it('writes a new file only: a path that is taken is refused, and nothing is written over it', async () => {
    const copyPath = folder.path('Taken.sbd');
    await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const before = readFileSync(copyPath);
    await expect(writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow();
    expect(readFileSync(copyPath).equals(before)).toBe(true);
  });
});

describe('a department’s copy is whole or not there (Kevin, Dec 8)', () => {
  /** A driver whose copy's write fails as a full disk would, once the schema is in and the rows go. */
  const failing = (driver: SqlDriver): SqlDriver => ({
    ...driver,
    createWhole: (path, fill) =>
      driver.createWhole(path, (file) =>
        fill({ ...file, tx: (statements, options) => (options?.imported ? Promise.reject(new Error('database or disk is full')) : file.tx(statements, options)) }),
      ),
  });

  it('leaves nothing at its path, and nothing beside it, when its write fails partway; written whole otherwise', async () => {
    const copyPath = folder.path('Harbor Lights Wardrobe copy.sbd');
    const before = readdirSync(folder.dir).sort();
    await expect(writeDepartmentCopy(failing(nodeDriver), copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow('database or disk is full');
    expect(existsSync(copyPath)).toBe(false);
    expect(readdirSync(folder.dir).sort()).toEqual(before);
    const written = await writeDepartmentCopy(nodeDriver, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    expect(readdirSync(folder.dir).sort()).toEqual([...before, 'Harbor Lights Wardrobe copy.sbd'].sort());
    const copy = await openProject(copyPath, { driver: nodeDriver, backups: false, now: at });
    try {
      expect((await readCopyMeta(copy.file))?.copy_id).toBe(written.meta.copy_id);
    } finally {
      await copy.close();
    }
  });

  it('in the page’s memory files too: a failed write leaves no file at its path', async () => {
    const memory = await createMemoryDriver({ wasm: createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm') });
    const copyPath = '/memory/Harbor Lights Wardrobe copy.sbd';
    await expect(writeDepartmentCopy(failing(memory), copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow('database or disk is full');
    await expect(memory.open(copyPath)).rejects.toThrow("There's no project file at that path.");
    await writeDepartmentCopy(memory, copyPath, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const copy = await memory.open(copyPath);
    await copy.close();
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
      expect(ids).toEqual(['cam', 'coat', 'cs1', 'cs2', 'd1', 'd2', 'f9', 'i1', 'loc', 'loc2', 'mara', 'p1', project.projectId, 'rosa', 's1', 'sc1', 'scout', 'teo', 'v1', 'wboard', 'wpic'].sort());
      expect(rows.every((r) => r.trashed_at === null)).toBe(true);
      const props = (id: string) => JSON.parse(String(rows.find((r) => r.id === id)?.props)) as Record<string, unknown>;
      // Its theme travels; the client's contact doesn't.
      expect(props(project.projectId).theme).toEqual({ accent: '#2B6CB0', mode: 'image' });
      expect(props(project.projectId).client).toBeUndefined();
      // The frame: its shot data, its own department's entry only, no dialogue or action.
      expect(props('s1')).toEqual({
        number: '1A',
        size: 'WS',
        lens_mm: 35,
        media_id: 'p1',
        shoot_day_id: 'd1',
        custom: { Owner: SWITCH_MARKERS.frameCustom },
        department_status: { wardrobe: { working: true } },
      });
      // Contacts by the print rule: Mara (on the day, crew) keeps hers; Teo (not on a wardrobe day) and Rosa (cast, off on
      // sheets) don't. The location's contact, address and parking stay.
      expect(props('mara').phone).toBe(`${SWITCH_MARKERS.phoneOnDay} 555-0101`);
      expect(props('teo').phone).toBeUndefined();
      expect(props('rosa').phone).toBeUndefined();
      expect(props('loc')).toMatchObject({ address: '9 Harbor Walk', parking: 'Lot B', contact_phone: `${SWITCH_MARKERS.locationOnDay} 555-0104` });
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

  it('goes back to the copy as made, never further, by Restore to the start or to “Copy made”', async () => {
    const copy = await openedCopy(nodeDriver, folder.path('Restored copy.sbd'));
    try {
      const made = await loadRecords(copy.file);
      const [group] = await copy.file.query('SELECT id FROM op_groups WHERE kind = ?', [COPY_MADE]);
      const copyMadeId = String(group?.id);
      for (const point of [null, copyMadeId]) {
        await apply(copy.file, [{ kind: 'update', id: 's1', set: { size: 'MS' } }], { author: 'Mara', now: at });
        await apply(copy.file, [{ kind: 'create', record: { id: `new-${String(point)}`, type: 'note', parentId: 'sc1', sortKey: 'z', props: { text: 'Wet down' } } }], {
          author: 'Mara',
          now: at,
        });
        await restoreTo(copy.file, point, { author: 'Mara', now: at });
        const now = await loadRecords(copy.file);
        // Every record as made, none taken away; the restore's own stamps aside.
        const shape = (records: readonly SbdRecord[]) => records.map((r) => [r.id, r.type, r.parentId, r.sortKey, JSON.stringify(r.props), r.trashedAt]).sort();
        expect(shape(now), String(point)).toEqual(shape(made));
      }
    } finally {
      await copy.close();
    }
  });
});

describe('the copy entry, checked by its reader before it is written (D.2 round 2, L1)', () => {
  it('writes a maker out of shape as null, and keeps one in shape', async () => {
    const odd = folder.path('Odd maker.sbd');
    await writeDepartmentCopy(nodeDriver, odd, project.file, { choice: WARDROBE, madeBy: 'Mara Vale', author: 'Kevin', now: at });
    const kept = folder.path('Mara.sbd');
    await writeDepartmentCopy(nodeDriver, kept, project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Kevin', now: at });
    for (const [path, madeBy] of [
      [odd, null],
      [kept, 'mara'],
    ] as const) {
      const copy = await openProject(path, { driver: nodeDriver, backups: false, now: at });
      try {
        const [row] = await copy.file.query("SELECT value FROM meta WHERE key = 'copy'");
        expect((JSON.parse(String(row?.value)) as { made_by: unknown }).made_by, path).toBe(madeBy);
        expect((await readCopyMeta(copy.file))?.made_by).toBe(madeBy);
      } finally {
        await copy.close();
      }
    }
  });

  it('refuses a project whose id the entry can’t hold, with one line, and writes nothing', async () => {
    // The project record and what hangs under it moved to an id with a space, as a hand-edited file could hold.
    await project.file.tx([
      { sql: 'PRAGMA defer_foreign_keys = ON', params: [] },
      { sql: "UPDATE records SET parent_id = 'Harbor Lights' WHERE parent_id = ?", params: [project.projectId] },
      { sql: "UPDATE records SET id = 'Harbor Lights' WHERE id = ?", params: [project.projectId] },
    ]);
    const path = folder.path('Refused.sbd');
    await expect(writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow(
      COPY_PROJECT_ID_REFUSED,
    );
    expect(existsSync(path)).toBe(false);
  });

  it('reads an entry longer than its bound as none, reading at most one character past it', async () => {
    const path = folder.path('Long.sbd');
    await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const copy = await openProject(path, { driver: nodeDriver, backups: false, now: at });
    try {
      const [row] = await copy.file.query("SELECT value FROM meta WHERE key = 'copy'");
      const padded = JSON.stringify({ ...(JSON.parse(String(row?.value)) as object), pad: 'x'.repeat(5000) });
      await copy.file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copy'", params: [padded] }]);
      // Both readers, D.1's and the one the app opens a copy with (D.2), through a file that records what each query
      // hands back: no value longer than the bound and one character.
      const returned: unknown[] = [];
      const recording = new Proxy(copy.file, {
        get(target, key, receiver) {
          if (key !== 'query') return Reflect.get(target, key, receiver) as unknown;
          return async (sql: string, params?: readonly SqlValue[]) => {
            const rows = await target.query(sql, params);
            for (const r of rows) returned.push(r.value);
            return rows;
          };
        },
      });
      expect(await readCopyMeta(recording)).toBeNull();
      expect(await readCopyState(recording)).toMatchObject({ state: { kind: 'unreadable' } });
      const lengths = returned.filter((v): v is string => typeof v === 'string').map((v) => v.length);
      expect(lengths).toContain(MAX_COPY_ENTRY_LENGTH + 1);
      expect(Math.max(...lengths)).toBe(MAX_COPY_ENTRY_LENGTH + 1);
      expect(padded.length).toBeGreaterThan(MAX_COPY_ENTRY_LENGTH + 1);
    } finally {
      await copy.close();
    }
  });
});
