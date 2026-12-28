import { describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { departmentAssistantChange } from '../ops/assistantEdits';
import { newGearItem } from '../ops/gearEdits';
import { ASSISTANT_PROPS } from './assistantView';
import { addStretch } from './availability';
import { callSheet } from './callsheet';
import { pictureIsAi, shotFields } from './storyboard';
import { RECORD_TYPES, type SbdRecord } from './record';
import { WEB_LEFT_OUT, WEB_PAGE_PROPS, WEB_SECTIONS, webPageDays, webPageRecords, type WebPageChoice, type WebSection } from './webPage';
import { printedJson } from '../../features/callsheets/fingerprint';
import { board } from '../../features/storyboard/board';
import { pictureView } from '../../features/storyboard/framePictures';
import { strokesOf } from '../../features/storyboard/sketch/strokes';
import { planPages, projectPlanViews, type PlanPrintOptions } from '../../features/export/planPages';
import { fixtureRecord, harborLights, IDS } from '../../features/export/webPage/webPageFixture';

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
    // The frames, their scenes, pictures and sketches, the logo, and the days' dates (brief B, fix 2: "This day only" is
    // that day in every section): no person, place, plan or gear, and nothing of a day but its date.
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
  });
});

/** Every prop no section of the page needs (WEB_LEFT_OUT), pinned: a change here is a change to what the page holds. */
const LEFT_OUT: readonly string[] = [
  'project.notes', 'project.state', 'project.stage', 'project.logline', 'project.format', 'project.runtime',
  'project.deliverables', 'project.shot_letters_allow_io', 'project.currency', 'project.look', 'project.client',
  'project.assistant_contact_details',
  'scene.numbers_locked', 'scene.breakdown_props', 'scene.breakdown_wardrobe', 'scene.breakdown_vehicles',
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
  'gear_item.department', 'gear_item.quantity', 'gear_item.source', 'gear_item.owner', 'gear_item.day_rate',
  'gear_item.notes',
  'shoot_day.notes', 'shoot_day.crew', 'shoot_day.gear_ids',
  'plan_item.at_photo', 'plan_item.copied_from',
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

describe('brief B’s fixes to what goes', () => {
  it('keeps the frames’ days for the storyboard alone, so one day is that day’s frames and the header can name it', () => {
    const picked = choice(['storyboard'], { dayId: IDS.day2 });
    const one = webPageRecords(harborLights(), p, picked);
    expect(one.f3?.props.shoot_day_id).toBe(IDS.day2);
    expect(one[IDS.day2]?.props).toEqual({ date: '2026-12-15' });
    // A day not on the page keeps its date alone; the one day is numbered among them.
    expect(one[IDS.day1]?.props).toEqual({ date: '2026-12-14' });
    expect(webPageDays(one, p, picked).map((d) => d.number)).toEqual([2]);
  });

  it('lets a picture go by the frame or underlay on the page that names it, wherever it sits, if it is live up to the project', () => {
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
    expect(story.buried).toBeUndefined();
    // A frame naming a picture that is there but doesn't go shows empty (a trashed one, as the board shows it); one naming
    // nothing keeps the name, so it says it's missing, as the board does.
    expect(story.f5?.props.media_id).toBeUndefined();
    expect(story.f6?.props.media_id).toBeUndefined();
    expect(pictureView(records, shotFields((records.f6 as SbdRecord).props))).toBeNull();
    expect(story.f7?.props.media_id).toBe('never-was');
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
