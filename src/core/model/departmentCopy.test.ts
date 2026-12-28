import { describe, expect, it } from 'vitest';
import { departmentAssistantChange } from '../ops/assistantEdits';
import { newGearItem } from '../ops/gearEdits';
import { ASSISTANT_PROPS, contactDetailsAllowed, holdsPhoneOrEmail } from './assistantView';
import { addStretch } from './availability';
import {
  CONTACT_PROPS,
  COPY_DEPARTMENTS,
  COPY_TYPES,
  SHAPES,
  SORT_KEY_PROP,
  copyContents,
  keptByteForByte,
  dayLocations,
  hospitalPhones,
  KEPT_EITHER_WAY,
  NOT_TYPED,
  relativePath,
  SCRIPT_TEXT_PROPS,
  TYPED_TEXT_PROPS,
  typedContacts,
  typedPlaces,
  whoGets,
  type CopyChoice,
} from './departmentCopy';
import { isFolderFile } from './folder';
import { cameraBody } from './planCamera';
import { RECORD_TYPES, type Props, type RecordType, type SbdRecord } from './record';

// What a department's copy holds (D.1): every record type and every prop in the table, held to the assistant's table
// (which assistantView.test.ts holds to the code), so a prop added anywhere fails here until its place in a copy is
// decided; and the call sheet's print rule for contacts, with the switch that leaves them all out.

const record = (id: string, type: RecordType, parentId: string | null, props: Props = {}, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'local',
  createdAt: '2026-12-07T10:00:00.000Z',
  updatedAt: '2026-12-07T10:00:00.000Z',
});

const recordsOf = (list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));

const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };

/** Harbor Lights: Mara (wardrobe) and Rosa (cast) on day 1, Teo (camera) on day 2. */
function harbor(extra: SbdRecord[] = []): Record<string, SbdRecord> {
  return recordsOf([
    record('p', 'project', null, { title: 'Harbor Lights', company: { name: 'Harbor Films', phone: '555-0110', email: 'office@harbor.example', address: '1 Dock Road', website: 'harbor.example' } }),
    record('mara', 'person', 'p', { name: 'Mara Vale', departments: ['wardrobe'], phone: '555-0101', email: 'mara@harbor.example', notes: 'Size M', custom: { Agent: 'Lou' } }),
    record('rosa', 'person', 'p', { name: 'Rosa Diaz', departments: ['cast'], phone: '555-0103' }),
    record('teo', 'person', 'p', { name: 'Teo Park', departments: ['camera'], phone: '555-0102', contact_on_sheet: true }),
    record('d1', 'shoot_day', 'p', { date: '2026-12-14', people_ids: ['mara', 'rosa'] }),
    record('d2', 'shoot_day', 'p', { date: '2026-12-15', people_ids: ['teo'] }),
    record('cs2', 'callsheet', 'd2', {}),
    record('i2', 'media', 'cs2', { kind: 'pdf', issue_version: 1 }),
    record('cs1', 'callsheet', 'd1', {}),
    record('i1', 'media', 'cs1', { kind: 'pdf', issue_version: 1 }),
    record('loc', 'location', 'p', {
      name: 'Pier 9',
      address: '9 Harbor Walk',
      parking: 'Lot B',
      contact_name: 'Lou',
      contact_phone: '555-0104',
      contact_email: 'lou@harbor.example',
      custom: { Gate: '4417' },
      hospital_name: 'Bay General',
      hospital_phone: '555-0111',
      hospital_address: '3 Bay Road',
    }),
    record('loc2', 'location', 'p', { name: 'Boat shed', address: '2 Slip Lane', contact_name: 'Ida', contact_phone: '555-0105' }),
    // Day 1 shoots at Pier 9 (by the scene's location), day 2 at the boat shed (by the frame's own).
    record('sc9', 'scene', 'p', { number: '9', location_id: 'loc' }),
    record('f1', 'shot', 'sc9', { number: '9A', shoot_day_id: 'd1' }),
    record('f2', 'shot', 'sc9', { number: '9B', shoot_day_id: 'd2', location_id: 'loc2' }),
    ...extra,
  ]);
}

const byId = (contents: ReturnType<typeof copyContents>) => new Map(contents.records.map((r) => [r.id, r]));

describe('the copy table (D.1)', () => {
  it('has every record type, each shared, a department’s or never', () => {
    expect(Object.keys(COPY_TYPES).sort()).toEqual([...RECORD_TYPES].sort());
    for (const type of RECORD_TYPES) {
      const rule = COPY_TYPES[type];
      expect(['shared', 'department', 'never'], type).toContain(rule.class);
      if (rule.class === 'department') expect(rule.departmentBy, type).toBeDefined();
    }
    expect(Object.entries(COPY_TYPES).map(([type, rule]) => `${type}:${rule.class}`)).toEqual([
      'project:shared',
      'scene:shared',
      'shot:shared',
      'setup:shared',
      'note:shared',
      'character:shared',
      'stroke:shared',
      'media:shared',
      'location:shared',
      'person:shared',
      'department:department',
      'gear_item:department',
      'shoot_day:shared',
      'callsheet:shared',
      'plan:shared',
      'plan_item:shared',
      'board:department',
      'board_item:department',
      'design:never',
      'comment:never',
      'suggestion:never',
      'availability:shared',
      'settings_preset:shared',
      // D.7 part 2a: by its sharing (goingFolders), never by D.1's shared rule alone.
      'folder:shared',
    ]);
  });

  it('names in a view-only rule only props its type has (round 4)', () => {
    for (const type of RECORD_TYPES) {
      const rule = COPY_TYPES[type];
      for (const prop of Object.keys(rule.viewOnlyProps ?? {})) expect(Object.hasOwn(rule.props, prop), `${type}.${prop}`).toBe(true);
    }
    expect(Object.keys(COPY_TYPES.gear_item.viewOnlyProps ?? {}).sort()).toEqual(['day_rate', 'notes', 'owner']);
  });

  it('has every prop of every record type, the same props the assistant’s table decides', () => {
    for (const type of RECORD_TYPES) {
      const assistant = [...Object.keys(ASSISTANT_PROPS[type].given), ...Object.keys(ASSISTANT_PROPS[type].leftOut)].sort();
      expect(Object.keys(COPY_TYPES[type].props).sort(), type).toEqual(assistant);
    }
  });

  // D.3a: availability's list named `person_id`, `date` and `dates`, which no stretch has. assistantView.test.ts reads the
  // source for `props.x` and checks each name against every type's props at once, so `from`, `to`, `state` and `note`
  // (destructured, and each another type's prop too) passed. This reads a new record as the app's own edit makes it,
  // and checks its props against its own type's list in both tables.
  it('decides, for its own type, every prop the app’s own edits write on a new record', () => {
    const p = record('p', 'project', null);
    const robin = record('robin', 'person', 'p', { name: 'Robin Vale' });
    const records = recordsOf([p, robin]);
    const made = [
      ...addStretch(records, 'robin', '2026-12-01', '2026-12-03', 'Away'),
      newGearItem(records, 'p'),
      ...departmentAssistantChange(records, 'p', 'wardrobe', false),
    ];
    expect(made.map((change) => (change.kind === 'create' ? change.record.type : change.kind))).toEqual(['availability', 'gear_item', 'department']);
    for (const change of made) {
      if (change.kind !== 'create') continue;
      const { type, props } = change.record;
      const assistant = [...Object.keys(ASSISTANT_PROPS[type].given), ...Object.keys(ASSISTANT_PROPS[type].leftOut)];
      for (const prop of Object.keys(props ?? {})) {
        expect(Object.hasOwn(COPY_TYPES[type].props, prop), `${type}.${prop} in the copy's table`).toBe(true);
        expect(assistant, `${type}.${prop} in the assistant's table`).toContain(prop);
      }
    }
  });

  it('lists every prop that holds contact details, and every prop that holds dialogue or action', () => {
    expect(CONTACT_PROPS).toEqual({
      'project.company': 'company',
      'project.client': 'left_out',
      'shot.custom': 'contact_switch',
      'location.contact_name': 'contact_location',
      'location.contact_phone': 'contact_location',
      'location.contact_email': 'left_out',
      'location.custom': 'contact_switch',
      // Public, and printed in every call sheet's safety box: they always go.
      'location.hospital_address': 'contact_public',
      'location.hospital_phone': 'contact_public',
      'person.phone': 'contact_print',
      'person.email': 'contact_print',
      'person.notes': 'contact_print',
      'person.custom': 'contact_print',
    });
    expect(SCRIPT_TEXT_PROPS).toEqual(['shot.action', 'shot.dialogue']);
    // The client's contact is never in a partial copy: no call sheet prints it.
    expect(COPY_TYPES.project.props.client).toBe('left_out');
  });
});

describe('contacts by the call sheet’s print rule (decision 2)', () => {
  it('gives a phone and an email to someone on a day with the copy’s department who prints on sheets', () => {
    const copy = byId(copyContents(harbor(), 'p', WARDROBE));
    expect(copy.get('mara')?.props).toMatchObject({ phone: '555-0101', email: 'mara@harbor.example', notes: 'Size M', custom: { Agent: 'Lou' } });
  });

  it('gives none to someone only on days without the copy’s departments', () => {
    const copy = byId(copyContents(harbor(), 'p', WARDROBE));
    expect(copy.get('teo')?.props).toEqual({ name: 'Teo Park', departments: ['camera'], contact_on_sheet: true });
    // A camera copy is the other way round: Teo's day, not Mara's.
    const camera = byId(copyContents(harbor(), 'p', { ...WARDROBE, departments: ['camera'] }));
    expect(camera.get('teo')?.props.phone).toBe('555-0102');
    expect(camera.get('mara')?.props.phone).toBeUndefined();
  });

  it('gives none to someone on the day whose record doesn’t print on sheets: cast by default, or contact_on_sheet false', () => {
    const copy = byId(copyContents(harbor(), 'p', WARDROBE));
    expect(copy.get('rosa')?.props.phone).toBeUndefined();
    const off = harbor([record('mara', 'person', 'p', { name: 'Mara Vale', departments: ['wardrobe'], phone: '555-0101', contact_on_sheet: false })]);
    expect(byId(copyContents(off, 'p', WARDROBE)).get('mara')?.props.phone).toBeUndefined();
    const on = harbor([record('rosa', 'person', 'p', { name: 'Rosa Diaz', departments: ['cast'], phone: '555-0103', contact_on_sheet: true })]);
    expect(byId(copyContents(on, 'p', WARDROBE)).get('rosa')?.props.phone).toBe('555-0103');
  });

  it('reads a day with no list of people as everyone on it, as the call sheet does', () => {
    const open = harbor([record('d2', 'shoot_day', 'p', { date: '2026-12-15' })]);
    const copy = byId(copyContents(open, 'p', WARDROBE));
    expect(copy.get('teo')?.props.phone).toBe('555-0102');
  });

  it('leaves every contact out with the switch, but keeps addresses and parking', () => {
    const contents = copyContents(harbor(), 'p', { ...WARDROBE, leaveOutContacts: true });
    const copy = byId(contents);
    expect(contents.contacts.size).toBe(0);
    for (const id of ['mara', 'rosa', 'teo']) {
      for (const prop of ['phone', 'email', 'notes', 'custom']) expect(copy.get(id)?.props[prop], `${id}.${prop}`).toBeUndefined();
    }
    expect(copy.get('loc')?.props).toEqual({ name: 'Pier 9', address: '9 Harbor Walk', parking: 'Lot B', hospital_name: 'Bay General', hospital_phone: '555-0111', hospital_address: '3 Bay Road' });
    expect(copy.get('p')?.props.company).toEqual({ name: 'Harbor Films' });
    expect(contents.locationContacts.size).toBe(0);
    // An issued sheet prints its day's phones: none goes with the switch.
    expect(copy.has('i1')).toBe(false);
    expect(contents.issuedSheets).toBe(0);
  });

  it('keeps a location’s contact name and phone only for the copy’s days’ locations, never its email, and the company only by its allow-list', () => {
    const contents = copyContents(harbor(), 'p', WARDROBE);
    const copy = byId(contents);
    // Pier 9 is on a wardrobe day: its contact as the sheet prints it, never its email; its own fields stay (no switch).
    expect(copy.get('loc')?.props).toMatchObject({ contact_name: 'Lou', contact_phone: '555-0104', custom: { Gate: '4417' } });
    expect(copy.get('loc')?.props.contact_email).toBeUndefined();
    // The boat shed is only on Teo's (camera) day: no contact.
    expect(copy.get('loc2')?.props).toEqual({ name: 'Boat shed', address: '2 Slip Lane' });
    expect([...contents.locationContacts]).toEqual(['loc']);
    // The company: its name, never its address, phone, email or website, nor a key the list doesn't name.
    const withLogo = harbor([
      record('p', 'project', null, {
        company: { name: 'Harbor Films', profile_id: 'c1', logo_id: 'logo', logo_source: 'x', brand_colors: ['#112233'], brand_fonts: [], phone: '555-0110', email: 'office@harbor.example', address: '1 Dock Road', website: 'harbor.example', later: 'y' },
      }),
    ]);
    expect(byId(copyContents(withLogo, 'p', WARDROBE)).get('p')?.props.company).toEqual({
      name: 'Harbor Films',
      profile_id: 'c1',
      logo_id: 'logo',
      logo_source: 'x',
      brand_colors: ['#112233'],
      brand_fonts: [],
    });
  });

  it('keeps a shoot day’s own notes only on the copy’s days (round 3, F8)', () => {
    const notes = harbor([
      record('d1', 'shoot_day', 'p', { date: '2026-12-14', people_ids: ['mara', 'rosa'], notes: 'Rain cover' }),
      record('d2', 'shoot_day', 'p', { date: '2026-12-15', people_ids: ['teo'], notes: 'Camera test', call_time: '07:00' }),
    ]);
    const copy = byId(copyContents(notes, 'p', WARDROBE));
    expect(copy.get('d1')?.props.notes).toBe('Rain cover');
    expect(copy.get('d2')?.props).toEqual({ date: '2026-12-15', people_ids: ['teo'], call_time: '07:00' });
  });

  it('counts only what goes: an eligible person or a day’s location with nothing set isn’t a contact (round 3, F2)', () => {
    const bare = harbor([
      record('mara', 'person', 'p', { name: 'Mara Vale', departments: ['wardrobe'] }),
      record('loc', 'location', 'p', { name: 'Pier 9', contact_name: '', contact_phone: '' }),
    ]);
    const contents = copyContents(bare, 'p', WARDROBE);
    expect(contents.contacts.size).toBe(0);
    expect(contents.locationContacts.size).toBe(0);
    // Pier 9 is a wardrobe day's location all the same.
    expect(dayLocations(bare, 'p', contents.days, false).has('loc')).toBe(true);
    expect(contents.ownFields.size).toBe(0);
    expect(contents.places.size).toBe(0);
    // With them set, each is counted: Mara, Pier 9's contact, and its own fields.
    const full = copyContents(harbor(), 'p', WARDROBE);
    expect([...full.contacts]).toEqual(['mara']);
    expect([...full.locationContacts]).toEqual(['loc']);
    expect([...full.ownFields]).toEqual(['loc']);
    expect(copyContents(harbor(), 'p', { ...WARDROBE, leaveOutContacts: true }).ownFields.size).toBe(0);
  });

  it('reads an own-fields object with nothing in it as unset (round 4)', () => {
    const empty = harbor([
      record('sc', 'scene', 'p', { number: '1' }),
      record('s1', 'shot', 'sc', { number: '1A', custom: {} }),
      record('s2', 'shot', 'sc', { number: '1B', custom: { Owner: '' } }),
      record('s3', 'shot', 'sc', { number: '1C', custom: { Owner: 'Ida' } }),
      record('loc', 'location', 'p', { name: 'Pier 9', custom: { Gate: '' } }),
    ]);
    expect([...copyContents(empty, 'p', WARDROBE).ownFields]).toEqual(['s3']);
  });

  it('keeps a call sheet’s own notes only on the copy’s days', () => {
    const notes = harbor([
      record('cs1', 'callsheet', 'd1', { notes: 'Layers', safety_notes: 'Tide at 6', department_calls: { wardrobe: '05:30' } }),
      record('cs2', 'callsheet', 'd2', { notes: 'Camera prep', safety_notes: 'Ropes', department_calls: { camera: '06:00' } }),
    ]);
    const copy = byId(copyContents(notes, 'p', WARDROBE));
    expect(copy.get('cs1')?.props).toEqual({ notes: 'Layers', safety_notes: 'Tide at 6', department_calls: { wardrobe: '05:30' } });
    expect(copy.get('cs2')?.props).toEqual({ department_calls: { camera: '06:00' } });
  });

  it('carries an issued call sheet only for a day with the copy’s department', () => {
    const contents = copyContents(harbor(), 'p', WARDROBE);
    const copy = byId(contents);
    expect(copy.has('i1')).toBe(true);
    expect(copy.has('i2')).toBe(false);
    // The day and its sheet themselves are the schedule: both days go.
    for (const id of ['d1', 'd2', 'cs1', 'cs2']) expect(copy.has(id), id).toBe(true);
    expect(contents.issuedSheets).toBe(1);
  });
});

describe('what a copy holds', () => {
  const extra = [
    record('sc', 'scene', 'p', { number: '1', heading: 'EXT. PIER – NIGHT', department_approvals: { wardrobe: [], camera: [] } }),
    record('s1', 'shot', 'sc', { number: '1A', action: 'Mara turns.', dialogue: 'Not tonight.', department_status: { wardrobe: { done: true }, camera: { working: true } }, later_prop: 'x' }),
    record('st', 'stroke', 's1', { tool: 'pen' }),
    record('s2', 'shot', 'sc', { number: '1B' }, '2026-12-07T11:00:00.000Z'),
    record('pic', 'media', 's2', { kind: 'image' }),
    record('coat', 'gear_item', 'p', { name: 'Rain coat', department: 'wardrobe' }),
    record('cam', 'gear_item', 'p', { name: 'Alexa', department: 'camera' }),
    record('cable', 'gear_item', 'p', { name: 'Stinger' }),
    record('wb', 'board', 'p', { department: 'wardrobe' }),
    record('wbi', 'board_item', 'wb', { kind: 'sticky', text: 'Layers' }),
    record('free', 'board', 'p', { department: null, name: 'Mood' }),
    record('cb', 'board', 'p', { department: 'camera' }),
    record('cbi', 'board_item', 'cb', { kind: 'sticky', text: 'Lens list' }),
    record('freei', 'board_item', 'free', { kind: 'sticky' }),
    record('script', 'media', 'p', { kind: 'script' }),
    record('asset', 'media', 'loc', { kind: 'pdf' }),
    record('photo', 'media', 'loc', { kind: 'image' }),
    record('sug', 'suggestion', 'p', { kind: 'update' }),
    record('pre', 'settings_preset', 'p', { name: 'Night', settings: {} }),
    record('stray', 'scene', 'nowhere', {}),
  ];

  it('takes the shared basics, the department’s own records, and nothing in the Trash, under it, or outside the project', () => {
    const contents = copyContents(harbor(extra), 'p', WARDROBE);
    const ids = contents.records.map((r) => r.id).sort();
    expect(ids).toEqual(
      ['p', 'mara', 'rosa', 'teo', 'd1', 'd2', 'cs1', 'cs2', 'i1', 'loc', 'loc2', 'sc9', 'f1', 'f2', 'sc', 's1', 'st', 'coat', 'cam', 'cable', 'wb', 'wbi', 'photo', 'pre'].sort(),
    );
    expect([...contents.own].sort()).toEqual(['coat', 'wb', 'wbi']);
    // Another department's gear goes as view only (round 2's ruling), and so does gear with no department (Kevin, Dec 8,
    // overruling D.1's "shared"); another department's board doesn't.
    expect([...contents.viewOnly].sort()).toEqual(['cable', 'cam']);
    // Parents before children.
    const at = (id: string) => contents.records.findIndex((r) => r.id === id);
    expect(at('p')).toBeLessThan(at('sc'));
    expect(at('sc')).toBeLessThan(at('s1'));
    expect(at('s1')).toBeLessThan(at('st'));
  });

  it('keeps only the copy’s departments’ entries, leaves out a prop it doesn’t know, and dialogue and action with the switch', () => {
    const copy = byId(copyContents(harbor(extra), 'p', { ...WARDROBE, leaveOutText: true }));
    expect(copy.get('s1')?.props).toEqual({ number: '1A', department_status: { wardrobe: { done: true } } });
    expect(copy.get('sc')?.props).toEqual({ number: '1', heading: 'EXT. PIER – NIGHT', department_approvals: { wardrobe: [] } });
    const withText = byId(copyContents(harbor(extra), 'p', WARDROBE));
    expect(withText.get('s1')?.props).toMatchObject({ action: 'Mara turns.', dialogue: 'Not tonight.' });
  });

  it('takes each department picked as its own, and gear with no department of its own as view only', () => {
    const contents = copyContents(harbor(extra), 'p', { ...WARDROBE, departments: ['wardrobe', 'camera'] });
    expect([...contents.own].sort()).toEqual(['cam', 'cb', 'cbi', 'coat', 'wb', 'wbi']);
    expect(byId(contents).get('s1')?.props.department_status).toEqual({ wardrobe: { done: true }, camera: { working: true } });
    expect(contents.viewOnly.has('cable')).toBe(true);
  });
});

describe('media in a copy (round 2: L3, L4)', () => {
  const extra = [
    record('sc', 'scene', 'p', { number: '1' }),
    record('s1', 'shot', 'sc', { number: '1A', media_id: 'pic' }),
    record('pic', 'media', 's1', { kind: 'image', file: 'a'.repeat(64), source_name: 'pier.jpg', source_path: 'C:/Users/robin/Pictures/pier.jpg' }),
    record('vid', 'media', 's1', { kind: 'video', source_name: 'take3.mov', source_path: '/Users/robin/Movies/take3.mov', url: 'https://cloud.example/take3' }),
    record('scout', 'media', 'loc', { kind: 'image', taken_at: '2026-12-01T16:00:00', taken_offset: '-05:00', gps_latitude: 41.88, gps_longitude: -87.62 }),
    record('link', 'media', 'p', { kind: 'link', url: 'https://example.com' }),
    record('later', 'media', 's1', { kind: 'model3d' }),
    record('nokind', 'media', 's1', {}),
    record('pdfOnShot', 'media', 's1', { kind: 'pdf' }),
  ];

  it('takes pictures and videos only, never a file’s path on the computer it came from nor a video’s cloud link', () => {
    const copy = byId(copyContents(harbor(extra), 'p', WARDROBE));
    for (const id of ['link', 'later', 'nokind', 'pdfOnShot']) expect(copy.has(id), id).toBe(false);
    expect(copy.get('pic')?.props).toEqual({ kind: 'image', file: 'a'.repeat(64), source_name: 'pier.jpg' });
    expect(copy.get('vid')?.props).toEqual({ kind: 'video', source_name: 'take3.mov' });
  });

  it('keeps a scout photo’s place and time, but not with the contacts switch', () => {
    expect(byId(copyContents(harbor(extra), 'p', WARDROBE)).get('scout')?.props).toMatchObject({ taken_at: '2026-12-01T16:00:00', gps_latitude: 41.88, gps_longitude: -87.62 });
    expect(byId(copyContents(harbor(extra), 'p', { ...WARDROBE, leaveOutContacts: true })).get('scout')?.props).toEqual({ kind: 'image', taken_offset: '-05:00' });
  });
});

describe('the company, rebuilt (round 3, F4)', () => {
  it('takes each kept value as its reader reads it: text as text, brand colours and fonts cleaned', () => {
    const records = harbor([
      record('p', 'project', null, {
        company: {
          name: 'Harbor Films',
          profile_id: 'c1',
          logo_id: 42,
          logo_source: 'x',
          brand_colors: ['#112233', 'red', '#112233'],
          brand_fonts: ['Inter Tight', { family: 'Grotesk', path: 'C:/Users/robin/Fonts/Grotesk.ttf' }],
        },
      }),
    ]);
    expect(byId(copyContents(records, 'p', WARDROBE)).get('p')?.props.company).toEqual({
      name: 'Harbor Films',
      profile_id: 'c1',
      logo_source: 'x',
      brand_colors: ['#112233'],
      brand_fonts: ['Inter Tight'],
    });
  });
});

describe('a file’s path (round 3, F5)', () => {
  it('is kept only relative to the project', () => {
    for (const kept of ['take3.mov', 'Media/take3.mov', 'Media\\take3.mov']) expect(relativePath(kept), kept).toBe(true);
    for (const out of ['', '/Users/robin/take3.mov', '\\\\server\\share\\take3.mov', 'C:/Users/robin/take3.mov', 'c:take3.mov', '../take3.mov', 'Media/../../x.mov', '~/take3.mov', 'file:///x.mov']) {
      expect(relativePath(out), out).toBe(false);
    }
    // Round 4: space at either end, a colon in any segment, a control or a bidi character.
    const BIDI = String.fromCharCode(0x202e);
    const BELL = String.fromCharCode(7);
    const ISOLATE = String.fromCharCode(0x2066);
    for (const out of [' Media/a.mov', 'Media/a.mov ', 'Media/a:b.mov', 'a.mov:stream', 'Media/x:/a.mov', `Media/${BIDI}vom.a`, `Media/a${BELL}.mov`, `${ISOLATE}a.mov`, 'a.mov\n']) {
      expect(relativePath(out), JSON.stringify(out)).toBe(false);
    }
  });

  it('keeps a video’s relative path, leaves out an absolute one and counts the video to relink', () => {
    const records = harbor([
      record('sc', 'scene', 'p', { number: '1' }),
      record('s1', 'shot', 'sc', { number: '1A' }),
      record('near', 'media', 's1', { kind: 'video', source_name: 'a.mov', source_path: 'Media/a.mov' }),
      record('far', 'media', 's1', { kind: 'video', source_name: 'b.mov', source_path: 'D:/Rushes/b.mov' }),
    ]);
    const contents = copyContents(records, 'p', WARDROBE);
    const copy = byId(contents);
    expect(copy.get('near')?.props).toEqual({ kind: 'video', source_name: 'a.mov', source_path: 'Media/a.mov' });
    expect(copy.get('far')?.props).toEqual({ kind: 'video', source_name: 'b.mov' });
    expect(contents.videosWithoutPath).toBe(1);
  });
});

describe('another department’s gear (round 2, M3)', () => {
  it('goes without what it costs, who owns it or its notes (round 3, F3)', () => {
    const records = harbor([
      record('cam', 'gear_item', 'p', {
        name: 'Alexa Mini',
        department: 'camera',
        quantity: 1,
        source: 'rented',
        owner: 'Lou Rentals',
        day_rate: 450,
        notes: 'Insurance 4417',
        kind: 'camera_body',
        sensor_width_mm: 28.25,
        sensor_height_mm: 18.17,
        camera_letter: 'A',
      }),
      record('coat', 'gear_item', 'p', { name: 'Rain coat', department: 'wardrobe', day_rate: 20, owner: 'Rosa', notes: 'Size M' }),
    ]);
    const copy = byId(copyContents(records, 'p', WARDROBE));
    expect(copy.get('cam')?.props).toEqual({ name: 'Alexa Mini', department: 'camera', quantity: 1, source: 'rented', kind: 'camera_body', sensor_width_mm: 28.25, sensor_height_mm: 18.17, camera_letter: 'A' });
    // The copy's own gear keeps all of it.
    expect(copy.get('coat')?.props).toEqual({ name: 'Rain coat', department: 'wardrobe', day_rate: 20, owner: 'Rosa', notes: 'Size M' });
  });

  it('goes as view only, so a plan camera in a wardrobe copy reads the body it names, never another', () => {
    const records = harbor([
      record('bodyA', 'gear_item', 'p', { name: 'Alexa Mini', kind: 'camera_body', department: 'camera', sensor_width_mm: 28.25, sensor_height_mm: 18.17 }),
      record('bodyB', 'gear_item', 'p', { name: 'Phone', kind: 'camera_body', sensor_width_mm: 36, sensor_height_mm: 24 }, null),
      record('sc', 'scene', 'p', { number: '1' }),
      record('su', 'setup', 'sc', { name: '' }),
      record('pl', 'plan', 'su', { kind: 'setup' }),
      record('camA', 'plan_item', 'pl', { kind: 'camera', x: 0, y: 0, width: 60, height: 40, rotation: 0, body_id: 'bodyA' }),
    ]);
    // B sorts first, so a copy without A would fall back to B (cameraBody's default body).
    records.bodyB = { ...records.bodyB, sortKey: '0' } as SbdRecord;
    const contents = copyContents(records, 'p', WARDROBE);
    const copy = Object.fromEntries(contents.records.map((r) => [r.id, r]));
    const camera = copy.camA;
    if (!camera) throw new Error('the plan camera is in the copy');
    const body = cameraBody(copy, camera);
    expect(body?.record.id).toBe('bodyA');
    expect(body?.isDefault).toBe(false);
    expect(body?.fields.sensorWidthMm).toBe(28.25);
    expect(contents.viewOnly.has('bodyA')).toBe(true);
    expect(contents.own.has('bodyA')).toBe(false);
  });
});

describe('gear with no department (Kevin, Dec 8: goes as another department’s does)', () => {
  it('goes as view only, without its day rate, owner and notes; the copy’s own gear keeps them', () => {
    const records = harbor([
      record('cable', 'gear_item', 'p', { name: 'Stinger', quantity: 4, source: 'rented', owner: 'Lou Rentals', day_rate: 12, notes: 'Return by Friday' }),
      record('blank', 'gear_item', 'p', { name: 'Apple box', department: '', day_rate: 3, owner: 'Ida', notes: 'Full set' }),
      record('coat', 'gear_item', 'p', { name: 'Rain coat', department: 'wardrobe', day_rate: 20, owner: 'Rosa', notes: 'Size M' }),
    ]);
    const contents = copyContents(records, 'p', WARDROBE);
    const copy = byId(contents);
    expect(copy.get('cable')?.props).toEqual({ name: 'Stinger', quantity: 4, source: 'rented' });
    expect(copy.get('blank')?.props).toEqual({ name: 'Apple box', department: '' });
    expect(contents.viewOnly.has('cable')).toBe(true);
    expect(contents.viewOnly.has('blank')).toBe(true);
    expect(contents.own.has('cable')).toBe(false);
    expect(copy.get('coat')?.props).toEqual({ name: 'Rain coat', department: 'wardrobe', day_rate: 20, owner: 'Rosa', notes: 'Size M' });
    expect(COPY_TYPES.gear_item.noDepartment).toBe('view_only');
  });
});

describe('“Let the assistant read contact details” (Kevin, Dec 8: never travels)', () => {
  it('is left out of every copy, so the copy reads it off whatever the project has', () => {
    const records = harbor([record('p', 'project', null, { title: 'Harbor Lights', assistant_contact_details: true })]);
    expect(contactDetailsAllowed(records, 'p')).toBe(true);
    for (const leaveOutContacts of [false, true]) {
      const copy = Object.fromEntries(copyContents(records, 'p', { ...WARDROBE, leaveOutContacts }).records.map((r) => [r.id, r]));
      expect(Object.hasOwn(copy.p?.props ?? {}, 'assistant_contact_details')).toBe(false);
      expect(contactDetailsAllowed(copy, 'p')).toBe(false);
    }
    expect(COPY_TYPES.project.props.assistant_contact_details).toBe('left_out');
  });
});

describe('contacts typed in text that goes as typed (Kevin, Dec 8)', () => {
  const NO_CONTACTS: CopyChoice = { ...WARDROBE, leaveOutContacts: true };
  const PHONE = '+1 555 0142';
  const EMAIL = 'gate@harbor.example';
  /** Each text found as [type, id, prop, name], in the copy's order. */
  const texts = (found: ReturnType<typeof typedContacts>) => found.map((r) => [r.type, r.id, r.prop, r.name]);

  it('puts every prop a copy keeps either way on one list: typed text (checked) or not typed, with why', () => {
    const kept = Object.entries(COPY_TYPES).flatMap(([type, rule]) =>
      Object.entries(rule.props)
        .filter(([, how]) => KEPT_EITHER_WAY.has(how))
        .map(([prop]) => `${type}.${prop}`),
    );
    // A prop on neither list fails here, so a new one is decided before it ships (it would be checked whole meanwhile).
    for (const name of kept) expect(Object.hasOwn(TYPED_TEXT_PROPS, name) !== Object.hasOwn(NOT_TYPED, name), name).toBe(true);
    // And neither list names a prop the copy doesn't keep either way.
    for (const name of [...Object.keys(TYPED_TEXT_PROPS), ...Object.keys(NOT_TYPED)]) expect(kept, name).toContain(name);
    // The ones the review found, typed: links, file names, the map's name of a place, a department's name, a preset's
    // own workspaces' names, the watermark's text.
    for (const name of ['board_item.url', 'board_item.source_name', 'media.source_name', 'location.map_name', 'department.name']) {
      expect(TYPED_TEXT_PROPS[name], name).toBe('all');
    }
    // Round 4: a preset's settings read whole; the watermark and the company by every key but those read by shape.
    expect(TYPED_TEXT_PROPS['settings_preset.settings']).toBe('all');
    expect(TYPED_TEXT_PROPS['project.watermark']).toEqual({ shaped: { position: 'choice', applies_to: 'choice' } });
    expect(TYPED_TEXT_PROPS['project.company']).toEqual({ shaped: { profile_id: 'id', logo_id: 'id', brand_colors: 'look' } });
    // Every reason but the hospital's has a shape, or reads its strings anyway (null).
    for (const reason of new Set(Object.values(NOT_TYPED))) expect(reason === 'hospital' || Object.hasOwn(SHAPES, reason), reason).toBe(true);
    // A contact prop the switch takes out (or that never goes) is on neither list: with the switch off it goes as a
    // contact, and its own line says so. The company is read by every key but its ids and colours; the nearest hospital's
    // address and phone always go, and are said on their own (hospitalPhones).
    for (const [name, how] of Object.entries(CONTACT_PROPS)) {
      if (how === 'company') expect(TYPED_TEXT_PROPS[name], name).toEqual({ shaped: { profile_id: 'id', logo_id: 'id', brand_colors: 'look' } });
      else if (how === 'contact_public') expect(NOT_TYPED[name], name).toBe('hospital');
      else expect(Object.hasOwn(TYPED_TEXT_PROPS, name) || Object.hasOwn(NOT_TYPED, name), name).toBe(false);
    }
  });

  it('never takes an id, a date or an ISO time for a phone', () => {
    for (const text of [
      '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b',
      '12345678-1234-4123-8123-123456789012',
      '2026-12-14',
      '14/12/2026',
      '2026-12-07T10:00:00.000Z',
      '2026-12-07T10:00:00-05:00',
      'Shoot 2026-12-14 06:30, wrap 18:30',
    ]) {
      expect(holdsPhoneOrEmail(text), text).toBe(false);
    }
    expect(holdsPhoneOrEmail(`Gate ${PHONE}`)).toBe(true);
    expect(holdsPhoneOrEmail(`Keys: ${EMAIL}`)).toBe(true);
  });

  it('names a location whose notes hold a phone and one whose notes hold an email, never one with neither, and never the value', () => {
    const records = harbor([
      record('pier', 'location', 'p', { name: 'Harbor Pier', notes: `Gate guard ${PHONE} after dark` }),
      record('mill', 'location', 'p', { name: 'Old Mill', notes: `Keys: ${EMAIL}` }),
      record('shed', 'location', 'p', { name: 'Net shed', notes: 'Low ceiling, 2.4 m. Shoot on 2026-12-14 at 06:30, ISO 800 1600 3200.' }),
    ]);
    const found = typedContacts(records, 'p', NO_CONTACTS);
    // In the copy's order: by sort key, here the id.
    expect(found).toEqual([
      { type: 'location', id: 'mill', prop: 'notes', name: 'Old Mill' },
      { type: 'location', id: 'pier', prop: 'notes', name: 'Harbor Pier' },
    ]);
    const said = JSON.stringify(found);
    for (const value of [PHONE, '5550142', '555 0142', EMAIL, 'gate@']) expect(said).not.toContain(value);
    // The notes go as typed: the copy never disagrees with the project on what a note says.
    expect(byId(copyContents(records, 'p', NO_CONTACTS)).get('pier')?.props.notes).toBe(`Gate guard ${PHONE} after dark`);
  });

  it('counts texts, names each place once in the copy’s order, and only what goes', () => {
    const records = harbor([
      record('sc4', 'scene', 'p', { number: '4', name: 'Docks' }),
      record('f4', 'shot', 'sc4', { number: '4A', title: `Call ${PHONE} for the boat`, move: `Dolly guy ${EMAIL}` }),
      record('n4', 'note', 'f4', { text: `Ask ${EMAIL}` }),
      record('park', 'location', 'p', { name: 'Lot C', parking: `Text ${PHONE} on arrival` }),
      // Day 2 has no one from wardrobe: its notes don't go, so they aren't named.
      record('d2', 'shoot_day', 'p', { date: '2026-12-15', people_ids: ['teo'], notes: `Teo ${PHONE}` }),
      record('d1', 'shoot_day', 'p', { date: '2026-12-14', people_ids: ['mara', 'rosa'], notes: `Mara ${PHONE}` }),
      // Another department's gear goes without its notes, so they aren't named; the copy's own gear's notes are.
      record('cam', 'gear_item', 'p', { name: 'Alexa Mini', department: 'camera', notes: `Rental desk ${PHONE}` }),
      record('coat', 'gear_item', 'p', { name: 'Rain coat', department: 'wardrobe', notes: `Tailor ${EMAIL}` }),
      // A name that itself holds a contact is a text found, and is given without it.
      record('odd', 'location', 'p', { name: `Pier ${PHONE}`, notes: `Lou ${PHONE}` }),
    ]);
    const found = typedContacts(records, 'p', NO_CONTACTS);
    expect(texts(found).sort()).toEqual(
      [
        ['shot', 'f4', 'title', 'Frame 4A'],
        ['shot', 'f4', 'move', 'Frame 4A'],
        ['note', 'n4', 'text', 'Frame 4A'],
        ['location', 'park', 'parking', 'Lot C'],
        ['shoot_day', 'd1', 'notes', '2026-12-14'],
        ['gear_item', 'coat', 'notes', 'Rain coat'],
        ['location', 'odd', 'name', 'Pier'],
        ['location', 'odd', 'notes', 'Pier'],
      ].sort(),
    );
    expect(JSON.stringify(found)).not.toContain('0142');
    // Each place once, in the copy's order (parents first): the frame's two texts are one place, the note under it another.
    const places = typedPlaces(found).map((r) => r.id);
    expect(places).toEqual([...new Set(found.map((r) => r.id))]);
    expect(places.filter((id) => id === 'f4')).toHaveLength(1);
    expect(places.filter((id) => id === 'odd')).toHaveLength(1);
  });

  it('checks the watermark’s text, and names it as the watermark, apart from the project', () => {
    const records = harbor([
      record('p', 'project', null, { title: 'Harbor Lights', notes: `Office ${PHONE}`, watermark: { text: `Leaks: ${EMAIL} or ${PHONE}`, position: 'center', opacity: 0.35 } }),
    ]);
    const found = typedContacts(records, 'p', NO_CONTACTS);
    expect(texts(found)).toEqual([
      ['project', 'p', 'notes', 'Harbor Lights'],
      ['project', 'p', 'watermark', 'Watermark'],
    ]);
    expect(typedPlaces(found).map((r) => r.name)).toEqual(['Harbor Lights', 'Watermark']);
    expect(JSON.stringify(found)).not.toContain(EMAIL);
    // Its other values, as the app writes them, hold none; one out of shape is read too (round 4).
    const plain = harbor([record('p', 'project', null, { title: 'Harbor Lights', watermark: { text: 'DRAFT', position: 'center', opacity: 0.35, applies_to: ['pdf'] } })]);
    expect(typedContacts(plain, 'p', NO_CONTACTS)).toEqual([]);
    const odd = harbor([record('p', 'project', null, { title: 'Harbor Lights', watermark: { text: 'DRAFT', position: '5550142123', opacity: 0.35 } })]);
    expect(typedContacts(odd, 'p', NO_CONTACTS).map((r) => r.prop)).toEqual(['watermark']);
  });

  it('reads a board’s link and file name, a picture’s file name, a place’s map name, a department’s name and a preset’s own workspaces’ names', () => {
    const records = harbor([
      record('sc', 'scene', 'p', { number: '1' }),
      record('s1', 'shot', 'sc', { number: '1A' }),
      record('pic', 'media', 's1', { kind: 'image', source_name: `Call ${PHONE}.jpg`, file: '5550142123'.repeat(6) }),
      record('wb', 'board', 'p', { department: 'wardrobe', name: 'Looks' }),
      record('lnk', 'board_item', 'wb', { kind: 'link', url: 'https://wa.me/15550142123', title: 'Chat' }),
      record('ref', 'board_item', 'wb', { kind: 'picture', source_name: `${EMAIL}.png`, file: '5550142123'.repeat(6) }),
      record('map', 'location', 'p', { name: 'Yard', map_name: `Yard, ask ${EMAIL}` }),
      record('dep', 'department', 'p', { department: 'wardrobe', name: `Wardrobe ${PHONE}` }),
      record('pre', 'settings_preset', 'p', { name: 'Night', settings: { theme: 'dark', customWorkspaces: [{ id: '5550142123456', name: `Ida ${PHONE}`, layout: { id: '5550142123' } }] } }),
    ]);
    expect(texts(typedContacts(records, 'p', NO_CONTACTS)).sort()).toEqual(
      [
        ['media', 'pic', 'source_name', 'Frame 1A'],
        ['board_item', 'lnk', 'url', 'Looks'],
        ['board_item', 'ref', 'source_name', 'Looks'],
        ['location', 'map', 'map_name', 'Yard'],
        ['department', 'dep', 'name', 'Wardrobe'],
        ['settings_preset', 'pre', 'settings', 'Night'],
      ].sort(),
    );
    // A stored file's hash in its shape: never read. A preset's settings are read whole (round 4), ids and all.
    const quiet = harbor([
      record('sc', 'scene', 'p', { number: '1' }),
      record('s1', 'shot', 'sc', { number: '1A' }),
      record('pic', 'media', 's1', { kind: 'image', file: '5550142123'.repeat(6) }),
      record('pre', 'settings_preset', 'p', { name: 'Night', settings: { customWorkspaces: [{ id: 'w1', name: 'Mine', layout: { id: 'l1' } }] } }),
    ]);
    expect(typedContacts(quiet, 'p', NO_CONTACTS)).toEqual([]);
  });

  it('reads a department’s entry on a frame, but never its approvals’ fingerprints and times', () => {
    const records = harbor([
      record('sc', 'scene', 'p', { number: '1', department_approvals: { wardrobe: [{ name: 'Kevin', roles: ['dp'], at: '2026-12-07T10:00:00.000Z', basis: '3:5550142123456789' }] } }),
      record('s1', 'shot', 'sc', { number: '1A', department_status: { wardrobe: { working: true, note: `Fitter ${PHONE}` }, camera: { note: `Rental ${PHONE}` } } }),
    ]);
    expect(texts(typedContacts(records, 'p', NO_CONTACTS))).toEqual([['shot', 's1', 'department_status', 'Frame 1A']]);
  });

  it('leaves dialogue and action out of the list with that switch on, as they leave the copy', () => {
    const records = harbor([record('sc4', 'scene', 'p', { number: '4' }), record('f4', 'shot', 'sc4', { number: '4A', dialogue: `My number is ${PHONE}.` })]);
    expect(typedContacts(records, 'p', NO_CONTACTS).map((r) => r.id)).toEqual(['f4']);
    expect(typedContacts(records, 'p', { ...NO_CONTACTS, leaveOutText: true })).toEqual([]);
  });

  it('finds none in the Harbor Lights fixture, whose typed texts hold no phone or email', () => {
    expect(typedContacts(harbor(), 'p', NO_CONTACTS)).toEqual([]);
  });

  it('counts the locations whose nearest hospital’s phone goes, which it always does', () => {
    // Harbor Lights' Pier 9 has one; the boat shed none.
    for (const leaveOutContacts of [false, true]) expect(hospitalPhones(copyContents(harbor(), 'p', { ...WARDROBE, leaveOutContacts }))).toBe(1);
    const more = harbor([record('yard', 'location', 'p', { name: 'Yard', hospital_phone: '555-0112' }), record('lot', 'location', 'p', { name: 'Lot', hospital_phone: '  ' })]);
    expect(hospitalPhones(copyContents(more, 'p', NO_CONTACTS))).toBe(2);
  });
});

describe('a board’s pages and sections (D.1’s follow-up, Dec 8)', () => {
  it('keep their name, a page its format and background, in the copy’s own board; a name holding a phone is a text found', () => {
    const records = harbor([
      record('wb', 'board', 'p', { department: 'wardrobe', kind: 'deck', name: 'Looks' }),
      record('pg', 'board_item', 'wb', { kind: 'page', x: 0, y: 0, width: 210, height: 297, name: 'Act one', format: 'A4', background: '#112233', orientation: 'landscape' }),
      record('sec', 'board_item', 'wb', { kind: 'section', x: 0, y: 400, width: 600, height: 400, name: 'Coats, ask +1 555 0142' }),
    ]);
    const contents = copyContents(records, 'p', { ...WARDROBE, leaveOutContacts: true });
    expect(byId(contents).get('pg')?.props).toEqual({ kind: 'page', x: 0, y: 0, width: 210, height: 297, name: 'Act one', format: 'A4', background: '#112233', orientation: 'landscape' });
    expect(byId(contents).get('sec')?.props.name).toBe('Coats, ask +1 555 0142');
    expect(TYPED_TEXT_PROPS['board_item.name']).toBe('all');
    expect([NOT_TYPED['board_item.format'], NOT_TYPED['board_item.background']]).toEqual(['choice', 'look']);
    expect(typedContacts(records, 'p', { ...WARDROBE, leaveOutContacts: true }).map((r) => [r.id, r.prop, r.name])).toEqual([['sec', 'name', 'Coats, ask']]);
  });
});

describe('a board picture’s credit (Kevin, Dec 12)', () => {
  it('is kept in the copy as typed text: with contacts left out, one holding a phone or an email stays in the copy and is one of the texts the window names', () => {
    const records = harbor([
      record('wb', 'board', 'p', { department: 'wardrobe', name: 'Looks' }),
      record('ref', 'board_item', 'wb', { kind: 'picture', x: 0, y: 0, width: 400, height: 300, credit: 'Photo by Robin Vale on Unsplash' }),
      record('ask', 'board_item', 'wb', { kind: 'picture', x: 0, y: 400, width: 400, height: 300, credit: 'Robin Vale, +1 555 0142' }),
      record('mail', 'board_item', 'wb', { kind: 'picture', x: 0, y: 800, width: 400, height: 300, credit: 'robin@harbor.example' }),
    ]);
    for (const leaveOutContacts of [false, true]) {
      const contents = copyContents(records, 'p', { ...WARDROBE, leaveOutContacts });
      expect(byId(contents).get('ref')?.props.credit).toBe('Photo by Robin Vale on Unsplash');
      expect(byId(contents).get('ask')?.props.credit).toBe('Robin Vale, +1 555 0142');
      expect(byId(contents).get('mail')?.props.credit).toBe('robin@harbor.example');
    }
    expect(TYPED_TEXT_PROPS['board_item.credit']).toBe('all');
    expect(typedContacts(records, 'p', { ...WARDROBE, leaveOutContacts: true }).map((r) => [r.id, r.prop, r.name]).sort()).toEqual([
      ['ask', 'credit', 'Looks'],
      ['mail', 'credit', 'Looks'],
    ]);
  });

  it('is in the assistant’s table where the item’s other props are, not read as they aren’t', () => {
    expect(ASSISTANT_PROPS.board_item.leftOut.credit).toBe(ASSISTANT_PROPS.board_item.leftOut.title);
    expect(ASSISTANT_PROPS.board_item.given).not.toHaveProperty('credit');
  });
});

describe('strings kept as stored, read by shape (round 4: fail closed)', () => {
  const NO_CONTACTS: CopyChoice = { ...WARDROBE, leaveOutContacts: true };
  const PHONE = '+1 555 0142';
  const texts = (records: Record<string, SbdRecord>) => typedContacts(records, 'p', NO_CONTACTS).map((r) => [r.id, r.prop]);
  const UUID = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';

  it('never reads an id, a hash, a date, a time or a colour in its shape', () => {
    const records = harbor([
      record('sc', 'scene', 'p', { number: '1', location_id: '12345678-1234-4123-8123-123456789012', palette: ['#555014', '#123456'] }),
      record('s1', 'shot', 'sc', { number: '1A', shoot_day_id: UUID, gear_ids: [UUID, '55501421-2345-4123-8123-123456789012'] }),
      record('pic', 'media', 's1', { kind: 'image', file: '5550142123'.repeat(6), fingerprint: '3:5550142123456789abcdef', issued_at: '2026-12-07T10:00:00.000Z' }),
      record('d1', 'shoot_day', 'p', { date: '2026-12-14', call_time: '06:30', wrap_time: '18:30', people_ids: ['mara', 'rosa'] }),
      record('cs1', 'callsheet', 'd1', { department_calls: { wardrobe: '05:45' }, person_times: { mara: { call: '06:00', hmu: '05:30:00' } } }),
    ]);
    expect(texts(records)).toEqual([]);
    for (const [reason, text] of [['id', UUID], ['hash', 'ab12cd'], ['time', '2026-12-07T10:00:00-05:00'], ['time', '06:30'], ['look', '#112233']] as const) {
      expect(SHAPES[reason]?.(text), `${reason} ${text}`).toBe(true);
    }
  });

  it('reads a not-typed value out of its shape as typed text: an id, a hash, a time, a colour, a word of the app’s', () => {
    const records = harbor([
      record('sc', 'scene', 'p', { number: '1', location_id: `Lou ${PHONE}`, palette: [`call ${PHONE}`] }),
      record('s1', 'shot', 'sc', { number: '1A', size: `CU ${PHONE}` }),
      record('pic', 'media', 's1', { kind: 'image', file: `${PHONE}.jpg`, issued_at: `ask ${PHONE}` }),
    ]);
    expect(texts(records).sort()).toEqual(
      [
        ['sc', 'location_id'],
        ['sc', 'palette'],
        ['s1', 'size'],
        ['pic', 'file'],
        ['pic', 'issued_at'],
      ].sort(),
    );
  });

  it('reads every string key of the watermark and the company but those in their shape, and a preset’s settings whole', () => {
    const records = harbor([
      record('p', 'project', null, {
        title: 'Harbor Lights',
        watermark: { text: 'DRAFT', position: 'center', opacity: 0.35, label: `Leaks ${PHONE}` },
        company: { name: 'Harbor Films', profile_id: UUID, logo_id: UUID, brand_colors: ['#555014'], brand_fonts: [`Grotesk ${PHONE}`] },
      }),
      record('pre', 'settings_preset', 'p', { name: 'Night', settings: { theme: 'dark', planLayers: { note: `Gaffer ${PHONE}` } } }),
    ]);
    // In the props' stored order.
    expect(texts(records)).toEqual([
      ['p', 'watermark'],
      ['p', 'company'],
      ['pre', 'settings'],
    ]);
    // In their shape, the company's ids and colours are never read.
    const plain = harbor([record('p', 'project', null, { title: 'Harbor Lights', company: { name: 'Harbor Films', profile_id: UUID, brand_colors: ['#555014'] } })]);
    expect(texts(plain)).toEqual([]);
  });

  it('reads a number stored where text is expected as its decimal text', () => {
    const records = harbor([record('yard', 'location', 'p', { name: 'Yard', notes: 15550142123 }), record('lot', 'location', 'p', { name: 'Lot', notes: 12 })]);
    expect(texts(records)).toEqual([['yard', 'notes']]);
  });

  it('reads a sort key out of order.ts’s alphabet, never one in it', () => {
    const odd = { ...record('yard', 'location', 'p', { name: 'Yard' }), sortKey: `a ${PHONE}` };
    const fine = { ...record('lot', 'location', 'p', { name: 'Lot' }), sortKey: '5550142123' };
    expect(texts(harbor([odd, fine]))).toEqual([['yard', SORT_KEY_PROP]]);
  });

  it('counts a location whose hand-typed hospital address holds a phone or an email, with no hospital phone', () => {
    const records = harbor([
      record('yard', 'location', 'p', { name: 'Yard', hospital_address: '12 Bay Rd, ER desk 555-0111' }),
      record('lot', 'location', 'p', { name: 'Lot', hospital_address: 'Ask er@bay.example' }),
      record('shed', 'location', 'p', { name: 'Shed', hospital_address: '3 Bay Road' }),
    ]);
    // Harbor Lights' Pier 9 has a hospital phone; the yard and the lot by their addresses; the shed none.
    expect(hospitalPhones(copyContents(records, 'p', NO_CONTACTS))).toBe(3);
    // Said on the hospital's line, never as a typed text.
    expect(texts(records)).toEqual([]);
  });
});

describe('files and folders in a copy (D.7 part 2a)', () => {
  const at = '2026-12-11T10:00:00.000Z';
  const extra = [
    record('sc', 'scene', 'p', { number: '1' }),
    record('s1', 'shot', 'sc', { number: '1A' }),
    record('s2', 'shot', 'sc', { number: '1B' }, at),
    record('wroot', 'folder', 'p', { name: null, department: 'wardrobe' }),
    record('wfit', 'folder', 'wroot', { name: 'Fittings' }),
    record('croot', 'folder', 'p', { name: null, department: 'camera' }),
    record('ctest', 'folder', 'croot', { name: 'Lens tests' }),
    record('cdeep', 'folder', 'ctest', { name: 'Day 2' }),
    record('own', 'folder', 'p', { name: 'Permits' }),
    record('secret', 'folder', 'wroot', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['direction'] }),
    record('fit', 'media', 'p', { kind: 'pdf', file: 'b'.repeat(64), source_name: 'Fittings.pdf', folder_id: 'wfit', source_path: 'Fittings.pdf', url: 'https://example.com/x' }),
    record('look', 'media', 'p', { kind: 'link', url: 'https://example.com/lookbook', title: 'Lookbook', folder_id: 'cdeep', sharing: 'everybody' }),
    record('lens', 'media', 'p', { kind: 'pdf', source_name: 'Lens chart.pdf', folder_id: 'ctest' }),
    record('trashedOn', 'media', 's2', { kind: 'pdf', source_name: 'Old.pdf', folder_id: 'wfit' }),
    record('inSecret', 'media', 'p', { kind: 'pdf', source_name: 'Lead.pdf', folder_id: 'secret', sharing: 'everybody' }),
    record('recce', 'media', 's1', { kind: 'file', mime: 'image/heic', source_name: 'Recce.heic', folder_id: 'wfit', source_path: 'C:/Users/robin/Pictures/Recce.heic' }),
    record('coat', 'media', 's1', { kind: 'file', mime: 'image/jpeg', source_name: 'Coat.jpg', folder_id: 'wfit' }),
    record('pic', 'media', 's1', { kind: 'image', file: 'a'.repeat(64), folder_id: 'wfit', sharing: 'sensitive' }),
    record('script', 'media', 'p', { kind: 'script', source_name: 'Harbor Lights.fountain', folder_id: 'wfit', sharing: 'everybody' }),
  ];

  it('carries its own tree by name, another department’s folder on the path to something unnamed, and nothing held back', () => {
    const contents = copyContents(harbor(extra), 'p', WARDROBE);
    const copy = byId(contents);
    // Wardrobe's own root and folder, named; camera's folders only as the path to the Everybody link, unnamed; camera's root
    // keeps its department, which names it.
    expect(copy.get('wfit')?.props).toEqual({ name: 'Fittings' });
    expect(copy.get('wroot')?.props).toEqual({ name: null, department: 'wardrobe' });
    expect(copy.get('ctest')?.props).toEqual({});
    expect(copy.get('cdeep')?.props).toEqual({});
    expect(copy.get('croot')?.props).toEqual({ department: 'camera' });
    expect([...contents.pathFolders].sort()).toEqual(['cdeep', 'croot', 'ctest']);
    // Never: the project's own folder, camera's file, the Sensitive folder and the Everybody file inside it, a file on a
    // frame in the Trash, the kept script.
    for (const id of ['own', 'lens', 'secret', 'inSecret', 'trashedOn', 's2', 'script']) expect(copy.has(id), id).toBe(false);
    // The link goes with its address; a PDF never has one, nor a path from the project.
    expect(copy.get('look')?.props).toEqual({ kind: 'link', url: 'https://example.com/lookbook', title: 'Lookbook', folder_id: 'cdeep', sharing: 'everybody' });
    expect(copy.get('fit')?.props).toEqual({ kind: 'pdf', file: 'b'.repeat(64), source_name: 'Fittings.pdf', folder_id: 'wfit' });
    expect(copy.get('recce')?.props).toEqual({ kind: 'file', mime: 'image/heic', source_name: 'Recce.heic', folder_id: 'wfit' });
    // A frame's picture is no file: it goes by D.1's rule, without a folder or a sharing value.
    expect(copy.get('pic')?.props).toEqual({ kind: 'image', file: 'a'.repeat(64) });
  });

  it('names each file kept byte for byte that may hold where and when it was made: a PDF, a video, a picture but a JPEG or PNG', () => {
    const contents = copyContents(harbor(extra), 'p', { ...WARDROBE, leaveOutContacts: true });
    expect(contents.keptAsCame).toEqual(['Fittings.pdf', 'Recce.heic']);
    // In a camera copy only camera's PDF; the link holds no bytes.
    expect(copyContents(harbor(extra), 'p', { ...WARDROBE, departments: ['camera'] }).keptAsCame).toEqual(['Lens chart.pdf']);
  });

  it('carries a Sensitive folder and what it holds to a copy for one of its departments', () => {
    const copy = byId(copyContents(harbor(extra), 'p', { ...WARDROBE, departments: ['direction'] }));
    expect(copy.get('secret')?.props).toMatchObject({ name: 'Leads', sharing: 'sensitive', sharing_departments: ['direction'] });
    expect(copy.has('inSecret')).toBe(true);
    // Wardrobe's root goes as its path: it keeps its department; its Fittings folder isn't direction's.
    expect(copy.get('wroot')?.props).toEqual({ department: 'wardrobe' });
    expect(copy.has('wfit')).toBe(false);
  });
});

describe('files kept byte for byte (D.7 part 2a, review M2)', () => {
  it('lists a file when its type or its name says it may hold where and when it was made', () => {
    expect(keptByteForByte({ kind: 'file', mime: 'application/mxf', source_name: 'A001.bin' })).toBe(true);
    expect(keptByteForByte({ kind: 'file', mime: 'application/octet-stream', source_name: 'A001_C003.braw' })).toBe(true);
    for (const name of ['a.mxf', 'a.r3d', 'a.ari', 'a.crm', 'a.dng', 'a.cr2', 'a.cr3', 'a.arw', 'a.nef', 'a.raf', 'a.heic', 'a.mov']) {
      expect(keptByteForByte({ kind: 'file', mime: 'application/octet-stream', source_name: name }), name).toBe(true);
    }
    expect(keptByteForByte({ kind: 'file', mime: 'image/jpeg', source_name: 'Coat.jpg' })).toBe(false);
    expect(keptByteForByte({ kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', source_name: 'Notes.docx' })).toBe(false);
    expect(keptByteForByte({ kind: 'link', url: 'https://example.com/a.mov' })).toBe(false);
    expect(keptByteForByte({ kind: 'pdf' })).toBe(true);
  });
});

describe('one rule for what a copy carries (D.7 part 2a, review L1 and L2)', () => {
  const at = '2026-12-11T10:00:00.000Z';
  const fixture = () =>
    harbor([
      record('sc', 'scene', 'p', { number: '1' }),
      record('s1', 'shot', 'sc', { number: '1A' }),
      record('s2', 'shot', 'sc', { number: '1B' }, at),
      record('wroot', 'folder', 'p', { name: null, department: 'wardrobe' }),
      record('wfit', 'folder', 'wroot', { name: 'Fittings' }),
      record('croot', 'folder', 'p', { name: null, department: 'camera' }),
      record('ctest', 'folder', 'croot', { name: 'Lens tests' }),
      record('own', 'folder', 'p', { name: 'Permits', sharing: 'everybody' }),
      record('secret', 'folder', 'wroot', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['direction', 'cast'] }),
      record('cb', 'board', 'p', { kind: 'board', department: 'camera' }),
      record('fit', 'media', 'p', { kind: 'pdf', source_name: 'Fittings.pdf', folder_id: 'wfit' }),
      record('look', 'media', 'p', { kind: 'link', url: 'https://example.com/lookbook', folder_id: 'ctest', sharing: 'everybody' }),
      record('lens', 'media', 's1', { kind: 'pdf', source_name: 'Lens chart.pdf', folder_id: 'ctest' }),
      record('onBoard', 'media', 'cb', { kind: 'pdf', source_name: 'Board.pdf', folder_id: 'own' }),
      record('onTrashed', 'media', 's2', { kind: 'pdf', source_name: 'Old.pdf', folder_id: 'wfit', sharing: 'everybody' }),
      record('inSecret', 'media', 'loc', { kind: 'file', source_name: 'Lead.mov', folder_id: 'secret' }),
      record('permit', 'media', 'p', { kind: 'pdf', source_name: 'Permit.pdf', folder_id: 'own' }),
      record('gone', 'folder', 'wroot', { name: 'Old' }, at),
      record('inGone', 'media', 'p', { kind: 'pdf', source_name: 'Gone.pdf', folder_id: 'gone', sharing: 'everybody' }),
      // A hand-edited file: a PDF whose record parent is a folder (review L1).
      record('odd', 'media', 'wfit', { kind: 'pdf', source_name: 'Odd.pdf', folder_id: 'wfit' }),
    ]);

  it('never loops on a file whose record parent is a folder: the copy is written', () => {
    const records = fixture();
    for (const department of COPY_DEPARTMENTS) expect(() => copyContents(records, 'p', { ...WARDROBE, departments: [department] }), department).not.toThrow();
    expect(byId(copyContents(records, 'p', WARDROBE)).has('wfit')).toBe(true);
  });

  it('gives who gets it exactly what each department’s copy carries, for every file and folder', () => {
    const records = fixture();
    const items = Object.values(records).filter((r) => r.type === 'folder' || r.type === 'media');
    for (const department of COPY_DEPARTMENTS) {
      const copy = byId(copyContents(records, 'p', { ...WARDROBE, departments: [department] }));
      for (const item of items) {
        // Files only: an issued call sheet's PDF and a picture go by D.1's rules, and are no one's file.
        if (item.type === 'media' && !isFolderFile(records, item)) continue;
        expect(whoGets(records, 'p', item).includes(department), `${item.id} for ${department}`).toBe(copy.has(item.id));
      }
    }
    // Who gets it is kept per records object: the same list, not worked out again.
    expect(whoGets(records, 'p', records.look as SbdRecord)).toBe(whoGets(records, 'p', records.look as SbdRecord));
  });
});
