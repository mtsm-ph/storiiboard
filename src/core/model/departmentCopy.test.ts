import { describe, expect, it } from 'vitest';
import { departmentAssistantChange } from '../ops/assistantEdits';
import { newGearItem } from '../ops/gearEdits';
import { ASSISTANT_PROPS } from './assistantView';
import { addStretch } from './availability';
import { CONTACT_PROPS, COPY_TYPES, copyContents, dayLocations, relativePath, SCRIPT_TEXT_PROPS, type CopyChoice } from './departmentCopy';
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
      'availability:never',
      'settings_preset:shared',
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
    // Another department's gear goes as view only (round 2's ruling); its board doesn't.
    expect([...contents.viewOnly]).toEqual(['cam']);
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

  it('takes each department picked, and records with no department of their own as shared', () => {
    const contents = copyContents(harbor(extra), 'p', { ...WARDROBE, departments: ['wardrobe', 'camera'] });
    expect([...contents.own].sort()).toEqual(['cam', 'cb', 'cbi', 'coat', 'wb', 'wbi']);
    expect(byId(contents).get('s1')?.props.department_status).toEqual({ wardrobe: { done: true }, camera: { working: true } });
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
