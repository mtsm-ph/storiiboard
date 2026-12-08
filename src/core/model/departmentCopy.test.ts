import { describe, expect, it } from 'vitest';
import { ASSISTANT_PROPS } from './assistantView';
import { CONTACT_PROPS, COPY_TYPES, copyContents, SCRIPT_TEXT_PROPS, type CopyChoice } from './departmentCopy';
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
    record('loc', 'location', 'p', { name: 'Pier 9', address: '9 Harbor Walk', parking: 'Lot B', contact_name: 'Lou', contact_phone: '555-0104', custom: { Gate: '4417' } }),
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

  it('has every prop of every record type, the same props the assistant’s table decides', () => {
    for (const type of RECORD_TYPES) {
      const assistant = [...Object.keys(ASSISTANT_PROPS[type].given), ...Object.keys(ASSISTANT_PROPS[type].leftOut)].sort();
      expect(Object.keys(COPY_TYPES[type].props).sort(), type).toEqual(assistant);
    }
  });

  it('lists every prop that holds contact details, and every prop that holds dialogue or action', () => {
    expect([...CONTACT_PROPS].sort()).toEqual(
      [
        'project.company',
        'shot.custom',
        'location.contact_name',
        'location.contact_phone',
        'location.contact_email',
        'location.custom',
        'person.phone',
        'person.email',
        'person.notes',
        'person.custom',
      ].sort(),
    );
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
    expect(copy.get('loc')?.props).toEqual({ name: 'Pier 9', address: '9 Harbor Walk', parking: 'Lot B' });
    expect(copy.get('p')?.props.company).toEqual({ name: 'Harbor Films' });
    // An issued sheet prints its day's phones: none goes with the switch.
    expect(copy.has('i1')).toBe(false);
    expect(contents.issuedSheets).toBe(0);
  });

  it('keeps a location’s contact and the company’s without the switch, as call sheets print them', () => {
    const copy = byId(copyContents(harbor(), 'p', WARDROBE));
    expect(copy.get('loc')?.props).toMatchObject({ contact_name: 'Lou', contact_phone: '555-0104', custom: { Gate: '4417' } });
    expect(copy.get('p')?.props.company).toMatchObject({ phone: '555-0110' });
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
      ['p', 'mara', 'rosa', 'teo', 'd1', 'd2', 'cs1', 'cs2', 'i1', 'loc', 'sc', 's1', 'st', 'coat', 'cable', 'wb', 'wbi', 'photo', 'pre'].sort(),
    );
    expect([...contents.own].sort()).toEqual(['coat', 'wb', 'wbi']);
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
    expect([...contents.own].sort()).toEqual(['cam', 'coat', 'wb', 'wbi']);
    expect(byId(contents).get('s1')?.props.department_status).toEqual({ wardrobe: { done: true }, camera: { working: true } });
  });
});
