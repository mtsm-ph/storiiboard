import { describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { departmentAssistantChange } from '../ops/assistantEdits';
import { newGearItem } from '../ops/gearEdits';
import { ASSISTANT_PROPS } from './assistantView';
import { addStretch } from './availability';
import { callSheet } from './callsheet';
import { pictureIsAi, shotFields } from './storyboard';
import { RECORD_TYPES, type JsonValue, type SbdRecord } from './record';
import { WEB_LEFT_OUT, WEB_PAGE_PROPS, WEB_SECTIONS, webPageDays, webPageRecords, type WebPageChoice, type WebSection } from './webPage';
import { printedJson } from '../../features/callsheets/fingerprint';
import { board } from '../../features/storyboard/board';
import { pictureView } from '../../features/storyboard/framePictures';
import { strokesOf } from '../../features/storyboard/sketch/strokes';
import { displayOps } from '../../features/export/deckDisplay';
import { planPageWords } from '../../features/export/planExport';
import { planPrintPage, printWeights } from '../../features/export/planRender';
import { stageOf } from '../../features/export/planStageStandIn';
import { dayPlanViews, planPages, projectPlanViews, type PlanPrintOptions } from '../../features/export/planPages';
import { fixtureRecord, harborLights, IDS } from '../../features/export/webPage/webPageFixture';
import { webPageRich } from '../../features/export/webPage/webPageRich';
import { markOwner, placeMarkChanges } from './planBlocking';
import { FLAG_ICON, startRoomChanges } from './plan';
import { cameraBody, cameraLens } from './planCamera';
import { lightWatts } from './planLight';
import { applyToRecords, type Change } from '../ops/ops';
import { placeIconChanges } from '../../features/birdseye/plan/planItems';
import { markupText } from '../../features/export/webPage/markup';
import { scheduleMarkup } from '../../features/export/webPage/schedule';
import { sceneSetups } from './setup';
import { frameDayId } from './shootDay';

// Export as a web page: the one table that says what goes (every prop of every record type, decided), and the records
// built from it. Nothing missing: what the call sheets, the storyboard and the plans read from the page's records is
// what they read from the project's. Nothing more: whatever is chosen, nothing left out is anywhere in the records.

type Records = Readonly<Record<string, SbdRecord>>;

const choice = (sections: readonly WebSection[], more: Partial<WebPageChoice> = {}): WebPageChoice => ({
  sections: new Set(sections),
  dayId: null,
  leaveOutContacts: false,
  leaveOutText: false,
  ...more,
});
const ALL = choice(WEB_SECTIONS);
const p = IDS.project;

describe('the web page’s table', () => {
  it('has every record type and every prop the assistant’s table has', () => {
    expect(Object.keys(WEB_PAGE_PROPS).sort()).toEqual([...RECORD_TYPES].sort());
    for (const type of RECORD_TYPES) {
      const assistant = [...Object.keys(ASSISTANT_PROPS[type].given), ...Object.keys(ASSISTANT_PROPS[type].leftOut)].sort();
      expect(Object.keys(WEB_PAGE_PROPS[type]).sort(), type).toEqual(assistant);
    }
  });

  it('decides, for its own type, every prop the app’s own edits write on a new record', () => {
    const records = { p: fixtureRecord('p', 'project', null), robin: fixtureRecord('robin', 'person', 'p', { name: 'Robin Vale' }) };
    const made = [...addStretch(records, 'robin', '2026-12-01', '2026-12-03', 'Away'), newGearItem(records, 'p'), ...departmentAssistantChange(records, 'p', 'wardrobe', false)];
    expect(made.filter((change) => change.kind === 'create')).toHaveLength(3);
    for (const change of made) {
      if (change.kind !== 'create') continue;
      for (const prop of Object.keys(change.record.props ?? {})) expect(Object.hasOwn(WEB_PAGE_PROPS[change.record.type], prop), `${change.record.type}.${prop}`).toBe(true);
    }
  });

  it('names the sections of every prop that goes, and none of one left out', () => {
    for (const [type, props] of Object.entries(WEB_PAGE_PROPS)) {
      for (const [prop, rule] of Object.entries(props)) {
        if (rule.how === 'left_out') expect(rule.for, `${type}.${prop}`).toEqual([]);
        else expect(rule.for.length, `${type}.${prop}`).toBeGreaterThan(0);
        for (const section of rule.for) expect(WEB_SECTIONS, `${type}.${prop}`).toContain(section);
      }
    }
  });

  it('leaves out these props in every section', () => {
    expect(WEB_LEFT_OUT).toEqual(LEFT_OUT);
  });

  it('sends contacts only by the print rule, and dialogue and action only as script text', () => {
    const by = (how: string) => Object.entries(WEB_PAGE_PROPS).flatMap(([type, props]) => Object.entries(props).filter(([, rule]) => rule.how === how).map(([prop]) => `${type}.${prop}`));
    expect(by('contact_print')).toEqual(['person.phone', 'person.email']);
    expect(by('contact_location')).toEqual(['location.contact_name', 'location.contact_phone']);
    expect(by('script_text')).toEqual(['shot.action', 'shot.dialogue']);
    expect(by('company')).toEqual(['project.company']);
  });
});

describe('nothing missing', () => {
  const records = harborLights();
  const page = webPageRecords(records, p, ALL);
  const zones = new Map<string, string | null>([[IDS.pier, 'America/New_York']]);

  it('gives every day’s call sheet as the project’s prints it, contacts on', () => {
    setLocale('en');
    const days = webPageDays(records, p, ALL);
    expect(days.map((d) => d.record.id)).toEqual([IDS.day1, IDS.day2, IDS.day3]);
    for (const day of days) {
      const own = callSheet(records, p, day.record.id, undefined, zones);
      const built = callSheet(page, p, day.record.id, undefined, zones);
      expect(own).not.toBeNull();
      if (!own || !built) continue;
      expect(printedJson(built, 'google', 'Harbor Lights'), day.record.id).toBe(printedJson(own, 'google', 'Harbor Lights'));
    }
    // Something real was compared: the day's people, their contacts by the print rule, the scenes and the hospital.
    const sheet = callSheet(page, p, IDS.day1, undefined, zones);
    expect(sheet?.crew.flatMap((g) => g.people.map((person) => person.contact?.phone))).toEqual(['+1 (555) 010-0101', '555-0102']);
    expect(sheet?.cast.map((c) => [c.person.fields.name, c.contact])).toEqual([['Mara', null]]);
    expect(sheet?.locations.map((l) => [l.fields.contact_phone, l.safety.hospital?.phone])).toEqual([['555-0104', '555-0111']]);
  });

  it('reads who is on a day as the app reads it, whatever the list holds', () => {
    setLocale('en');
    const peopleOf = (ids: JsonValue) => {
      const own = harborLights();
      const day = own[IDS.day1] as SbdRecord;
      own[IDS.day1] = { ...day, props: { ...day.props, people_ids: ids } };
      const built = webPageRecords(own, p, ALL);
      const ownSheet = callSheet(own, p, IDS.day1, undefined, zones);
      const builtSheet = callSheet(built, p, IDS.day1, undefined, zones);
      expect(ownSheet).not.toBeNull();
      if (!ownSheet || !builtSheet) throw new Error('no sheet');
      expect(printedJson(builtSheet, 'google', 'Harbor Lights'), JSON.stringify(ids)).toBe(printedJson(ownSheet, 'google', 'Harbor Lights'));
      return builtSheet.people.map((person) => person.record.id).sort();
    };
    const everyone = [IDS.mara, IDS.robin, IDS.teo, IDS.ida].sort();
    // A list holding anything but text reads as nobody having chosen: everyone, on the sheet and on the page.
    expect(peopleOf([IDS.robin, { id: IDS.robin }])).toEqual(everyone);
    expect(peopleOf([IDS.robin, 7])).toEqual(everyone);
    expect(peopleOf([{ id: IDS.robin }, { id: IDS.teo }])).toEqual(everyone);
    expect(peopleOf(IDS.robin)).toEqual(everyone);
    // An empty list is nobody; a list of text is those people.
    expect(peopleOf([])).toEqual([]);
    expect(peopleOf([IDS.robin])).toEqual([IDS.robin]);
  });

  /** The board as the storyboard PDF reads it: its scenes, and each frame's fields, picture, AI mark and sketch. */
  const boardRead = (from: Records) =>
    board(from, p).map((scene) => ({
      fields: scene.fields,
      shots: scene.shots.map(({ record }) => {
        // What the storyboard PDF prints of a frame: not its title, support, height, move or department ticks.
        const { number, size, lensMm, tStop, status, action, dialogue, mediaId, crop } = shotFields(record.props);
        const fields = { number, size, lensMm, tStop, status, action, dialogue, mediaId, crop };
        return { id: record.id, fields, ai: pictureIsAi(from, record.props), picture: pictureView(from, shotFields(record.props)), strokes: strokesOf(from, record.id) };
      }),
    }));

  it('gives the storyboard the scenes and frames the project’s gives it', () => {
    const own = boardRead(records);
    expect(boardRead(page)).toEqual(own);
    expect(own.flatMap((scene) => scene.shots.map((shot) => shot.id))).toEqual(['f1', 'f2', 'f3']);
    expect(own[0]?.shots[0]?.picture?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(own[0]?.shots[0]?.strokes).toHaveLength(1);
  });

  it('gives the plans the pages the project’s gives them', () => {
    const options: PlanPrintOptions = {
      paper: 'a4',
      unit: 'metres',
      underlay: true,
      grid: true,
      title: 'Harbor Lights',
      now: new Date('2026-12-14T12:00:00Z'),
      zones: new Map(),
      measure: (text, _face, size) => text.length * size * 0.6,
    };
    const own = JSON.stringify(planPages(records, p, projectPlanViews(records, p), options));
    expect(JSON.parse(JSON.stringify(planPages(page, p, projectPlanViews(page, p), options)))).toEqual(JSON.parse(own));
    // The legend lists the camera's body and the light's watts: the gear went.
    expect(own).toContain('Sony FX3');
    expect(own).toContain('650');
  });
});

describe('nothing more', () => {
  const records = harborLights();
  const SUBSETS: WebSection[][] = [...WEB_SECTIONS.map((s) => [s]), ...WEB_SECTIONS.flatMap((a, i) => WEB_SECTIONS.slice(i + 1).map((b) => [a, b])), [...WEB_SECTIONS]];
  const choices = SUBSETS.flatMap((sections) =>
    [null, IDS.day1].flatMap((dayId) =>
      [false, true].flatMap((leaveOutContacts) => [false, true].map((leaveOutText) => choice(sections, { dayId, leaveOutContacts, leaveOutText }))),
    ),
  );

  it('holds no marker of a prop left out, a record in the Trash or under it, an unknown type or prop, or a circle', () => {
    expect(choices).toHaveLength(11 * 2 * 4);
    for (const each of choices) {
      const json = JSON.stringify(webPageRecords(records, p, each));
      expect(json, `${[...each.sections].join('+')} ${String(each.dayId)} ${String(each.leaveOutContacts)} ${String(each.leaveOutText)}`).not.toContain('MARK:');
    }
  });

  it('holds what goes for the sections chosen alone', () => {
    const schedule = JSON.stringify(webPageRecords(records, p, choice(['schedule'])));
    for (const word of ['Ana walks', 'Robin Vale', '9 Harbor Walk', 'Sony FX3', 'Bring layers']) expect(schedule).not.toContain(word);
    // The header's title and company are on every page.
    expect(schedule).toContain('Harbor Lights');
    expect(schedule).toContain('Harbor Films');
    const sheets = JSON.stringify(webPageRecords(records, p, choice(['callSheets'])));
    for (const word of ['Ana walks', 'Sony FX3', 'Wide side']) expect(sheets).not.toContain(word);
    expect(sheets).toContain('9 Harbor Walk');
    const storyboard = webPageRecords(records, p, choice(['storyboard']));
    // The frames, their scenes, pictures and sketches, the logo, and the days' dates ("This day only" is that day in every
    // section, and the header names it): no person, place, plan or gear, and nothing of a day but its date.
    expect(Object.values(storyboard).map((r) => r.type).sort()).toEqual(['media', 'media', 'project', 'scene', 'scene', 'shoot_day', 'shoot_day', 'shoot_day', 'shot', 'shot', 'shot', 'stroke']);
    for (const day of Object.values(storyboard).filter((r) => r.type === 'shoot_day')) expect(Object.keys(day.props).filter((prop) => prop !== 'date')).toEqual([]);
  });

  it('leaves out dialogue and action with the switch, and every phone and email with the other, the hospital’s aside', () => {
    const text = JSON.stringify(webPageRecords(records, p, choice(WEB_SECTIONS, { leaveOutText: true })));
    expect(text).not.toContain('Ana walks');
    expect(text).not.toContain('Where were you');
    const none = JSON.stringify(webPageRecords(records, p, choice(WEB_SECTIONS, { leaveOutContacts: true })));
    for (const contact of ['010-0101', 'robin@', '555-0102', '555-0103', '555-0104', 'Lou']) expect(none).not.toContain(contact);
    expect(none).toContain('555-0111');
    expect(none).toContain('3 Bay Road');
    // With contacts on: by the print rule (cast off by default), and only the page's days' locations' contacts.
    const on = JSON.stringify(webPageRecords(records, p, ALL));
    expect(on).toContain('robin@harbor.example');
    expect(on).toContain('555-0104');
    expect(on).not.toContain('555-0103');
    expect(on).not.toContain('mara@');
    expect(on).not.toContain('555-0105');
  });

  it('keeps of a day not on the page its date alone, and only the page’s days’ sheets and people', () => {
    const one = webPageRecords(records, p, choice(WEB_SECTIONS, { dayId: IDS.day2 }));
    expect(one[IDS.day1]?.props).toEqual({ date: '2026-12-14' });
    expect(one[IDS.day3]?.props).toEqual({});
    expect(one.cs1).toBeUndefined();
    expect(one.cs2?.props).toEqual({ notes: 'Day two.' });
    expect(one[IDS.mara]).toBeUndefined();
    expect(one[IDS.robin]?.props.name).toBe('Robin Vale');
    expect(webPageDays(one, p, choice(WEB_SECTIONS, { dayId: IDS.day2 })).map((d) => d.number)).toEqual([2]);
  });

  it('builds new records: no Trash fields, no time but when it was made, nothing of the stored one', () => {
    const page = webPageRecords(records, p, ALL);
    for (const record of Object.values(page)) {
      expect(Object.keys(record).sort()).toEqual(['createdAt', 'id', 'parentId', 'props', 'sortKey', 'trashedAt', 'trashedBy', 'type', 'updatedAt']);
      expect([record.trashedAt, record.trashedBy, record.updatedAt]).toEqual([null, null, '']);
      expect(record).not.toBe(records[record.id]);
    }
    expect(page.gone).toBeUndefined();
    expect(page.under).toBeUndefined();
    expect(page.reel).toBeUndefined();
    expect(page.loopA).toBeUndefined();
    expect(page.other).toBeUndefined();
    expect(page.spare).toBeUndefined();
    expect(page.themeimg).toBeUndefined();
    expect(page.logo?.props).toEqual({ kind: 'image', file: records.logo?.props.file, width: 200, height: 80, role: 'company_logo' });
    expect(page[p]?.props.company).toEqual({ profile_id: '', name: 'Harbor Films', logo_id: 'logo' });
  });

  it('lets a stored key named __proto__ or constructor do no harm', () => {
    const page = webPageRecords(records, p, ALL);
    const props = page[IDS.dock]?.props ?? {};
    expect(Object.getPrototypeOf(props)).toBe(Object.prototype);
    expect(Object.hasOwn(props, '__proto__')).toBe(false);
    expect(Object.hasOwn(props, 'constructor')).toBe(false);
    expect((({}) as Record<string, unknown>).polluted).toBeUndefined();
    // A record whose id is __proto__ is only ever a key.
    const odd = harborLights([fixtureRecord('__proto__', 'scene', p, { number: '7', name: 'Odd' })]);
    const built = webPageRecords(odd, p, ALL);
    expect(Object.hasOwn(built, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(built)).toBe(Object.prototype);
  });

  it('builds nothing for a project id that isn’t a live project', () => {
    expect(webPageRecords(records, 'nope', ALL)).toEqual({});
    expect(webPageRecords(records, IDS.dock, ALL)).toEqual({});
    const trashed = { ...records, [p]: { ...(records[p] as SbdRecord), trashedAt: '2026-12-09T10:00:00.000Z' } };
    expect(webPageRecords(trashed, p, ALL)).toEqual({});
  });

  it('reads an unknown type as nothing', () => {
    expect(Object.hasOwn(WEB_PAGE_PROPS, 'reel')).toBe(false);
    // What the records hold: nothing of a record whose type the table doesn't know, nor of one whose
    // type is a name every object has.
    const odd = harborLights([
      fixtureRecord('reel2', 'reel' as SbdRecord['type'], p, { name: 'MARK:reel2' }),
      fixtureRecord('ctor', 'constructor' as SbdRecord['type'], p, { name: 'MARK:ctor' }),
      fixtureRecord('proto', '__proto__' as SbdRecord['type'], p, { name: 'MARK:proto' }),
    ]);
    for (const each of [ALL, choice(['schedule']), choice(['plans'], { dayId: IDS.day1 })]) {
      const built = webPageRecords(odd, p, each);
      for (const id of ['reel', 'reel2', 'ctor', 'proto']) expect(Object.hasOwn(built, id), id).toBe(false);
      expect(JSON.stringify(built)).not.toContain('MARK:');
    }
  });
});

/** Every prop no section of the page needs (WEB_LEFT_OUT), pinned: a change here is a change to what the page holds. */
const LEFT_OUT: readonly string[] = [
  'project.name', 'project.hmu_minutes', 'project.notes', 'project.state', 'project.stage', 'project.logline', 'project.format', 'project.runtime',
  'project.deliverables', 'project.shot_letters_allow_io', 'project.currency', 'project.look', 'project.client',
  'project.assistant_contact_details',
  'scene.characters', 'scene.numbers_locked', 'scene.breakdown_props', 'scene.breakdown_wardrobe', 'scene.breakdown_vehicles',
  'scene.breakdown_stunts', 'scene.breakdown_vfx', 'scene.department_approvals', 'scene.palette',
  'shot.title', 'shot.support', 'shot.move', 'shot.departments', 'shot.department_status', 'shot.gear_ids',
  'shot.custom', 'shot.clip',
  'note.text',
  'media.mime', 'media.color_space', 'media.source_name', 'media.source_path', 'media.source_size',
  'media.byte_size', 'media.url', 'media.title', 'media.duration_frames', 'media.fps', 'media.start_timecode',
  'media.sar', 'media.rotation', 'media.codec', 'media.has_audio', 'media.hdr', 'media.bit_depth', 'media.poster',
  'media.lut', 'media.from_video', 'media.taken_at', 'media.taken_offset', 'media.gps_latitude',
  'media.gps_longitude', 'media.issue_version', 'media.issued_at', 'media.issued_by', 'media.issued_zone',
  'media.fingerprint', 'media.fingerprint_version', 'media.format', 'media.imported_at', 'media.folder_id',
  'media.sharing', 'media.sharing_departments',
  'location.contact_email', 'location.notes', 'location.custom', 'location.map_moved', 'location.light_photo_id',
  'person.notes', 'person.custom', 'person.full_view', 'person.assistant_all_departments',
  'department.name', 'department.department', 'department.assistant_may_read',
  'gear_item.focal_equivalent', 'gear_item.department', 'gear_item.quantity', 'gear_item.source', 'gear_item.owner', 'gear_item.day_rate',
  'gear_item.notes',
  'shoot_day.notes', 'shoot_day.crew', 'shoot_day.gear_ids',
  'plan.name', 'plan.location_id', 'plan.ceiling_height_m',
  'plan_item.at_photo', 'plan_item.copied_from', 'plan_item.points', 'plan_item.from', 'plan_item.to', 'plan_item.locked',
  'plan_item.scaled', 'plan_item.scale_m',
  'board.name', 'board.kind', 'board.department', 'board.page_format', 'board.page_orientation', 'board.scene_ids',
  'board.location_ids', 'board.character_ids', 'board.background',
  'board_item.kind', 'board_item.x', 'board_item.y', 'board_item.width', 'board_item.height', 'board_item.rotation',
  'board_item.text', 'board_item.title', 'board_item.label', 'board_item.color', 'board_item.fill',
  'board_item.stroke', 'board_item.font_family', 'board_item.font_size', 'board_item.font_weight',
  'board_item.font_italic', 'board_item.align', 'board_item.media_id', 'board_item.file', 'board_item.source_name',
  'board_item.source_path', 'board_item.url', 'board_item.shot_id', 'board_item.scene_id', 'board_item.field',
  'board_item.from', 'board_item.to', 'board_item.route', 'board_item.start_head', 'board_item.end_head',
  'board_item.orientation', 'board_item.crop', 'board_item.border', 'board_item.border_color',
  'board_item.border_width', 'board_item.credit', 'board_item.poster', 'board_item.name', 'board_item.format',
  'board_item.background',
  'suggestion.kind', 'suggestion.target_id', 'suggestion.target_type', 'suggestion.target_label',
  'suggestion.target_updated_at', 'suggestion.status', 'suggestion.source', 'suggestion.scope',
  'suggestion.change_file_id', 'suggestion.author', 'suggestion.note', 'suggestion.data', 'suggestion.suggested_at',
  'suggestion.decided_by', 'suggestion.decided_at', 'suggestion.created_id', 'suggestion.after_suggestion',
  'suggestion.copy_id', 'suggestion.copy_group', 'suggestion.withdrawn_at', 'suggestion.copy_update',
  'availability.from', 'availability.to', 'availability.state', 'availability.note',
  'settings_preset.name', 'settings_preset.settings',
  'folder.name', 'folder.department', 'folder.sharing', 'folder.sharing_departments',
];

describe('what goes for a day and for a picture', () => {
  it('keeps the frames’ days for the storyboard alone, so one day is that day’s frames and the header can name it', () => {
    const picked = choice(['storyboard'], { dayId: IDS.day2 });
    const one = webPageRecords(harborLights(), p, picked);
    expect(one.f3?.props.shoot_day_id).toBe(IDS.day2);
    expect(one[IDS.day2]?.props).toEqual({ date: '2026-12-15' });
    // A day not on the page keeps its date alone; the one day is numbered among them.
    expect(one[IDS.day1]?.props).toEqual({ date: '2026-12-14' });
    expect(webPageDays(one, p, picked).map((d) => d.number)).toEqual([2]);
  });

  it('lets a picture go by the frame or underlay on the page that names it, wherever it sits, if it isn’t itself in the Trash', () => {
    const records = harborLights([
      // An imported file's frame naming a picture filed under a location, and one under a trashed scene.
      fixtureRecord('elsewhere', 'media', IDS.pier, { kind: 'image', file: 'e'.repeat(64), width: 40, height: 30, taken_at: 'MARK:taken' }),
      fixtureRecord('buried', 'media', 'gone', { kind: 'image', file: 'b'.repeat(64), width: 40, height: 30 }),
      fixtureRecord('f4', 'shot', IDS.diner, { number: '2B', status: 'need', media_id: 'elsewhere', shoot_day_id: IDS.day2 }),
      fixtureRecord('f5', 'shot', IDS.diner, { number: '2C', status: 'need', media_id: 'buried', shoot_day_id: IDS.day2 }),
      fixtureRecord('binned', 'media', IDS.diner, { kind: 'image', file: 'd'.repeat(64), width: 40, height: 30 }, '2026-12-09T10:00:00.000Z'),
      fixtureRecord('f6', 'shot', IDS.diner, { number: '2D', status: 'need', media_id: 'binned', shoot_day_id: IDS.day2 }),
      fixtureRecord('f7', 'shot', IDS.diner, { number: '2E', status: 'need', media_id: 'never-was', shoot_day_id: IDS.day2 }),
      // An underlay naming a picture under the project.
      fixtureRecord('room-pic', 'media', p, { kind: 'image', file: 'a'.repeat(64), width: 100, height: 80 }),
      fixtureRecord('underlay1', 'plan_item', 'room1', { kind: 'underlay', media_id: 'room-pic', x: 0, y: 0, width: 500, height: 400 }),
    ]);
    const story = webPageRecords(records, p, choice(['storyboard']));
    expect(story.elsewhere?.props).toEqual({ kind: 'image', file: 'e'.repeat(64), width: 40, height: 30 });
    // Under a scene in the Trash, the board still shows it (pictureView asks only that the picture itself isn't): so does
    // the page, and the frame keeps its name.
    expect(story.buried?.props).toEqual({ kind: 'image', file: 'b'.repeat(64), width: 40, height: 30 });
    expect(story.f5?.props.media_id).toBe('buried');
    // A frame naming a picture that is there but doesn't go shows empty (one itself in the Trash, as the board shows it);
    // one naming nothing keeps the name, so it says it's missing, as the board does.
    expect(story.binned).toBeUndefined();
    expect(story.f6?.props.media_id).toBeUndefined();
    expect(story.f7?.props.media_id).toBe('never-was');
    for (const id of ['f4', 'f5', 'f6', 'f7']) {
      expect(pictureView(story, shotFields((story[id] as SbdRecord).props)), id).toEqual(pictureView(records, shotFields((records[id] as SbdRecord).props)));
    }
    expect(pictureView(records, shotFields((records.f5 as SbdRecord).props))?.sha256).toBe('b'.repeat(64));
    expect(pictureView(records, shotFields((records.f6 as SbdRecord).props))).toBeNull();
    expect(pictureView(story, shotFields((story.f7 as SbdRecord).props))?.sha256).toBe('');
    expect(story['room-pic']).toBeUndefined();
    // Its parent isn't in the map, and no reader minds: the board draws it, the scene's frames are all there.
    expect(story[IDS.pier]).toBeUndefined();
    const f4 = story.f4 as SbdRecord;
    expect(pictureView(story, shotFields(f4.props))?.sha256).toBe('e'.repeat(64));
    expect(board(story, p).find((scene) => scene.record.id === IDS.diner)?.shots.map((s) => s.record.id)).toEqual(['f3', 'f4', 'f5', 'f6', 'f7']);
    // A frame not on the page (another day's) names no picture that goes.
    expect(webPageRecords(records, p, choice(['storyboard'], { dayId: IDS.day1 })).elsewhere).toBeUndefined();
    const plans = webPageRecords(records, p, choice(['plans']));
    expect(plans['room-pic']?.props).toEqual({ kind: 'image', file: 'a'.repeat(64), width: 100, height: 80 });
    expect(plans.elsewhere).toBeUndefined();
    expect(() => planPages(plans, p, projectPlanViews(plans, p), { paper: 'letter', unit: 'metres', underlay: true, grid: true, title: 'Harbor Lights', now: new Date(), zones: new Map(), measure: (text, _face, size) => text.length * size * 0.5 })).not.toThrow();
    // The logo's rule stays: under the project, named by the company, with its role.
    expect(story.logo?.props.role).toBe('company_logo');
  });
});

describe('only what the page prints is in its records', () => {
  it('holds a location only where a frame on the page is shot, and its sheet-only props only on a sheet', () => {
    const records = harborLights([
      fixtureRecord('cove', 'location', p, { name: 'MARK:cove', parking: 'MARK:cove-parking' }),
      fixtureRecord('yard', 'location', p, { name: 'Yard', parking: 'Yard parking', address: '1 Yard Road' }),
      fixtureRecord('fYard', 'shot', IDS.diner, { number: '2B', status: 'need', shoot_day_id: IDS.day2, location_id: 'yard' }),
    ]);
    const all = webPageRecords(records, p, ALL);
    expect(all.cove).toBeUndefined();
    expect(all.yard?.props).toMatchObject({ name: 'Yard', parking: 'Yard parking', address: '1 Yard Road' });
    // Another day's location is on no page of day 1.
    expect(webPageRecords(records, p, choice(WEB_SECTIONS, { dayId: IDS.day1 })).yard).toBeUndefined();
    // The boat shed: its scene goes, but no frame on the page is shot there, so nothing prints it.
    expect(all[IDS.shed]).toBeUndefined();
    expect(all[IDS.pier]?.props.parking).toBe('Lot B');
    // A room's location prints nowhere: the plans' sun is the frames' location's.
    const room = Object.values(records).find((r) => r.type === 'plan' && r.props.kind === 'room') as SbdRecord;
    const placed = harborLights([fixtureRecord('cove', 'location', p, { name: 'Cove' })]);
    placed[room.id] = { ...room, props: { ...room.props, location_id: 'cove' } };
    expect(webPageRecords(placed, p, choice(['plans'])).cove).toBeUndefined();
    expect(webPageRecords(placed, p, choice(['plans'], { dayId: IDS.day2 })).cove).toBeUndefined();
  });

  it('holds a character only when a scene on a sheet or a mark on a plan is theirs', () => {
    const records = harborLights([
      fixtureRecord('cara', 'character', p, { name: 'MARK:cara' }),
      fixtureRecord('dot', 'character', p, { name: 'Dot' }),
      fixtureRecord('olden', 'character', p, { name: 'Olden' }),
      fixtureRecord('sc3', 'scene', p, { number: '3', name: 'Shore', characters: ['olden'] }),
      fixtureRecord('f9', 'shot', 'sc3', { number: '3A', status: 'need', shoot_day_id: IDS.day2 }),
    ]);
    const blocking = Object.values(records).find((r) => r.type === 'plan_item' && r.parentId !== null && records[r.parentId]?.props.kind === 'room');
    if (!blocking) throw new Error('no item');
    records.mark1 = fixtureRecord('mark1', 'plan_item', blocking.parentId, { kind: 'mark', character_id: 'dot', x: 0, y: 0 });
    const all = webPageRecords(records, p, ALL);
    expect(all.cara).toBeUndefined();
    expect(all.ana?.props.name).toBe('Ana');
    // A mark naming a character who isn't in its scene is a tape mark, as the app draws it.
    expect(all.dot).toBeUndefined();
    // The older names list, as sceneCharacters reads it.
    expect(all.olden?.props.name).toBe('Olden');
    // On a page of day 1, scene 3 isn't there: nor is its character.
    expect(webPageRecords(records, p, choice(WEB_SECTIONS, { dayId: IDS.day1 })).olden).toBeUndefined();
  });

  it('holds a room only when a scene on the page uses it, and the watermark only when the PDFs carry it', () => {
    const records = harborLights([fixtureRecord('spareRoom', 'plan', p, { kind: 'room', name: 'MARK:spareRoom' })]);
    const room = Object.values(records).find((r) => r.type === 'plan' && r.props.kind === 'room' && r.id !== 'spareRoom') as SbdRecord;
    const plans = webPageRecords(records, p, choice(['plans']));
    expect(plans.spareRoom).toBeUndefined();
    expect(plans[room.id]).toBeDefined();
    // Day 2's scene uses no room, and the dock isn't on it.
    expect(webPageRecords(records, p, choice(['plans'], { dayId: IDS.day2 }))[room.id]).toBeUndefined();
    const marked = (watermark: JsonValue) => {
      const own = harborLights();
      own[p] = { ...(own[p] as SbdRecord), props: { ...(own[p] as SbdRecord).props, watermark } };
      return webPageRecords(own, p, ALL)[p]?.props.watermark;
    };
    expect(marked({ text: 'HARBOR', applies_to: ['png'] })).toBeUndefined();
    expect(marked({ text: 'HARBOR', applies_to: ['review'] })).toBeUndefined();
    expect(marked({ text: ' ', applies_to: ['pdf'] })).toBeUndefined();
    expect(marked({ text: 'HARBOR', applies_to: ['pdf'] })).toEqual({ text: 'HARBOR', applies_to: ['pdf'] });
    // No list at all reads as the default, which is on the PDFs.
    expect(marked({ text: 'HARBOR' })).toEqual({ text: 'HARBOR' });
  });

  it('keeps a person’s phone and email only when a sheet prints them', () => {
    const records = harborLights([fixtureRecord('zia', 'person', p, { name: 'Zia', departments: ['cast'], contact_on_sheet: true, phone: 'MARK:zia-phone', email: 'MARK:zia-email' })]);
    const day = records[IDS.day1] as SbdRecord;
    const dayProps = { ...day.props };
    delete dayProps.people_ids;
    records[IDS.day1] = { ...day, props: dayProps };
    const page = webPageRecords(records, p, ALL);
    // On the day (everyone is), on no sheet's cast: no scene of hers that day.
    expect(page.zia?.props).toEqual({ name: 'Zia', departments: ['cast'], contact_on_sheet: true });
    expect(page[IDS.robin]?.props.phone).toBe('+1 (555) 010-0101');
  });
});

/** A small seeded generator (mulberry32), so a shuffle is the same on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The records in another order: the same records, keyed again in a shuffled order. */
function shuffled(records: Records, seed: number): Records {
  const next = seeded(seed);
  const entries = Object.entries(records);
  for (let i = entries.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [entries[i], entries[j]] = [entries[j] as [string, SbdRecord], entries[i] as [string, SbdRecord]];
  }
  return Object.fromEntries(entries);
}

const reversed = (records: Records): Records => Object.fromEntries(Object.entries(records).reverse());

/** Harbor Lights with these records changed: each given by id, with its new parent. */
function filed(moves: Readonly<Record<string, string | null>>, extra: readonly SbdRecord[] = []): Record<string, SbdRecord> {
  const records = harborLights(extra);
  for (const [id, parentId] of Object.entries(moves)) records[id] = { ...(records[id] as SbdRecord), parentId };
  return records;
}

describe('what goes is found by one walk down from the project', () => {
  const zones = new Map<string, string | null>([[IDS.pier, 'America/New_York']]);

  it('keeps a place and a room filed under a location, whatever order the records are in', () => {
    setLocale('en');
    // An imported file: a frame of day 1 shot at the boat shed, and scene 1's room filed under the shed.
    const records = filed({ room1: IDS.shed }, [fixtureRecord('fShed', 'shot', IDS.dock, { number: '1C', status: 'need', shoot_day_id: IDS.day1, location_id: IDS.shed })]);
    for (const each of [records, reversed(records)]) {
      const page = webPageRecords(each, p, ALL);
      expect(page[IDS.shed]?.props.name).toBe('Boat shed');
      expect(page.room1?.props.kind).toBe('room');
      for (const day of webPageDays(each, p, ALL)) {
        const own = callSheet(each, p, day.record.id, undefined, zones);
        const built = callSheet(page, p, day.record.id, undefined, zones);
        if (!own || !built) throw new Error('no sheet');
        expect(printedJson(built, 'google', 'Harbor Lights'), day.record.id).toBe(printedJson(own, 'google', 'Harbor Lights'));
      }
    }
  });

  it('gives the same records whatever order they are in', () => {
    const records = webPageRich();
    const choices = [ALL, ...WEB_SECTIONS.map((section) => choice([section])), choice(WEB_SECTIONS, { dayId: IDS.day2 })];
    const own = choices.map((each) => webPageRecords(records, p, each));
    for (let seed = 1; seed <= 20; seed += 1) {
      const other = shuffled(records, seed);
      expect(Object.keys(other)).not.toEqual(Object.keys(records));
      for (const [n, each] of choices.entries()) expect(webPageRecords(other, p, each), `seed ${String(seed)}, choice ${String(n)}`).toEqual(own[n]);
    }
  }, 30_000);

  it('takes what another record names wherever it sits, only while it isn’t itself in the Trash', () => {
    const plans = choice(['plans']);
    const story = choice(['storyboard']);
    // Each filed under the boat shed, under scene `gone` (in the Trash), under an id that names nothing and under nothing:
    // the app's readers never ask what it sits under. Itself in the Trash, no reader takes it.
    for (const [id, picked] of [
      ['room1', plans],
      [IDS.pier, ALL],
      ['ana', ALL],
      [IDS.mara, ALL],
      ['lens1', plans],
      ['pic1', story],
    ] as const) {
      for (const parentId of [IDS.shed, 'gone', 'never-was', null]) {
        expect(webPageRecords(filed({ [id]: parentId }), p, picked)[id], `${id} under ${String(parentId)}`).toBeDefined();
      }
      const binned = harborLights();
      binned[id] = { ...(binned[id] as SbdRecord), trashedAt: '2026-12-09T10:00:00.000Z', trashedBy: 'robin' };
      expect(webPageRecords(binned, p, picked)[id], `${id} in the Trash`).toBeUndefined();
    }
    // A camera body is read only under the project (projectBodies): one filed elsewhere is no body at all.
    expect(webPageRecords(harborLights(), p, plans).body1?.props.name).toBe('Sony FX3');
    expect(webPageRecords(filed({ body1: IDS.shed }), p, plans).body1).toBeUndefined();
  });

  it('never takes a kind from where the app never reads it', () => {
    const records = harborLights([
      fixtureRecord('fLoose', 'shot', p, { number: '9A', status: 'need', shoot_day_id: IDS.day1 }),
      fixtureRecord('suInFrame', 'setup', 'f1', { name: 'Inside' }),
      fixtureRecord('planInScene', 'plan', IDS.dock, { kind: 'setup' }),
      fixtureRecord('itemInSetup', 'plan_item', IDS.setup, { kind: 'icon', icon: 'set-art/table', x: 0, y: 0, width: 100, height: 100 }),
      fixtureRecord('strokeInScene', 'stroke', IDS.dock, { tool: 'pen', points: [0, 0, 1, 1], width: 2 }),
      fixtureRecord('cs1b', 'callsheet', IDS.day1, { notes: 'A second sheet' }),
    ]);
    for (const each of [ALL, choice(WEB_SECTIONS, { dayId: IDS.day1 })]) {
      const page = webPageRecords(records, p, each);
      for (const id of ['fLoose', 'suInFrame', 'planInScene', 'itemInSetup', 'strokeInScene', 'cs1b']) expect(page[id], id).toBeUndefined();
      expect(page.cs1?.props.notes).toBe('Bring layers.');
    }
  });

  it('keeps a setup not on the day bare, so the one on it keeps its number', () => {
    const records = harborLights([
      fixtureRecord('su0', 'setup', IDS.dock, { name: 'Early' }),
      fixtureRecord('f0', 'shot', IDS.dock, { number: '1E', status: 'need', shoot_day_id: IDS.day2, setup_id: 'su0' }),
      fixtureRecord('plan0', 'plan', 'su0', { kind: 'setup' }),
      fixtureRecord('item0', 'plan_item', 'plan0', { kind: 'icon', icon: 'set-art/table', x: 0, y: 0, width: 100, height: 100 }),
    ]);
    const page = webPageRecords(records, p, choice(WEB_SECTIONS, { dayId: IDS.day1 }));
    expect(page.su0?.props).toEqual({});
    expect(page.plan0).toBeUndefined();
    expect(page.item0).toBeUndefined();
    expect(sceneSetups(page, IDS.dock).map((setup) => [setup.record.id, setup.number])).toEqual([
      ['su0', 1],
      [IDS.setup, 2],
    ]);
    expect(sceneSetups(records, IDS.dock).find((setup) => setup.record.id === IDS.setup)?.number).toBe(2);
  });

  it('keeps a scene whose frames on the day are all shot bare on the call sheets, which say nothing is left', () => {
    setLocale('en');
    const records = harborLights();
    records.f3 = { ...(records.f3 as SbdRecord), props: { ...(records.f3 as SbdRecord).props, status: 'have' } };
    const page = webPageRecords(records, p, choice(['callSheets']));
    expect(page[IDS.diner]?.props).toEqual({});
    const own = callSheet(records, p, IDS.day2, undefined, zones);
    const built = callSheet(page, p, IDS.day2, undefined, zones);
    expect(own?.nothingLeft).toBe(true);
    expect(built?.nothingLeft).toBe(true);
    if (!own || !built) throw new Error('no sheet');
    expect(printedJson(built, 'google', 'Harbor Lights')).toBe(printedJson(own, 'google', 'Harbor Lights'));
  });

  it('draws a camera that names no body with the project’s first body, though another body goes too', () => {
    setLocale('en');
    const records = webPageRich();
    // Day 2's plans: one camera on the Alexa, one on the phone, two naming none (the FX3, the project's first).
    const page = webPageRecords(records, p, choice(['plans'], { dayId: IDS.day2 }));
    expect(page.body2).toBeDefined();
    expect(page.body1?.props.name).toBe('Sony FX3');
    const views = dayPlanViews(records, p, IDS.day2);
    const measure = (text: string, _face: unknown, size: number) => text.length * size * 0.6;
    // What the pages draw and say (an item's spoken label on the canvas isn't printed).
    const read = (from: Records) =>
      JSON.stringify(
        planPages(from, p, views, { paper: 'a4', unit: 'metres', underlay: true, grid: true, title: 'Harbor Lights', now: new Date('2026-12-14T12:00:00Z'), zones: new Map(), measure }).map(
          (page) => planPrintPage(page, page.plan ? printWeights(displayOps(stageOf(page.plan))) : null, planPageWords(page, { noScaleWords: true }), measure).ops,
        ),
      );
    // Read against the project less the other days' frames: a one-day page holds that day's frames alone.
    const theDay = Object.fromEntries(Object.entries(records).filter(([, r]) => r.type !== 'shot' || frameDayId(records, r) === IDS.day2));
    expect(read(page)).toBe(read(theDay));
  });

  it('keeps Ben’s mark Ben’s on a page of the plans alone', () => {
    const records = webPageRich();
    const page = webPageRecords(records, p, choice(['plans']));
    const mark = page.markOldBen as SbdRecord;
    expect(markOwner(records, records.markOldBen as SbdRecord)).toEqual({ kind: 'character', id: 'ben' });
    expect(markOwner(page, mark)).toEqual({ kind: 'character', id: 'ben' });
  });
});

describe('what another names goes as the app’s own reader takes it', () => {
  const zones = new Map<string, string | null>([[IDS.pier, 'America/New_York']]);
  const AT = '2026-12-07T10:00:00.000Z';

  it('names both places on the sheet and the schedule when one is filed under a scene in the Trash', () => {
    setLocale('en');
    // The review's case: the pier filed under a scene in the Trash; two scenes at the boat shed, the second one's frame
    // shot at the pier.
    const records = filed({ [IDS.pier]: 'gone' }, [
      fixtureRecord('sc3', 'scene', p, { number: '3', name: 'Slip', int_ext: 'INT', day_night: 'DAY', location_id: IDS.shed }),
      fixtureRecord('f8', 'shot', 'sc3', { number: '3A', status: 'need', shoot_day_id: IDS.day2, location_id: IDS.pier }),
      fixtureRecord('f9', 'shot', IDS.diner, { number: '2B', status: 'need', shoot_day_id: IDS.day2 }),
    ]);
    const page = webPageRecords(records, p, ALL);
    const own = callSheet(records, p, IDS.day2, undefined, zones);
    const built = callSheet(page, p, IDS.day2, undefined, zones);
    if (!own || !built) throw new Error('no sheet');
    expect(printedJson(built, 'google', 'Harbor Lights')).toBe(printedJson(own, 'google', 'Harbor Lights'));
    expect(own.locations.map((location) => location.fields.name)).toEqual(['Boat shed', 'Pier 9']);
    expect(own.locations.map((location) => location.safety.hospital?.name ?? null)).toEqual([null, 'Bay General']);
    const schedule = (from: Records) => markupText(scheduleMarkup({ records: from, projectId: p, days: webPageDays(from, p, ALL), sheetIds: null }));
    expect(schedule(page)).toBe(schedule(records));
    expect(schedule(records)).toContain('Pier 9');
    expect(schedule(records)).toContain('Boat shed');
  });

  it('keeps a mark nobody’s that an older scene’s names could give to the wrong one of two characters of one name', () => {
    let records: Records = harborLights([
      // Two characters named Ben: `ben` first by sort key, then `ben2`.
      fixtureRecord('ben2', 'character', p, { name: 'Ben' }),
      fixtureRecord('older', 'scene', p, { number: '5', name: 'Older', int_ext: 'INT', day_night: 'DAY', characters: ['Ben'] }),
      fixtureRecord('newer', 'scene', p, { number: '6', name: 'Newer', int_ext: 'INT', day_night: 'DAY', character_ids: ['ben2'] }),
    ]);
    const apply = (changes: readonly Change[]) => {
      expect(changes.length).toBeGreaterThan(0);
      records = applyToRecords(records, changes, AT, 'local').records;
    };
    const size = { width: 0.5, depth: 0.5 };
    for (const [scene, mark] of [
      ['older', 'markOlder'],
      ['newer', 'markNewer'],
    ] as const) {
      apply(startRoomChanges(records, p, scene, `room-${scene}`));
      apply(placeMarkChanges(records, { sceneId: scene, setupId: null }, { x: 0, y: 0 }, size, null, mark, `block-${scene}`));
      apply([{ kind: 'update', id: mark, set: { character_id: 'ben2' } }]);
    }
    const page = webPageRecords(records, p, choice(['plans']));
    for (const mark of ['markOlder', 'markNewer']) {
      expect(page[mark], mark).toBeDefined();
      expect(markOwner(page, page[mark] as SbdRecord), mark).toEqual(markOwner(records, records[mark] as SbdRecord));
    }
    // The older scene's "Ben" is the first Ben: the mark naming the other is a tape mark.
    expect(markOwner(records, records.markOlder as SbdRecord)).toBeNull();
    expect(markOwner(records, records.markNewer as SbdRecord)).toEqual({ kind: 'character', id: 'ben2' });
    expect(page.older?.props.character_ids).toEqual(['ben']);
    expect(page.older?.props.characters).toBeUndefined();
  });

  it('sends gear only for what is read of it', () => {
    let records: Records = harborLights([
      fixtureRecord('bodyX', 'gear_item', p, { name: 'Spare body', kind: 'camera_body', sensor_width_mm: 24, sensor_height_mm: 13 }),
      fixtureRecord('flagGear', 'gear_item', p, { name: 'Flag kit', kind: 'gear', watts: 10 }),
      fixtureRecord('narrow', 'plan_item', 'room1', { kind: 'icon', icon: 'set-art/table', x: 0, y: 0, height: 100 }),
    ]);
    const apply = (changes: readonly Change[]) => {
      expect(changes.length).toBeGreaterThan(0);
      records = applyToRecords(records, changes, AT, 'local').records;
    };
    apply(placeIconChanges(records, { sceneId: IDS.dock, setupId: IDS.setup }, FLAG_ICON, { x: 1, y: 0 }, 'flagA'));
    apply([
      // A frame's lens that is a body, and a camera's lens that is a light's gear.
      { kind: 'update', id: 'f1', set: { lens_id: 'bodyX' } },
      { kind: 'update', id: IDS.camera, set: { lens_id: 'fresnel' } },
      { kind: 'update', id: 'flagA', set: { gear_id: 'flagGear' } },
    ]);
    const plans = choice(['plans']);
    // The light without watts of its own: its gear's are read, so the gear goes.
    const without = webPageRecords(records, p, plans);
    expect(lightWatts(records, IDS.light)).toMatchObject({ from: 'gear' });
    expect(without.fresnel?.props.watts).toBe(650);
    expect(without.bodyX).toBeUndefined();
    expect(without.flagGear).toBeUndefined();
    expect(without.flagA).toBeDefined();
    expect(without.narrow).toBeUndefined();
    // With watts of its own, nothing is read of the gear, and the camera's lens naming it sends nothing either.
    apply([{ kind: 'update', id: IDS.light, set: { watts: 300 } }]);
    const own = webPageRecords(records, p, plans);
    expect(own.fresnel).toBeUndefined();
    expect(own.bodyX).toBeUndefined();
    expect(own.flagGear).toBeUndefined();
  });

  it('sends a camera’s own lens only while the page holds no frame the camera shows', () => {
    const records = harborLights([
      fixtureRecord('spare35', 'gear_item', p, { name: 'Spare 35', kind: 'lens', focal_min_mm: 35, focal_max_mm: 35, squeeze: 1.5 }),
      // A frame of day 2 in the same setup, on no camera: that day's page prints the plan with none of the camera's own.
      fixtureRecord('f4', 'shot', IDS.dock, { number: '1C', status: 'need', shoot_day_id: IDS.day2, setup_id: IDS.setup }),
    ]);
    const cam = records[IDS.camera] as SbdRecord;
    records[IDS.camera] = { ...cam, props: { ...cam.props, lens_id: 'spare35', lens_mm: 35 } };
    const whole = webPageRecords(records, p, choice(['plans']));
    expect(cameraLens(whole, IDS.camera)).toMatchObject({ from: 'frame', lens: { record: { id: 'lens1' } } });
    expect(whole.spare35).toBeUndefined();
    const day2 = webPageRecords(records, p, choice(['plans'], { dayId: IDS.day2 }));
    expect(day2.f1).toBeUndefined();
    expect(day2.f4).toBeDefined();
    expect(cameraLens(day2, IDS.camera)).toMatchObject({ from: 'camera', mm: 35, squeeze: 1.5, lens: { record: { id: 'spare35' } } });
    expect(day2.lens1).toBeUndefined();
  });

  it('finds a camera with no body the project’s first body, in a room filed under a location', () => {
    // The boat shed, which no plan's frame is shot at, so it isn't on the page.
    const records = filed({ room1: IDS.shed });
    const cam = records[IDS.camera] as SbdRecord;
    const props = { ...cam.props };
    delete props.body_id;
    records.camRoom = { ...cam, id: 'camRoom', parentId: 'room1', sortKey: 'zz', props };
    const page = webPageRecords(records, p, choice(['plans']));
    expect(page[IDS.shed]).toBeUndefined();
    expect(cameraBody(records, records.camRoom)?.record.id).toBe('body1');
    expect(cameraBody(page, page.camRoom as SbdRecord)?.record.id).toBe('body1');
    expect(page.room1?.parentId).toBe(p);
  });
});
