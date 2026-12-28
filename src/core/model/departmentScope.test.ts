import { afterEach, describe, expect, it } from 'vitest';
import { setLocale, t } from '../i18n';
import { DEPARTMENT_LABELS, DEPARTMENTS } from './department';
import type { Props, SbdRecord } from './record';
import { NO_SLATE_NUMBERS } from './shotNumbers';
import { ownFieldFlags, proposedChange, reviewFlagWords, reviewSuggestion, scopeRowFor, type Proposal, type SuggestionFlag } from './suggestion';
import { DEPARTMENT_ROWS, departmentRow, SCOPE_ROWS, scopeField, scopeType, scopeWords, type ScopeRow } from './suggestionScope';

// A department's row (D.3a, docs/SBD_FORMAT.md "What a department may change"): its own Working on it and Done on each
// frame, its `department` record's assistant switch, its gear, and its gear's lines on a day's list; never the project
// record or people; each record checked as it is and as it would be. No suggestion is read under one yet (D.4), and the
// engine only checks it. Made-up names only: Harbor Lights, Mara, Teo.

afterEach(() => {
  setLocale('en');
});

const at = '2026-12-08T10:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'local',
  createdAt: at,
  updatedAt: at,
});
const recordsOf = (...list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));

/** Harbor Lights: a frame, wardrobe's and camera's gear, a gear item with no department, a day, camera's settings. */
const harbor = (...more: SbdRecord[]): Record<string, SbdRecord> =>
  recordsOf(
    record('p', 'project', null, { title: 'Harbor Lights', assistant_contact_details: true }),
    record('sc1', 'scene', 'p', { number: '1', name: 'DECK' }),
    record('f1', 'shot', 'sc1', { number: '1A', department_status: { camera: { priority: true, done: true }, wardrobe: { priority: true } } }),
    record('coat', 'gear_item', 'p', { name: 'Pea coat', department: 'wardrobe', quantity: 2 }),
    record('boots', 'gear_item', 'p', { name: 'Boots', department: 'wardrobe' }),
    record('cam', 'gear_item', 'p', { name: 'Alexa Mini', department: 'camera', kind: 'camera_body', camera_letter: 'A' }),
    record('tape', 'gear_item', 'p', { name: 'Gaffer tape' }),
    record('day1', 'shoot_day', 'p', { date: '2026-12-10', gear_ids: ['cam', 'coat'] }),
    record('camdept', 'department', 'p', { department: 'camera', assistant_may_read: false }),
    record('mara', 'person', 'p', { name: 'Mara', departments: ['wardrobe'], assistant_all_departments: true }),
    ...more,
  );

const WARDROBE = departmentRow('wardrobe');

const update = (type: string, id: string, props: Props, before: Props = {}): Proposal => ({
  kind: 'update',
  targetId: id,
  targetType: type,
  targetUpdatedAt: at,
  data: { kind: 'update', props: new Map(Object.entries(props)), before: new Map(Object.entries(before)) },
});
const create = (type: string, props: Props): Proposal => ({
  kind: 'create',
  targetId: null,
  targetType: type,
  targetUpdatedAt: null,
  data: { kind: 'create', type, parentId: 'p', afterId: null, props: new Map(Object.entries(props)) },
});
const trash = (type: string, id: string): Proposal => ({ kind: 'trash', targetId: id, targetType: type, targetUpdatedAt: at, data: { kind: 'trash' } });

const NO_EDIT: SuggestionFlag = { kind: 'cant_apply', why: 'no_edit' };
const isNoEdit = (flag: SuggestionFlag): boolean => flag.kind === 'cant_apply' && flag.why === 'no_edit';

/** The flags a proposal gets under a row, checked only, but for `no_edit`, which every one it takes gets (tested on its own). */
const flagsOf = (proposal: Proposal, records = harbor(), row: ScopeRow = WARDROBE): SuggestionFlag[] =>
  proposedChange(records, 'p', proposal, row, NO_SLATE_NUMBERS, 'flags').flags.filter((flag) => !isNoEdit(flag));

const CAMERA = departmentRow('camera');

/** The departments with a plan layer row of their own (D.3b), and every field it names. */
const LAYERED: readonly string[] = ['camera', 'grip-electric', 'art', 'sound', 'production'];
const PLAN_ITEM_FIELDS = [
  'kind', 'x', 'y', 'width', 'height', 'rotation', 'locked', 'name', 'height_m', 'icon', 'points', 'from', 'to', 'wall_id', 'along_m',
  'width_m', 'hinge', 'swing', 'sill_height_m', 'top_height_m', 'body_id', 'shot_ids', 'shown_shot_id', 'lens_mm', 'lens_id', 'on_side',
  'stop_at_walls', 'gear_id', 'watts', 'beam_deg', 'time', 'own_date', 'at_photo', 'character_id', 'camera_id', 'order', 'media_id',
  'scaled', 'scale_m', 'own_latitude', 'own_longitude', 'copied_from',
];

/** The departments whose rows hold availability only (D.3c, Kevin, Dec 8). */
const AVAILABILITY_ONLY: readonly string[] = ['cast', 'client'];

const outsideRecord = (name: string): SuggestionFlag => ({ kind: 'outside_scope', what: 'record', name });

describe('the departments’ rows', () => {
  it('has one row per department, beside the rows suggestions are read under', () => {
    expect(Object.keys(DEPARTMENT_ROWS)).toEqual(DEPARTMENTS.map((d) => `department:${d}`));
    for (const d of DEPARTMENTS) expect(DEPARTMENT_ROWS[`department:${d}`]?.department).toBe(d);
    expect(Object.keys(SCOPE_ROWS)).toEqual(['assistant']);
  });

  it('allows a frame’s own ticks, its settings record, its gear and its gear’s lines on a day, and nothing else', () => {
    // Bodies and lenses, and their own fields, only in camera's row (D.3a review).
    const cameraGear = ['kind', 'sensor_width_mm', 'sensor_height_mm', 'sensor_mode', 'camera_letter', 'focal_equivalent', 'focal_min_mm', 'focal_max_mm', 'squeeze'];
    for (const row of Object.values(DEPARTMENT_ROWS)) {
      const allowed = Object.fromEntries(Object.entries(row.types).map(([type, entry]) => [type, { kinds: [...entry.kinds], fields: Object.keys(entry.fields) }]));
      const gear = ['department', 'name', 'quantity', 'source', 'owner', 'day_rate', 'notes', ...(row.department === 'camera' ? cameraGear : []), 'watts'];
      // D.3c: every row's own people's unavailable dates; Cast's and Client's rows hold those alone (Kevin, Dec 8).
      const availability = { kinds: ['create', 'update', 'trash'], fields: ['from', 'to', 'state', 'note'] };
      if (AVAILABILITY_ONLY.includes(row.department ?? '')) {
        expect(allowed, row.id).toEqual({ availability });
        continue;
      }
      expect(allowed, row.id).toEqual({
        shot: { kinds: ['update'], fields: ['department_status'] },
        department: { kinds: ['create', 'update'], fields: ['department', 'assistant_may_read'] },
        gear_item: { kinds: ['create', 'update', 'trash'], fields: gear },
        shoot_day: { kinds: ['update'], fields: ['gear_ids'] },
        // D.3b: the plan layer row, for exactly the departments with a layer of their own.
        ...(LAYERED.includes(row.department ?? '') ? { plan_item: { kinds: ['create', 'update', 'trash'], fields: PLAN_ITEM_FIELDS } } : {}),
        availability,
        // D.7 part 2b: the folders and files of its tree.
        folder: { kinds: ['create', 'update', 'trash', 'reorder'], fields: ['name', 'sharing', 'sharing_departments'] },
        media: { kinds: ['create', 'update', 'trash'], fields: ['kind', 'source_name', 'folder_id', 'sharing', 'sharing_departments', 'url', 'title'] },
      });
    }
  });

  it('lets only camera make a body or a lens, or set what only a body or a lens has', () => {
    const outside = (name: string) => [{ kind: 'outside_scope', what: 'field', name }];
    expect(flagsOf(create('gear_item', { department: 'wardrobe', name: 'Phone', kind: 'camera_body' }))).toEqual(outside('kind'));
    expect(flagsOf(update('gear_item', 'coat', { kind: 'lens' }))).toEqual(outside('kind'));
    for (const field of ['sensor_width_mm', 'sensor_height_mm', 'focal_min_mm', 'focal_max_mm', 'squeeze']) {
      expect(flagsOf(update('gear_item', 'coat', { [field]: 24 })), field).toEqual(outside(field));
    }
    expect(flagsOf(update('gear_item', 'coat', { sensor_mode: 'Open Gate' }))).toEqual(outside('sensor_mode'));
    expect(flagsOf(update('gear_item', 'coat', { camera_letter: 'B' }))).toEqual(outside('camera_letter'));
    expect(flagsOf(update('gear_item', 'coat', { focal_equivalent: true }))).toEqual(outside('focal_equivalent'));
    // Camera's row has them, for camera's own gear.
    expect(flagsOf(create('gear_item', { department: 'camera', name: '50mm', kind: 'lens', focal_min_mm: 50, focal_max_mm: 50 }), harbor(), CAMERA)).toEqual([]);
    expect(flagsOf(update('gear_item', 'cam', { sensor_mode: 'Open Gate' }, { sensor_mode: null }), harbor(), CAMERA)).toEqual([]);
    expect(flagsOf(update('gear_item', 'coat', { kind: 'lens' }), harbor(), CAMERA)).toEqual([outsideRecord('gear_item')]);
  });

  it('never reaches the project record, people, or either of the assistant’s wider switches (Kevin, Dec 8)', () => {
    for (const row of Object.values(DEPARTMENT_ROWS)) {
      expect(scopeType(row, 'project'), row.id).toBeNull();
      expect(scopeType(row, 'person'), row.id).toBeNull();
      for (const entry of Object.values(row.types)) {
        expect(scopeField(entry, 'assistant_contact_details'), row.id).toBeNull();
        expect(scopeField(entry, 'assistant_all_departments'), row.id).toBeNull();
      }
      const own = scopeType(row, 'department');
      // Cast's and Client's rows hold availability only (D.3c): no department record of their own.
      if (AVAILABILITY_ONLY.includes(row.department ?? '')) expect(own, row.id).toBeNull();
      else expect(own && scopeField(own, 'assistant_may_read'), row.id).not.toBeNull();
    }
    // As proposals: refused by type, whatever they ask.
    expect(flagsOf(update('project', 'p', { assistant_contact_details: false }))).toEqual([{ kind: 'outside_scope', what: 'type', name: 'project' }]);
    expect(flagsOf(update('person', 'mara', { assistant_all_departments: false }))).toEqual([{ kind: 'outside_scope', what: 'type', name: 'person' }]);
  });

  it('looks up no key of Object’s own', () => {
    expect(scopeType(WARDROBE, '__proto__')).toBeNull();
    const gear = scopeType(WARDROBE, 'gear_item');
    expect(gear && scopeField(gear, 'constructor')).toBeNull();
  });
});

describe('a department’s own ticks on a frame', () => {
  it('takes Working on it and Done in its own entry, on or off', () => {
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: { working: true } } }))).toEqual([]);
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: { working: false, done: null } } }))).toEqual([]);
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: null } }))).toEqual([]);
  });

  it('refuses Priority, approvals, any other key, and another department’s entry', () => {
    const invalid = (problem: string) => [{ kind: 'invalid', field: 'department_status', problem }];
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: { priority: false } } }))).toEqual(invalid('choice'));
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: { approvals: [] } } }))).toEqual(invalid('choice'));
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: { seen: true } } }))).toEqual(invalid('choice'));
    // Camera's entry (Done on now) is refused, whatever changed since says of it.
    expect(flagsOf(update('shot', 'f1', { department_status: { camera: { done: false } } }))).toContainEqual(invalid('not_own')[0]);
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: { done: true }, camera: { done: false } } }))).toContainEqual(invalid('not_own')[0]);
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: { done: 'yes' } } }))).toEqual(invalid('type'));
    expect(flagsOf(update('shot', 'f1', { department_status: {} }))).toEqual(invalid('empty'));
    expect(flagsOf(update('shot', 'f1', { department_status: { wardrobe: {} } }))).toEqual(invalid('type'));
    // What it can't read is never written over.
    const odd = harbor(record('f2', 'shot', 'sc1', { number: '1B', department_status: { wardrobe: 'odd' } }));
    expect(flagsOf(update('shot', 'f2', { department_status: { wardrobe: { done: true } } }), odd)).toEqual(invalid('unreadable'));
    // Any other field of a frame is outside the row.
    expect(flagsOf(update('shot', 'f1', { title: 'Wide' }))).toEqual([{ kind: 'outside_scope', what: 'field', name: 'title' }]);
    expect(flagsOf(trash('shot', 'f1'))).toEqual([{ kind: 'outside_scope', what: 'kind', name: 'trash' }]);
  });

  it('reads changed since by the ticks named', () => {
    const done = harbor(record('f2', 'shot', 'sc1', { number: '1B', department_status: { wardrobe: { done: true } } }));
    // The suggester saw Done off; it is on now.
    const flags = flagsOf(update('shot', 'f2', { department_status: { wardrobe: { working: true, done: false } } }, { department_status: { wardrobe: {} } }), done);
    expect(flags).toEqual([
      {
        kind: 'changed_since',
        fields: [
          {
            field: 'department_status',
            then: { wardrobe: { working: false, done: false } },
            suggested: { wardrobe: { working: true, done: false } },
            now: { wardrobe: { working: false, done: true } },
          },
        ],
      },
    ]);
  });
});

describe('a department’s own records, as they are and as they would be', () => {
  it('changes, makes and trashes its own gear', () => {
    expect(flagsOf(update('gear_item', 'coat', { name: 'Wool pea coat', quantity: 3 }, { name: 'Pea coat', quantity: 2 }))).toEqual([]);
    expect(flagsOf(create('gear_item', { department: 'wardrobe', name: 'Scarf', quantity: 1 }))).toEqual([]);
    expect(flagsOf(trash('gear_item', 'coat'))).toEqual([]);
  });

  it('refuses another department’s gear, and gear with none, to change or to trash', () => {
    expect(flagsOf(update('gear_item', 'cam', { name: 'Alexa' }, { name: 'Alexa Mini' }))).toEqual([outsideRecord('gear_item')]);
    expect(flagsOf(trash('gear_item', 'cam'))).toEqual([outsideRecord('gear_item')]);
    expect(flagsOf(update('gear_item', 'tape', { name: 'Tape' }, { name: 'Gaffer tape' }))).toEqual([outsideRecord('gear_item')]);
    expect(flagsOf(trash('gear_item', 'tape'))).toEqual([outsideRecord('gear_item')]);
  });

  it('refuses making gear for another department, or for none', () => {
    expect(flagsOf(create('gear_item', { department: 'camera', name: 'Lens' }))).toEqual([{ kind: 'invalid', field: 'department', problem: 'not_own' }, outsideRecord('gear_item')]);
    expect(flagsOf(create('gear_item', { name: 'Lens' }))).toEqual([outsideRecord('gear_item')]);
  });

  it('never moves gear to another department, or into its own', () => {
    // Its department is given on a create only.
    expect(flagsOf(update('gear_item', 'coat', { department: 'camera' }, { department: 'wardrobe' }))).toEqual([{ kind: 'outside_scope', what: 'field', name: 'department' }]);
    // Another department's is refused as it is, before its fields are read.
    expect(flagsOf(update('gear_item', 'cam', { department: 'wardrobe' }, { department: 'camera' }))).toEqual([outsideRecord('gear_item')]);
  });

  it('checks gear’s values as the Gear tile takes them', () => {
    const invalid = (field: string, problem: string) => [{ kind: 'invalid', field, problem }];
    expect(flagsOf(update('gear_item', 'coat', { quantity: 0 }, { quantity: 2 }))).toEqual(invalid('quantity', 'range'));
    expect(flagsOf(update('gear_item', 'coat', { quantity: null }, { quantity: 2 }))).toEqual(invalid('quantity', 'empty'));
    expect(flagsOf(update('gear_item', 'coat', { day_rate: -1 }))).toEqual(invalid('day_rate', 'range'));
    expect(flagsOf(update('gear_item', 'coat', { source: 'borrowed' }))).toEqual(invalid('source', 'choice'));
    expect(flagsOf(update('gear_item', 'coat', { watts: 0 }))).toEqual(invalid('watts', 'range'));
    // Camera's own: a body's and a lens's fields.
    expect(flagsOf(update('gear_item', 'cam', { squeeze: 3 }), harbor(), CAMERA)).toEqual(invalid('squeeze', 'range'));
    // A camera letter another live body has isn't one the Gear tile offers.
    expect(flagsOf(create('gear_item', { department: 'camera', kind: 'camera_body', camera_letter: 'A' }), harbor(), CAMERA)).toEqual(invalid('camera_letter', 'choice'));
    expect(flagsOf(create('gear_item', { department: 'camera', kind: 'camera_body', camera_letter: 'B' }), harbor(), CAMERA)).toEqual([]);
  });

  it('changes its own settings record, and makes one only while it has none', () => {
    const own = harbor(record('wdept', 'department', 'p', { department: 'wardrobe' }));
    expect(flagsOf(update('department', 'wdept', { assistant_may_read: false }), own)).toEqual([]);
    expect(flagsOf(update('department', 'wdept', { assistant_may_read: null }), own)).toEqual([]);
    expect(flagsOf(update('department', 'wdept', { assistant_may_read: true }), own)).toEqual([{ kind: 'invalid', field: 'assistant_may_read', problem: 'type' }]);
    expect(flagsOf(create('department', { department: 'wardrobe', assistant_may_read: false }))).toEqual([]);
    expect(flagsOf(create('department', { department: 'wardrobe', assistant_may_read: false }), own)).toEqual([outsideRecord('department')]);
  });

  it('refuses another department’s settings record, to change or to make', () => {
    expect(flagsOf(update('department', 'camdept', { assistant_may_read: null }))).toEqual([outsideRecord('department')]);
    expect(flagsOf(create('department', { department: 'sound', assistant_may_read: false }))).toEqual([
      { kind: 'invalid', field: 'department', problem: 'not_own' },
      outsideRecord('department'),
    ]);
    expect(flagsOf(update('department', 'camdept', { department: 'wardrobe' }))).toEqual([outsideRecord('department')]);
    expect(flagsOf(trash('department', 'camdept'))).toEqual([{ kind: 'outside_scope', what: 'kind', name: 'trash' }]);
  });
});

describe('a department’s lines on a day’s gear list', () => {
  it('adds and takes off its own gear, leaving another department’s lines as they are', () => {
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: ['cam', 'coat', 'boots'] }, { gear_ids: ['cam', 'coat'] }))).toEqual([]);
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: ['cam'] }, { gear_ids: ['cam', 'coat'] }))).toEqual([]);
  });

  it('refuses adding or taking off another department’s gear, or gear with none', () => {
    const notOwn = [{ kind: 'invalid', field: 'gear_ids', problem: 'not_own' }];
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: ['coat'] }, { gear_ids: ['cam', 'coat'] }))).toEqual(notOwn);
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: ['cam', 'coat', 'tape'] }, { gear_ids: ['cam', 'coat'] }))).toEqual(notOwn);
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: [] }, { gear_ids: ['cam', 'coat'] }))).toEqual(notOwn);
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: ['cam', 'coat', 'nothing'] }, { gear_ids: ['cam', 'coat'] }))).toEqual([{ kind: 'invalid', field: 'gear_ids', problem: 'not_found' }]);
  });

  it('reads its lines against the list as stored when the suggester gave no before', () => {
    const flags = flagsOf(update('shoot_day', 'day1', { gear_ids: ['coat'] }));
    expect(flags).toContainEqual({ kind: 'invalid', field: 'gear_ids', problem: 'not_own' });
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: ['cam', 'coat', 'boots'] })).filter((f) => f.kind === 'invalid')).toEqual([]);
  });

  it('holds the list to what is stored now, whatever before says: a stale copy can’t take Camera’s line off (D.3a review)', () => {
    // The copy was made before Camera put its body on the day: Wardrobe saw ['coat'] and adds its boots.
    const stale = update('shoot_day', 'day1', { gear_ids: ['coat', 'boots'] }, { gear_ids: ['coat'] });
    expect(flagsOf(stale)).toContainEqual({ kind: 'invalid', field: 'gear_ids', problem: 'not_own' });
    // A before that lies about the list changes nothing: the stored list decides.
    expect(flagsOf(update('shoot_day', 'day1', { gear_ids: ['coat', 'boots'] }, { gear_ids: ['coat', 'boots'] }))).toContainEqual({ kind: 'invalid', field: 'gear_ids', problem: 'not_own' });
    // Gear with no department, added to the list since, is held the same way.
    const tape = harbor(record('day3', 'shoot_day', 'p', { date: '2026-12-12', gear_ids: ['tape', 'coat'] }));
    expect(flagsOf(update('shoot_day', 'day3', { gear_ids: ['coat'] }, { gear_ids: ['coat'] }), tape)).toContainEqual({ kind: 'invalid', field: 'gear_ids', problem: 'not_own' });
  });

  it('refuses a list that leaves out an id the stored list keeps for gear in the Trash, and takes one that keeps it', () => {
    // The stored list keeps a trashed item's id for good; a copy holds the list as stored, so its own list keeps it too.
    const trashed = harbor(record('lamp', 'gear_item', 'p', { name: 'Lamp', department: 'art' }, at), record('day4', 'shoot_day', 'p', { date: '2026-12-13', gear_ids: ['lamp', 'coat'] }));
    expect(flagsOf(update('shoot_day', 'day4', { gear_ids: ['coat', 'boots'] }, { gear_ids: ['coat'] }), trashed)).toEqual([{ kind: 'invalid', field: 'gear_ids', problem: 'not_found' }]);
    expect(flagsOf(update('shoot_day', 'day4', { gear_ids: ['coat', 'boots'] }, { gear_ids: ['lamp', 'coat'] }), trashed)).toEqual([{ kind: 'invalid', field: 'gear_ids', problem: 'not_found' }]);
    expect(flagsOf(update('shoot_day', 'day4', { gear_ids: ['lamp', 'coat', 'boots'] }, { gear_ids: ['lamp', 'coat'] }), trashed)).toEqual([]);
  });

  it('never writes over a list it can’t read, and changes nothing else on the day', () => {
    const odd = harbor(record('day2', 'shoot_day', 'p', { date: '2026-12-11', gear_ids: 'odd' }));
    expect(flagsOf(update('shoot_day', 'day2', { gear_ids: ['coat'] }), odd)).toEqual([{ kind: 'invalid', field: 'gear_ids', problem: 'unreadable' }]);
    expect(flagsOf(update('shoot_day', 'day1', { call_time: '06:00' }))).toEqual([{ kind: 'outside_scope', what: 'field', name: 'call_time' }]);
  });
});

// D.4d replaced D.3a's "checked only, until D.4" (the brief names it): a department's row writes, through the edits a
// person makes by hand, and only a copy's suggestion (`source` `copy`) is read under one.
describe('applied since D.4d', () => {
  it('writes, with no extra flag, for every kind a row allows: each by the edit a person makes by hand', () => {
    const writes = (proposal: Proposal) => {
      const proposed = proposedChange(harbor(), 'p', proposal, WARDROBE);
      expect(proposed.flags, proposal.targetType).not.toContainEqual(NO_EDIT);
      expect(proposed.flags, proposal.targetType).toEqual([]);
      return proposed;
    };
    // The frame's own Done, as the Inspector ticks it: camera's entry and Wardrobe's Priority stay.
    expect(writes(update('shot', 'f1', { department_status: { wardrobe: { done: true } } })).writes).toEqual([
      { kind: 'update', id: 'f1', set: { department_status: { camera: { priority: true, done: true }, wardrobe: { priority: true, done: true } } } },
    ]);
    expect(writes(update('gear_item', 'coat', { name: 'Coat' }, { name: 'Pea coat' })).writes).toEqual([{ kind: 'update', id: 'coat', set: { name: 'Coat' } }]);
    // A new item as the Gear tile's + New makes one, with the create's fields.
    const scarf = writes(create('gear_item', { department: 'wardrobe', name: 'Scarf' }));
    expect(scarf.writes).toEqual([
      { kind: 'create', record: { id: scarf.createdId, type: 'gear_item', parentId: 'p', sortKey: expect.any(String) as string, props: { name: 'Scarf', quantity: 1, source: 'owned', department: 'wardrobe' } } },
    ]);
    expect(writes(trash('gear_item', 'coat')).writes).toEqual([{ kind: 'trash', id: 'coat' }]);
    const settings = writes(create('department', { department: 'wardrobe', assistant_may_read: false }));
    expect(settings.writes).toEqual([
      { kind: 'create', record: { id: settings.createdId, type: 'department', parentId: 'p', sortKey: expect.any(String) as string, props: { department: 'wardrobe', assistant_may_read: false } } },
    ]);
    // Its own line on the day, as the Gear picker adds it: Camera's line stays.
    expect(writes(update('shoot_day', 'day1', { gear_ids: ['cam', 'coat', 'boots'] }, { gear_ids: ['cam', 'coat'] })).writes).toEqual([
      { kind: 'update', id: 'day1', set: { gear_ids: ['cam', 'coat', 'boots'] } },
    ]);
    // A refused one keeps its own flags, and writes nothing.
    const refused = proposedChange(harbor(), 'p', trash('gear_item', 'cam'), WARDROBE);
    expect(refused.flags).toEqual([outsideRecord('gear_item')]);
    expect(refused.writes).toEqual([]);
  });

  it('ticks both off for a department given null, and reads a tick already so as no change', () => {
    const done = harbor(record('f2', 'shot', 'sc1', { number: '1B', department_status: { wardrobe: { working: true, done: true }, art: { done: true } } }));
    expect(proposedChange(done, 'p', update('shot', 'f2', { department_status: { wardrobe: null } }), WARDROBE).writes).toEqual([
      { kind: 'update', id: 'f2', set: { department_status: { art: { done: true } } } },
    ]);
    const same = proposedChange(done, 'p', update('shot', 'f2', { department_status: { wardrobe: { done: true } } }, { department_status: { wardrobe: { done: true } } }), WARDROBE);
    expect(same.writes).toEqual([]);
    expect(same.flags).toEqual([{ kind: 'no_change' }]);
  });

  it('reads Apply as open in flags mode too', () => {
    const flags = proposedChange(harbor(), 'p', update('gear_item', 'coat', { name: 'Coat' }, { name: 'Pea coat' }), WARDROBE, NO_SLATE_NUMBERS, 'flags').flags;
    expect(flags).toEqual([]);
    expect(proposedChange(harbor(), 'p', trash('gear_item', 'cam'), WARDROBE, NO_SLATE_NUMBERS, 'flags').flags).toEqual([outsideRecord('gear_item')]);
  });

  it('checks a waiting create as its own too: another department’s gear is outside the row', () => {
    const data = (props: Props) => ({ kind: 'create' as const, type: 'gear_item', parentId: 'p', afterId: null, props: new Map(Object.entries(props)) });
    expect(ownFieldFlags(harbor(), 'gear_item', data({ department: 'wardrobe', name: 'Scarf' }), WARDROBE)).toEqual([]);
    expect(ownFieldFlags(harbor(), 'gear_item', data({ name: 'Scarf' }), WARDROBE)).toEqual([outsideRecord('gear_item')]);
    expect(ownFieldFlags(harbor(), 'gear_item', data({ department: 'camera', name: 'Lens' }), WARDROBE)).toEqual([
      { kind: 'invalid', field: 'department', problem: 'not_own' },
      outsideRecord('gear_item'),
    ]);
  });

  const gearUpdate = (source: string, scope: string) =>
    record('s1', 'suggestion', 'p', {
      status: 'pending',
      source,
      scope,
      change_file_id: 'g1',
      author: { name: 'Mara', role: '' },
      suggested_at: at,
      note: '',
      kind: 'update',
      target_id: 'coat',
      target_type: 'gear_item',
      target_label: 'Pea coat',
      target_updated_at: at,
      data: { props: { name: 'Coat' }, before: { name: 'Pea coat' } },
    });

  it('reads a copy’s suggestion under its department’s row, and Apply writes it', () => {
    expect(scopeRowFor({ scope: 'department:wardrobe', source: 'copy' })).toBe(DEPARTMENT_ROWS['department:wardrobe']);
    const review = reviewSuggestion(harbor(gearUpdate('copy', 'department:wardrobe')), 'p', 's1');
    expect(review?.flags).toEqual([]);
    expect(review?.canApply).toBe(true);
    expect(review?.writes).toEqual([{ kind: 'update', id: 'coat', set: { name: 'Coat' } }]);
    // Under another department's row, the same item isn't its own.
    const camera = reviewSuggestion(harbor(gearUpdate('copy', 'department:camera')), 'p', 's1');
    expect(camera?.flags).toEqual([outsideRecord('gear_item')]);
    expect(camera?.canApply).toBe(false);
  });

  it('reads a department’s scope from any other source as outside the scope, never applied', () => {
    for (const source of ['change_file', 'app', 'mcp']) {
      expect(scopeRowFor({ scope: 'department:wardrobe', source }), source).toBeNull();
      const review = reviewSuggestion(harbor(gearUpdate(source, 'department:wardrobe')), 'p', 's1');
      expect(review?.flags, source).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
      expect(review?.canApply, source).toBe(false);
      expect(review?.writes, source).toEqual([]);
    }
  });

  it('reads a copy’s suggestion with no department’s scope, or one only lookalike, as outside the scope', () => {
    for (const scope of ['department:nope', 'assistant', 'script_revision', 'department:ward​robe', 'department:Wardrobe']) {
      const review = reviewSuggestion(harbor(gearUpdate('copy', scope)), 'p', 's1');
      expect(review?.flags, scope).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
      expect(review?.canApply, scope).toBe(false);
    }
    // With no scope at all, a copy's suggestion is never read under the assistant's row.
    expect(scopeRowFor({ scope: null, source: 'copy' })).toBeNull();
  });
});

describe('What a department can change, in words', () => {
  const wardrobe = {
    en: {
      title: 'What Wardrobe can change',
      lines: [
        'Frames (only Wardrobe’s own entry): change. Fields: Working on it, Done and its note.',
        'Department settings (only Wardrobe’s own): add and change. Fields: department and assistant may read its files.',
        'Gear (only Wardrobe’s own gear): add, change and move to the Trash. Fields: department, name, quantity, owned or rented, owner, day rate, notes and watts.',
        'Shoot days (only lines of Wardrobe’s own gear): change. Fields: gear list lines.',
        'Unavailable dates (only those of Wardrobe’s own people): add, change and move to the Trash. Fields: from, to, state and note (only on dates added in the copy).',
        'Folders (only those in Wardrobe’s folder): add, change, move to the Trash and move. Fields: name, sharing and sensitive for.',
        'Files (only those in Wardrobe’s folder): add, change and move to the Trash. Fields: kind, file name, folder, sharing, sensitive for, address and title.',
      ],
    },
  };

  it('says what Wardrobe can change, from the table', () => {
    const words = scopeWords(WARDROBE);
    expect(words).toEqual(wardrobe.en);
  });

  it('lists a body’s and a lens’s fields only in what Camera can change', () => {
    expect(scopeWords(CAMERA).lines[2]).toBe(
      'Gear (only Camera’s own gear): add, change and move to the Trash. Fields: department, name, quantity, owned or rented, owner, day rate, notes, kind, sensor width, sensor height, recording mode, camera letter, full-frame equivalents, shortest focal length, longest focal length, squeeze and watts.',
    );
  });

  it('names every department in its heading and its limits, in English and Spanish, with no key left as it is', () => {
    for (const locale of ['en', 'es'] as const) {
      setLocale(locale);
      for (const d of DEPARTMENTS) {
        const row = departmentRow(d);
        const words = scopeWords(row);
        const name = DEPARTMENT_LABELS[d];
        expect(words.title, `${locale} ${d}`).toBe(t('suggestionScope.department', { department: name }));
        expect(words.title, `${locale} ${d}`).toContain(name);
        // D.3c: the availability line, alone in Cast's and Client's rows.
        expect(words.lines, `${locale} ${d}`).toHaveLength(AVAILABILITY_ONLY.includes(d) ? 1 : LAYERED.includes(d) ? 8 : 7);
        for (const line of [words.title, ...words.lines]) {
          expect(line, `${locale} ${d}`).not.toMatch(/suggestionScope\.|history\.field\.|\{/);
        }
        for (const line of words.lines) expect(line, `${locale} ${d}`).toContain(name);
      }
    }
    setLocale('es');
    expect(scopeWords(WARDROBE).title).toBe('Lo que puede cambiar Vestuario');
    expect(scopeWords(WARDROBE).lines[0]).toBe('Cuadros (solo la entrada propia de Vestuario): cambiar. Campos: En proceso, Listo y su nota.');
    // D.7 part 2b: folders are "las", files "los".
    expect(scopeWords(WARDROBE).lines[5]).toMatch(/^Carpetas \(solo las de la carpeta de Vestuario\)/);
    expect(scopeWords(WARDROBE).lines[6]).toMatch(/^Archivos \(solo los de la carpeta de Vestuario\)/);
  });

  it('names a field only a department’s row has by its name, not as the suggestion’s data', () => {
    expect(reviewFlagWords({ kind: 'invalid', field: 'department_status', problem: 'not_own' }, 'shot')).toBe('Can’t be applied: it changes another department’s entry.');
    expect(reviewFlagWords({ kind: 'invalid', field: 'quantity', problem: 'range' }, 'gear_item')).toBe('Can’t be applied: quantity is out of range.');
    expect(reviewFlagWords({ kind: 'invalid', field: 'squeeze', problem: 'range' }, 'gear_item')).toBe('Can’t be applied: squeeze is out of range.');
  });

  it('has words for the flags only a department’s row raises', () => {
    expect(reviewFlagWords(outsideRecord('gear_item'))).toBe('Outside what suggestions may change: this item (gear_item) isn’t the department’s own.');
    expect(reviewFlagWords({ kind: 'cant_apply', why: 'no_edit' })).toBe('Can’t be applied yet: this version doesn’t apply a department’s changes.');
    expect(reviewFlagWords({ kind: 'invalid', field: 'gear_ids', problem: 'not_own' }, 'shoot_day')).toBe('Can’t be applied: gear names another department’s.');
    setLocale('es');
    expect(reviewFlagWords(outsideRecord('gear_item'))).toBe('Fuera de lo que una sugerencia puede cambiar: este elemento (gear_item) no es del propio departamento.');
    expect(reviewFlagWords({ kind: 'cant_apply', why: 'no_edit' })).toBe('Todavía no se puede aplicar: esta versión no aplica los cambios de un departamento.');
    expect(reviewFlagWords({ kind: 'invalid', field: 'gear_ids', problem: 'not_own' }, 'shoot_day')).toBe('No se puede aplicar: equipamiento nombra algo de otro departamento.');
  });
});
