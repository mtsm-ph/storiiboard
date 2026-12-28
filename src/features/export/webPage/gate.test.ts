import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import { startRoomChanges } from '../../../core/model/plan';
import { assignFrameChanges, cameraBodyChanges } from '../../../core/model/planCamera';
import type { SbdRecord } from '../../../core/model/record';
import { WEB_SECTIONS, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import { apply, loadRecords, type Change } from '../../../core/ops/ops';
import type { ProjectFile } from '../../../core/storage/driver';
import { nodeDriver, setSyncForTests } from '../../../core/storage/nodeDriver';
import { createProject, type Project } from '../../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../../core/storage/testFolder';
import { markSeenStatement } from '../../../core/storage/seen';
import { nameVersion } from '../../../core/storage/versions';
import { dayDateFull } from '../../../core/model/callsheet';
import { dayDateLabel } from '../../../core/model/shootDay';
import { drawWallsChanges, placeIconChanges } from '../../birdseye/plan/planItems';
import { tokenize, words } from './pageTokens';
import { makeWebPage } from './run';
import { standInParts, standInPictures } from './webPageStandIns';

// The web page's gate (Export as a web page), as a department's copy has its own (departmentCopy.test.ts): a real
// .sbd, Harbor Lights, made with the app's own ops, holding a marker in each kind of thing the page leaves out, and one
// inside each stored picture's own bytes (a PNG text chunk) for each kind of picture the page shows. The page is made by
// the run itself with stand-in drawing (each stand-in reads the stored picture, as the real one does, and makes bytes of
// its own), and its bytes are searched, as UTF-8 and as UTF-16LE, then every `data:` address in it decoded and searched
// the same way. First the project's own file, which must hold every marker, so the search can see them at all.

// The file's raw bytes are this file's subject: every commit synced, as outside the unit suite (testNoSync.ts).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

const at = () => new Date('2026-12-07T10:00:00.000Z');
const AUTHOR = 'Robin';

/** Each kind of left-out thing, and its marker: letters, digits and hyphens only, so no escaping can hide one. */
const NEVER = {
  historyBefore: 'MARKER-HISTORY-BEFORE',
  historyAfter: 'MARKER-HISTORY-AFTER',
  trashedFrame: 'MARKER-TRASHED-FRAME',
  trashedScene: 'MARKER-TRASHED-SCENE',
  trashedPerson: 'MARKER-TRASHED-PERSON',
  trashedLocation: 'MARKER-TRASHED-LOCATION',
  trashedPicture: 'MARKER-TRASHED-PICTURE',
  trashedPictureBytes: 'MARKER-TRASHED-PICTURE-BYTES',
  lookup: 'MARKER-LOOKUP',
  readMark: 'MARKER-READ-MARK',
  version: 'MARKER-NAMED-VERSION',
  copyKey: 'MARKER-COPY-KEY',
  copies: 'MARKER-COPIES',
  metaRow: 'MARKER-META-ROW',
  scriptText: 'MARKER-SCRIPT-TEXT',
  scriptName: 'MARKER-SCRIPT-NAME',
  suggestionNote: 'MARKER-SUGGESTION-NOTE',
  suggestionValue: 'MARKER-SUGGESTION-VALUE',
  boardNote: 'MARKER-BOARD-NOTE',
  frameCustom: 'MARKER-FRAME-CUSTOM',
  departmentNote: 'MARKER-DEPARTMENT-NOTE',
  approval: 'MARKER-APPROVAL',
  breakdown: 'MARKER-BREAKDOWN',
  boardName: 'MARKER-BOARD-NAME',
  sticky: 'MARKER-STICKY',
  deckName: 'MARKER-DECK-NAME',
  deckPage: 'MARKER-DECK-PAGE',
  folder: 'MARKER-FOLDER',
  fileName: 'MARKER-FILE-NAME',
  link: 'MARKER-LINK',
  pdfName: 'MARKER-PDF-NAME',
  pdfBytes: 'MARKER-PDF-BYTES',
  videoUrl: 'MARKER-VIDEO-URL',
  videoName: 'MARKER-VIDEO-NAME',
  sourcePath: 'MARKER-SOURCE-PATH',
  sourceName: 'MARKER-SOURCE-NAME',
  takenAt: 'MARKER-TAKEN-AT',
  gpsLatitude: '41.987654321',
  gpsLongitude: '-87.123456789',
  personNotes: 'MARKER-PERSON-NOTES',
  personCustom: 'MARKER-PERSON-CUSTOM',
  offSheetPhone: 'MARKER-OFF-SHEET-PHONE',
  offSheetEmail: 'MARKER-OFF-SHEET-EMAIL',
  noDayPerson: 'MARKER-NO-DAY-PERSON',
  locationEmail: 'MARKER-LOCATION-EMAIL',
  locationNotes: 'MARKER-LOCATION-NOTES',
  locationCustom: 'MARKER-LOCATION-CUSTOM',
  unusedLocation: 'MARKER-UNUSED-LOCATION',
  client: 'MARKER-CLIENT',
  logline: 'MARKER-LOGLINE',
  projectNotes: 'MARKER-PROJECT-NOTES',
  look: 'MARKER-LOOK',
  companyPhone: 'MARKER-COMPANY-PHONE',
  companyEmail: 'MARKER-COMPANY-EMAIL',
  companyAddress: 'MARKER-COMPANY-ADDRESS',
  gearRate: 'MARKER-GEAR-RATE',
  gearOwner: 'MARKER-GEAR-OWNER',
  gearNotes: 'MARKER-GEAR-NOTES',
  availability: 'MARKER-AVAILABILITY',
  presetName: 'MARKER-PRESET-NAME',
  presetSettings: 'MARKER-PRESET-SETTINGS',
  assistantContact: 'MARKER-ASSISTANT-CONTACT',
  assistantAll: 'MARKER-ASSISTANT-ALL',
  assistantRead: 'MARKER-ASSISTANT-READ',
  departmentName: 'MARKER-DEPARTMENT-NAME',
  dayNotes: 'MARKER-DAY-NOTES',
  issuedPdf: 'MARKER-ISSUED-PDF',
  issuedBy: 'MARKER-ISSUED-BY',
  // Inside the stored pictures the page shows, redrawn: never their own bytes.
  frameBytes: 'MARKER-FRAME-PICTURE-BYTES',
  underlayBytes: 'MARKER-UNDERLAY-PICTURE-BYTES',
  logoBytes: 'MARKER-LOGO-PICTURE-BYTES',
  scoutBytes: 'MARKER-SCOUT-PICTURE-BYTES',
  // A Seen mark's department, a photo's place at six decimals, a frame under a scene in the Trash, who confirmed, and a
  // frame's card fields.
  seenDepartment: 'MARKER-SEEN-DEPARTMENT',
  gpsSixLatitude: '43.654321',
  gpsSixLongitude: '-79.383184',
  frameUnderTrashedScene: 'MARKER-FRAME-UNDER-TRASHED-SCENE',
  crewConfirmed: 'MARKER-CREW-CONFIRMED',
  frameTitle: 'MARKER-FRAME-TITLE',
  frameSupport: 'MARKER-FRAME-SUPPORT',
  frameMove: 'MARKER-FRAME-MOVE',
  // Read by no section of the page: HMU's least time (the sheet's checks), a plan's own name, place and ceiling, a
  // path's points, a measure's ends, an item's lock, an underlay's scale, a phone's focal equivalents.
  hmuMinutes: 'MARKER-HMU-MINUTES',
  planName: 'MARKER-PLAN-NAME',
  planLocation: 'MARKER-PLAN-LOCATION',
  planCeiling: 'MARKER-PLAN-CEILING',
  itemPoints: 'MARKER-ITEM-POINTS',
  itemFrom: 'MARKER-ITEM-FROM',
  itemTo: 'MARKER-ITEM-TO',
  itemLocked: 'MARKER-ITEM-LOCKED',
  itemScaled: 'MARKER-ITEM-SCALED',
  itemScale: 'MARKER-ITEM-SCALE',
  focalEquivalent: 'MARKER-FOCAL-EQUIVALENT',
} as const;

/** A scout photo's real time, its date found nowhere else in the project: searched as stored and as the app words it. */
const TAKEN = { stored: '2026-03-07T16:42:00', date: '2026-03-07' } as const;

/** What only day 2 has: on the page for every day, never for day 1 alone. */
const DAY_TWO = {
  action: 'MARKER-DAY-TWO-ACTION',
  personTitle: 'MARKER-DAY-TWO-TITLE',
  locationContact: 'MARKER-DAY-TWO-LOCATION-CONTACT',
  sheetNotes: 'MARKER-DAY-TWO-SHEET-NOTES',
  // A frame of day 2 in day 1's setup, its number the marker: "This day only" holds that day's frames, so day 1's plan
  // never lists it.
  sharedSetupFrame: 'MARKER-DAY-TWO-SHARED-SETUP-FRAME',
} as const;

// -- A PNG with a text chunk ---------------------------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
/** A 2 by 2 grey PNG holding `marker` in a tEXt chunk. */
function markedPng(marker: string): Uint8Array {
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, 2);
  new DataView(header.buffer).setUint32(4, 2);
  header.set([8, 0, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('tEXt', new TextEncoder().encode(`Comment\u0000${marker}`)),
    chunk('IDAT', deflateSync(new Uint8Array([0, 128, 128, 0, 128, 128]))),
    chunk('IEND', new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// -- Harbor Lights -------------------------------------------------------------------------------------------------------

/** Every record's id, a UUID each, made once per project. */
const ID_NAMES = [
  'sc1', 'sc2', 'sc3', 's1', 's2', 's3', 's4', 'stroke1', 'pic1', 'video1', 'trashedPic', 'su1', 'note1', 'robin', 'mara', 'teo', 'ida', 'gonePerson',
  'away', 'ana', 'd1', 'd2', 'cs1', 'cs2', 'issued1', 'loc1', 'loc2', 'loc3', 'goneLocation', 'scout', 'logo', 'body', 'lamp', 'dept', 'board1',
  'sticky1', 'deck1', 'deckPage1', 'folder1', 'file1', 'link1', 'pdf1', 'script', 'suggestion1', 'preset1', 'room', 'camera', 'light', 'underlay',
  'underlayPic', 's5', 's6', 'sc4', 's7', 'ben', 'scout2',
] as const;
type IdName = (typeof ID_NAMES)[number];

const store = async (file: ProjectFile, bytes: Uint8Array, mime: string): Promise<string> => {
  const sha = await sha256(bytes);
  const now = at().toISOString();
  await file.tx([
    {
      sql: `INSERT INTO media_files (id, sha256, mime, width, height, byte_size, color_space, created_at, updated_at, bytes) VALUES (?, ?, ?, 2, 2, ?, 'srgb', ?, ?, ?)`,
      params: [crypto.randomUUID(), sha, mime, bytes.length, now, now, bytes],
    },
  ]);
  return sha;
};

async function fill(project: Project): Promise<Record<IdName, string>> {
  const { file, projectId: root } = project;
  const id = Object.fromEntries(ID_NAMES.map((name) => [name, crypto.randomUUID()])) as Record<IdName, string>;
  const pic1 = await store(file, markedPng(NEVER.frameBytes), 'image/png');
  const underlayPic = await store(file, markedPng(NEVER.underlayBytes), 'image/png');
  const logo = await store(file, markedPng(NEVER.logoBytes), 'image/png');
  const scout = await store(file, markedPng(NEVER.scoutBytes), 'image/png');
  const trashedPic = await store(file, markedPng(NEVER.trashedPictureBytes), 'image/png');
  const script = await store(file, new TextEncoder().encode(`EXT. PIER – NIGHT\n\n${NEVER.scriptText} Ana waits.\n`), 'text/plain');
  const pdf = await store(file, new TextEncoder().encode(`%PDF-1.7 ${NEVER.pdfBytes}`), 'application/pdf');
  const issued = await store(file, new TextEncoder().encode(`%PDF-1.7 ${NEVER.issuedPdf}`), 'application/pdf');

  const create = (key: IdName, type: string, parentId: string, props: Record<string, unknown>, sortKey = 'a'): Change =>
    ({ kind: 'create', record: { id: id[key], type, parentId, sortKey, props } }) as Change;
  await apply(
    file,
    [
      {
        kind: 'update',
        id: root,
        set: {
          title: 'Harbor Lights',
          aspect_ratio: '16:9',
          client: { name: NEVER.client },
          logline: NEVER.logline,
          notes: NEVER.projectNotes,
          look: NEVER.look,
          assistant_contact_details: NEVER.assistantContact,
          hmu_minutes: NEVER.hmuMinutes,
          company: { profile_id: 'harbor', name: 'Harbor Films', logo_id: id.logo, phone: NEVER.companyPhone, email: `${NEVER.companyEmail}@harbor.example`, address: NEVER.companyAddress },
        },
      },
      create('logo', 'media', root, { kind: 'image', role: 'company_logo', file: logo, mime: 'image/png', width: 2, height: 2, source_name: 'logo.png' }),
      create('loc1', 'location', root, {
        name: 'Pier 9',
        address: '9 Harbor Walk',
        latitude: 40.7003,
        longitude: -74.0121,
        time_zone: 'America/New_York',
        country_code: 'US',
        hospital_name: 'Bay General',
        hospital_address: '3 Bay Road',
        hospital_phone: '555-0111',
        contact_name: 'Lou',
        contact_phone: '555-0104',
        contact_email: `${NEVER.locationEmail}@harbor.example`,
        notes: NEVER.locationNotes,
        custom: { Gate: NEVER.locationCustom },
        light_photo_id: id.scout,
      }),
      create('scout', 'media', id.loc1, { kind: 'image', file: scout, mime: 'image/png', width: 2, height: 2, taken_at: NEVER.takenAt, gps_latitude: Number(NEVER.gpsLatitude), gps_longitude: Number(NEVER.gpsLongitude) }),
      create('loc2', 'location', root, { name: 'Boat shed', address: '2 Slip Lane', contact_name: DAY_TWO.locationContact, contact_phone: '555-0106' }, 'b'),
      create('loc3', 'location', root, { name: NEVER.unusedLocation, address: NEVER.unusedLocation }, 'c'),
      create('goneLocation', 'location', root, { name: NEVER.trashedLocation }, 'd'),
      create('sc1', 'scene', root, {
        number: '1',
        name: 'Pier',
        int_ext: 'EXT',
        day_night: 'NIGHT',
        location_id: id.loc1,
        page_eighths: 12,
        character_ids: [id.ana, id.ben],
        breakdown_props: [NEVER.breakdown],
        department_approvals: { camera: { by: id.robin, note: NEVER.approval } },
      }),
      create('sc2', 'scene', root, { number: '2', name: 'Diner', int_ext: 'INT', day_night: 'DAY', location_id: id.loc2 }, 'b'),
      create('sc3', 'scene', root, { number: '3', name: NEVER.trashedScene }, 'c'),
      create('su1', 'setup', id.sc1, { name: 'Wide side' }),
      create('s1', 'shot', id.sc1, {
        number: '1A',
        size: 'WS',
        lens_mm: 35,
        status: 'need',
        action: NEVER.historyBefore,
        dialogue: 'Where were you?',
        media_id: id.pic1,
        shoot_day_id: id.d1,
        setup_id: id.su1,
        custom: { Owner: NEVER.frameCustom },
        department_status: { camera: { done: true, note: NEVER.departmentNote } },
        title: NEVER.frameTitle,
        support: NEVER.frameSupport,
        move: NEVER.frameMove,
      }),
      create('pic1', 'media', id.s1, { kind: 'image', file: pic1, mime: 'image/png', width: 2, height: 2, source_path: `C:/Users/robin/${NEVER.sourcePath}/pier.png`, source_name: `${NEVER.sourceName}.png` }),
      create('video1', 'media', id.s1, { kind: 'video', url: `https://cloud.example/${NEVER.videoUrl}`, source_name: `${NEVER.videoName}.mov` }, 'b'),
      create('stroke1', 'stroke', id.s1, { tool: 'pen', points: [0.1, 0.1, 0.5, 0.5], width: 0.01 }),
      create('s2', 'shot', id.sc1, { number: '1B', status: 'need', action: NEVER.trashedFrame, shoot_day_id: id.d1 }, 'b'),
      create('s4', 'shot', id.sc1, { number: '1C', size: 'CU', status: 'need', shoot_day_id: id.d1, setup_id: id.su1, media_id: id.trashedPic }, 'c'),
      create('trashedPic', 'media', id.s4, { kind: 'image', file: trashedPic, mime: 'image/png', width: 2, height: 2, source_name: NEVER.trashedPicture }),
      create('s3', 'shot', id.sc2, { number: '2A', size: 'MS', status: 'need', action: DAY_TWO.action, shoot_day_id: id.d2 }),
      create('s5', 'shot', id.sc1, { number: DAY_TWO.sharedSetupFrame, size: 'MCU', status: 'need', shoot_day_id: id.d2, setup_id: id.su1 }, 'e'),
      create('note1', 'note', id.sc1, { text: NEVER.boardNote }, 'd'),
      // A live frame under a scene in the Trash; a scene, on day 1, naming a location in the Trash; a
      // character cast with a person in the Trash; a scout photo with a real time and a place at six decimals.
      create('s6', 'shot', id.sc3, { number: NEVER.frameUnderTrashedScene, status: 'need', action: NEVER.frameUnderTrashedScene, shoot_day_id: id.d1 }),
      create('sc4', 'scene', root, { number: '4', name: 'Slip', int_ext: 'EXT', day_night: 'DAY', location_id: id.goneLocation }, 'd'),
      create('s7', 'shot', id.sc4, { number: '4A', size: 'WS', status: 'need', shoot_day_id: id.d1 }),
      create('ben', 'character', root, { name: 'Ben', cast_id: id.gonePerson }, 'b'),
      create('scout2', 'media', id.loc1, { kind: 'image', file: scout, mime: 'image/png', width: 2, height: 2, taken_at: TAKEN.stored, gps_latitude: Number(NEVER.gpsSixLatitude), gps_longitude: Number(NEVER.gpsSixLongitude) }, 'b'),
      create('robin', 'person', root, {
        name: 'Robin Vale',
        role: 'dp',
        title: 'DP',
        departments: ['camera'],
        phone: '555-0101',
        email: 'robin@harbor.example',
        notes: NEVER.personNotes,
        custom: { Agent: NEVER.personCustom },
        assistant_all_departments: NEVER.assistantAll,
      }),
      create('away', 'availability', id.robin, { from: '2026-12-20', to: '2026-12-22', state: 'away', note: NEVER.availability }),
      create('mara', 'person', root, { name: 'Mara', departments: ['cast'], contact_on_sheet: false, phone: NEVER.offSheetPhone, email: `${NEVER.offSheetEmail}@harbor.example` }, 'b'),
      create('teo', 'person', root, { name: 'Teo', departments: ['grip-electric'], title: DAY_TWO.personTitle, phone: '555-0102' }, 'c'),
      create('ida', 'person', root, { name: NEVER.noDayPerson, departments: ['art'], phone: '555-0107' }, 'd'),
      create('gonePerson', 'person', root, { name: NEVER.trashedPerson }, 'e'),
      create('ana', 'character', root, { name: 'Ana', cast_id: id.mara }),
      create('d1', 'shoot_day', root, { date: '2026-12-14', call_time: '06:00', wrap_time: '18:00', people_ids: [id.robin, id.mara], notes: NEVER.dayNotes, crew: { [NEVER.crewConfirmed]: 'confirmed', [id.robin]: 'confirmed' } }),
      create('d2', 'shoot_day', root, { date: '2026-12-15', call_time: '07:00', people_ids: [id.teo] }, 'b'),
      create('cs1', 'callsheet', id.d1, { notes: 'Bring layers.' }),
      create('issued1', 'media', id.cs1, { kind: 'pdf', file: issued, mime: 'application/pdf', issue_version: 1, issued_at: '2026-12-10T18:04:00.000Z', issued_by: NEVER.issuedBy, source_name: 'Day 1.pdf' }),
      create('cs2', 'callsheet', id.d2, { notes: DAY_TWO.sheetNotes }),
      create('body', 'gear_item', root, { name: 'Sony FX3', kind: 'camera_body', camera_letter: 'A', sensor_mode: 'Full frame 16:9', sensor_width_mm: 35.6, sensor_height_mm: 20, focal_equivalent: NEVER.focalEquivalent }),
      create('lamp', 'gear_item', root, { name: '650 W fresnel', kind: 'gear', watts: 650, owner: NEVER.gearOwner, day_rate: NEVER.gearRate, notes: NEVER.gearNotes }, 'b'),
      create('dept', 'department', root, { department: 'camera', name: NEVER.departmentName, assistant_may_read: NEVER.assistantRead }),
      create('board1', 'board', root, { kind: 'board', name: NEVER.boardName }),
      create('sticky1', 'board_item', id.board1, { kind: 'sticky', text: NEVER.sticky }),
      create('deck1', 'board', root, { kind: 'deck', name: NEVER.deckName }, 'b'),
      create('deckPage1', 'board_item', id.deck1, { kind: 'text', text: NEVER.deckPage }),
      create('folder1', 'folder', root, { name: NEVER.folder }),
      create('file1', 'media', root, { kind: 'file', source_name: NEVER.fileName }, 'e'),
      create('link1', 'media', root, { kind: 'link', url: `https://example.com/${NEVER.link}` }, 'f'),
      create('pdf1', 'media', root, { kind: 'pdf', file: pdf, mime: 'application/pdf', source_name: `${NEVER.pdfName}.pdf` }, 'g'),
      create('script', 'media', root, { kind: 'script', file: script, mime: 'text/plain', source_name: `${NEVER.scriptName}.fountain`, format: 'fountain' }, 'h'),
      create('suggestion1', 'suggestion', root, { kind: 'update', status: 'pending', note: NEVER.suggestionNote, data: { set: { action: NEVER.suggestionValue } } }),
      create('preset1', 'settings_preset', root, { name: NEVER.presetName, settings: { grid: NEVER.presetSettings } }),
    ],
    { author: AUTHOR, now: at },
  );
  // A History step's before and after: the action as it was, then as it is now, which holds neither.
  await apply(file, [{ kind: 'update', id: id.s1, set: { action: NEVER.historyAfter } }], { author: AUTHOR, now: at });
  await apply(file, [{ kind: 'update', id: id.s1, set: { action: 'Ana walks the pier.' } }], { author: AUTHOR, now: at });
  for (const gone of [id.s2, id.sc3, id.gonePerson, id.goneLocation, id.trashedPic]) await apply(file, [{ kind: 'trash', id: gone }], { author: AUTHOR, now: at });

  // The plan, by the app's own edits: a room with walls and an underlay, a camera on the FX3 shooting 1A, a light on the fresnel.
  const records = async () => Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));
  await apply(file, startRoomChanges(await records(), root, id.sc1, id.room), { author: AUTHOR, now: at });
  await apply(file, drawWallsChanges(await records(), id.sc1, [{ x: -300, y: -200 }, { x: 300, y: -200 }]).changes, { author: AUTHOR, now: at });
  await apply(
    file,
    [
      { kind: 'create', record: { id: id.underlay, type: 'plan_item', parentId: id.room, sortKey: 'u', props: { kind: 'underlay', media_id: id.underlayPic, x: -5, y: -4, width: 10, height: 8, rotation: 0, scaled: NEVER.itemScaled, scale_m: NEVER.itemScale } } },
      { kind: 'create', record: { id: id.underlayPic, type: 'media', parentId: id.underlay, sortKey: 'a', props: { kind: 'image', file: underlayPic, mime: 'image/png', width: 2, height: 2, source_name: `${NEVER.sourceName}-plan.png` } } },
    ],
    { author: AUTHOR, now: at },
  );
  const view = { sceneId: id.sc1, setupId: id.su1 };
  await apply(file, placeIconChanges(await records(), view, 'camera/camera', { x: 0, y: 1 }, id.camera, crypto.randomUUID()), { author: AUTHOR, now: at });
  await apply(file, placeIconChanges(await records(), view, 'lighting/fresnel', { x: 2, y: -1 }, id.light), { author: AUTHOR, now: at });
  await apply(file, cameraBodyChanges(await records(), id.camera, id.body), { author: AUTHOR, now: at });
  await apply(file, assignFrameChanges(await records(), id.s1, id.camera), { author: AUTHOR, now: at });
  await apply(file, [{ kind: 'update', id: id.light, set: { gear_id: id.lamp, points: [NEVER.itemPoints], from: NEVER.itemFrom, to: NEVER.itemTo, locked: NEVER.itemLocked } }], { author: AUTHOR, now: at });
  await apply(file, [{ kind: 'update', id: id.room, set: { name: NEVER.planName, location_id: NEVER.planLocation, ceiling_height_m: NEVER.planCeiling } }], { author: AUTHOR, now: at });

  const [newest] = await file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1');
  await nameVersion(file, { name: NEVER.version, opGroupId: String(newest?.id), createdBy: AUTHOR }, at());
  const now = at().toISOString();
  await file.tx([
    {
      sql: `INSERT INTO lookups (id, kind, query_key, query, result, fetched_at, created_at, updated_at) VALUES (?, 'address_search', ?, ?, ?, ?, ?, ?)`,
      params: [crypto.randomUUID(), '12 harbor', '12 Harbor Street', JSON.stringify([{ name: `${NEVER.lookup} 12 Harbor Street`, latitude: 1, longitude: 2 }]), now, now, now],
    },
    { sql: `INSERT INTO notification_reads (id, user_id, item_kind, item_id, read_at, created_at, updated_at) VALUES (?, ?, 'step', ?, ?, ?, ?)`, params: [crypto.randomUUID(), 'local', NEVER.readMark, now, now, now] },
    { sql: 'INSERT OR REPLACE INTO meta (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', params: [crypto.randomUUID(), 'copy_key', NEVER.copyKey, now, now] },
    { sql: 'INSERT OR REPLACE INTO meta (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', params: [crypto.randomUUID(), 'copies', JSON.stringify([{ name: NEVER.copies }]), now, now] },
    { sql: 'INSERT OR REPLACE INTO meta (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', params: [crypto.randomUUID(), 'harbor_note', NEVER.metaRow, now, now] },
    // A Seen mark (Kevin's list: Seen marks have no marker of their own), its department the marker.
    markSeenStatement(id.s1, [NEVER.seenDepartment], now),
  ]);
  return id;
}

// -- The search ----------------------------------------------------------------------------------------------------------

/** The markers found in some bytes, as UTF-8 or UTF-16LE. */
function found(bytes: Buffer, markers: readonly string[]): string[] {
  return markers.filter((marker) => bytes.includes(Buffer.from(marker, 'utf8')) || bytes.includes(Buffer.from(marker, 'utf16le')));
}

/** The markers found in a page: its bytes, then each `data:` address in it decoded. */
function foundInPage(page: Uint8Array, markers: readonly string[]): string[] {
  const bytes = Buffer.from(page);
  const hits = new Set(found(bytes, markers));
  for (const match of bytes.toString('utf8').matchAll(/data:[a-z/+-]+;base64,([A-Za-z0-9+/=]+)/g)) for (const marker of found(Buffer.from(match[1] ?? '', 'base64'), markers)) hits.add(marker);
  return [...hits];
}

const choice = (sections: readonly WebSection[] = WEB_SECTIONS, more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: false, leaveOutText: false, ...more });

let folder: TestFolder;
let project: Project;
let id: Record<IdName, string>;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  id = await fill(project);
});

afterEach(async () => {
  setLocale('en');
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('the web page, read as raw bytes (the gate)', () => {
  it('holds nothing it leaves out, in any run, while the project holds every marker; and what it shows is there', async () => {
    const records: Record<string, SbdRecord> = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    const ids = [...Object.keys(records), project.projectId];
    expect(ids).toContain(id.s1);
    const pageOf = async (picked: WebPageChoice) => {
      const { pictures, calls } = standInPictures();
      const { parts } = standInParts(pictures);
      const made = await makeWebPage({ records, projectId: project.projectId, title: 'Harbor Lights', file: project.file, choice: picked, now: at(), signal: new AbortController().signal, progress: () => undefined }, parts);
      return { bytes: made.bytes, html: Buffer.from(made.bytes).toString('utf8'), calls };
    };

    const runs: [string, WebPageChoice][] = [
      ['everything', choice()],
      ...WEB_SECTIONS.map((section): [string, WebPageChoice] => [section, choice([section])]),
      ['day 1', choice(WEB_SECTIONS, { dayId: id.d1 })],
      ['no contacts', choice(WEB_SECTIONS, { leaveOutContacts: true })],
      ['no dialogue or action', choice(WEB_SECTIONS, { leaveOutText: true })],
    ];
    const made = new Map<string, Awaited<ReturnType<typeof pageOf>>>();
    for (const [name, picked] of runs) made.set(name, await pageOf(picked));
    await project.close();

    // The project itself holds every marker, so the search can see them.
    const file = readFileSync(folder.path('Harbor Lights.sbd'));
    const all = [...Object.values(NEVER), ...Object.values(DAY_TWO), ...ids, TAKEN.stored];
    expect(found(file, all)).toEqual(all);
    // The place at six decimals as toFixed(6) writes it, which is how a page would word it.
    expect(Number(NEVER.gpsSixLatitude).toFixed(6)).toBe(NEVER.gpsSixLatitude);
    expect(Number(NEVER.gpsSixLongitude).toFixed(6)).toBe(NEVER.gpsSixLongitude);
    // The photo's date, as stored and as the app words a date: none of it is anywhere else in the project.
    const takenWords = [TAKEN.stored, TAKEN.date, dayDateFull(TAKEN.date), dayDateLabel(TAKEN.date)];
    expect(takenWords.every((words) => words !== '')).toBe(true);
    expect(found(file, takenWords.slice(1).filter((words) => words !== TAKEN.date))).toEqual([]);

    for (const [name, page] of made) {
      expect(foundInPage(page.bytes, [...Object.values(NEVER), ...ids, ...takenWords]), name).toEqual([]);
      // The page's text, tags taken off: nothing a reader left unsaid. The fonts' licence is the OFL's own text ("This
      // license becomes null and void…"), so it is read apart.
      const tokens = tokenize(page.html);
      const text = words(tokens.filter((token, i) => !(token.kind === 'text' && tokens[i - 1]?.kind === 'open' && tokens[i - 1]?.value === 'pre')));
      expect(text).toContain('Harbor Lights');
      for (const odd of ['undefined', 'null', 'NaN', '[object']) expect(text.includes(odd), `${name}: ${odd}`).toBe(false);
    }

    const page = (name: string) => made.get(name)?.html ?? '';
    // Every day: what only day 2 has is there; for day 1 alone, none of it.
    expect(foundInPage(made.get('everything')?.bytes ?? new Uint8Array(), Object.values(DAY_TWO))).toEqual(Object.values(DAY_TWO));
    expect(foundInPage(made.get('day 1')?.bytes ?? new Uint8Array(), Object.values(DAY_TWO))).toEqual([]);
    // Contacts left out: no one's phone or email, no location's contact, no tel: and no mailto:.
    for (const contact of ['555-0101', 'robin@harbor.example', '555-0102', '555-0104', '555-0106', 'Lou', 'tel:', 'mailto:', DAY_TWO.locationContact]) expect(page('no contacts'), contact).not.toContain(contact);
    expect(page('everything')).toContain('<a href="tel:5550101">555-0101</a>');
    expect(page('everything')).toContain('<a href="mailto:robin@harbor.example">');
    expect(page('everything')).toContain('Lou');
    // Dialogue and action left out.
    for (const words of ['Ana walks the pier.', 'Where were you?', DAY_TWO.action]) expect(page('no dialogue or action'), words).not.toContain(words);
    expect(page('everything')).toContain('Ana walks the pier.');
    expect(page('everything')).toContain('“Where were you?”');

    // Not empty by mistake: each section's own words.
    expect(page('schedule')).toContain('EXT. PIER — NIGHT');
    expect(page('schedule')).toContain('Day 1');
    for (const words of ['Robin Vale', '06:00', '9 Harbor Walk', 'Bay General', 'Version 1', 'Mara']) expect(page('callSheets'), words).toContain(words);
    for (const words of ['SC 01', 'EXT. PIER — NIGHT', '>1A<', '>1C<', 'WS · 35MM']) expect(page('storyboard'), words).toContain(words);
    expect(page('storyboard').match(/<img src="data:image\/jpeg;base64,/g)).toHaveLength(1);
    for (const words of ['SC 01 · EXT. PIER — NIGHT', 'Setup 1 · Wide side', '<li>Fresnel', 'Sony FX3', 'Legend']) expect(page('plans'), words).toContain(words);
    // The logo is on every page, redrawn: the stand-in read the stored picture and made its own.
    for (const [name, each] of made) {
      expect(each.html, name).toMatch(/<img src="data:image\/png;base64,[^"]+" alt="Harbor Films" width="140" height="40" class="logo">/);
      expect(each.calls.stored, name).toBeGreaterThan(0);
    }
    // The storyboard's frame picture was read from the file, and its trashed one never.
    expect(made.get('storyboard')?.calls.frames).toEqual([id.s1]);
  });
});
