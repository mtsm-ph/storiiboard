import { describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import type { SbdRecord } from '../../../core/model/record';
import type { ProjectFile } from '../../../core/storage/driver';
import { WEB_PAGE_PROPS, WEB_SECTIONS, webPageRecords, type WebSection } from '../../../core/model/webPage';
import { exportTitle } from '../names';
import { webPageContents } from './contents';
import { tokenize, words } from './pageTokens';
import { makeWebPage } from './run';
import { standInParts, standInPictures } from './webPageStandIns';
import { choice, DAYS, header, mixesWith, NOW, onlyTheDay, p, plansRead, READERS } from './webPageReaders';
import { webPageRich } from './webPageRich';

// Each section of the web page reads the same from the page's own records as from the project's (Export as a web page),
// in every mix of sections, for the whole project and for each day: nothing it prints is missing. And nothing more: each
// prop the page carries for a section alone changes what that section reads when it is taken out, but for a short list,
// each with its reason. The rich sample (webPageRich.ts) holds every field each section reads. What each section reads
// is in webPageReaders.ts.

type Records = Readonly<Record<string, SbdRecord>>;

/** The props the table sends a section that the rich sample doesn't hold on a record going for it, each with its reason. */
const NOT_IN_SAMPLE: Readonly<Record<WebSection, Readonly<Record<string, string>>>> = {
  schedule: {},
  callSheets: {},
  storyboard: {},
  plans: {},
};

describe('the rich sample', () => {
  it('holds every prop the table sends each section, on a record that goes for it', () => {
    const records = webPageRich();
    for (const section of WEB_SECTIONS) {
      const page = webPageRecords(records, p, choice([section]));
      const missing: string[] = [];
      for (const [type, props] of Object.entries(WEB_PAGE_PROPS)) {
        for (const [prop, rule] of Object.entries(props)) {
          if (rule.how === 'left_out' || !rule.for.includes(section)) continue;
          if (!Object.values(page).some((r) => r.type === type && r.props[prop] !== undefined)) missing.push(`${type}.${prop}`);
        }
      }
      expect(missing.sort(), section).toEqual(Object.keys(NOT_IN_SAMPLE[section]).sort());
    }
  });
});

describe('every section reads the same from the page as from the project', () => {
  const records = webPageRich();

  it.each(WEB_SECTIONS)('%s, in all 8 mixes, for the whole project and each day', (section) => {
    setLocale('en');
    let compared = 0;
    for (const dayId of DAYS) {
      const from = section === 'plans' && dayId !== null ? onlyTheDay(records, dayId) : records;
      const own = JSON.stringify(READERS[section](from, dayId));
      for (const mix of mixesWith(section)) {
        const page = webPageRecords(records, p, choice(mix, { dayId }));
        expect(JSON.stringify(READERS[section](page, dayId)), `${section} with ${mix.join('+')}, day ${String(dayId)}`).toBe(own);
        expect(JSON.stringify(header(page, dayId)), `the header with ${mix.join('+')}, day ${String(dayId)}`).toBe(JSON.stringify(header(records, dayId)));
        compared += 1;
      }
    }
    expect(compared).toBe(32);
  }, 60_000);

  it('compares something real: every section reads a lot', () => {
    setLocale('en');
    for (const section of WEB_SECTIONS) expect(JSON.stringify(READERS[section](records, null)).length, section).toBeGreaterThan(1000);
    // A setup shot on two days is what the one-day plans differ by: none in the sample would hide the rule.
    const plans = JSON.stringify(plansRead(records, null)).toUpperCase();
    // Each word on its own: a name drawn on the plan is set word by word.
    for (const word of ['FX3', 'Alexa', 'Long', 'True', 'Hoverboard']) expect(plans).toContain(word.toUpperCase());
  });
});

/**
 * The props a section alone carries that change nothing it reads when taken out of every record, each with its reason. A
 * prop that goes for a section and isn't here must change what it reads: the table can't grow past what is read.
 */
const IDLE: Readonly<Record<WebSection, Readonly<Record<string, string>>>> = {
  schedule: {},
  callSheets: {},
  storyboard: {},
  plans: {},
};

describe('each prop that goes for a section alone is read by it', () => {
  const records = webPageRich();

  it.each(WEB_SECTIONS)('%s', (section) => {
    setLocale('en');
    const page = webPageRecords(records, p, choice([section]));
    // Read for the whole project and for each day, as a page of one day reads it.
    const read = (from: Records) => JSON.stringify(DAYS.map((dayId) => [READERS[section](from, dayId), header(from, dayId)]));
    const own = read(page);
    const idle: string[] = [];
    for (const [type, props] of Object.entries(WEB_PAGE_PROPS)) {
      for (const [prop, rule] of Object.entries(props)) {
        if (rule.how === 'left_out' || !rule.for.includes(section)) continue;
        if (!Object.values(page).some((r) => r.type === type && r.props[prop] !== undefined)) continue;
        const without = Object.fromEntries(
          Object.entries(page).map(([id, r]) => {
            if (r.type !== type || r.props[prop] === undefined) return [id, r];
            return [id, { ...r, props: Object.fromEntries(Object.entries(r.props).filter(([key]) => key !== prop)) }];
          }),
        );
        let changed: boolean;
        try {
          changed = read(without) !== own;
        } catch {
          changed = true;
        }
        if (!changed) idle.push(`${type}.${prop}`);
      }
    }
    expect(idle.sort()).toEqual(Object.keys(IDLE[section]).sort());
  }, 60_000);
});

/**
 * The records a section alone carries, holding some prop, that change nothing it reads when taken off the page, each with
 * its reason, by `section: id`. A record there only to be found (a reader asks that it is) carries no prop. Anything else
 * must change what the section reads: a link can't send a record nothing prints.
 */
const UNREAD: Readonly<Record<string, string>> = {
  'schedule: f2': 'a frame already shot: the day’s totals count only frames still to shoot, and its scene and place are 1A’s too',
  'callSheets: f2': 'a frame already shot: a sheet reads one only to say “nothing left to shoot”, and day 1 has frames to shoot',
  'callSheets: fOld2': 'a frame already shot: a sheet reads one only to say “nothing left to shoot”, and day 1 has frames to shoot',
};

describe('each record that goes for a section alone is read by it', () => {
  const records = webPageRich();

  it.each(WEB_SECTIONS)('%s', (section) => {
    setLocale('en');
    const page = webPageRecords(records, p, choice([section]));
    const read = (from: Records) => JSON.stringify(DAYS.map((dayId) => [READERS[section](from, dayId), header(from, dayId)]));
    const own = read(page);
    const unread: string[] = [];
    for (const [id, record] of Object.entries(page)) {
      if (id === p || Object.keys(record.props).length === 0) continue;
      const without = Object.fromEntries(Object.entries(page).filter(([key]) => key !== id));
      let changed: boolean;
      try {
        changed = read(without) !== own;
      } catch {
        changed = true;
      }
      if (!changed) unread.push(`${section}: ${id}`);
    }
    expect(unread.sort()).toEqual(Object.keys(UNREAD).filter((key) => key.startsWith(`${section}: `)).sort());
  }, 60_000);
});

// -- The window's list against the file, contacts kept -------------------------------------------------------------------

/** Props of no typed text: ids, kinds, clock times, dates, codes and choices from a list. */
const NOT_TEXT: ReadonlySet<string> = new Set([
  'kind',
  'status',
  'int_ext',
  'day_night',
  'date',
  'call_time',
  'wrap_time',
  'time',
  'own_date',
  'aspect_ratio',
  'file',
  'icon',
  'hinge',
  'swing',
  'role',
  'camera_letter',
  'time_zone',
  'country_code',
  'size',
  'tool',
  'hospital_source',
]);

/** Contacts the window counts rather than names: a person's, a location's, the nearest hospital's. */
const COUNTED: ReadonlySet<string> = new Set(['person.phone', 'person.email', 'location.contact_name', 'location.contact_phone', 'location.hospital_phone', 'location.hospital_address']);

/**
 * The typed fields whose number the window names though the page never prints it, each with its reason: by `type.prop`,
 * or by `type.prop (id)` for one record's alone. The window names every text the page's records carry that holds a phone
 * or an email (typedContactsIn), and the file carries these.
 */
const NAMED_UNPRINTED: Readonly<Record<string, string>> = {
  'location.map_name': 'a place reads as one only with the map service’s name of it; the name itself prints nowhere',
  'plan_item.order': 'a mark’s order is a key that numbers it among its owner’s positions; one that isn’t a key reads as none',
  'shot.height (f1)': 'a frame’s height prints on a plan only for the frame a camera shows; the setup’s other frames carry theirs unread',
  'gear_item.name (body3)': 'a body’s name prints in the frames’ list beside the frames its camera shoots; a camera with no frame on the page draws its cone from its body unnamed',
  'plan_item.name (north1)':
    'a name under an item is drawn only while the plan’s scale draws the item wide enough to read it (NameBelow): this sample’s north is drawn too small',
};

/** Every typed field of the sample: each text prop of each live record a section may read, and a scene's older list of names. */
function typedFields(records: Records): [string, string][] {
  const fields: [string, string][] = [];
  for (const record of Object.values(records)) {
    if (record.trashedAt !== null || !Object.hasOwn(WEB_PAGE_PROPS, record.type)) continue;
    const rules = WEB_PAGE_PROPS[record.type];
    for (const [prop, value] of Object.entries(record.props)) {
      if (!Object.hasOwn(rules, prop) || rules[prop]?.how === 'left_out') continue;
      const text = typeof value === 'string' && !prop.endsWith('_id') && !NOT_TEXT.has(prop);
      if (text || (record.type === 'scene' && prop === 'characters')) fields.push([record.id, prop]);
    }
  }
  return fields;
}

const NO_FILE = { query: () => Promise.resolve([]), readBlob: () => Promise.resolve(null) } as unknown as ProjectFile;
const ALL_MIXES: WebSection[][] = Array.from({ length: 15 }, (_, bits) => WEB_SECTIONS.filter((_s, i) => (((bits + 1) >> i) & 1) === 1));

describe('the window’s list against the file, contacts kept', () => {
  it('names a field’s phone exactly when the page prints it, in all 15 mixes, for the whole project and each day', async () => {
    setLocale('en');
    const base = webPageRich();
    const fields = typedFields(base);
    // A number of its own in each field, all at once.
    const numberOf = new Map<string, string>();
    const records: Record<string, SbdRecord> = { ...base };
    for (const [n, [id, prop]] of fields.entries()) {
      const number = `212-555-${String(1000 + n)}`;
      numberOf.set(`${id}.${prop}`, number);
      const record = records[id] as SbdRecord;
      const value = record.props[prop];
      records[id] = { ...record, props: { ...record.props, [prop]: Array.isArray(value) ? [...value, `Call ${number}`] : `Call ${number}` } };
    }
    expect(fields.length).toBeGreaterThan(80);
    const title = exportTitle(records[p]?.props, 'harbor-lights');
    const wrong: string[] = [];
    const printedSomewhere = new Set<string>();
    let pages = 0;
    for (const mix of ALL_MIXES) {
      for (const dayId of DAYS) {
        const picked = choice(mix, { dayId });
        const listed = webPageContents(records, p, picked, title);
        if (!listed.something) continue;
        const { pictures } = standInPictures();
        const { parts } = standInParts(pictures);
        const made = await makeWebPage({ records, projectId: p, title, file: NO_FILE, choice: picked, now: NOW, signal: new AbortController().signal, progress: () => undefined }, parts);
        pages += 1;
        const text = words(tokenize(new TextDecoder().decode(made.bytes)));
        const drawn = mix.includes('plans') ? JSON.stringify((plansRead(listed.records, dayId) as { ops: unknown }).ops) : '';
        for (const [id, prop] of fields) {
          const type = (records[id] as SbdRecord).type;
          const number = numberOf.get(`${id}.${prop}`) ?? '';
          const printed = text.includes(number) || drawn.includes(number);
          if (printed) printedSomewhere.add(`${type}.${prop}`);
          const counted = COUNTED.has(`${type}.${prop}`) && listed.records[id]?.props[prop] !== undefined;
          const named = counted || listed.typed.some((typed) => typed.id === id && typed.prop === prop);
          const excused = Object.hasOwn(NAMED_UNPRINTED, `${type}.${prop}`) || Object.hasOwn(NAMED_UNPRINTED, `${type}.${prop} (${id})`);
          if (printed !== named && !(named && excused)) {
            wrong.push(`${type}.${prop} (${id}) ${printed ? 'printed, not named' : 'named, not printed'}: ${mix.join('+')}, day ${String(dayId)}`);
          }
        }
      }
    }
    expect(pages).toBeGreaterThan(40);
    expect(wrong).toEqual([]);
    // Not passing by printing nothing: a field of every section's was found in its page.
    for (const key of ['shot.action', 'location.parking', 'callsheet.notes', 'person.phone', 'setup.name', 'plan_item.name', 'gear_item.name', 'gear_item.sensor_mode', 'scene.heading']) {
      expect(printedSomewhere, key).toContain(key);
    }
  }, 300_000);
});
