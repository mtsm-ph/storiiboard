import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_PROPS,
  assistantView,
  CONTACT_SWITCH_GIVES,
  contactDetailsAllowed,
  contactGuard,
  departmentFileOf,
  departmentFlagsOf,
  digitsOf,
  type DepartmentAccess,
  givenProps,
  LEFT_OUT_WITH_CONTACTS_ON,
  MEDIA_KIND_GIVEN,
  openedContactValues,
  suggestionFieldsLeftOut,
  TAKEN_OUT,
  withoutContacts,
  withoutContactsDropped,
  withoutStoredContacts,
} from './assistantView';
import { en } from '../i18n/locales/en';
import { es } from '../i18n/locales/es';
import { assistantMayRead } from './departmentSettings';
import { RECORD_TYPES, type Props, type RecordType, type SbdRecord } from './record';

// What an assistant may read (7.5): every prop of every record type, given or left out, listed here in full, so a change
// to what an assistant reads is a change to this test; and every prop the app's code reads, found in the source, must be
// in the table, so a new prop fails here until someone decides whether an assistant may read it.

/** Every record type's props: given, and left out with why, in the table's order. */
const EVERY_PROP: Record<RecordType, { given: string[]; leftOut: string[] }> = {
  project: {
    given: [
      'title name notes state stage logline format runtime deliverables aspect_ratio shot_letters_allow_io',
      'setup_minutes hmu_minutes currency company',
      // 7.9: the look line for image prompts, as free text.
      'look',
    ],
    leftOut: ['client:contact theme:look watermark:look', 'assistant_contact_details:access'],
  },
  scene: {
    given: [
      'number name heading int_ext day_night location_id page_eighths character_ids characters numbers_locked',
      'room_id',
      // 7.7: the breakdown lists, as free text.
      'breakdown_props breakdown_wardrobe breakdown_vehicles breakdown_stunts breakdown_vfx',
    ],
    leftOut: ['department_approvals:bookkeeping palette:look'],
  },
  shot: {
    given: [
      'number title size lens_mm lens_id t_stop support height move status action dialogue department_status',
      'departments media_id shoot_day_id setup_id location_id gear_ids',
      // 7.9: the picture's AI-generated mark.
      'picture_ai',
    ],
    // Round 2: a frame's own fields are left out, as a person's and a location's are.
    leftOut: ['crop:look clip:file custom:contact'],
  },
  setup: { given: ['name'], leftOut: [] },
  note: { given: ['text'], leftOut: [] },
  character: { given: ['name cast_id'], leftOut: [] },
  stroke: { given: [], leftOut: ['tool:not_read points:not_read width:not_read pressures:not_read'] },
  media: {
    given: [],
    leftOut: [
      'kind:file file:file mime:file width:file height:file color_space:file source_name:file source_path:file',
      'source_size:file byte_size:file url:file title:file role:file duration_frames:file fps:file',
      'start_timecode:file sar:file rotation:file codec:file has_audio:file hdr:file bit_depth:file poster:file',
      'lut:file from_video:file taken_at:place taken_offset:place gps_latitude:place gps_longitude:place',
      'issue_version:file issued_at:file issued_by:file issued_zone:file fingerprint:bookkeeping',
      'fingerprint_version:bookkeeping',
      // 7.7: the kept script's, given for that kind alone (MEDIA_KIND_GIVEN, tested below).
      'format:file imported_at:file',
      // D.7 part 1: the folder a file is in.
      'folder_id:file',
      // D.7 part 2a: who a file is shared with.
      'sharing:file sharing_departments:file',
    ],
  },
  location: {
    given: [
      'name status power notes time_zone country_code hospital_name hospital_emergency hospital_source map_moved',
      'light_photo_id',
    ],
    leftOut: [
      'address:contact contact_name:contact contact_phone:contact contact_email:contact parking:contact',
      'hospital_address:contact hospital_phone:contact custom:contact latitude:place longitude:place map_name:place',
      'hospital_latitude:place hospital_longitude:place',
    ],
  },
  person: {
    given: ['name role departments title full_view'],
    leftOut: ['phone:contact email:contact contact_on_sheet:contact notes:contact custom:contact', 'assistant_all_departments:access'],
  },
  // Dec 6: a department's record holds its id and its flag.
  department: { given: [], leftOut: ['name:not_read', 'department:not_read assistant_may_read:access'] },
  gear_item: {
    given: [
      'name department quantity source owner day_rate notes kind sensor_width_mm sensor_height_mm sensor_mode',
      'camera_letter focal_equivalent focal_min_mm focal_max_mm squeeze watts',
    ],
    leftOut: [],
  },
  shoot_day: { given: ['date call_time wrap_time notes crew people_ids gear_ids'], leftOut: [] },
  callsheet: { given: ['notes safety_notes department_calls person_times'], leftOut: [] },
  plan: { given: ['kind name location_id ceiling_height_m'], leftOut: [] },
  plan_item: {
    given: [
      'kind x y width height rotation locked name height_m icon points from to wall_id along_m width_m hinge swing',
      'sill_height_m top_height_m body_id shot_ids shown_shot_id lens_mm lens_id on_side stop_at_walls gear_id watts',
      'beam_deg time own_date at_photo character_id camera_id order media_id scaled scale_m',
    ],
    leftOut: ['own_latitude:place own_longitude:place copied_from:bookkeeping'],
  },
  board: {
    given: [],
    leftOut: [
      'name:not_read kind:not_read department:not_read page_format:not_read page_orientation:not_read',
      'scene_ids:not_read location_ids:not_read character_ids:not_read background:not_read',
    ],
  },
  board_item: {
    given: [],
    leftOut: [
      'kind:not_read x:not_read y:not_read width:not_read height:not_read rotation:not_read text:not_read',
      'title:not_read label:not_read color:not_read fill:not_read stroke:not_read font_family:not_read',
      'font_size:not_read font_weight:not_read font_italic:not_read align:not_read media_id:not_read file:not_read',
      'source_name:not_read source_path:not_read url:not_read shot_id:not_read scene_id:not_read field:not_read',
      'from:not_read to:not_read route:not_read start_head:not_read end_head:not_read orientation:not_read',
      'crop:not_read border:not_read border_color:not_read border_width:not_read credit:not_read poster:not_read',
      'name:not_read format:not_read background:not_read',
    ],
  },
  design: { given: [], leftOut: [] },
  comment: { given: [], leftOut: [] },
  suggestion: {
    given: [
      'kind target_id target_type target_label target_updated_at status source change_file_id author note data',
      'suggested_at decided_by decided_at created_id after_suggestion scope',
    ],
    leftOut: ['copy_id:not_read', 'copy_group:not_read', 'withdrawn_at:not_read', 'copy_update:not_read'],
  },
  availability: { given: [], leftOut: ['from:not_read to:not_read state:not_read note:not_read'] },
  settings_preset: { given: [], leftOut: ['name:look settings:look'] },
  // D.7 part 1: no tool returns a folder.
  folder: { given: [], leftOut: ['name:not_read department:not_read', 'sharing:not_read sharing_departments:not_read'] },
};

const split = (lines: readonly string[]) =>
  lines
    .join(' ')
    .split(' ')
    .filter((word) => word !== '');

const root = join(import.meta.dirname, '../../..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.ts$/.test(name) && !/\.test\.ts$|\.d\.ts$/.test(name)) out.push(path);
  }
  return out;
}

/** Names read off something called props that aren't a record's props: an array's or a Map's own methods. */
const NOT_PROPS = new Set(['every', 'map', 'length', 'get', 'has', 'includes']);

const record = (type: RecordType, props: Props, trashedAt: string | null = null): SbdRecord => ({
  id: `${type}-${trashedAt ?? 'live'}`,
  type,
  parentId: null,
  sortKey: 'a',
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'local',
  createdAt: '2026-11-21T10:00:00.000Z',
  updatedAt: '2026-11-21T10:00:00.000Z',
});

const ROUND_2_SCRUBBED = [
  // Phones: a leading + or (, a last group of 4 or more, one run of 10 or more; any dash, dots, slashes, spaces.
  '+1 555 0123',
  '+1 (555) 012-3456',
  '(555) 012-3456',
  '555-0123',
  '555 0123',
  '555.0123',
  '555/0123',
  '5550123456',
  '+15550123',
  '+44 20 7946 09',
  '+1 555–0123',
  '+1 555‑0123',
  '555​-0123',
  '+1 555­ 0123',
  '＋１ ５５５ ０１２３',
  '٥٥٥ ٠١٢٣',
  '4111 1111 1111 1111 1111',
  // Emails, with an @ or a lookalike.
  'robin.vale@example.com',
  'robin.vale＠example.com',
  'robin.vale﹫example.com',
  'robin.vale (at) example.com',
  'robin.vale [at] example (dot) com',
  'robin.vale at example.com',
  'ROBIN at harbor.example',
  // Coordinates: a pair of decimals of 4 or more places (round 3; round 2's 3 places is in ROUND_2_KEPT now), or
  // degrees, minutes and seconds.
  '41.882612, -87.622634',
  '41.8826 -87.6226',
  '41.8826° N, 87.6226° W',
  `41°52'57.5"N`,
  '41° 52′ 57″ N',
  // Map links.
  'https://maps.google.com/?q=41.8,-87.6',
  'https://goo.gl/maps/abc123',
  'https://maps.app.goo.gl/xyz',
  'https://maps.apple.com/?ll=41.8,-87.6',
  'https://www.openstreetmap.org/#map=17/41.8/-87.6',
  'https://osm.org/go/ZWp',
];

const ROUND_2_KEPT = [
  // Dates, with or without a time after.
  '2026-11-18',
  '18.11.2026',
  '18-11-2026',
  '11/18/2026',
  '2026-11-18 06:30',
  '18.11.2026 06:30',
  '18-11-2026 06.30',
  '2026-11-17T10:00:00.000Z',
  // A range of two groups.
  '1001-1096',
  '1001–1096',
  // Groups whose last is under 4 digits.
  '101 102 103',
  '1 250 000',
  '18 25 35 50 85',
  '555.0123.88',
  // Short or single numbers, lengths, times, stops, pages, lenses, slates, ids.
  '1234567',
  '4417',
  '4.5 m',
  '06:30',
  'T2.8',
  '1 3/8',
  '24-70',
  'SC 12A',
  '41.8',
  '10000000-0000-4000-8000-000000000003',
  'Meet at the pier.',
  'Gate opens at 5. Night',
  // Round 3: a pair of 3 places each is a pair of numbers, not a place (frame rates, ratios).
  '41.882;-87.622',
];

/** Round 3's cases (items 4 to 7 of its brief, and the review's innocent film text). */
const ROUND_3_SCRUBBED = [
  // Phones: 3 or more groups starting with 0; 3-3-3 or one run of 9 starting with 6 to 9.
  '06 12 34 56 78',
  '079 123 45 67',
  '0475 12 34 56',
  '612 345 678',
  '612345678',
  // Joins: any \p{Zs}, −, ·, a spaced dash, two spaces.
  '555 0123',
  '555　0123',
  '555 0123',
  '555−0123',
  '555·0123',
  '555 - 0123',
  '555  0123',
  // Coordinates, 4 places each, on Earth.
  '-33.8688, 151.2093',
  '89.9999 179.9999',
  // Map links, each with what follows it.
  'https://www.google.com/maps/place/Pier+9/@41.8826,-87.6226,17z/data=!3m1!4b1!4m6!3m5!1s0x89c2f:0x1a2b!8m2!3d41.8826!4d-87.6226',
  'google.es/maps?q=Madrid',
  'https://www.google.co.uk/maps/@51.5,-0.12,15z',
  'https://share.google/AbC123',
  'https://waze.com/ul?ll=41.8,-87.6',
  'https://www.bing.com/maps?cp=41.8~-87.6',
  '///filled.count.soap',
  'https://w3w.co/filled.count.soap',
  '849VCWC8+R9',
  'CWC8+R9',
  // Emails, with words for the signs, or spaces around them.
  'name at example dot com',
  'robin.vale @ example . com',
  'robin.vale@example dot com',
  'robin (at) example (dot) com',
];

const ROUND_3_KEPT = [
  // Two groups of four (night hours, ranges), and ranges of two groups.
  '1830-0630',
  '2234-5678',
  '1001-1096',
  '993-1104',
  // Film text the review named.
  '12A',
  '01:02:03:04',
  '24-70mm',
  'T2.8',
  '4K',
  '$12,500',
  '1 250 000',
  '2026-11-17T10:00:00.000Z',
  '2026-11-17T10:00:00Z',
  'Day 3 of 12',
  '101 102 103',
  '23.976, 29.970',
  '1.333 / 1.500',
  '2026-004512',
  "Meet at St.Mary's",
  'DM @harbor.lights',
  // A pair off the Earth's ranges either way round (round 4: 95.1234, 10.1234 is a longitude and a latitude), and a
  // sum that only looks like a plus code.
  '95.1234, 99.1234',
  '2345+67',
];

/** Round 4's cases (items 1 to 4, 6 and 7 of its brief), each as `see … please`. */
const ROUND_4_SCRUBBED = [
  // Spain's and Poland's phones: 9 digits starting with 5 to 9 in 3 or more groups of 2 or 3.
  '612 34 56 78',
  '912 34 56 78',
  '91 123 45 67',
  '512 345 678',
  // Coordinates, longitude first.
  '-118.2437, 34.0522',
  // Map links to the next whitespace: an apostrophe and brackets in a place's name; Apple's short links.
  "https://www.google.com/maps/place/St+Mary's+Church/@41.8826,-87.6226,17z/data=!3m1!4b1!4m6!3m5!1s0x89c2f:0x1a2b!8m2!3d41.8826!4d-87.6226",
  'https://www.google.com/maps/place/Pier+9+(North)/@41.8826,-87.6226,17z',
  'https://maps.apple/p/AbC123xyz',
  // Emails with a spelled-out dot ending in a common top-level domain.
  'robin at example dot co dot uk',
  'robin (at) example (dot) es',
];

const ROUND_4_KEPT = [
  // "@" for "at", a sentence's full stop after it.
  'Crew call @ 0630. Shooting call @ 0730.',
  'Lunch @ 12. Wrap',
  'Meet @ base. Then',
  // "dot" as a word.
  'Eyeline at the dot on the C-stand',
  'Mark at blue dot in front of the door',
  // Groups that aren't Spain's or Poland's phones; ISO steps; a lens; a decimal of 5 or more places.
  '101 102 103',
  '1 250 000',
  '18 25 35 50 85',
  '555.0123.88',
  'ISO 800 1600 3200',
  'iso 100 200 400 800 1600',
  '85mm+2x',
  '1.777778',
  '2.390000',
];

/** Round 4's cases whose text around the match stays: quotes and an apostrophe, a sentence's bracket, a rejected pair. */
const ROUND_4_AROUND: readonly (readonly [string, string])[] = [
  ["see 'robin@example.com' please", `see '${TAKEN_OUT}' please`],
  ['‘robin.vale@example.com’', `‘${TAKEN_OUT}’`],
  ["robin@example.com's", `${TAKEN_OUT}'s`],
  ['"robin @ example . com"', `"${TAKEN_OUT}"`],
  ['(see https://maps.google.com/?q=Pier+9+(North))', `(see ${TAKEN_OUT})`],
  ['190.12345, 41.8826 -87.6226', `190.12345, ${TAKEN_OUT}`],
  ['95.1234, 99.1234 41.8826', `95.1234, ${TAKEN_OUT}`],
];

/**
 * Dec 7, round 3: after " at ", the one thing kept is a sentence begun with no space after its full stop: one label of
 * lower-case letters, ".", then a capitalised word that is no top-level domain.
 */
const SPELLED_AT_KEPT = [
  'Mara looks at camera.Then turns',
  'Eyes at frame.Left',
  'points at window.Light comes in',
  'Lunch at 10.30',
  'Grade at v2.5',
  'Dolly stops at mark.Hold',
  'Holds at door.Ñandú',
  'stares at window.Cat jumps',
  'Waits at door.Dev enters',
];

/** Dec 7: emails spelled with " at " that still go, in any case. */
const SPELLED_AT_SCRUBBED = [
  'robin at example.com',
  'ROBIN AT EXAMPLE.COM',
  'Robin At Example.Com',
  'robin at harbor-lights.example',
  'robin at example.es',
  'Robin at Harbor.Co.Uk',
  'name at example dot com',
  'NAME AT EXAMPLE DOT COM',
  'name at mail.harbor.co.uk',
  'robin.a.vale at example.org',
  'robin_vale+crew at harbor.example',
];

/** Dec 7, rounds 2 and 3: a domain spelled with " at " goes, whatever the case of its parts, as on v2. */
const SPELLED_AT_TITLE_CASED_SCRUBBED = [
  'robin at Harbor.Studio',
  'robin at HarborLights.Film',
  'robin.vale at Vale.Media',
  'robin at Harbor.Example',
  'robin at Example.Com',
  'Robin At Harbor.Co.Uk',
  'robin at mail.harbor.Studio',
  'Robin at Harbor dot Co.Uk',
  'arrives at St.Mary',
  // Round 3: these got through rounds 1 and 2.
  'robin at HARBOR.Com',
  'robin at KMFilms.Com',
  'robin at HBO.Max',
  'robin at 24fps.Film',
  'robin at X.Com',
  'robin at gmail.Com',
  'robin at harbor.Org',
  'robin at harbor dot studio.Com',
  'robin at harbor.co.Uk',
  'robin at harbor.Studio-lights.com',
  // Round 3: in round 1's kept list; each reads as a domain on v2, and only the narrow sentence case is kept.
  'Cut at 10.Then',
  'aim at C-stand.Next',
  'Shoot at 85mm.Next',
  // Round 3: in round 2's kept list; "Net" is never a sentence word after " at ".
  'shoots at goal.Net',
];

describe('the assistant view', () => {
  it('says, for every prop of every record type, whether an assistant is given it or why not', () => {
    expect(Object.keys(ASSISTANT_PROPS).sort()).toEqual([...RECORD_TYPES].sort());
    for (const type of RECORD_TYPES) {
      const rule = ASSISTANT_PROPS[type];
      const expected = EVERY_PROP[type];
      expect(Object.keys(rule.given), type).toEqual(split(expected.given));
      expect(
        Object.entries(rule.leftOut).map(([prop, why]) => `${prop}:${why}`),
        type,
      ).toEqual(split(expected.leftOut));
      // No prop is both.
      expect(
        Object.keys(rule.given).filter((prop) => Object.hasOwn(rule.leftOut, prop)),
        type,
      ).toEqual([]);
    }
  });

  it('has every prop the app reads in the table, so a new one is decided before an assistant can read it', () => {
    const decided = new Set(RECORD_TYPES.flatMap((type) => [...Object.keys(ASSISTANT_PROPS[type].given), ...Object.keys(ASSISTANT_PROPS[type].leftOut)]));
    const read = new Set<string>();
    for (const path of [...sourceFiles(join(root, 'src', 'core')), ...sourceFiles(join(root, 'src', 'features'))]) {
      for (const match of readFileSync(path, 'utf8').matchAll(/\bprops\??\.([a-z_][a-z0-9_]*)/g)) {
        const name = match[1];
        if (name !== undefined && !NOT_PROPS.has(name)) read.add(name);
      }
    }
    expect(read.size).toBeGreaterThan(150);
    expect([...read].filter((prop) => !decided.has(prop)).sort()).toEqual([]);
  });

  it('never gives a contact detail: phones, emails, addresses, contacts, parking, places and a photo’s time', () => {
    for (const type of RECORD_TYPES) {
      const given = Object.keys(ASSISTANT_PROPS[type].given);
      expect(
        given.filter((prop) => /phone|email|address|contact|parking|latitude|longitude|gps|taken_|map_name|client/.test(prop)),
        type,
      ).toEqual([]);
    }
    expect(ASSISTANT_PROPS.person.leftOut).toMatchObject({ phone: 'contact', email: 'contact', contact_on_sheet: 'contact' });
    expect(ASSISTANT_PROPS.location.leftOut).toMatchObject({
      address: 'contact',
      parking: 'contact',
      latitude: 'place',
      longitude: 'place',
      hospital_address: 'contact',
      hospital_phone: 'contact',
    });
    expect(ASSISTANT_PROPS.media.leftOut).toMatchObject({ taken_at: 'place', gps_latitude: 'place', gps_longitude: 'place' });
  });

  it('gives only the props its rule gives: a company’s name, never its contact; a prop it doesn’t know, never', () => {
    const project = { title: 'Harbor Lights', company: { name: 'Harbor Pictures', phone: '+1 555 0199' }, client: { name: 'Sam' }, later_prop: 1 };
    expect(givenProps('project', project)).toEqual({ title: 'Harbor Lights', company: { name: 'Harbor Pictures' } });
    expect(givenProps('person', { name: 'Robin Vale', phone: '+1 555 0123', email: 'robin@example.com', role: 'dp' })).toEqual({ name: 'Robin Vale', role: 'dp' });
    expect(givenProps('a_later_type', { name: 'x' })).toEqual({});
  });

  it('gives a kept script its name, format, size and when it was imported, never its text’s hash (7.7)', () => {
    expect(Object.keys(MEDIA_KIND_GIVEN)).toEqual(['script']);
    expect(MEDIA_KIND_GIVEN.script).toEqual({ kind: 'value', source_name: 'text', format: 'value', byte_size: 'value', imported_at: 'value' });
    // Every prop it gives is one the media table decides.
    for (const prop of Object.keys(MEDIA_KIND_GIVEN.script ?? {})) expect(Object.hasOwn(ASSISTANT_PROPS.media.leftOut, prop), prop).toBe(true);
    const script = {
      kind: 'script',
      file: 'a'.repeat(64),
      source_name: 'Harbor Lights call +1 555 0123.fountain',
      format: 'fountain',
      byte_size: 1200,
      imported_at: '2026-12-06T09:30:00.000Z',
      source_path: 'C:/Users/robin/Scripts/Harbor Lights.fountain',
    };
    expect(givenProps('media', script)).toEqual({
      kind: 'script',
      source_name: `Harbor Lights call ${TAKEN_OUT}.fountain`,
      format: 'fountain',
      byte_size: 1200,
      imported_at: '2026-12-06T09:30:00.000Z',
    });
    // Any other media kind still gives nothing, the same props included.
    expect(givenProps('media', { ...script, kind: 'pdf' })).toEqual({});
    expect(givenProps('media', { ...script, kind: 'image' })).toEqual({});
    const kept = record('media', script);
    expect(assistantView({ [kept.id]: kept }).given[kept.id]?.props).toEqual(givenProps('media', script));
  });

  it('takes emails and phone numbers out of free text, and leaves dates, times and lengths', () => {
    // Round 2: the email's rule ends at its last letter, so the sentence keeps its full stop.
    expect(withoutContacts('Call Robin on +1 (555) 012-3456 or robin.vale@example.com.')).toBe(`Call Robin on ${TAKEN_OUT} or ${TAKEN_OUT}.`);
    // Round 2: groups whose last has under 4 digits are never a phone without a + or (.
    expect(withoutContacts('Gate code 4417, call 555.0123.88')).toBe('Gate code 4417, call 555.0123.88');
    expect(withoutContacts('Shoot 2026-11-18 at 06:30, 4.5 m from the wall, T2.8')).toBe('Shoot 2026-11-18 at 06:30, 4.5 m from the wall, T2.8');
  });

  it('scrubs free text by every rule, Unicode-aware, and keeps what only looks like a number (round 2)', () => {
    const scrubbed = ROUND_2_SCRUBBED;
    for (const value of scrubbed) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${TAKEN_OUT} please`);
    const kept = ROUND_2_KEPT;
    for (const value of kept) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${value} please`);
    // A closing bracket the number didn't open stays with the sentence.
    expect(withoutContacts('MARA (call +1 555 0166)')).toBe(`MARA (call ${TAKEN_OUT})`);
  });

  it('drops the same contacts by the same rule for text leaving the app, tidy and with no words in their place (7.9 round 3)', () => {
    expect(withoutContactsDropped('Call Robin on +1 (555) 012-3456 or robin.vale@example.com.')).toBe('Call Robin on or.');
    expect(withoutContactsDropped('MARA (call +1 555 0166)')).toBe('MARA (call)');
    expect(withoutContactsDropped('Pin: https://www.google.com/maps/@40.8,-73.9,17z then left')).toBe('Pin: then left');
    // Every value the assistant's rule takes out, this one takes out too: one rule, never two that drift.
    for (const value of [...ROUND_2_SCRUBBED, ...ROUND_4_SCRUBBED]) expect(withoutContactsDropped(`see ${value} please`), value).toBe('see please');
    for (const value of ROUND_2_KEPT) expect(withoutContactsDropped(`see ${value} please`), value).toBe(`see ${value} please`);
    // Nothing taken out: exactly as stored, its spaces and all.
    expect(withoutContactsDropped('  dolly  left ')).toBe('  dolly  left ');
  });

  // What the prompt's scrub must give: the assistant's own scrub, its placeholders then removed and tidied. Written out
  // here rather than taken from the module, so the two are compared, not the one with itself.
  const droppedByHand = (text: string): string => {
    const scrubbed = withoutContacts(text);
    if (scrubbed === text) return text;
    return scrubbed
      .split(TAKEN_OUT)
      .join('')
      .replace(/\p{Zs}{2,}/gu, ' ')
      .replace(/\p{Zs}+(?=[.,;:!?)\]}])/gu, '')
      .replace(/([([{])\p{Zs}+/gu, '$1')
      .trim();
  };

  it('drops exactly what the assistant’s scrub takes out, never joining the numbers either side (7.9 round 5)', () => {
    const cases: [text: string, expected: string, gone: string[]][] = [
      ['Mara texts 555 0123 4567 robin@example.com 3 times.', 'Mara texts 3 times.', ['555', '0123', '4567']],
      ['Wrap 1830 robin@example.com 5551234567', 'Wrap 1830', ['5551234567']],
      ['Mark 1.2345 robin@example.com 40.7128, -74.0060', 'Mark 1.2345', ['40.7128', '7128', '74.0060', '0060']],
      ['Room 214 robin@example.com 5678 left', 'Room 214 5678 left', []],
    ];
    for (const [text, expected, gone] of cases) {
      const dropped = withoutContactsDropped(text);
      expect(dropped, text).toBe(droppedByHand(text));
      expect(dropped, text).toBe(expected);
      expect(dropped, text).not.toContain('robin');
      for (const digits of gone) expect(dropped, text).not.toContain(digits);
    }
  });

  it('gives, for every value in the scrubbed and kept lists, the assistant’s scrub with its placeholders dropped (7.9 round 5)', () => {
    const lists = [...ROUND_2_SCRUBBED, ...ROUND_3_SCRUBBED, ...ROUND_4_SCRUBBED, ...ROUND_2_KEPT, ...ROUND_3_KEPT, ...ROUND_4_KEPT];
    for (const value of lists) {
      expect(withoutContactsDropped(value), value).toBe(droppedByHand(value));
      expect(withoutContactsDropped(`see ${value} please`), value).toBe(droppedByHand(`see ${value} please`));
    }
  });

  it('leaves the Trash out unless asked, and gives a suggestion’s fields by its target’s type', () => {
    const live = record('person', { name: 'Robin Vale' });
    const gone = record('scene', { number: '13' }, '2026-11-20T10:00:00.000Z');
    const suggestion = record('suggestion', { kind: 'update', target_type: 'person', data: { props: { phone: '+1 555 0999', title: 'DP' }, before: { email: 'a@b.example' } } });
    const records = { [live.id]: live, [gone.id]: gone, [suggestion.id]: suggestion };
    expect(Object.keys(assistantView(records).given).sort()).toEqual([live.id, suggestion.id].sort());
    expect(Object.keys(assistantView(records, { includeTrashed: true }).given)).toContain(gone.id);
    expect(assistantView(records).given[suggestion.id]?.props.data).toEqual({ props: { title: 'DP' }, before: {} });
  });

  it('reads a suggestion’s data by its real target’s type, every value scrubbed, naming only known fields', () => {
    const person = record('person', { name: 'Robin Vale' });
    // Says it acts on a shot; its target is a person.
    const suggestion = record('suggestion', {
      target_id: person.id,
      target_type: 'shot',
      data: { props: { title: 'DP +1 555 0144', action: 'x', phone: '+1 555 0145', 'Cell 555 0146': 'y' }, before: { title: 'Gaffer' }, parent_id: 'call 555-0147' },
    });
    const records = { [person.id]: person, [suggestion.id]: suggestion };
    // Round 4: a parent_id that isn't an id is left out.
    expect(assistantView(records).given[suggestion.id]?.props.data).toEqual({ props: { title: `DP ${TAKEN_OUT}` }, before: { title: 'Gaffer' } });
    expect(suggestionFieldsLeftOut(records, suggestion)).toEqual(['phone', '2 unknown fields']);
    // With no target in the project, read by the type it says.
    const loose = record('suggestion', { target_id: 'gone', target_type: 'shot', data: { props: { action: 'Her hands', phone: '1' } } });
    expect(assistantView({ [loose.id]: loose }).given[loose.id]?.props.data).toEqual({ props: { action: 'Her hands' } });
    expect(suggestionFieldsLeftOut({ [loose.id]: loose }, loose)).toEqual(['1 unknown field']);
  });

  it('gives a suggestion’s type and ids only as text of at most 100 characters, or null (round 3)', () => {
    const data = (props: Props) => assistantView({ s: { ...record('suggestion', { target_type: 'shot', data: props }), id: 's' } }).given.s?.props.data;
    // Round 4: the two ids only as canonical UUIDs (or null); 100 characters of anything else is left out.
    expect(data({ type: 'shot', parent_id: null, after_id: 'x'.repeat(100) })).toEqual({ type: 'shot', parent_id: null });
    expect(data({ type: { phone: '+1 555 0123' }, parent_id: 'x'.repeat(101), after_id: 12 })).toEqual({});
    expect(data({ type: ['shot'], parent_id: true })).toEqual({});
  });

  it('gives a suggestion’s parent_id and after_id only as UUIDs (round 4)', () => {
    const data = (props: Props) => assistantView({ s: { ...record('suggestion', { target_type: 'shot', data: props }), id: 's' } }).given.s?.props.data;
    const id = '10000000-0000-4000-8000-000000000006';
    expect(data({ parent_id: id, after_id: id.toUpperCase() })).toEqual({ parent_id: id, after_id: id.toUpperCase() });
    expect(data({ parent_id: `${id} `, after_id: 'Robin 612 34 56 78' })).toEqual({});
    expect(data({ parent_id: '10000000-0000-4000-8000-00000000000', after_id: '' })).toEqual({});
  });

  it('scrubs every case of round 4, and keeps "@" and "dot" as words (round 4)', () => {
    for (const value of ROUND_4_SCRUBBED) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${TAKEN_OUT} please`);
    for (const value of ROUND_4_KEPT) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${value} please`);
    for (const [text, scrubbed] of ROUND_4_AROUND) expect(withoutContacts(text), text).toBe(scrubbed);
    // A spelled-out dot never ends in an English word, nor in .it (Italy's is one).
    for (const word of ['in', 'by', 'on', 'to', 'it', 'me', 'at', 'be', 'is', 'us', 'no', 'so', 'do', 'go', 'as'])
      for (const text of [`Look at the dot ${word} the left`, `robin at example dot ${word}`, `robin@example dot ${word}`, `robin @ example . ${word}`])
        expect(withoutContacts(text), text).toBe(text);
    // The plain forms still end in any two or more letters, the " at " form still not before a possessive.
    expect(withoutContacts('robin@harbor.example')).toBe(TAKEN_OUT);
    expect(withoutContacts("Meet at St.Mary's")).toBe("Meet at St.Mary's");
  });

  it('keeps a sentence with no space after its full stop after " at ", and still takes out emails spelled with " at " (Dec 7)', () => {
    for (const value of SPELLED_AT_KEPT) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${value} please`);
    for (const value of SPELLED_AT_SCRUBBED) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${TAKEN_OUT} please`);
    // Round 3: as on v2, the domain runs on through ".Then", so it goes whole.
    expect(withoutContacts('Write robin at example.com.Then call')).toBe(`Write ${TAKEN_OUT} call`);
    // The "@" forms are as they were: a capitalised last part still ends an email.
    expect(withoutContacts('robin@harbor.Example')).toBe(TAKEN_OUT);
  });

  it('takes out every domain spelled with " at " but the narrow sentence case, as on v2 (Dec 7, rounds 2 and 3)', () => {
    for (const value of SPELLED_AT_TITLE_CASED_SCRUBBED) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${TAKEN_OUT} please`);
    expect(withoutContacts('Mail robin at Harbor.Studio please')).toBe(`Mail ${TAKEN_OUT} please`);
    expect(withoutContacts('arrives at St.Mary church')).toBe(`${TAKEN_OUT} church`);
    // Round 3: in capitals, "CAMERA.Then" reads as a domain, as on v2.
    expect(withoutContacts('see MARA LOOKS AT CAMERA.Then turns please')).toBe(`see MARA ${TAKEN_OUT} turns please`);
    // Round 3: in round 2's kept list; "Net" is never a sentence word after " at ".
    expect(withoutContacts('see at goal.Net please')).toBe(`${TAKEN_OUT} please`);
    // Round 3: the whole domain goes, no ".Uk" left behind.
    expect(withoutContacts('Mail robin at harbor.co.Uk now')).toBe(`Mail ${TAKEN_OUT} now`);
    // Round 3: a spelled-out dot after the capitalised word makes it no sentence; the name and "harbor.Studio" go, as on v2.
    expect(withoutContacts('Mail robin at harbor.Studio dot com now')).toBe(`Mail ${TAKEN_OUT} dot com now`);
  });

  it('keeps an all-lower-case one-label domain with a capitalised ending not on the list: a known leak (Dec 7, round 3)', () => {
    expect(withoutContacts('Mail robin at harbor.Studio now')).toBe('Mail robin at harbor.Studio now');
  });

  it('takes out a one-label domain ending in a country code that never opens a sentence (Dec 7, round 4)', () => {
    for (const value of ['robin at productora.Mx', 'robin at harbor.Fr', 'robin at studio.Jp', 'robin at estudio.Cl'])
      expect(withoutContacts(`see ${value} please`), value).toBe(`see ${TAKEN_OUT} please`);
    // Codes that can open a sentence stay off the list.
    for (const value of ['Waits at door.Dev enters', 'stares at window.Cat jumps'])
      expect(withoutContacts(`see ${value} please`), value).toBe(`see ${value} please`);
  });

  it('takes out an email spelled with " at " before a closing quote, and keeps a possessive (Kevin, Dec 7)', () => {
    const scrubbed: readonly (readonly [string, string])[] = [
      ["'robin at gmail.com'", `'${TAKEN_OUT}'`],
      ['‘robin at gmail.com’', `‘${TAKEN_OUT}’`],
      ['"robin at gmail.com"', `"${TAKEN_OUT}"`],
      ["Write to 'robin at harbor.example.com'.", `Write to '${TAKEN_OUT}'.`],
      ["'robin at gmail dot com'", `'${TAKEN_OUT}'`],
      ["'robin at gmail.com', thanks", `'${TAKEN_OUT}', thanks`],
      ["email: 'robin at gmail.com'", `email: '${TAKEN_OUT}'`],
    ];
    for (const [text, out] of scrubbed) expect(withoutContacts(text), text).toBe(out);
    // A possessive, an apostrophe with a letter after it, stays as typed, either apostrophe.
    for (const text of ['Meet at St.Mary’s', "the van at gmail.com's office", 'the van at gmail.com’s office'])
      expect(withoutContacts(text), text).toBe(text);
    // #296's sentence case with a closing quote after it: the quote follows "turns", not the would-be domain, so it stays.
    expect(withoutContacts("Mara looks at camera.Then turns'")).toBe("Mara looks at camera.Then turns'");
    // Round 2: a digit after the quote opens no possessive, so the email goes.
    expect(withoutContacts("'robin at gmail.com'2")).toBe(`'${TAKEN_OUT}'2`);
    // Recorded, accepted (round 2): a place whose possessive ends in "s'" reads as a spelled email, as "arrives at
    // St.Mary church" already does; keeping it would let "'robin at harbor.es'" through.
    expect(withoutContacts("Meet at St.Thomas' Hospital")).toBe(`${TAKEN_OUT}' Hospital`);
  });

  it('reads U+0345 as the iota v2’s case folding made it, so an email holding one goes whole (Dec 7, round 4)', () => {
    for (const value of ['robin at harbͅor.com', 'robͅin at harbor.com'])
      expect(withoutContacts(`see ${value} please`), value).toBe(`see ${TAKEN_OUT} please`);
  });

  it('scrubs every case of round 3 and round 2, and keeps the film text that only looks like a contact (round 3)', () => {
    for (const value of [...ROUND_2_SCRUBBED, ...ROUND_3_SCRUBBED]) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${TAKEN_OUT} please`);
    for (const value of [...ROUND_2_KEPT, ...ROUND_3_KEPT]) expect(withoutContacts(`see ${value} please`), value).toBe(`see ${value} please`);
    // A letter right before or after the digits doesn't stop a phone; the letters stay.
    expect(withoutContacts('Robin555-0123 and 555-0123ext')).toBe(`Robin${TAKEN_OUT} and ${TAKEN_OUT}ext`);
    // A map link's whole tail goes with it, and the sentence after it stays.
    expect(withoutContacts('Pin: https://www.google.com/maps/@41.8,-87.6,17z!3d41.88!4d-87.62 then left')).toBe(`Pin: ${TAKEN_OUT} then left`);
    // An email's sentence keeps its full stop, the spaced form too.
    expect(withoutContacts('Write to robin.vale @ example . com.')).toBe(`Write to ${TAKEN_OUT}.`);
  });

  it('gives back text it takes nothing out of exactly as stored, and normalises only text it changed (round 3)', () => {
    for (const text of ['Ｆｕｌｌ ｗｉｄｔｈ', 'zero​width', 'soft­hyphen', 'ﬁne ligature', 'é combining', 'T2.8 at 06:30']) expect(withoutContacts(text), text).toBe(text);
    expect(withoutContacts('Ｃａｌｌ ５５５ ０１２３')).toBe(`Call ${TAKEN_OUT}`);
  });

  it('reads one word in time that grows with its length, never faster, whatever the word (round 3, round 4)', () => {
    // Round 4: catastrophic backtracking grows faster than the text (100 KB taking about 100 times 10 KB's time, or
    // seconds), so the test measures growth, not a wall-clock bound that a busy machine can miss: 100 KB under 30
    // times 10 KB (linear is about 10 times), each the best of 3, and under 2 s whatever the machine.
    const words = ['a', '5', 'a.', 'a@', '1-', 'C', 'x1', '.5', '/', '+5', 'a ', '1 ', 'at ', '(5) '];
    const best = (text: string): number => {
      let fastest = Infinity;
      for (let run = 0; run < 3; run += 1) {
        const start = performance.now();
        withoutContacts(text);
        fastest = Math.min(fastest, performance.now() - start);
      }
      return fastest;
    };
    const times = words.map((unit) => {
      const small = best(unit.repeat(Math.ceil(10_000 / unit.length)));
      const large = best(unit.repeat(Math.ceil(100_000 / unit.length)));
      // Below the timer's grain a ratio means nothing: a 10 KB time is read as at least 0.05 ms.
      return { unit, small, large, ratio: large / Math.max(small, 0.05) };
    });
    // SB_SCRUB_RATIOS=1 prints them (for a report).
    if (process.env.SB_SCRUB_RATIOS === '1') console.log(times.map((t) => `${JSON.stringify(t.unit)} ${t.small.toFixed(2)}/${t.large.toFixed(2)} ms ×${t.ratio.toFixed(1)}`).join('\n'));
    for (const { unit, small, large, ratio } of times) {
      const said = `"${unit}": 10 KB ${small.toFixed(2)} ms, 100 KB ${large.toFixed(2)} ms, ×${ratio.toFixed(1)}`;
      expect(ratio, said).toBeLessThan(30);
      expect(large, said).toBeLessThan(2000);
    }
  });

  it('reads any script’s digits, plain ones by a fast path', () => {
    expect(digitsOf('555-0123')).toBe('5550123');
    expect(digitsOf('٥٥٥ ٠١٢٣')).toBe('5550123');
    expect(digitsOf('５５５ ０１２３ and 4')).toBe('55501234');
  });

  it('keeps for the server’s last check only contact-shaped values, and replaces them however they are written (round 3)', () => {
    const location = record('location', {
      name: 'Pier 9',
      address: '1200 Ocean Avenue, Bayport',
      latitude: 41.882612,
      parking: 'Lot C behind the shed',
      contact_name: 'Dana Pierce',
      contact_phone: '555-0107 / 555-0199 x45',
      custom: { Gate: 'North side', 'Owner cell': 'ring 0475 12 34 56' },
      map_name: 'Pier 9 Ferry Terminal',
      notes: 'Guard: 612 345 678.',
    });
    const person = record('person', { name: 'Robin Vale', phone: '+1 555 0123', email: 'Robin.Vale@Example.com', notes: 'Home 555 0161' });
    const photo = record('media', { kind: 'image', taken_at: '2026-10-02T07:41:09' });
    const project = record('project', { client: { name: 'Bayport Tourism', phone: '+1 555 0142' }, company: { name: 'Harbor Pictures', address: '88 Wharf Street, Bayport' } });
    const guard = contactGuard({ [location.id]: location, [person.id]: person, [photo.id]: photo, [project.id]: project });
    // Both parts of a split phone field, its "x45" tail left out; the numbers typed in left-out and given notes.
    expect([...guard.phones].sort()).toEqual(['5123456', '2345678', '5550107', '5550123', '5550142', '5550161', '5550199'].sort());
    // Whole addresses and emails only: no first comma part, no photo's time.
    expect([...guard.texts].sort()).toEqual(['1200 ocean avenue, bayport', '88 wharf street, bayport', 'robin.vale@example.com']);
    expect(guard.coordinates).toEqual([41.882612]);
    for (const text of ['555 0123', '555–0123', '555‑0123', '(555) 0123', '+１ ５５５ ０１２３', '5 5 5 0 1 6 1', 'ROBIN.VALE@EXAMPLE.COM', '1200  ocean avenue, BAYPORT', '41.8826', '41.88261', '-41.8826'])
      expect(withoutStoredContacts(guard, `call ${text} now`), text).toBe(`call ${TAKEN_OUT} now`);
    for (const text of [
      'Dana Pierce',
      'Lot C behind the shed',
      'North side',
      'Pier 9 Ferry Terminal',
      'Bayport Tourism',
      'Bayport',
      // An address's first part, a coordinate to 3 places, a photo's time, a short run.
      '1200 Ocean Avenue',
      '41.883',
      '2026-10-02T07:41:09',
      '555 012',
      // Ids and ISO dates whose digits hold a stored phone's.
      '10000000-0000-4000-8000-000005550123',
      '5550-12-30',
    ])
      expect(withoutStoredContacts(guard, `call ${text} now`), text).toBe(`call ${text} now`);
  });

  it('keeps each number of a split phone field written without spaces, and matches a stored text only as a whole word (round 4)', () => {
    const pier = record('location', { contact_phone: '555-0107/555-0199', address: '1 Main St' });
    const flat = { ...record('location', { contact_phone: '555 0177 555 0188', contact_email: 'pier@example.com' }), id: 'flat' };
    const guard = contactGuard({ [pier.id]: pier, [flat.id]: flat });
    expect([...guard.phones].sort()).toEqual(['5550107', '5550177', '5550188', '5550199']);
    expect(guard.emails).toEqual(['pier@example.com']);
    for (const text of ['555 0107', '555 0199', '555-0177', '555 0188']) expect(withoutStoredContacts(guard, `call ${text} now`), text).toBe(`call ${TAKEN_OUT} now`);
    expect(withoutStoredContacts(guard, 'Meet at 1 Main St.')).toBe(`Meet at ${TAKEN_OUT}.`);
    for (const text of ['Meet at 21 Main Street', 'Meet at 1 Main Stage', 'Write xpier@example.com.au']) expect(withoutStoredContacts(guard, text), text).toBe(text);
    // As a name: phones and emails only, never an address.
    expect(withoutStoredContacts(guard, '1 Main St', { name: true })).toBe('1 Main St');
    expect(withoutStoredContacts(guard, 'Pier office 555 0107', { name: true })).toBe(`Pier office ${TAKEN_OUT}`);
    expect(withoutStoredContacts(guard, 'Pier pier@example.com', { name: true })).toBe(`Pier ${TAKEN_OUT}`);
  });

  // Changed Dec 6 (Kevin: "files and folders only"): a department marked no hides only its files and folders, and none
  // exist yet, so the gear item carrying the department and the suggestions on it or naming it are all given now.
  it('hides only a department’s files and folders, unless the reader is exempt from that department', () => {
    const gear = record('gear_item', { name: 'Boom kit', department: 'sound' });
    const onGear = { ...record('suggestion', { target_id: gear.id, target_type: 'gear_item', data: { props: { quantity: 2 } } }), id: 'suggestion-on-gear' };
    const naming = { ...record('suggestion', { target_id: 'x', target_type: 'gear_item', data: { props: { department: 'sound' } } }), id: 'suggestion-naming' };
    const records = { [gear.id]: gear, [onGear.id]: onGear, [naming.id]: naming };
    const all = [gear.id, naming.id, onGear.id].sort();
    const seen = (exempt: ReadonlySet<'sound' | 'camera'>, fileOf?: DepartmentAccess['fileOf']) =>
      Object.keys(assistantView(records, { departments: { hidden: new Set(['sound']), exempt, ...(fileOf ? { fileOf } : {}) } }).given).sort();
    // Today: no record is a department's file, so nothing is hidden.
    expect(departmentFileOf(gear)).toBeNull();
    expect(seen(new Set())).toEqual(all);
    expect(seen(new Set(['camera']))).toEqual(all);
    expect(seen(new Set(['sound']))).toEqual(all);
    // With a record standing in for a department's folder (departments by file): it, what sits under it and a
    // suggestion on it are hidden unless the reader is exempt from that department; a suggestion only naming it isn't.
    const folder = { ...record('board', { name: 'Sound folder' }), id: 'folder' };
    const inFolder = { ...record('board_item', { kind: 'text', text: 'Boom notes' }), id: 'in-folder', parentId: folder.id };
    const onFolder = { ...record('suggestion', { target_id: folder.id, target_type: 'board', data: { props: { name: 'Renamed' } } }), id: 'suggestion-on-folder' };
    const withFolder = { ...records, folder, [inFolder.id]: inFolder, [onFolder.id]: onFolder };
    const fileOf = (r: SbdRecord) => (r.id === folder.id ? 'sound' : null);
    const seenWith = (exempt: ReadonlySet<'sound' | 'camera'>) =>
      Object.keys(assistantView(withFolder, { departments: { hidden: new Set(['sound']), exempt, fileOf } }).given).sort();
    expect(seenWith(new Set())).toEqual(all);
    expect(seenWith(new Set(['camera']))).toEqual(all);
    expect(seenWith(new Set(['sound']))).toEqual([...all, folder.id, inFolder.id, onFolder.id].sort());
  });

  // D.8 (Kevin, Dec 12): a department's "may not read" covers its notes on a frame too, with the same exemptions.
  it('lists a frame’s department notes as typed text, and leaves out a hidden department’s notes, its ticks kept', () => {
    expect(ASSISTANT_PROPS.shot.given.department_status).toEqual({ typed: ['note'] });
    expect(ASSISTANT_PROPS.note.given).toEqual({ text: 'text' });
    const status = {
      camera: { priority: true, note: 'B body; call Robin on 555 0123' },
      sound: { done: true, note: 'Marker HL-SOUND-NOTE: wild lines after lunch' },
    };
    const shot = { ...record('shot', { number: '12A', department_status: status }), id: 'shot' };
    const onShot = {
      ...record('suggestion', { target_id: shot.id, target_type: 'shot', data: { props: { department_status: status }, before: { department_status: status } } }),
      id: 'suggestion',
    };
    const records = { [shot.id]: shot, [onShot.id]: onShot };
    const given = (exempt: ReadonlySet<'sound' | 'camera'>) => assistantView(records, { departments: { hidden: new Set(['sound']), exempt } }).given;
    const shown = {
      camera: { priority: true, note: `B body; call Robin on ${TAKEN_OUT}` },
      sound: { done: true, note: 'Marker HL-SOUND-NOTE: wild lines after lunch' },
    };
    const withoutSound = { camera: shown.camera, sound: { done: true } };
    // Nothing hidden: every note, scrubbed as an action is.
    expect(assistantView(records).given.shot?.props.department_status).toEqual(shown);
    // Sound marked no: its note goes, on the frame and in a suggestion's data, its tick stays; camera's note stays.
    for (const exempt of [new Set<'sound' | 'camera'>(), new Set<'sound' | 'camera'>(['camera'])]) {
      const view = given(exempt);
      expect(view.shot?.props.department_status).toEqual(withoutSound);
      expect(view.suggestion?.props.data).toEqual({ props: { department_status: withoutSound }, before: { department_status: withoutSound } });
      expect(JSON.stringify(view)).not.toContain('HL-SOUND-NOTE');
    }
    // A reader exempt from sound reads its note.
    expect(given(new Set(['sound'])).shot?.props.department_status).toEqual(shown);
    // Both readings drop it, so no reader or review reads it either; of a hidden entry only its ticks and approvals stay
    // (a keep list), an entry left empty goes, and the prop goes when nothing is left.
    const approvals = [{ role: 'director', at: '2026-12-01T10:00:00.000Z' }];
    const onlySound = { ...record('shot', { department_status: { sound: { note: 'HL-SOUND-NOTE', extra: 'HL-SOUND-EXTRA' } } }), id: 'only-sound' };
    const kept = { ...record('shot', { department_status: { sound: { working: true, approvals, extra: 'HL-SOUND-EXTRA' }, camera: { done: true } } }), id: 'kept' };
    const noteOnly = {
      ...record('suggestion', { target_id: onlySound.id, target_type: 'shot', data: { props: { department_status: { sound: { note: 'HL-SOUND-NOTE' } } }, before: { department_status: { sound: { note: null } } } } }),
      id: 'note-only',
    };
    const strict = assistantView({ ...records, [onlySound.id]: onlySound, [kept.id]: kept, [noteOnly.id]: noteOnly }, { departments: { hidden: new Set(['sound']), exempt: new Set() } });
    expect(strict.scoped.shot?.props.department_status).toEqual({ camera: status.camera, sound: { done: true } });
    expect(strict.scoped[onlySound.id]?.props).toEqual({});
    expect(strict.given[onlySound.id]?.props).toEqual({});
    expect(strict.given[kept.id]?.props.department_status).toEqual({ sound: { working: true, approvals }, camera: { done: true } });
    expect(strict.scoped[noteOnly.id]?.props.data).toEqual({ props: {}, before: {} });
    expect(strict.given[noteOnly.id]?.props.data).toEqual({ props: {}, before: {} });
    expect(JSON.stringify([strict.given, strict.scoped])).not.toMatch(/HL-SOUND-(NOTE|EXTRA)/);
    // Nothing hidden: the records are read as they are.
    expect(assistantView(records).scoped.shot).toBe(shot);
    // A hand-edited entry or prop that isn't a department's map: dropped whole for a hidden department, failing closed.
    const odd = { ...record('shot', { department_status: { sound: 'HL-SOUND-NOTE', camera: 'fine' } }), id: 'odd' };
    const flat = { ...record('shot', { department_status: 'sound: HL-SOUND-NOTE' }), id: 'flat' };
    const oddView = assistantView({ odd, flat }, { departments: { hidden: new Set(['sound']), exempt: new Set() } }).given;
    expect(oddView.odd?.props.department_status).toEqual({ camera: 'fine' });
    expect(oddView.flat?.props).toEqual({});
  });
});

describe('the project’s contact switch (Kevin, Dec 6; decision 14)', () => {
  /** A made-up value for each prop the switch opens. */
  const SAMPLE: Readonly<Record<string, Props[string]>> = {
    client: { name: 'Bayport Tourism', phone: '+1 555 0142', email: 'sam@bayport.example' },
    company: { name: 'Harbor Pictures', address: '88 Wharf Street, Bayport', phone: '+1 555 0199' },
    address: '1200 Ocean Avenue, Bayport',
    contact_name: 'Dana Pierce',
    contact_phone: '555-0107',
    contact_email: 'dana@pier.example',
    parking: 'Lot C behind the shed, 1200 Ocean Avenue',
    latitude: 40.867712,
    longitude: -73.921234,
    hospital_address: '5 Harbor Road, Bayport',
    hospital_phone: '+1 555 0111',
    hospital_latitude: 40.8701,
    hospital_longitude: -73.9101,
    phone: '+1 555 0123',
    email: 'robin.vale@example.com',
  };
  const opened = Object.entries(CONTACT_SWITCH_GIVES).flatMap(([type, props]) => Object.keys(props).map((prop) => [type as RecordType, prop] as const));

  it('opens exactly decision 14’s contact details, each left out by the table as a contact or a place', () => {
    expect(opened.map(([type, prop]) => `${type}.${prop}`).sort()).toEqual(
      [
        'project.client',
        'project.company',
        'location.address',
        'location.contact_name',
        'location.contact_phone',
        'location.contact_email',
        'location.parking',
        'location.latitude',
        'location.longitude',
        'location.hospital_address',
        'location.hospital_phone',
        'location.hospital_latitude',
        'location.hospital_longitude',
        'person.phone',
        'person.email',
      ].sort(),
    );
    for (const [type, prop] of opened) {
      const rule = ASSISTANT_PROPS[type];
      // The company's name alone is given anyway; with the switch, the whole of it.
      if (type === 'project' && prop === 'company') expect(rule.given.company).toEqual({ keys: ['name'] });
      else expect(['contact', 'place'], `${type}.${prop}`).toContain(rule.leftOut[prop]);
    }
  });

  it('gives each of them only with the switch on, as stored', () => {
    for (const [type, prop] of opened) {
      const value = SAMPLE[prop];
      expect(value, prop).toBeDefined();
      if (value === undefined) continue;
      const off = givenProps(type, { [prop]: value });
      if (prop === 'company') expect(off.company, prop).toEqual({ name: 'Harbor Pictures' });
      else expect(Object.hasOwn(off, prop), `${type}.${prop} off`).toBe(false);
      expect(givenProps(type, { [prop]: value }, true)[prop], `${type}.${prop} on`).toEqual(value);
    }
  });

  it('reads the switch from the project record: true only, absent or anything else is off', () => {
    const project = (props: Props) => ({ p: { ...record('project', props), id: 'p' } });
    expect(contactDetailsAllowed(project({ assistant_contact_details: true }))).toBe(true);
    for (const value of [false, 'true', 1, null]) expect(contactDetailsAllowed(project({ assistant_contact_details: value })), String(value)).toBe(false);
    expect(contactDetailsAllowed(project({}))).toBe(false);
    // A project record that isn't the file's own (one under another record) doesn't count.
    expect(contactDetailsAllowed({ p: { ...record('project', { assistant_contact_details: true }), id: 'p', parentId: 'x' } })).toBe(false);
  });

  it('gives a person’s and a location’s contacts through the view in both states, and keeps the rest left out', () => {
    // Round 5 opens only the opened project's own people and locations: Robin and the pier sit under it.
    const person = { ...record('person', { name: 'Robin Vale', phone: '+1 555 0123', email: 'robin.vale@example.com', notes: 'Home 555 0161', custom: { Agent: 'Kim' }, contact_on_sheet: true }), id: 'robin', parentId: 'p' };
    const location = {
      ...record('location', { name: 'Pier 9', address: '1200 Ocean Avenue', notes: 'Gate: call 555 0107', custom: { Owner: 'Dana' }, map_name: 'Pier 9 Ferry Terminal', latitude: 40.867712 }),
      id: 'pier',
      parentId: 'p',
    };
    const shot = { ...record('shot', { number: '4A', action: 'Robin dials 555 0123', custom: { Drone: 'Mavic' } }), id: 'shot' };
    const photo = { ...record('media', { kind: 'image', taken_at: '2026-10-02T07:41:09', gps_latitude: 40.8 }), id: 'photo' };
    const sun = { ...record('plan_item', { kind: 'sun', own_latitude: 40.8, own_longitude: -73.9 }), id: 'sun' };
    const suggestion = { ...record('suggestion', { target_type: 'shot', note: 'Call 555 0166', data: { props: { action: 'Ring 555 0177' } } }), id: 's' };
    const records = (on: boolean | undefined) => {
      const project = { ...record('project', on === undefined ? {} : { assistant_contact_details: on }), id: 'p' };
      return { p: project, robin: person, pier: location, shot, photo, sun, s: suggestion };
    };
    for (const on of [undefined, false]) {
      const view = assistantView(records(on));
      expect(view.contacts).toBe(false);
      expect(view.given.robin?.props).toEqual({ name: 'Robin Vale' });
      expect(view.given.pier?.props).toEqual({ name: 'Pier 9', notes: `Gate: call ${TAKEN_OUT}` });
      expect(view.given.shot?.props.action).toBe(`Robin dials ${TAKEN_OUT}`);
    }
    const view = assistantView(records(true));
    expect(view.contacts).toBe(true);
    // Given, as stored; free text as typed.
    expect(view.given.robin?.props).toEqual({ name: 'Robin Vale', phone: '+1 555 0123', email: 'robin.vale@example.com' });
    // Round 4 (the session's decision, Dec 7): the switch opens the contact fields, never typed text, so the pier's
    // notes are scrubbed with it on too. Two expectations changed in this test, both in round 4: this one (it was
    // 'Gate: call 555 0107') and the frame's action below (it was 'Robin dials 555 0123').
    expect(view.given.pier?.props).toEqual({ name: 'Pier 9', address: '1200 Ocean Avenue', notes: `Gate: call ${TAKEN_OUT}`, latitude: 40.867712 });
    // round 4: typed text is always scrubbed
    expect(view.given.shot?.props).toEqual({ number: '4A', action: `Robin dials ${TAKEN_OUT}` });
    // Decision 14 names none of these: still left out with the switch on.
    expect(view.given.photo?.props).toEqual({});
    expect(view.given.sun?.props).toEqual({ kind: 'sun' });
    // A suggestion is read as without the switch: it came from a change file.
    expect(view.given.s?.props.note).toBe(`Call ${TAKEN_OUT}`);
    expect(view.given.s?.props.data).toEqual({ props: { action: `Ring ${TAKEN_OUT}` } });
  });
});

describe('department flags as the server would build them (Kevin, Dec 6)', () => {
  it('hides every department marked no, from its live record, and exempts no one', () => {
    const dept = (id: string, props: Props, trashedAt: string | null = null) => ({ ...record('department', props, trashedAt), id });
    const records = {
      a: dept('a', { department: 'sound', assistant_may_read: false }),
      b: dept('b', { department: 'camera' }),
      c: dept('c', { department: 'art', assistant_may_read: false }, '2026-11-22T10:00:00.000Z'),
      d: dept('d', { department: 'a_later_department', assistant_may_read: false }),
      e: dept('e', { department: 'hmu', assistant_may_read: 'no' }),
      robin: { ...record('person', { name: 'Robin Vale', assistant_all_departments: true }), id: 'robin' },
    };
    const flags = departmentFlagsOf(records);
    expect([...flags.hidden]).toEqual(['sound']);
    // Who is asking can't be told from the file, so a person's switch never exempts anyone here.
    expect(flags.exempt.size).toBe(0);
    expect(departmentFlagsOf({}).hidden.size).toBe(0);
  });

  it('reads a department by the rule its own screen reads: the first live record under the project, by sort key (round 3)', () => {
    const p = { ...record('project', {}), id: 'p' };
    const dept = (id: string, sortKey: string, props: Props, parentId = 'p') => ({ ...record('department', { department: 'sound', ...props }), id, sortKey, parentId });
    const saysYesFirst = { p, d1: dept('d1', 'a', {}), d2: dept('d2', 'b', { assistant_may_read: false }) };
    expect(assistantMayRead(saysYesFirst, 'p', 'sound')).toBe(true);
    expect(departmentFlagsOf(saysYesFirst, 'p').hidden.size).toBe(0);
    expect(departmentFlagsOf(saysYesFirst).hidden.size).toBe(0);
    const saysNoFirst = { p, d1: dept('d1', 'c', {}), d2: dept('d2', 'b', { assistant_may_read: false }) };
    expect(assistantMayRead(saysNoFirst, 'p', 'sound')).toBe(false);
    expect([...departmentFlagsOf(saysNoFirst, 'p').hidden]).toEqual(['sound']);
    // A record under anything but the project says nothing, as on the department's screen.
    const elsewhere = { p, d1: dept('d1', 'a', { assistant_may_read: false }, 'other') };
    expect(assistantMayRead(elsewhere, 'p', 'sound')).toBe(true);
    expect(departmentFlagsOf(elsewhere, 'p').hidden.size).toBe(0);
  });
});

describe('the contact switch, round 3', () => {
  const at = '2026-12-07T10:00:00.000Z';

  it('is read from one project record: the one opened, else the file’s first root project, and only while it is live', () => {
    const plain = { ...record('project', {}), id: 'a' };
    const opened = { ...record('project', { assistant_contact_details: true }), id: 'b' };
    expect(contactDetailsAllowed({ a: plain, b: opened })).toBe(false);
    expect(contactDetailsAllowed({ b: opened, a: plain })).toBe(true);
    expect(contactDetailsAllowed({ a: plain, b: opened }, 'b')).toBe(true);
    expect(contactDetailsAllowed({ b: opened, a: plain }, 'a')).toBe(false);
    expect(contactDetailsAllowed({ a: plain, b: opened }, 'nothing')).toBe(false);
    expect(contactDetailsAllowed({ b: { ...opened, trashedAt: at, trashedBy: 'local' } }, 'b')).toBe(false);
    // The view reads it the same way.
    expect(assistantView({ a: plain, b: opened }).contacts).toBe(false);
    expect(assistantView({ a: plain, b: opened }, { projectId: 'b' }).contacts).toBe(true);
  });

  it('gives the client’s and the company’s contact by key, never the rest of what they hold', () => {
    const contact = { name: 'Bayport Tourism', company: 'Bayport', address: '2 Quay Road', phone: '+1 555 0142', email: 'desk@bayport.example', website: 'bayport.example' };
    const more = { profile_id: 'profile-1', logo: 'media-1', brand_colors: ['#123456'], a_later_key: 'x' };
    const given = givenProps('project', { client: { ...contact, ...more }, company: { ...contact, name: 'Harbor Pictures', ...more } }, true);
    expect(given).toEqual({ client: contact, company: { ...contact, name: 'Harbor Pictures' } });
  });

  it('builds the last check from what the switch leaves out only, less what an opened prop also holds', () => {
    const records = {
      p: { ...record('project', { assistant_contact_details: true, client: { name: 'Bayport', phone: '+1 555 0142', notes: 'Night line 555 0155' } }), id: 'p' },
      // Round 5 opens only the opened project's own people and locations: Robin and the pier sit under it.
      robin: { ...record('person', { phone: '+1 555 0123', notes: 'Home 555 0161, pier 555 0107, robin.home@example.org', custom: { Cell: '555 0162' } }), id: 'robin', parentId: 'p' },
      pier: { ...record('location', { contact_phone: '+1 555 0107', address: '1200 Ocean Avenue', latitude: 40.867712, custom: { Owner: '555 0177' } }), id: 'pier', parentId: 'p' },
      photo: { ...record('media', { kind: 'image', gps_latitude: 40.8655512 }), id: 'photo' },
    };
    const off = contactGuard(records);
    const on = contactGuard(records, { opened: true });
    expect(off.phones).toEqual(expect.arrayContaining(['5550123', '5550107', '5550142', '5550161', '5550162', '5550177']));
    // round 4: exact matches only: 555 0107 is not the opened +1 555 0107, so it stays in the guard
    expect([...on.phones].sort()).toEqual(['5550107', '5550155', '5550161', '5550162', '5550177']);
    expect(on.emails).toEqual(['robin.home@example.org']);
    expect(on.texts).toEqual(['robin.home@example.org']);
    expect(on.coordinates).toEqual([40.8655512]);
    // As the server reads typed text with it on.
    // round 4: exact matches only: 555 0107 is not the opened +1 555 0107, so it stays in the guard
    expect(withoutStoredContacts(on, 'Ring 5550162, or 555 0107.')).toBe(`Ring ${TAKEN_OUT}, or ${TAKEN_OUT}.`);
    expect(withoutStoredContacts(on, 'Meet at 1200 Ocean Avenue, 40.8677.')).toBe('Meet at 1200 Ocean Avenue, 40.8677.');
    expect(withoutStoredContacts(on, 'Shot from 40.86555.')).toBe(`Shot from ${TAKEN_OUT}.`);
  });

  it('names what stays left out with it on, in one list the words follow', () => {
    expect([...LEFT_OUT_WITH_CONTACTS_ON].sort()).toEqual(
      [
        'shot.custom',
        'media.taken_at',
        'media.taken_offset',
        'media.gps_latitude',
        'media.gps_longitude',
        'location.custom',
        'location.map_name',
        'person.contact_on_sheet',
        'person.notes',
        'person.custom',
        'plan_item.own_latitude',
        'plan_item.own_longitude',
      ].sort(),
    );
  });
});

describe('the contact switch, round 4: typed text is always scrubbed; the switch opens fields, not text', () => {
  const at = (id: string, type: RecordType, props: Props, parentId: string | null = 'p'): SbdRecord => ({ ...record(type, props), id, parentId });

  it('gives the opened props as stored and scrubs every other given text, in both states', () => {
    const props = { name: 'Pier 9, ring 555 0107', notes: 'Call 555 0107', contact_phone: '+1 555 0107', contact_email: 'dana@pier.example', parking: 'Lot C, ring 555 0107' };
    expect(givenProps('location', props, true)).toEqual({
      name: `Pier 9, ring ${TAKEN_OUT}`,
      notes: `Call ${TAKEN_OUT}`,
      contact_phone: '+1 555 0107',
      contact_email: 'dana@pier.example',
      parking: 'Lot C, ring 555 0107',
    });
    expect(givenProps('location', props)).toEqual({ name: `Pier 9, ring ${TAKEN_OUT}`, notes: `Call ${TAKEN_OUT}` });
  });

  it('lets an opened phone through the last check only on an exact match, never by its last 7 digits', () => {
    const records = {
      p: at('p', 'project', { assistant_contact_details: true }, null),
      robin: at('robin', 'person', { name: 'Robin Vale', custom: { 'UK line': '+44 20 7946 0161' } }),
      pier: at('pier', 'location', { name: 'Pier 9', contact_phone: '+1 212 946 0161' }),
      shot: at('shot', 'shot', { number: '4A', action: 'Ring +44 20 7946 0161 at wrap.' }),
    };
    const on = contactGuard(records, { opened: true, projectId: 'p' });
    // Both end in 946 0161; only the location's is opened, and the UK number isn't it.
    expect(on.phones).toContain('9460161');
    expect(withoutStoredContacts(on, 'Ring 442079460161 at wrap.')).toBe(`Ring ${TAKEN_OUT} at wrap.`);
    // As the view gives the action with the switch on: scrubbed.
    const view = assistantView(records, { projectId: 'p' });
    expect(view.contacts).toBe(true);
    expect(view.given.shot?.props.action).toBe(`Ring ${TAKEN_OUT} at wrap.`);
    expect(view.given.pier?.props.contact_phone).toBe('+1 212 946 0161');
    // The same number stored exactly in a left-out field is opened, so not looked for.
    const same = { ...records, robin: at('robin', 'person', { custom: { 'Pier line': '+1 212 946 0161' } }) };
    expect(contactGuard(same, { opened: true, projectId: 'p' }).phones).not.toContain('9460161');
  });

  it('opens only the opened project’s client and company, of two root projects', () => {
    const records = {
      a: at('a', 'project', { assistant_contact_details: true, client: { name: 'Bayport', phone: '+1 555 0142', email: 'desk@bayport.example' } }, null),
      b: at('b', 'project', { assistant_contact_details: true, client: { name: 'Quayside', phone: '+1 555 0143', email: 'desk@quayside.example' } }, null),
    };
    const forA = contactGuard(records, { opened: true, projectId: 'a' });
    expect(forA.phones).toEqual(['5550143']);
    expect(forA.emails).toEqual(['desk@quayside.example']);
    const forB = contactGuard(records, { opened: true, projectId: 'b' });
    expect(forB.phones).toEqual(['5550142']);
    expect(forB.emails).toEqual(['desk@bayport.example']);
    // The view gives only the opened project's client.
    const view = assistantView(records, { projectId: 'a' });
    expect(view.given.a?.props.client).toEqual({ name: 'Bayport', phone: '+1 555 0142', email: 'desk@bayport.example' });
    expect(view.given.b?.props).not.toHaveProperty('client');
  });

  it('names every entry of LEFT_OUT_WITH_CONTACTS_ON in Settings’ words, in both languages', () => {
    // A phrase per entry, as the words say it (two coordinates of one place share theirs).
    const PHRASES: Record<string, { en: string; es: string }> = {
      'person.notes': { en: 'people’s notes', es: 'las notas de las personas' },
      'person.custom': { en: 'people’s own fields', es: 'los campos propios de las personas' },
      'person.contact_on_sheet': { en: 'whether a person’s contact prints on call sheets', es: 'si el contacto de una persona se imprime en las hojas de llamado' },
      'location.custom': { en: 'a location’s own fields', es: 'los campos propios de una locación' },
      'shot.custom': { en: 'a frame’s own fields', es: 'los campos propios de un cuadro' },
      'location.map_name': { en: 'the map’s name of a place', es: 'el nombre de un lugar en el mapa' },
      'media.taken_at': { en: 'a scout photo’s date and time', es: 'la fecha y hora de una foto de scouting' },
      'media.taken_offset': { en: 'a scout photo’s time offset', es: 'la diferencia horaria de una foto de scouting' },
      'media.gps_latitude': { en: 'a scout photo’s GPS place', es: 'el lugar GPS de una foto de scouting' },
      'media.gps_longitude': { en: 'a scout photo’s GPS place', es: 'el lugar GPS de una foto de scouting' },
      'plan_item.own_latitude': { en: 'a sun path’s own coordinates', es: 'las coordenadas propias de un recorrido del sol' },
      'plan_item.own_longitude': { en: 'a sun path’s own coordinates', es: 'las coordenadas propias de un recorrido del sol' },
    };
    expect(Object.keys(PHRASES).sort()).toEqual([...LEFT_OUT_WITH_CONTACTS_ON].sort());
    for (const entry of LEFT_OUT_WITH_CONTACTS_ON) {
      const phrase = PHRASES[entry];
      expect(phrase, entry).toBeDefined();
      if (!phrase) continue;
      expect(en['assistant.privacyOn'], entry).toContain(phrase.en);
      expect(es['assistant.privacyOn'], entry).toContain(phrase.es);
    }
    // And that typed text is always scrubbed.
    expect(en['assistant.privacyOn']).toContain('Text people type is always sent with phone numbers, emails, coordinates and map links taken out');
    expect(es['assistant.privacyOn']).toContain('El texto que escribe la gente se envía siempre sin los teléfonos, correos, coordenadas y enlaces de mapas');
  });
});

describe('the contact switch, round 5: the opened project’s own people and locations; only what the tools give', () => {
  const at = (id: string, type: RecordType, props: Props, parentId: string | null): SbdRecord => ({ ...record(type, props), id, parentId });

  it('never opens a person under another root project: their phone typed in the opened project is taken out', () => {
    const records = {
      a: at('a', 'project', { assistant_contact_details: true }, null),
      b: at('b', 'project', {}, null),
      sam: at('sam', 'person', { name: 'Sam Reyes', phone: '+1 555 0188' }, 'b'),
      shot: at('shot', 'shot', { number: '1A', action: 'Sam 5550188' }, 'a'),
    };
    const on = contactGuard(records, { opened: true, projectId: 'a' });
    expect(on.phones).toContain('5550188');
    expect(withoutStoredContacts(on, 'Sam 5550188')).toBe(`Sam ${TAKEN_OUT}`);
    expect(openedContactValues(records, 'a').has('+1 555 0188')).toBe(false);
    const view = assistantView(records, { projectId: 'a' });
    expect(view.contacts).toBe(true);
    expect(view.given.sam?.props).toEqual({ name: 'Sam Reyes' });
  });

  it('counts an opened prop only as the tools give it: a hand-edited array in it opens nothing', () => {
    const records = {
      p: at('p', 'project', { assistant_contact_details: true }, null),
      robin: at('robin', 'person', { name: 'Robin Vale', notes: 'Owner 555 0177' }, 'p'),
      pier: at('pier', 'location', { name: 'Pier 9', contact_phone: ['5550177'] }, 'p'),
    };
    const on = contactGuard(records, { opened: true, projectId: 'p' });
    expect(on.phones).toContain('5550177');
    expect(withoutStoredContacts(on, 'Ring 5550177')).toBe(`Ring ${TAKEN_OUT}`);
    expect(openedContactValues(records, 'p').size).toBe(0);
  });
});

describe('the contact switch, round 7: the question names everything the switch sends (Kevin, Dec 7)', () => {
  // Each field the switch opens, to the words the question must hold for it. A field added to CONTACT_SWITCH_GIVES
  // without a line here fails, and so does a line here for a field the switch no longer sends.
  const NAMED: Readonly<Record<string, string>> = {
    'person.phone': 'phone numbers',
    'person.email': 'emails',
    'location.address': 'addresses',
    'location.contact_name': 'contacts',
    'location.contact_phone': 'contacts',
    'location.contact_email': 'contacts',
    'location.parking': 'parking',
    'location.latitude': 'coordinates',
    'location.longitude': 'coordinates',
    'location.hospital_address': 'nearest hospital’s',
    'location.hospital_phone': 'nearest hospital’s',
    'location.hospital_latitude': 'nearest hospital’s',
    'location.hospital_longitude': 'nearest hospital’s',
    'project.client': 'client’s',
    'project.company': 'company’s',
  };
  const opened = Object.entries(CONTACT_SWITCH_GIVES).flatMap(([type, props]) => Object.keys(props).map((prop) => `${type}.${prop}`));

  it('has a word for every field the switch sends, and none for a field it doesn’t', () => {
    expect(Object.keys(NAMED).sort()).toEqual([...opened].sort());
  });

  it.each(Object.entries(NAMED))('the English question names %s', (field, word) => {
    expect(en['assistant.contactsConfirm.text'], field).toContain(word);
  });
});

describe('a board item’s name, format and background (D.1’s follow-up, Dec 8)', () => {
  it('are in the table as not read, so the assistant is given exactly what it was given without them', () => {
    expect(ASSISTANT_PROPS.board_item.given).toEqual({});
    for (const prop of ['name', 'format', 'background']) expect(ASSISTANT_PROPS.board_item.leftOut[prop], prop).toBe('not_read');
    const project = { ...record('project', { title: 'Harbor Lights' }), id: 'p' };
    const board = { ...record('board', { department: 'wardrobe', kind: 'deck' }), id: 'b', parentId: 'p' };
    const page = (props: Props) => ({ ...record('board_item', { kind: 'page', x: 0, y: 0, width: 1920, height: 1080, ...props }), id: 'pg', parentId: 'b' });
    // What the assistant is given (`given`; `scoped` is the records as stored, for the readers that work things out).
    const view = (props: Props) => JSON.stringify(assistantView({ p: project, b: board, pg: page(props) }).given);
    expect(view({ name: 'Looks 1', format: 'A4', background: '#112233' })).toBe(view({}));
    expect(view({ name: 'Looks 1' })).not.toContain('Looks 1');
  });
});

describe('a department’s folders and files (D.7 part 2a)', () => {
  const made = (id: string, type: RecordType, parentId: string | null, props: Props): SbdRecord => ({ ...record(type, props), id, parentId });
  const records = {
    p: made('p', 'project', null, { title: 'Harbor Lights' }),
    sound: made('sound', 'department', 'p', { department: 'sound', assistant_may_read: false }),
    sroot: made('sroot', 'folder', 'p', { name: null, department: 'sound' }),
    ssub: made('ssub', 'folder', 'sroot', { name: 'Wild lines' }),
    croot: made('croot', 'folder', 'p', { name: null, department: 'camera' }),
    own: made('own', 'folder', 'p', { name: 'Permits' }),
    sfile: made('sfile', 'media', 'p', { kind: 'pdf', source_name: 'Boom plan.pdf', folder_id: 'ssub', sharing: 'everybody' }),
    cfile: made('cfile', 'media', 'p', { kind: 'pdf', source_name: 'Lens chart.pdf', folder_id: 'croot' }),
    loose: made('loose', 'media', 'p', { kind: 'link', url: 'https://example.com', title: 'Permit', folder_id: 'own' }),
    gear: made('gear', 'gear_item', 'p', { name: 'Boom kit', department: 'sound' }),
    onFile: made('onFile', 'suggestion', 'p', { target_id: 'sfile', target_type: 'media', kind: 'trash' }),
  };

  it('names a folder by its root’s department, a file by its folder’s, and nothing else', () => {
    const of = (id: keyof typeof records) => departmentFileOf(records[id], records, 'p');
    expect([of('sroot'), of('ssub'), of('sfile'), of('croot'), of('cfile')]).toEqual(['sound', 'sound', 'sound', 'camera', 'camera']);
    expect([of('own'), of('loose'), of('gear'), of('p')]).toEqual([null, null, null, null]);
    // With no records, nothing is a department's.
    expect(departmentFileOf(records.sroot)).toBeNull();
  });

  it('hides a "may not read" department’s folders, its files and a suggestion on one, and nothing else', () => {
    const given = Object.keys(assistantView(records, { departments: departmentFlagsOf(records, 'p'), projectId: 'p' }).given).sort();
    expect(given).toEqual(['cfile', 'croot', 'gear', 'loose', 'own', 'p', 'sound'].sort());
    // A department that may read: all of it, its sharing never given.
    const all = assistantView(records, { projectId: 'p' }).given;
    expect(Object.keys(all)).toContain('sfile');
    expect(all.sfile?.props.sharing).toBeUndefined();
    expect(all.ssub?.props).toEqual({});
  });

  it('hides a hidden department’s suggestion on a folder or file not in the file: by its data’s folder, or its scope', () => {
    const own = {
      p: made('p', 'project', null, { title: 'Harbor Lights' }),
      sound: made('sound', 'department', 'p', { department: 'sound', assistant_may_read: false }),
      sroot: made('sroot', 'folder', 'p', { name: null, department: 'sound' }),
      ssub: made('ssub', 'folder', 'sroot', { name: 'Wild lines' }),
      newFolder: made('newFolder', 'suggestion', 'p', { kind: 'create', target_id: 'gone1', target_type: 'folder', data: { parent_id: 'ssub', props: { name: 'Room tone' } } }),
      newLink: made('newLink', 'suggestion', 'p', { kind: 'create', target_id: 'gone2', target_type: 'media', data: { props: { kind: 'link', folder_id: 'ssub' } } }),
      erased: made('erased', 'suggestion', 'p', { kind: 'update', target_id: 'gone3', target_type: 'media', scope: 'department:sound', data: { props: { title: 'Boom plan' } } }),
    };
    const view = assistantView(own, { departments: departmentFlagsOf(own, 'p'), projectId: 'p' });
    expect(Object.keys(view.given).sort()).toEqual(['p', 'sound']);
    expect(Object.keys(view.scoped).sort()).toEqual(['p', 'sound']);
    // Nothing hidden: all three are given.
    expect(Object.keys(assistantView(own, { projectId: 'p' }).given)).toEqual(expect.arrayContaining(['newFolder', 'newLink', 'erased']));
  });
});

describe('a hidden department’s folders and files in the Trash (D.7 part 2a, review L4)', () => {
  it('stay hidden when the Trash is read, by the raw chain of parents', () => {
    const made = (id: string, type: RecordType, parentId: string | null, props: Props, trashedAt: string | null = null): SbdRecord => ({ ...record(type, props, trashedAt), id, parentId });
    const gone = '2026-12-11T10:00:00.000Z';
    const records = {
      p: made('p', 'project', null, { title: 'Harbor Lights' }),
      sound: made('sound', 'department', 'p', { department: 'sound', assistant_may_read: false }),
      sroot: made('sroot', 'folder', 'p', { name: null, department: 'sound' }),
      old: made('old', 'folder', 'sroot', { name: 'Old takes' }, gone),
      below: made('below', 'folder', 'old', { name: 'Day 1' }, gone),
      oldFile: made('oldFile', 'media', 'p', { kind: 'pdf', source_name: 'Boom plan.pdf', folder_id: 'below' }, gone),
      liveInOld: made('liveInOld', 'media', 'p', { kind: 'pdf', source_name: 'Wild lines.pdf', folder_id: 'old' }),
      cam: made('cam', 'folder', 'p', { name: null, department: 'camera' }, gone),
    };
    expect(['old', 'below', 'oldFile', 'liveInOld', 'cam'].map((id) => departmentFileOf(records[id as keyof typeof records], records, 'p'))).toEqual(['sound', 'sound', 'sound', 'sound', 'camera']);
    const given = Object.keys(assistantView(records, { includeTrashed: true, departments: departmentFlagsOf(records, 'p'), projectId: 'p' }).given).sort();
    expect(given).toEqual(['cam', 'p', 'sound']);
  });
});
