import { spawn } from 'node:child_process';
import { copyFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TAKEN_OUT, type DepartmentAccess } from '../../src/core/model/assistantView';
import { callSheet } from '../../src/core/model/callsheet';
import { DEPARTMENTS } from '../../src/core/model/department';
import { computerTimeZone } from '../../src/core/model/location';
import { cameraCone } from '../../src/core/model/planCamera';
import type { Props, SbdRecord } from '../../src/core/model/record';
import { dayCrew } from '../../src/core/model/schedule';
import { sunReadingOf } from '../../src/core/model/sunSources';
import { windowSunsOf } from '../../src/core/model/windowSun';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { guardedAnswer } from '../src/guard';
import { readProject, type ProjectData } from '../src/project';
import { OPEN_ONCE, SAVING } from '../src/readOnlyFile';
import { getCallSheet, getPlan, getSchedule, listGear, listLocations, listPeople, listScenes, listShots, listSuggestions, projectSummary, type ToolContext } from '../src/tools';
import { CONTACTS, IDS, writeHarborLights } from './fixture';

// The tools against the app's own readers (7.5), and a department's "no" (Kevin, Nov 21) hiding its material from every
// tool. Called directly, on "Harbor Lights" read as the server reads it. Round 2: the guard's contact shapes, the sun to
// a whole degree, no computer zone, the readers' strings scrubbed, suggestions' data, and the file read as one snapshot.

const folder = makeTestFolder();
let data: ProjectData;

beforeAll(async () => {
  const path = folder.path('Harbor Lights.sbd');
  await writeHarborLights(path);
  data = await readProject(path);
});

afterAll(() => {
  folder.remove();
});

/** Every tool's answer, by the tool's name. */
function answers(context: ToolContext): Record<string, unknown> {
  return {
    project_summary: projectSummary(context),
    list_scenes: listScenes(context, { include_trashed: true }),
    list_shots: listShots(context, { include_trashed: true }),
    get_schedule: getSchedule(context),
    get_call_sheet: getCallSheet(context, { day: '1' }),
    list_people: listPeople(context, { include_trashed: true }),
    list_gear: listGear(context, { include_trashed: true }),
    list_locations: listLocations(context, { include_trashed: true }),
    get_plan: getPlan(context, { scene: '12', setup: '1' }),
    list_suggestions: listSuggestions(context, { status: 'all', include_trashed: true }),
  };
}

/** Every tool's answer, as one text. */
function everyAnswer(context: ToolContext): string {
  return JSON.stringify(Object.values(answers(context)));
}

/** The fixture with some records changed or added: each given record replaces the one of its id. */
function changed(...records: SbdRecord[]): ProjectData {
  return { ...data, records: { ...data.records, ...Object.fromEntries(records.map((record) => [record.id, record])) } };
}

/** A record of the fixture with its props changed. */
function withProps(id: string, props: Props, more: Partial<SbdRecord> = {}): SbdRecord {
  const record = data.records[id];
  if (!record) throw new Error(`The fixture has no ${id}.`);
  return { ...record, ...more, props: { ...record.props, ...props } };
}

/** A pending suggestion, made up for a test. */
function suggestion(id: string, props: Props): SbdRecord {
  return {
    id,
    type: 'suggestion',
    parentId: data.projectId,
    sortKey: 'z',
    props: { kind: 'update', status: 'pending', source: 'mcp', suggested_at: '2026-11-17T12:00:00.000Z', ...props },
    trashedAt: null,
    trashedBy: null,
    createdAt: '2026-11-17T12:00:00.000Z',
    updatedAt: '2026-11-17T12:00:00.000Z',
  };
}

/** Zones as the server has them: none looked up, a location's own typed zone alone counts. */
const noZones = () => new Map(Object.keys(data.records).map((id) => [id, null]));

describe('get_plan against the app’s own readers', () => {
  it('gives the field of view the plan draws', () => {
    const cone = cameraCone(data.records, IDS.camera);
    if (!cone || 'missing' in cone) throw new Error('The fixture’s camera has a cone.');
    const plan = getPlan({ data }, { scene: '12', setup: '1' }) as { cameras: { field_of_view: { horizontal_deg: number; frame_width_mm: number; focal_mm: number } }[] };
    const fov = plan.cameras[0]?.field_of_view;
    expect(fov?.horizontal_deg).toBeCloseTo(cone.degrees, 2);
    expect(fov?.frame_width_mm).toBeCloseTo(cone.widthMm, 2);
    expect(fov?.focal_mm).toBe(32);
  });

  it('gives the sun the plan draws, to a whole degree, with sunrise and sunset', () => {
    const reading = sunReadingOf(data.records, IDS.sun, noZones());
    if (!reading || 'missing' in reading) throw new Error('The fixture’s sun path is drawn.');
    const plan = getPlan({ data }, { scene: '12', setup: '1' }) as {
      items: { id: string; sun?: { at: { bearing_deg: number; altitude_deg: number; time: string }; solar_noon: { bearing_deg: number }; sunrise: string; sunset: string } }[];
    };
    const sun = plan.items.find((i) => i.id === IDS.sun)?.sun;
    expect(sun?.at.time).toBe('07:30');
    // Round 2: whole degrees, never the reader's own decimals.
    expect(sun?.at.bearing_deg).toBe(Math.round(reading.at?.bearing ?? NaN));
    expect(sun?.at.altitude_deg).toBe(Math.round(reading.at?.altitude ?? NaN));
    expect(Number.isInteger(sun?.solar_noon.bearing_deg)).toBe(true);
    expect(sun?.sunrise).toBe(reading.path?.day.sunrise);
    expect(sun?.sunset).toBe(reading.path?.day.sunset);
  });

  it('gives the window hours the plan works out, its facing to a whole degree', () => {
    const [window] = windowSunsOf(data.records, { sceneId: IDS.scene12, setupId: IDS.setup1 }, noZones());
    const plan = getPlan({ data }, { scene: '12', setup: '1' }) as { windows: { hours: { from: string; to: string }[]; facing: { bearing_deg: number } }[] };
    expect(window?.hours?.length).toBeGreaterThan(0);
    expect(plan.windows[0]?.hours.map((h) => [h.from, h.to])).toEqual(window?.hours?.map((h) => [h.from, h.to]));
    expect(plan.windows[0]?.facing.bearing_deg).toBe(Math.round(window?.facing?.bearing ?? NaN));
  });
});

describe('the readers’ own counts and words', () => {
  it('counts a day’s people through the app’s dayCrew, and reads the project’s state through projectStateOf', () => {
    const day = data.records[IDS.day1];
    if (!day) throw new Error('The fixture has its day.');
    const crew = dayCrew(data.records, data.projectId, day);
    const schedule = getSchedule({ data }) as { days: { people: { called: number; confirmed: number } }[] };
    expect(schedule.days[0]?.people).toMatchObject({ called: crew.people, confirmed: crew.confirmed });
    const odd = changed(withProps(data.projectId, { state: 'shooting' }));
    expect((projectSummary({ data: odd }).project as { state: string }).state).toBe('active');
    const archived = changed(withProps(data.projectId, { state: 'archived' }));
    expect((projectSummary({ data: archived }).project as { state: string }).state).toBe('archived');
  });

  it('titles the call sheet as the app does: a project with a name and no title takes its name, not the file’s', () => {
    const project = data.records[data.projectId];
    if (!project) throw new Error('The fixture has its project.');
    const props: Props = { ...project.props, name: 'Harbor Lights Feature' };
    delete props.title;
    const odd = { ...changed({ ...project, props }), name: 'HL' };
    const sheet = getCallSheet({ data: odd }, { day: '1' }) as { title: string };
    expect(sheet.title).toBe('Harbor Lights Feature');
    expect(sheet.title).toBe(callSheet(odd.records, odd.projectId, IDS.day1)?.title);
  });

  it('scrubs every string the readers hand back: a cast member’s character name with a phone in it', () => {
    const odd = changed(withProps(IDS.mara, { name: 'MARA (call +1 555 0166)' }));
    const sheet = getCallSheet({ data: odd }, { day: '1' }) as { cast: { characters: string[] }[]; scenes: { characters: { name: string }[] }[] };
    expect(sheet.cast[0]?.characters).toEqual([`MARA (call ${TAKEN_OUT})`]);
    expect(sheet.scenes[0]?.characters[0]?.name).toBe(`MARA (call ${TAKEN_OUT})`);
    // The fixture's ids are random, and one held "0166" once (Dec 12): ids are taken out before the search.
    const withoutIds = everyAnswer({ data: odd }).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '');
    expect(withoutIds).not.toContain('0166');
  });

  it('finds a scene by its number among the live ones first, then the Trash', () => {
    // The trashed scene takes the live one's number and sorts first: the live one still wins.
    const odd = changed(withProps(IDS.scene13, { number: '12' }, { sortKey: '0' }));
    const shots = listShots({ data: odd }, { scene: '12', include_trashed: true }) as { shots: { number: string }[] };
    expect(shots.shots.map((s) => s.number)).toEqual(['12A', '12B']);
    const plan = getPlan({ data: odd }, { scene: '12' }) as { scene: { id: string } };
    expect(plan.scene.id).toBe(IDS.scene12);
  });

  it('marks a live frame under a trashed scene, listed only with include_trashed', () => {
    const odd = changed(withProps(IDS.shotC, {}, { trashedAt: null, trashedBy: null }));
    const all = listShots({ data: odd }, { include_trashed: true }) as { shots: Record<string, unknown>[] };
    expect(all.shots.find((s) => s.id === IDS.shotC)).toMatchObject({ number: '13A', scene_trashed: true });
    expect(all.shots.find((s) => s.id === IDS.shotC)).not.toHaveProperty('trashed');
    expect(all.shots.find((s) => s.id === IDS.shotA)).not.toHaveProperty('scene_trashed');
    const live = listShots({ data: odd }, {}) as { shots: Record<string, unknown>[] };
    expect(live.shots.map((s) => s.id)).not.toContain(IDS.shotC);
  });

  it('leaves a frame’s own fields out', () => {
    const odd = changed(withProps(IDS.shotA, { custom: { 'Grip note': 'Ask Dana' } }));
    const [shot] = (listShots({ data: odd }, { scene: '12' }) as { shots: Record<string, unknown>[] }).shots;
    expect(shot).not.toHaveProperty('custom');
    expect(everyAnswer({ data: odd })).not.toContain('Ask Dana');
  });
});

describe('no computer zone goes out', () => {
  it('says a location with no typed zone has none, and gives no sun times in a guessed one', () => {
    const odd = changed(withProps(IDS.pier, { time_zone: '' }));
    const sheet = getCallSheet({ data: odd }, { day: '1' }) as { times_in: unknown; locations: { time_zone: unknown; sun: unknown }[] };
    expect(sheet.times_in).toEqual({ zone: null, missing: 'noZone' });
    expect(sheet.locations[0]?.time_zone).toEqual({ zone: null, missing: 'noZone' });
    expect(sheet.locations[0]?.sun).toBeNull();
    expect(JSON.stringify(sheet)).not.toContain(`"${computerTimeZone()}"`);
    // With the zone typed, the sheet gives it and its sun.
    const typed = getCallSheet({ data }, { day: '1' }) as { times_in: unknown; locations: { sun: { sunrise: string } | null }[] };
    expect(typed.times_in).toEqual({ zone: 'America/New_York', from: 'location' });
    expect(typed.locations[0]?.sun?.sunrise).toMatch(/^\d\d:\d\d$/);
  });

  it('gives the hospital’s distance to a whole kilometre', () => {
    // The fixture's pier and hospital are about 1 km apart: worked out from both places, said to the kilometre.
    const sheet = getCallSheet({ data }, { day: '1' }) as { locations: { safety: { hospital: { distance_km: number | null } | null } }[] };
    const distance = sheet.locations[0]?.safety.hospital?.distance_km;
    expect(typeof distance).toBe('number');
    expect(Number.isInteger(distance)).toBe(true);
  });
});

describe('suggestions as the assistant reads them', () => {
  it('scrubs every value of a suggestion’s data, reads it by its real target’s type, and only names known fields', () => {
    const odd = changed(
      suggestion('30000000-0000-4000-8000-000000000001', {
        // Claims a shot; its target is Robin, a person: read as a person's props.
        target_id: IDS.robin,
        target_type: 'shot',
        source: 'web +1 555 0177',
        data: { props: { title: 'DP, cell +1 555 0144', action: 'Call +1 555 0145', phone: '+1 555 0146', 'Robin cell 555 0147': 'x' }, before: {} },
      }),
    );
    const { suggestions } = listSuggestions({ data: odd }, {}) as { suggestions: Record<string, unknown>[] };
    const made = suggestions.find((s) => s.id === '30000000-0000-4000-8000-000000000001');
    expect(made?.data).toEqual({ props: { title: `DP, cell ${TAKEN_OUT}` }, before: {} });
    expect(made?.fields_left_out).toEqual(['phone', '2 unknown fields']);
    expect(made?.source).toBe(`web ${TAKEN_OUT}`);
    const text = JSON.stringify(suggestions);
    for (const digits of ['0144', '0145', '0146', '0147', '0177']) expect(text).not.toContain(digits);
  });

  it('bounds the words a suggestion says of itself', () => {
    const odd = changed(suggestion('30000000-0000-4000-8000-000000000002', { kind: `rewrite ${'x'.repeat(200)}`, target_id: IDS.shotA, target_type: 'shot' }));
    const { suggestions } = listSuggestions({ data: odd }, {}) as { suggestions: { id: string; kind: string }[] };
    expect(suggestions.find((s) => s.id === '30000000-0000-4000-8000-000000000002')?.kind.length).toBeLessThanOrEqual(64);
  });
});

// Changed Dec 6 (Kevin: "files and folders only"): a department marked no hides only its files and folders. None exist
// yet (departments by file), so each test first shows that nothing is hidden today, then stands a record in for a
// department's file or folder (`fileOf`) to show what will be.
describe('a department marked no (Kevin, Nov 21; files and folders only, Dec 6)', () => {
  const none = new Set<never>();
  /** The boom kit standing in for a sound file. */
  const boomIsSoundFile = (record: SbdRecord) => (record.id === IDS.boom ? 'sound' : null);

  it('hides only its files from every tool, unless the reader is exempt from that department', () => {
    expect(everyAnswer({ data })).toContain('Boom kit Sennheiser');
    // Today: the boom kit carries the department but is no file of it, so it is given.
    const today = everyAnswer({ data, departments: { hidden: new Set(['sound']), exempt: none } });
    expect(today).toContain('Boom kit Sennheiser');
    expect(today).toContain(IDS.boom);
    const hidden = everyAnswer({ data, departments: { hidden: new Set(['sound']), exempt: none, fileOf: boomIsSoundFile } });
    expect(hidden).not.toContain('Boom kit Sennheiser');
    expect(hidden).not.toContain(IDS.boom);
    // Another department's material is still there.
    expect(hidden).toContain('SkyPanel S60');
    // Exempt from another department only: still hidden.
    expect(everyAnswer({ data, departments: { hidden: new Set(['sound']), exempt: new Set(['camera']), fileOf: boomIsSoundFile } })).not.toContain('Boom kit Sennheiser');
    // Given permission by sound, or the director (exempt from every department), still reads it.
    expect(everyAnswer({ data, departments: { hidden: new Set(['sound']), exempt: new Set(['sound']), fileOf: boomIsSoundFile } })).toContain('Boom kit Sennheiser');
    expect(everyAnswer({ data, departments: { hidden: new Set(['sound']), exempt: new Set(DEPARTMENTS), fileOf: boomIsSoundFile } })).toContain('Boom kit Sennheiser');
  });

  it('hides what sits under its files and folders too, wherever a tool would show it', () => {
    // Today: grip and electric's panel is given in the gear list, the day's gear and the plan's light.
    const today = everyAnswer({ data, departments: { hidden: new Set(['grip-electric']), exempt: none } });
    expect(today).toContain('SkyPanel S60');
    expect(today).toContain(IDS.panel);
    expect(today).toContain(IDS.light);
    // The setup's plan standing in for grip and electric's folder: the light and the camera under it are gone from the
    // plan; the room's window, in no folder, stays.
    const fileOf = (record: SbdRecord) => (record.id === IDS.setupPlan ? 'grip-electric' : null);
    const hidden = everyAnswer({ data, departments: { hidden: new Set(['grip-electric']), exempt: none, fileOf } });
    expect(hidden).not.toContain(IDS.light);
    expect(hidden).not.toContain(IDS.camera);
    expect(hidden).toContain(IDS.window);
    expect(everyAnswer({ data, departments: { hidden: new Set(['grip-electric']), exempt: new Set(['grip-electric']), fileOf } })).toContain(IDS.light);
  });

  it('hides a suggestion whose target is its file, never one that only names the department', () => {
    const onBoom = suggestion('30000000-0000-4000-8000-000000000003', { target_id: IDS.boom, target_type: 'gear_item', data: { props: { quantity: 2 } } });
    const toSound = suggestion('30000000-0000-4000-8000-000000000004', { target_id: IDS.panel, target_type: 'gear_item', data: { props: { department: 'sound' } } });
    const odd = changed(onBoom, toSound);
    const ids = (departments: ToolContext['departments']) =>
      (listSuggestions({ data: odd, ...(departments ? { departments } : {}) }, { status: 'all' }) as { suggestions: { id: string }[] }).suggestions.map((s) => s.id);
    expect(ids(undefined)).toEqual(expect.arrayContaining([onBoom.id, toSound.id]));
    // Today: both given.
    expect(ids({ hidden: new Set(['sound']), exempt: none })).toEqual(expect.arrayContaining([onBoom.id, toSound.id, IDS.lensSuggestion]));
    const hidden = ids({ hidden: new Set(['sound']), exempt: none, fileOf: boomIsSoundFile });
    expect(hidden).not.toContain(onBoom.id);
    expect(hidden).toContain(toSound.id);
    expect(hidden).toContain(IDS.lensSuggestion);
    expect(ids({ hidden: new Set(['sound']), exempt: new Set(['sound']), fileOf: boomIsSoundFile })).toEqual(expect.arrayContaining([onBoom.id, toSound.id]));
  });
});

describe('the project’s "Let the assistant read contact details" (Kevin, Dec 6; decision 14)', () => {
  const on = () => changed(withProps(data.projectId, { assistant_contact_details: true }));
  /** Every tool's answer as the server sends it: through the last check. */
  const sent = (project: ProjectData) => JSON.stringify(guardedAnswer(project.records, Object.values(answers({ data: project }))));

  it('gives each person’s phone and email only when it is on', () => {
    const people = (project: ProjectData) => (listPeople({ data: project }, {}) as { people: Record<string, unknown>[] }).people;
    const robinOff = people(data).find((p) => p.id === IDS.robin);
    expect(robinOff).not.toHaveProperty('phone');
    expect(robinOff).not.toHaveProperty('email');
    const robinOn = people(on()).find((p) => p.id === IDS.robin);
    expect(robinOn).toMatchObject({ phone: CONTACTS.robinPhone, email: CONTACTS.robinEmail });
    // Still left out with it on: notes, own fields, whether their contact prints.
    expect(JSON.stringify(people(on()))).not.toContain('Prefers texts.');
    expect(JSON.stringify(people(on()))).not.toContain(CONTACTS.personCustom);
    expect(robinOn).not.toHaveProperty('contact_on_sheet');
  });

  it('gives each location’s address, contact, parking and coordinates, and the hospital’s, only when it is on', () => {
    const pier = (project: ProjectData) => (listLocations({ data: project }, {}) as { locations: Record<string, unknown>[] }).locations.find((l) => l.id === IDS.pier);
    expect(pier(data)).not.toHaveProperty('contact_details');
    expect(pier(on())).toMatchObject({
      // round 4: typed text is always scrubbed
      notes: `Gate opens at 5. Night guard: ${TAKEN_OUT}.`,
      contact_details: {
        address: CONTACTS.address,
        contact: { name: CONTACTS.contactName, phone: CONTACTS.contactPhone, email: CONTACTS.contactEmail },
        parking: CONTACTS.parking,
        latitude: CONTACTS.latitude,
        longitude: CONTACTS.longitude,
        hospital: { address: CONTACTS.hospitalAddress, phone: CONTACTS.hospitalPhone, latitude: CONTACTS.hospitalLatitude, longitude: CONTACTS.hospitalLongitude },
      },
    });
    // Its own fields, the map's name of its place and its photo's place and time stay out.
    const all = JSON.stringify(pier(on()));
    for (const value of ['+1 555 0177', CONTACTS.mapName, CONTACTS.photoTakenAt, String(CONTACTS.photoLatitude)]) expect(all).not.toContain(value);
  });

  it('gives the client’s and the company’s contact in the summary only when it is on, and says what it gives', () => {
    const summary = (project: ProjectData) => projectSummary({ data: project }) as { project: Record<string, unknown>; left_out: string };
    expect(summary(data).project).not.toHaveProperty('contact_details');
    expect(summary(data).left_out).toContain('Contact details are never returned');
    expect(summary(on()).project).toMatchObject({
      contact_details: {
        client: { name: 'Bayport Tourism', email: CONTACTS.clientEmail, phone: CONTACTS.clientPhone },
        company: { name: 'Harbor Pictures', address: CONTACTS.companyAddress, phone: CONTACTS.companyPhone },
      },
    });
    expect(summary(on()).left_out).toContain('This project lets the assistant read its contact details');
  });

  it('lets the stored values through the last check only when it is on; a suggestion’s contacts stay out either way', () => {
    const off = sent(data);
    for (const value of [CONTACTS.robinPhone, CONTACTS.robinEmail, CONTACTS.address, CONTACTS.contactPhone]) expect(off).not.toContain(value);
    const opened = sent(on());
    for (const value of [CONTACTS.robinPhone, CONTACTS.robinEmail, CONTACTS.samPhone, CONTACTS.address, CONTACTS.contactPhone, CONTACTS.parking, CONTACTS.hospitalPhone, CONTACTS.clientEmail])
      expect(opened).toContain(value);
    // The phone a change file suggested is never given: suggestions are read as without the switch.
    expect(opened).not.toContain('+1 555 0999');
    const suggestions = (listSuggestions({ data: on() }, { status: 'all' }) as { suggestions: { id: string; fields_left_out: string[] }[] }).suggestions;
    expect(suggestions.find((s) => s.id === IDS.phoneSuggestion)?.fields_left_out).toEqual(['phone']);
  });

  // Round 3: with it on, the last check stands down only for what the switch opens.
  describe('what stays left out, typed again elsewhere (round 3)', () => {
    /** A frame's action as list_shots gives it and the server sends it, the project changed as given. */
    const actionSent = (project: ProjectData, action: string): string => {
      const records = { ...project.records, [IDS.shotB]: { ...withProps(IDS.shotB, { action }) } };
      const shots = listShots({ data: { ...project, records } }, { scene: '12' });
      const sent = guardedAnswer(records, shots, [], project.projectId) as { shots: { id: string; action: string }[] };
      const shot = sent.shots.find((s) => s.id === IDS.shotB);
      if (!shot) throw new Error('12B is listed.');
      return shot.action;
    };
    const robinWith = (props: Props) => withProps(IDS.robin, props);
    const onWith = (...records: SbdRecord[]) => changed(withProps(data.projectId, { assistant_contact_details: true }), ...records);

    it('never sends a person’s own-field number typed into a frame’s action', () => {
      const project = onWith(robinWith({ custom: { 'Home line': '555 0161' } }));
      expect(actionSent(project, 'Ring 555 0161 at wrap.')).toBe(`Ring ${TAKEN_OUT} at wrap.`);
      // Written as the scrub could never tell a phone: the check still finds it.
      expect(actionSent(project, 'Ring 5550161 at wrap.')).toBe(`Ring ${TAKEN_OUT} at wrap.`);
    });

    it('never sends a person’s notes’ email, or a location’s own field, typed into a frame’s action', () => {
      const project = onWith(robinWith({ notes: 'Home email robin.home@example.org' }));
      expect(actionSent(project, 'Mail robin.home@example.org the frames.')).toBe(`Mail ${TAKEN_OUT} the frames.`);
      // The pier's "Owner cell" (+1 555 0177), its own field.
      expect(actionSent(project, 'Owner: 555 0177.')).toBe(`Owner: ${TAKEN_OUT}.`);
    });

    it('gives a location’s phone, opened by the switch, in its own field, and takes it out typed as stored in an action, even when a left-out field holds it too', () => {
      const project = onWith(robinWith({ notes: `Pier office ${CONTACTS.contactPhone}` }));
      // round 4: typed text is always scrubbed
      expect(actionSent(project, `Pier office ${CONTACTS.contactPhone}.`)).toBe(`Pier office ${TAKEN_OUT}.`);
      expect(actionSent(project, 'Pier office 5550107.')).toBe('Pier office 5550107.');
      const pier = (listLocations({ data: project }, {}) as { locations: { id: string; contact_details?: { contact: { phone: string } } }[] }).locations.find((l) => l.id === IDS.pier);
      const sentPier = guardedAnswer(project.records, pier, [], project.projectId) as { contact_details: { contact: { phone: string } } };
      expect(sentPier.contact_details.contact.phone).toBe(CONTACTS.contactPhone);
    });

    // Round 5: an opened value, exactly as stored, under the key a tool puts it, is never redacted by the last check.
    it('gives the pier’s phone as stored when a left-out field holds the same number written another way; typed in an action, it is taken out', () => {
      const project = onWith(robinWith({ notes: 'pier 555 0107' }));
      const pier = (listLocations({ data: project }, {}) as { locations: { id: string }[] }).locations.find((l) => l.id === IDS.pier);
      const sentPier = guardedAnswer(project.records, pier, [], project.projectId) as { contact_details: { contact: { phone: string } } };
      expect(sentPier.contact_details.contact.phone).toBe(CONTACTS.contactPhone);
      expect(actionSent(project, 'Pier office 5550107.')).toBe(`Pier office ${TAKEN_OUT}.`);
    });

    it('changes nothing with it off', () => {
      const off = changed(robinWith({ custom: { 'Home line': '555 0161' } }));
      expect(actionSent(off, 'Ring 555 0161 at wrap.')).toBe(`Ring ${TAKEN_OUT} at wrap.`);
      expect(actionSent(off, `Pier office ${CONTACTS.contactPhone}.`)).toBe(`Pier office ${TAKEN_OUT}.`);
      expect(actionSent(off, 'Pier office 5550107.')).toBe(`Pier office ${TAKEN_OUT}.`);
    });

    it('keeps checking what a change file wrote for every stored value, the opened ones too', () => {
      // A change file's suggestion (from the web review copy): its data and its author's name as it wrote them.
      const typed = suggestion('30000000-0000-4000-8000-000000000001', {
        source: 'web',
        target_id: IDS.shotB,
        target_type: 'shot',
        author: { name: 'Gate 5550107', role: 'cast' },
        data: { props: { action: 'Ring 5550107 at the gate.' } },
      });
      const project = onWith(typed);
      const sent = JSON.stringify(guardedAnswer(project.records, listSuggestions({ data: project }, { status: 'all' }), [], project.projectId));
      expect(sent).toContain(`Ring ${TAKEN_OUT} at the gate.`);
      expect(sent).toContain(`Gate ${TAKEN_OUT}`);
      expect(sent).not.toContain('5550107');
    });

    // Round 4: the switch opens the contact fields, never typed text; the scrub runs on given text in both states.
    describe('typed text is always scrubbed (round 4)', () => {
      it('takes out a person’s own-field number retyped in an action', () => {
        const project = onWith(robinWith({ custom: { 'Home line': '5550161' } }));
        expect(actionSent(project, 'Ring 555 0161')).toBe(`Ring ${TAKEN_OUT}`);
      });

      it('takes out a person’s notes’ email spelt out in an action', () => {
        const project = onWith(robinWith({ notes: 'robin.home@example.org' }));
        expect(actionSent(project, 'robin.home at example dot org')).toBe(TAKEN_OUT);
      });

      it('takes out a map link from a person’s notes pasted in an action', () => {
        const link = 'https://www.google.com/maps/@40.8655,-73.9244,17z';
        const project = onWith(robinWith({ notes: `Home: ${link}` }));
        expect(actionSent(project, `Meet at ${link} then left`)).toBe(`Meet at ${TAKEN_OUT} then left`);
      });

      it('takes out a scout photo’s GPS typed as DMS in an action', () => {
        // The fixture's photo: 40.8655512, -73.9244412.
        const sent = actionSent(onWith(), 'Shot from 40°51\'55.98"N 73°55\'27.99"W at dawn.');
        expect(sent).not.toContain('40°51');
        expect(sent).not.toContain('73°55');
        expect(sent).toContain(TAKEN_OUT);
      });

      it('still gives the pier’s phone, opened, in list_locations’ contact details, through the last check', () => {
        const project = onWith();
        const pier = (listLocations({ data: project }, {}) as { locations: { id: string }[] }).locations.find((l) => l.id === IDS.pier);
        const sentPier = guardedAnswer(project.records, pier, [], project.projectId) as { notes: string; contact_details: { contact: { phone: string } } };
        expect(sentPier.contact_details.contact.phone).toBe(CONTACTS.contactPhone);
        // Its notes, typed text, are scrubbed even though they repeat the opened phone.
        expect(sentPier.notes).not.toContain(CONTACTS.contactPhone);
      });

      it('checks a web suggestion’s note with the full guard, the opened values too', () => {
        const web = suggestion('30000000-0000-4000-8000-000000000002', { source: 'web', target_id: IDS.shotB, target_type: 'shot', note: 'Gate 5550107', data: { props: { action: 'x' } } });
        const project = onWith(web);
        const answer = guardedAnswer(project.records, listSuggestions({ data: project }, { status: 'all' }), [], project.projectId) as { suggestions: { id: string; note: string }[] };
        expect(answer.suggestions.find((s) => s.id === web.id)?.note).toBe(`Gate ${TAKEN_OUT}`);
      });
    });
  });
});

describe('the server’s last check', () => {
  // Round 3: the check replaces a stored contact value typed again, as the free-text rule does, and never refuses.
  const guarded = (answer: unknown, records = data.records) => guardedAnswer(records, answer);

  it('replaces a stored contact detail typed again in text, written any way', () => {
    expect(guarded({ name: 'Pier 9' })).toEqual({ name: 'Pier 9' });
    for (const value of [
      'call +1 555 0123',
      // The stored phone typed with an en dash, with U+2011 (a non-breaking hyphen), in full-width digits, run together.
      'call 555–0123',
      'call 555‑0123',
      'call ５５５ ０１２３',
      'call 15550123',
    ]) {
      expect(guarded({ note: value }), value).toEqual({ note: `call ${TAKEN_OUT}` });
    }
    for (const value of ['ROBIN.VALE@EXAMPLE.COM', 'robin.vale＠example.com', '1200  Ocean Avenue, Bayport', '88 wharf street, BAYPORT']) {
      expect(guarded({ note: `see ${value}.` }), value).toEqual({ note: `see ${TAKEN_OUT}.` });
    }
    // Coordinates in text, 4 or more places, as stored or cut; in a list's items too.
    for (const value of [String(CONTACTS.latitude), '41.8826', '-87.6226', '41.88045', String(CONTACTS.photoLatitude)]) {
      expect(guarded({ notes: [`at ${value}`] }), value).toEqual({ notes: [`at ${TAKEN_OUT}`] });
    }
  });

  it('reads only typed text: never a number, an id, a name, a date, nor text that merely shares a part with a contact', () => {
    const kept = {
      // Numbers are never text: a coordinate as a number, as a plan position would be.
      x_m: CONTACTS.latitude,
      y_m: 41.8826,
      // Names the view gives, even one written as a stored address (round 4: a stored email under a name is caught,
      // below).
      name: CONTACTS.address,
      company: CONTACTS.companyAddress,
      // Ids, and lists of them.
      id: '10000000-0000-4000-8000-000005550123',
      gear_ids: ['10000000-0000-4000-8000-000005550123'],
      // In text: an address's first part, a photo's time, coordinates to 3 places, an id and an ISO date whose digits
      // hold a stored phone's.
      notes: '1200 Ocean Avenue; 88 Wharf Street; 2026-10-02T07:41:09; 41.883, -87.623',
      action: 'See 10000000-0000-4000-8000-000005550123 and 5550-12-30.',
    };
    expect(guarded(kept)).toEqual(kept);
  });

  it('never touches what isn’t contact-shaped: names, a client’s name, custom values, parking text, a map’s name', () => {
    // The five false refusals round 1 made, each a left-out prop of the fixture matched as a whole string, come back
    // whole, as a name and as text.
    for (const value of [
      // A crew member who shares a location contact's name.
      CONTACTS.contactName,
      // The client's name as a gear item's owner.
      'Bayport Tourism',
      // A person's own field's value in a frame's action.
      CONTACTS.personCustom,
      // The parking text, said in a call sheet's notes.
      CONTACTS.parking,
      // The map's name for the place, as a location's name.
      CONTACTS.mapName,
      // And a person's notes, a length, a time, a date.
      'Prefers texts.',
      '40.5',
      '2026-11-18',
    ]) {
      expect(guarded({ name: value, note: value }), value).toEqual({ name: value, note: value });
    }
  });

  it('gives back the review’s three innocent answers whole: a place named as its address begins, Madrid’s longitude as a position, an id ending as a phone ends', () => {
    // The pier at Madrid's longitude, named as its address begins; a camera at 3.7038 m; a gear item whose id ends in
    // Robin's phone's last 7 digits.
    const gearId = '10000000-0000-4000-8000-000005550123';
    const gear: SbdRecord = { ...withProps(IDS.boom, {}), id: gearId, props: { name: 'Second boom', department: 'sound' } };
    const odd = changed(
      withProps(IDS.pier, { name: '1200 Ocean Avenue', longitude: -3.70379 }),
      withProps(IDS.camera, { x: 3.7038, y: -3.70379 }),
      withProps(IDS.day1, { gear_ids: [IDS.body, IDS.panel, gearId] }),
      gear,
    );
    for (const [tool, answer] of Object.entries(answers({ data: odd }))) expect(guarded(answer, odd.records), tool).toEqual(answer);
    expect(JSON.stringify(answers({ data: odd }))).toContain(gearId);
    expect(JSON.stringify(answers({ data: odd }))).toContain('"name":"1200 Ocean Avenue"');
  });

  it('catches a number typed in left-out text, or one part of a split phone field, typed again where the free-text rule can’t see it', () => {
    const odd = changed(
      withProps(IDS.robin, { notes: 'Home line 555 0161' }),
      withProps(IDS.pier, { contact_phone: '555-0107 / 555-0166 x45' }),
      withProps(IDS.shotA, { action: 'Ring 5 5 5 0 1 6 1 at the gate.', dialogue: 'Try 5550 166.' }),
    );
    const shots = listShots({ data: odd }, { scene: '12' }) as { shots: { action: string; dialogue: string }[] };
    // The free-text rule leaves both: single digits, and two groups whose first has four.
    expect(shots.shots[0]).toMatchObject({ action: 'Ring 5 5 5 0 1 6 1 at the gate.', dialogue: 'Try 5550 166.' });
    const checked = guarded(shots, odd.records) as { shots: { action: string; dialogue: string }[] };
    expect(checked.shots[0]).toMatchObject({ action: `Ring ${TAKEN_OUT} at the gate.`, dialogue: `Try ${TAKEN_OUT}.` });
  });

  it('still looks for stored phones and emails under a name, skipping only addresses and coordinates there (round 4)', () => {
    const phone = '612 34 56 78';
    const odd = changed(withProps(IDS.sam, { name: `Dana Pierce ${phone}`, phone }));
    // The free-text rule takes it out of the person's name, and the guard leaves nothing of it.
    const people = guarded(listPeople({ data: odd }, {}), odd.records);
    expect(JSON.stringify(people)).not.toContain('34 56 78');
    expect(JSON.stringify(people)).toContain(`"name":"Dana Pierce ${TAKEN_OUT}"`);
    // Grouped as the free-text rule can't see it, the guard still finds it under each name key.
    for (const key of ['name', 'label', 'company', 'cast', 'characters', 'plays', 'file_name']) {
      expect(guarded({ [key]: 'Dana Pierce 6123 456 78' }, odd.records), key).toEqual({ [key]: `Dana Pierce ${TAKEN_OUT}` });
      expect(guarded({ [key]: `Mail ${CONTACTS.robinEmail}` }, odd.records), key).toEqual({ [key]: `Mail ${TAKEN_OUT}` });
      expect(guarded({ [key]: [CONTACTS.address, '41.8826'] }, odd.records), key).toEqual({ [key]: [CONTACTS.address, '41.8826'] });
    }
    // Slate and scene numbers are skipped; ids only when they are UUIDs.
    expect(guarded({ number: '555 0123', scene: '555 0123' })).toEqual({ number: '555 0123', scene: '555 0123' });
    expect(guarded({ id: IDS.robin, shot_ids: [IDS.shotA], camera_id: 'call 555 0123' })).toEqual({ id: IDS.robin, shot_ids: [IDS.shotA], camera_id: `call ${TAKEN_OUT}` });
  });

  it('skips nothing in what a change file wrote: a suggestion’s data, its target’s label and its author’s name (round 4)', () => {
    const answer = {
      suggestions: [
        {
          id: IDS.lensSuggestion,
          number: CONTACTS.address,
          target: { id: 'call 555 0123', type: 'shot', label: CONTACTS.address },
          author: { name: CONTACTS.address, role: 'dp' },
          data: { props: { name: CONTACTS.address, number: '+1 555 0123' }, parent_id: 'x 555 0123' },
        },
      ],
    };
    expect(guarded(answer)).toEqual({
      suggestions: [
        {
          id: IDS.lensSuggestion,
          number: CONTACTS.address,
          target: { id: `call ${TAKEN_OUT}`, type: 'shot', label: TAKEN_OUT },
          author: { name: TAKEN_OUT, role: 'dp' },
          data: { props: { name: TAKEN_OUT, number: TAKEN_OUT }, parent_id: `x ${TAKEN_OUT}` },
        },
      ],
    });
  });

  it('replaces whatever lies past its depth limit, never returning it unchecked (round 4)', () => {
    let deep: unknown = 'call 555 0123';
    for (let n = 0; n < 40; n += 1) deep = { note: deep };
    const text = JSON.stringify(guarded(deep));
    expect(text).toContain(TAKEN_OUT);
    expect(text).not.toContain('0123');
    // Shallow answers are read whole, as before.
    expect(guarded({ a: { b: { c: [{ note: 'Wide on the pier' }] } } })).toEqual({ a: { b: { c: [{ note: 'Wide on the pier' }] } } });
  });

  it('passes every tool’s answer, each by its tool’s name', () => {
    const all = answers({ data });
    expect(Object.keys(all)).toEqual(['project_summary', 'list_scenes', 'list_shots', 'get_schedule', 'get_call_sheet', 'list_people', 'list_gear', 'list_locations', 'get_plan', 'list_suggestions']);
    for (const [tool, answer] of Object.entries(all)) expect(guarded(answer), tool).toEqual(answer);
  });
});

describe('the file, read as one snapshot', () => {
  it('says "saving right now" when the app holds the file for a save', async () => {
    const path = folder.path('Busy.sbd');
    copyFileSync(folder.path('Harbor Lights.sbd'), path);
    const app = new DatabaseSync(path);
    app.exec('BEGIN EXCLUSIVE');
    try {
      await expect(readProject(path)).rejects.toThrow(SAVING);
    } finally {
      app.exec('ROLLBACK');
      app.close();
    }
    // Once the save is done, it reads.
    await expect(readProject(path)).resolves.toMatchObject({ projectId: data.projectId });
  }, 20_000);

  it('says "open it in Storiiboard once" for a file left mid-save (a hot journal), and leaves the journal as it is', async () => {
    const path = folder.path('Mid save.sbd');
    copyFileSync(folder.path('Harbor Lights.sbd'), path);
    // A save cut off: a process starts writing and is killed before it commits, leaving its journal beside the file. A
    // small cache makes SQLite spill the save to the file (and its journal to disk) before the commit.
    const child = spawn(
      process.execPath,
      [
        '-e',
        "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec('PRAGMA cache_size = 1'); db.exec('BEGIN'); " +
          "db.exec('CREATE TABLE ballast (x)'); for (let i = 0; i < 200; i += 1) db.prepare('INSERT INTO ballast VALUES (?)').run('x'.repeat(2000)); " +
          "process.stdout.write('ready'); setInterval(() => {}, 1000);",
        path,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', () => {
        resolve();
      });
      child.on('exit', () => {
        reject(new Error('The writer ended before it was ready.'));
      });
    });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    child.kill('SIGKILL');
    await exited;
    const journal = readdirSync(folder.dir).filter((name) => name === 'Mid save.sbd-journal');
    expect(journal).toEqual(['Mid save.sbd-journal']);
    await expect(readProject(path)).rejects.toThrow(OPEN_ONCE);
    expect(readdirSync(folder.dir).filter((name) => name.startsWith('Mid save'))).toEqual(['Mid save.sbd', 'Mid save.sbd-journal']);
  }, 20_000);
});

describe('folders (D.7 part 1)', () => {
  /** A made-up record of the fixture's project. */
  const made = (id: string, type: SbdRecord['type'], parentId: string, props: Props): SbdRecord => ({
    id,
    type,
    parentId,
    sortKey: id,
    props,
    trashedAt: null,
    trashedBy: null,
    createdAt: '2026-12-12T10:00:00.000Z',
    updatedAt: '2026-12-12T10:00:00.000Z',
  });

  it('are returned by no tool: no folder’s id or name, no file’s folder, whatever the switches say', () => {
    const withFolders = changed(
      made('folder-root-sound', 'folder', data.projectId, { name: null, department: 'sound' }),
      made('folder-in-sound', 'folder', 'folder-root-sound', { name: 'Harbor wild lines folder' }),
      made('folder-own', 'folder', data.projectId, { name: 'Harbor permits folder' }),
      made('folder-pdf', 'media', data.projectId, { kind: 'pdf', source_name: 'Harbor permit.pdf', byte_size: 10, folder_id: 'folder-own' }),
    );
    for (const context of [{ data: withFolders }, { data: withFolders, departments: { hidden: new Set<never>(), exempt: new Set(DEPARTMENTS) } }]) {
      const all = everyAnswer(context);
      for (const hidden of ['folder-root-sound', 'folder-in-sound', 'folder-own', 'Harbor wild lines folder', 'Harbor permits folder', 'folder_id']) expect(all).not.toContain(hidden);
    }
  });
});

describe('a department marked no hides its folders and files (D.7 part 2a)', () => {
  const made = (id: string, type: SbdRecord['type'], parentId: string, props: Props): SbdRecord => ({
    id,
    type,
    parentId,
    sortKey: id,
    props,
    trashedAt: null,
    trashedBy: null,
    createdAt: '2026-12-12T10:00:00.000Z',
    updatedAt: '2026-12-12T10:00:00.000Z',
  });

  it('hides a suggestion on a sound file from every tool by the flag alone, and keeps one on camera’s file', () => {
    const onSound = suggestion('30000000-0000-4000-8000-000000000011', { target_id: 'harbor-sound-pdf', target_type: 'media', kind: 'trash' });
    const onCamera = suggestion('30000000-0000-4000-8000-000000000012', { target_id: 'harbor-camera-pdf', target_type: 'media', kind: 'trash' });
    const withFolders = changed(
      made('harbor-sound-root', 'folder', data.projectId, { name: null, department: 'sound' }),
      made('harbor-camera-root', 'folder', data.projectId, { name: null, department: 'camera' }),
      made('harbor-sound-pdf', 'media', data.projectId, { kind: 'pdf', source_name: 'Boom plan.pdf', byte_size: 10, folder_id: 'harbor-sound-root', sharing: 'everybody' }),
      made('harbor-camera-pdf', 'media', data.projectId, { kind: 'pdf', source_name: 'Lens chart.pdf', byte_size: 10, folder_id: 'harbor-camera-root' }),
      onSound,
      onCamera,
    );
    const none = new Set<never>();
    const open = everyAnswer({ data: withFolders, departments: { hidden: none, exempt: none } });
    expect(open).toContain(onSound.id);
    const hidden = everyAnswer({ data: withFolders, departments: { hidden: new Set(['sound']), exempt: none } });
    expect(hidden).not.toContain(onSound.id);
    expect(hidden).not.toContain('harbor-sound-pdf');
    expect(hidden).toContain(onCamera.id);
    // No tool gives a file's sharing.
    for (const answer of [open, hidden]) expect(answer).not.toContain('sharing');
  });

  it('hides sound’s suggestions on folders and files not in the file, keeps its others, and counts them alike', () => {
    const newFolder = suggestion('30000000-0000-4000-8000-000000000031', { kind: 'create', target_id: '30000000-0000-4000-8000-000000000041', target_type: 'folder', data: { parent_id: 'harbor-sound-sub', props: { name: 'Room tone' } } });
    const newLink = suggestion('30000000-0000-4000-8000-000000000032', { kind: 'create', target_id: '30000000-0000-4000-8000-000000000042', target_type: 'media', data: { props: { kind: 'link', folder_id: 'harbor-sound-sub' } } });
    const erased = suggestion('30000000-0000-4000-8000-000000000033', { target_id: '30000000-0000-4000-8000-000000000043', target_type: 'media', source: 'copy', scope: 'department:sound', data: { props: { title: 'Boom plan' } } });
    const onFrame = suggestion('30000000-0000-4000-8000-000000000034', { target_id: IDS.shotA, target_type: 'shot', source: 'copy', scope: 'department:sound', data: { props: { title: 'Wide' } } });
    const onGear = suggestion('30000000-0000-4000-8000-000000000035', { target_id: IDS.boom, target_type: 'gear_item', source: 'copy', scope: 'department:sound', data: { props: { name: 'Boom kit 2' } } });
    const project = changed(
      made('harbor-sound-root', 'folder', data.projectId, { name: null, department: 'sound' }),
      made('harbor-sound-sub', 'folder', 'harbor-sound-root', { name: 'Wild lines' }),
      newFolder,
      newLink,
      erased,
      onFrame,
      onGear,
    );
    const none = new Set<never>();
    const ids = (departments: DepartmentAccess) =>
      (listSuggestions({ data: project, departments }, { status: 'all' }) as { suggestions: { id: string }[] }).suggestions.map((s) => s.id);
    const pending = (departments: DepartmentAccess) =>
      ((projectSummary({ data: project, departments }) as { counts: { suggestions_pending: number } }).counts.suggestions_pending);
    const open = ids({ hidden: none, exempt: none });
    expect(open).toEqual(expect.arrayContaining([newFolder.id, newLink.id, erased.id, onFrame.id, onGear.id]));
    const hidden = ids({ hidden: new Set(['sound']), exempt: none });
    for (const id of [newFolder.id, newLink.id, erased.id]) expect(hidden).not.toContain(id);
    expect(hidden).toEqual(expect.arrayContaining([onFrame.id, onGear.id]));
    // The summary's pending count agrees with the list: three fewer.
    expect(pending({ hidden: new Set(['sound']), exempt: none })).toBe(pending({ hidden: none, exempt: none }) - 3);
  });
});

// D.8 (Kevin, Dec 12): a department's notes on frames in list_shots, and a department's "may not read" over them, in
// list_shots and in a copy's suggestion on a frame, as the tools build their answers.
describe('a department’s notes on frames (D.8)', () => {
  const none = new Set<never>();
  const soundHidden: ToolContext['departments'] = { hidden: new Set(['sound']), exempt: none };
  const shotWith = (id: string, status: Props, more: Partial<SbdRecord> = {}) => withProps(id, { department_status: status }, more);
  type Shot = { id: string; number: string; notes: { department: string; text: string }[] };
  const shotsOf = (answer: unknown) => (answer as { shots: Shot[] }).shots;
  const made = (id: string, type: SbdRecord['type'], parentId: string, props: Props): SbdRecord => ({
    id,
    type,
    parentId,
    sortKey: 'z',
    props,
    trashedAt: null,
    trashedBy: null,
    createdAt: '2026-12-12T10:00:00.000Z',
    updatedAt: '2026-12-12T10:00:00.000Z',
  });

  it('sends a phone run together in a note, the scrub can’t tell, as taken out by the last check', () => {
    const project = changed(shotWith(IDS.shotA, { camera: { note: 'ring Robin on 5550123' } }));
    const sent = shotsOf(guardedAnswer(project.records, listShots({ data: project }, { scene: '12' }), [], project.projectId));
    expect(sent.find((s) => s.id === IDS.shotA)?.notes).toEqual([{ department: 'camera', text: `ring Robin on ${TAKEN_OUT}` }]);
    expect(TAKEN_OUT).toBe('[contact left out]');
  });

  it('lists no notes of a frame in the Trash in a live scene, nor of a live frame in a scene in the Trash', () => {
    const inTrashedScene = made('30000000-0000-4000-8000-000000000021', 'shot', IDS.scene13, { number: '13B', department_status: { art: { note: 'HL-ROPE-NOTE: coil it.' } } });
    const project = changed(
      shotWith(IDS.shotA, { art: { note: 'HL-LIVE-NOTE: the till drawer.' } }),
      shotWith(IDS.shotB, { art: { note: 'HL-BIN-NOTE: the gloves.' } }, { trashedAt: '2026-12-12T10:00:00.000Z', trashedBy: 'local' }),
      inTrashedScene,
    );
    const shots = shotsOf(listShots({ data: project }, { include_trashed: true }));
    expect(shots.map((s) => [s.number, s.notes])).toEqual([
      ['12A', [{ department: 'art', text: 'HL-LIVE-NOTE: the till drawer.' }]],
      ['12B', []],
      ['13A', []],
      ['13B', []],
    ]);
    const all = everyAnswer({ data: project });
    for (const marker of ['HL-BIN-NOTE', 'HL-ROPE-NOTE']) expect(all).not.toContain(marker);
  });

  it('gives notes only of the departments this version knows, and of a hidden one only its ticks and approvals', () => {
    const project = changed(
      shotWith(IDS.shotA, {
        sound: { done: true, note: 'HL-SOUND-NOTE', extra: 'HL-SOUND-EXTRA' },
        hmu: { note: 'HL-HMU-NOTE' },
        stunts: { note: 'HL-NEWER-NOTE' },
      }),
    );
    const [first] = shotsOf(listShots({ data: project, departments: soundHidden }, { scene: '12' }));
    expect(first?.notes).toEqual([{ department: 'hmu', text: 'HL-HMU-NOTE' }]);
    const all = everyAnswer({ data: project, departments: soundHidden });
    for (const marker of ['HL-SOUND-NOTE', 'HL-SOUND-EXTRA', 'HL-NEWER-NOTE']) expect(all).not.toContain(marker);
    expect(all).toContain('HL-HMU-NOTE');
  });

  /** A copy's pending change of sound's note on 12A, the frame's note as stored given. */
  const copyChange = (id: string, stored: string, suggested: string, before: string) =>
    changed(
      shotWith(IDS.shotA, { sound: { note: stored } }),
      suggestion(id, {
        source: 'copy',
        scope: 'department:sound',
        target_id: IDS.shotA,
        target_type: 'shot',
        target_label: 'SC 12 · 12A',
        note: 'From the sound copy.',
        data: { props: { department_status: { sound: { note: suggested } } }, before: { department_status: { sound: { note: before } } } },
      }),
    );
  const listed = (project: ProjectData, id: string, departments?: ToolContext['departments']) =>
    (listSuggestions({ data: project, ...(departments ? { departments } : {}) }, { status: 'all', include_trashed: true }) as { suggestions: Record<string, unknown>[] }).suggestions.find(
      (s) => s.id === id,
    );

  it('reviews a copy’s change of a hidden note as if it weren’t there: no flag, field or value depends on it', () => {
    const id = '30000000-0000-4000-8000-000000000022';
    // Suggested as stored (no change), suggested anew, and changed since it was sent.
    const variants = [copyChange(id, 'Wild lines.', 'Wild lines.', 'Wild lines.'), copyChange(id, 'Wild lines.', 'Room tone.', 'Wild lines.'), copyChange(id, 'Room tone.', 'Wild lines.', 'Buzz track.')];
    const hidden = variants.map((project) => listed(project, id, soundHidden));
    expect(hidden[0]).toBeDefined();
    expect(hidden[1]).toEqual(hidden[0]);
    expect(hidden[2]).toEqual(hidden[0]);
    expect(hidden[0]?.fields_left_out).toEqual([]);
    expect(hidden[0]?.data).toEqual({ props: {}, before: {} });
    // Unmarked, the three read differently: the hidden reading isn't merely blind to the suggestion.
    const open = variants.map((project) => JSON.stringify(listed(project, id)));
    expect(new Set(open).size).toBeGreaterThan(1);
    expect(open[1]).toContain('Room tone.');
  });

  it('gives a suggested note only within its bound, and none of a frame in the Trash in what it was before', () => {
    const id = '30000000-0000-4000-8000-000000000023';
    const long = 'L'.repeat(2001);
    const project = copyChange(id, 'Wild lines.', long, 'HL-BEFORE-NOTE');
    expect(listed(project, id)?.data).toEqual({ props: { department_status: { sound: {} } }, before: { department_status: { sound: { note: 'HL-BEFORE-NOTE' } } } });
    // Taking a note off (null) is given as it is.
    const off = copyChange(id, 'Wild lines.', 'x', 'HL-BEFORE-NOTE');
    const offData = { ...off, records: { ...off.records } };
    const record = offData.records[id];
    if (!record) throw new Error('The suggestion is there.');
    offData.records[id] = { ...record, props: { ...record.props, data: { props: { department_status: { sound: { note: null } } }, before: { department_status: { sound: { note: 'HL-BEFORE-NOTE' } } } } } };
    expect((listed(offData, id)?.data as { props: unknown }).props).toEqual({ department_status: { sound: { note: null } } });
    // The frame in the Trash: its own note (the `before`) stays in, the suggested one goes as typed.
    const binned = changed(...Object.values(project.records).filter((r) => r.id === id), shotWith(IDS.shotA, { sound: { note: 'Wild lines.' } }, { trashedAt: '2026-12-12T10:00:00.000Z', trashedBy: 'local' }));
    const short = { ...binned, records: { ...binned.records } };
    const s = short.records[id];
    if (!s) throw new Error('The suggestion is there.');
    short.records[id] = { ...s, props: { ...s.props, data: { props: { department_status: { sound: { note: 'Room tone.' } } }, before: { department_status: { sound: { note: 'HL-BEFORE-NOTE' } } } } } };
    expect(listed(short, id)?.data).toEqual({ props: { department_status: { sound: { note: 'Room tone.' } } }, before: { department_status: { sound: {} } } });
    expect(JSON.stringify(listSuggestions({ data: short }, { status: 'all', include_trashed: true }))).not.toContain('HL-BEFORE-NOTE');
  });
});

// R2.1 (Dec 19): a department copy's suggestion on a folder or a file never gives the assistant its name, through the
// label the copy wrote, the props it sent or the words of a flag. A frame's suggestion keeps its label.
describe('a suggestion on a folder or a file names neither (R2.1)', () => {
  const NAME = 'Contracts Mara Vale';
  const root = 'harbor-r21-sound-root';
  const contracts = 'harbor-r21-contracts';
  const pdf = 'harbor-r21-pdf';
  const made = (id: string, type: SbdRecord['type'], parentId: string, props: Props): SbdRecord => ({
    id,
    type,
    parentId,
    sortKey: id,
    props,
    trashedAt: null,
    trashedBy: null,
    createdAt: '2026-12-12T10:00:00.000Z',
    updatedAt: '2026-12-12T10:00:00.000Z',
  });
  const fromCopy = (id: string, props: Props) => suggestion(id, { source: 'copy', scope: 'department:sound', target_label: NAME, ...props });
  const project = (...suggestions: SbdRecord[]) =>
    changed(
      made(root, 'folder', data.projectId, { name: null, department: 'sound' }),
      made(contracts, 'folder', root, { name: NAME }),
      made(pdf, 'media', data.projectId, { kind: 'pdf', source_name: `${NAME}.pdf`, byte_size: 10, folder_id: contracts }),
      ...suggestions,
    );
  const listedAll = (p: ProjectData) => listSuggestions({ data: p }, { status: 'all', include_trashed: true }) as { suggestions: Record<string, unknown>[] };

  it('gives a folder’s create, update, trash and move only as “A folder”, with none of its props', () => {
    const ids = ['30000000-0000-4000-8000-000000000031', '30000000-0000-4000-8000-000000000032', '30000000-0000-4000-8000-000000000033', '30000000-0000-4000-8000-000000000034'];
    const p = project(
      fromCopy(ids[0] ?? '', {
        kind: 'create',
        target_id: '30000000-0000-4000-8000-0000000000aa',
        target_type: 'folder',
        data: { type: 'folder', parent_id: root, after_id: null, props: { name: NAME } },
      }),
      fromCopy(ids[1] ?? '', { kind: 'update', target_id: contracts, target_type: 'folder', data: { props: { name: `${NAME} 2`, [NAME]: true }, before: { name: NAME } } }),
      fromCopy(ids[2] ?? '', { kind: 'trash', target_id: contracts, target_type: 'folder' }),
      fromCopy(ids[3] ?? '', { kind: 'reorder', target_id: contracts, target_type: 'folder', data: { parent_id: data.projectId, after_id: null } }),
    );
    const answer = listedAll(p);
    const text = JSON.stringify(answer);
    expect(text).not.toContain('Mara Vale');
    const ours = answer.suggestions.filter((s) => ids.includes(s.id as string));
    expect(ours).toHaveLength(4);
    for (const s of ours) {
      expect((s.target as { label: string }).label).toBe('A folder');
      // The answer's shape stays: the same keys, the values made generic.
      for (const key of ['id', 'kind', 'status', 'target', 'source', 'author', 'note', 'data', 'fields_left_out', 'flags', 'can_apply']) expect(Object.hasOwn(s, key)).toBe(true);
    }
  });

  it('gives a file’s suggestion only as “A file”', () => {
    const id = '30000000-0000-4000-8000-000000000035';
    const created = '30000000-0000-4000-8000-000000000036';
    const p = project(
      fromCopy(id, { kind: 'trash', target_id: pdf, target_type: 'media' }),
      fromCopy(created, { kind: 'create', target_id: '30000000-0000-4000-8000-0000000000ab', target_type: 'media', data: { type: NAME, parent_id: contracts, after_id: null, props: { kind: 'link', url: 'https://example.com/x', title: NAME } } }),
    );
    const answer = listedAll(p);
    expect(JSON.stringify(answer)).not.toContain('Mara Vale');
    const labels = answer.suggestions.filter((s) => s.id === id || s.id === created).map((s) => (s.target as { label: string }).label);
    expect(labels).toEqual(['A file', 'A file']);
  });

  // Round 3, F1: the label never rests on what the assistant may see; a target it can't find fails closed.
  const listedLive = (p: ProjectData) => listSuggestions({ data: p }, { status: 'all' }) as { suggestions: Record<string, unknown>[] };

  it('gives a copy’s trash of a file now in the Trash only as “A file”, read without the Trash', () => {
    const id = '30000000-0000-4000-8000-000000000038';
    const base = project(fromCopy(id, { kind: 'trash', target_id: pdf, target_type: 'media' }));
    const file = base.records[pdf];
    if (!file) throw new Error('The file is there.');
    const p = { ...base, records: { ...base.records, [pdf]: { ...file, trashedAt: '2026-12-13T10:00:00.000Z', trashedBy: 'local' } } };
    const answer = listedLive(p);
    expect(JSON.stringify(answer)).not.toContain('Mara Vale');
    const s = answer.suggestions.find((one) => one.id === id);
    expect((s?.target as { label: string }).label).toBe('A file');
  });

  it('gives a copy’s update of a file not yet in the project only as “A file”, its props naming no kind', () => {
    const id = '30000000-0000-4000-8000-000000000039';
    const p = project(fromCopy(id, { kind: 'update', target_id: '30000000-0000-4000-8000-0000000000ac', target_type: 'media', data: { props: { sharing: 'everybody' } } }));
    const answer = listedLive(p);
    expect(JSON.stringify(answer)).not.toContain('Mara Vale');
    const s = answer.suggestions.find((one) => one.id === id);
    expect((s?.target as { label: string }).label).toBe('A file');
  });

  it('gives a copy’s suggestion on an item it can’t find, of a type with no label of its own, only as “An item”', () => {
    const id = '30000000-0000-4000-8000-00000000003a';
    const p = project(fromCopy(id, { kind: 'update', target_id: '30000000-0000-4000-8000-0000000000ad', target_type: 'plan_item', data: { props: { label: NAME } } }));
    const answer = listedLive(p);
    expect(JSON.stringify(answer)).not.toContain('Mara Vale');
    const s = answer.suggestions.find((one) => one.id === id);
    expect((s?.target as { label: string }).label).toBe('An item');
  });

  it('keeps a frame’s suggestion’s label', () => {
    const id = '30000000-0000-4000-8000-000000000037';
    const p = project(fromCopy(id, { kind: 'update', target_id: IDS.shotA, target_type: 'shot', target_label: 'SC 12 · 12A', data: { props: { description: 'Wider.' } } }));
    const s = listedAll(p).suggestions.find((one) => one.id === id);
    expect((s?.target as { label: string }).label).toBe('SC 12 · 12A');
  });
});
