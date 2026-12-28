import { afterEach, describe, expect, it } from 'vitest';
import { setLocale, t } from '../../../core/i18n';
import { COPY_TYPES, KEPT_EITHER_WAY } from '../../../core/model/departmentCopy';
import type { RecordType, SbdRecord } from '../../../core/model/record';
import { WEB_PAGE_PROPS, WEB_SECTIONS, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import type { ProjectFile } from '../../../core/storage/driver';
import { exportTitle } from '../names';
import { webPageContents } from './contents';
import { tokenize, TYPED, words } from './pageTokens';
import { makeWebPage } from './run';
import { standInParts, standInPictures } from './webPageStandIns';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// What the window says will be in the web page, held to the page itself: "No phone numbers or emails" must be
// true of the file. For each typed field the page may print, one at a time, Harbor Lights holds a phone number in that
// field alone; the page is made by the run (stand-in drawing) with contacts left out, then kept; when the page's words
// hold the number, the list says so, and is never plain "No phone numbers or emails". And every prop the page carries is
// read by the typed-contacts table, or is on a short list here with its reason.

const p = IDS.project;
const NOW = new Date('2026-12-12T15:30:00Z');
const NO_FILE = { query: () => Promise.resolve([]), readBlob: () => Promise.resolve(null) } as unknown as ProjectFile;
const choice = (sections: readonly WebSection[] = WEB_SECTIONS, more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: true, leaveOutText: false, ...more });
const PHONE = 'Call 212 555 0199';
/** The run's title, as the window gives it (exportTitle). */
const titleOf = (records: Readonly<Record<string, SbdRecord>>): string => exportTitle(records[p]?.props, 'harbor-lights');
const NUMBER = '212 555 0199';

afterEach(() => {
  setLocale('en');
});

/**
 * Harbor Lights with no hospital phone and no country, so nothing but the field under test holds a number left out; with a
 * scene from before 1.6 (its name its heading) and the camera named.
 */
function quiet(): Record<string, SbdRecord> {
  const records = harborLights([fixtureRecord('cellar', 'scene', p, { number: '4', heading: 'Cellar' })]);
  const camera = records[IDS.camera] as SbdRecord;
  records[IDS.camera] = { ...camera, props: { ...camera.props, name: 'Main' } };
  const pier = records[IDS.pier] as SbdRecord;
  const props = { ...pier.props };
  delete props.hospital_phone;
  delete props.country_code;
  records[IDS.pier] = { ...pier, props };
  return records;
}

/** The record of each type whose typed field is tried: one the page prints; by `type.field` where that field needs another. */
const TRIED: Readonly<Record<string, string>> = {
  project: p,
  scene: IDS.dock,
  shot: 'f1',
  location: IDS.pier,
  person: IDS.robin,
  character: 'ana',
  setup: IDS.setup,
  // The camera body the plan's camera is on, and the camera itself.
  gear_item: 'body1',
  plan_item: IDS.camera,
  // A heading prints only where the scene has no name.
  'scene.heading': 'cellar',
  callsheet: 'cs1',
  note: 'n1',
};

/**
 * The typed fields the list names though the page's words don't hold them, each with its reason (such as words the page
 * only draws, in a plan's picture, never as text). None today: a setup's and a character's names are text on the page
 * as well.
 */
const NAMED_UNPRINTED: Readonly<Record<string, string>> = {};

async function pageWords(records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice, title: string = titleOf(records)): Promise<string> {
  const { pictures } = standInPictures();
  const { parts } = standInParts(pictures);
  const made = await makeWebPage({ records, projectId: p, title, file: NO_FILE, choice: picked, now: NOW, signal: new AbortController().signal, progress: () => undefined }, parts);
  return words(tokenize(new TextDecoder().decode(made.bytes)));
}

describe('the window’s list, held to the page', () => {
  it('names every phone number the page holds, field by field, contacts left out and kept', async () => {
    const plain = t('departmentCopy.noContacts');
    expect(webPageContents(quiet(), p, choice(), 'Harbor Lights').lines.find((l) => l.key === 'contacts')?.text).toBe(plain);
    const seen: string[] = [];
    for (const [type, fields] of Object.entries(TYPED)) {
      for (const field of fields) {
        const id = TRIED[`${type}.${field}`] ?? TRIED[type];
        if (id === undefined) throw new Error(`No record tried for ${type}`);
        const records = quiet();
        const record = records[id] as SbdRecord;
        records[id] = { ...record, props: { ...record.props, [field]: PHONE } };
        for (const leaveOutContacts of [true, false]) {
          const picked = choice(WEB_SECTIONS, { leaveOutContacts });
          const where = `${type}.${field}, contacts ${leaveOutContacts ? 'left out' : 'kept'}`;
          if (!(await pageWords(records, picked)).includes(NUMBER)) {
            // Both ways: where the page's words don't hold it, the list doesn't name that field.
            const named = webPageContents(records, p, picked, titleOf(records)).typed.some((text) => text.id === id && text.prop === field);
            expect(named, where).toBe(Object.hasOwn(NAMED_UNPRINTED, `${type}.${field}`));
            continue;
          }
          seen.push(where);
          const contents = webPageContents(records, p, picked, titleOf(records));
          const contacts = contents.lines.find((l) => l.key === 'contacts')?.text;
          expect(contacts, where).not.toBe(plain);
          const typed = contents.typed.some((text) => text.id === id && text.prop === field);
          const hospital = field.startsWith('hospital_') && contents.hospitals > 0;
          const counted = (type === 'person' && contents.people > 0) || (field.startsWith('contact_') && contents.locations > 0);
          expect(typed || hospital || counted, where).toBe(true);
        }
      }
    }
    // Not passing by finding nothing: the fields the page prints were each found.
    for (const where of ['shot.action, contacts left out', 'location.hospital_phone, contacts left out', 'callsheet.notes, contacts left out', 'person.phone, contacts kept', 'location.contact_phone, contacts kept', 'scene.heading, contacts left out', 'gear_item.name, contacts left out', 'plan_item.name, contacts left out']) {
      expect(seen, where).toContain(where);
    }
    expect(seen).not.toContain('person.phone, contacts left out');
    expect(seen).not.toContain('note.text, contacts kept');
  }, 60_000);

  it('reads every prop the page carries by the typed-contacts table, or says here why not', () => {
    // Not read by typedContactsIn, on purpose: the contact rules themselves, each counted on its own line.
    const BESIDE: Readonly<Record<string, string>> = {
      'person.phone': 'a contact: counted by the call sheets’ rule (webPage.contacts)',
      'person.email': 'a contact: counted by the call sheets’ rule (webPage.contacts)',
      'location.contact_name': 'a location’s contact: counted on its own line (departmentCopy.locationContacts)',
      'location.contact_phone': 'a location’s contact: counted on its own line (departmentCopy.locationContacts)',
    };
    const unread: string[] = [];
    for (const [type, props] of Object.entries(WEB_PAGE_PROPS)) {
      for (const [prop, rule] of Object.entries(props)) {
        if (rule.how === 'left_out') continue;
        const copy = COPY_TYPES[type as RecordType].props;
        const how = Object.hasOwn(copy, prop) ? copy[prop] : undefined;
        if (how !== undefined && KEPT_EITHER_WAY.has(how)) continue;
        unread.push(`${type}.${prop}`);
      }
    }
    expect(unread.sort()).toEqual(Object.keys(BESIDE).sort());
  });
});

describe('the window’s list', () => {
  const linesOf = (records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice) => Object.fromEntries(webPageContents(records, p, picked, titleOf(records)).lines.map((l) => [l.key, l.text]));

  it('counts each chosen section, and only those', () => {
    const all = linesOf(harborLights(), choice());
    expect(all.schedule).toBe('3 shoot days');
    expect(all.callSheets).toBe('3 call sheets');
    expect(all.storyboard).toBe('2 scenes and 3 frames');
    expect(all.plans).toBe('1 plan');
    expect(all.readable).toBe('Anyone who has this file can read everything in it.');
    const one = linesOf(harborLights(), choice(['storyboard', 'plans'], { dayId: IDS.day2 }));
    expect(Object.keys(one)).toEqual(['storyboard', 'plans', 'contacts', 'readable']);
    expect(one.storyboard).toBe('1 scene and 1 frame');
    expect(one.plans).toBe('0 plans');
    setLocale('es');
    expect(linesOf(harborLights(), choice(['callSheets'], { dayId: IDS.day1 })).callSheets).toBe('1 hoja de llamado');
  });

  it('says what goes of the contacts, left out and kept', () => {
    const out = linesOf(harborLights(), choice());
    expect(out.contacts).toBe('No phone numbers or emails, except the nearest hospital’s (1 location) and the emergency numbers');
    const kept = linesOf(harborLights(), choice(WEB_SECTIONS, { leaveOutContacts: false }));
    expect(kept.contacts).toBe('The phones and emails of 2 people, by the call sheets’ rule');
    expect(kept.locationContacts).toBe('The contact of 1 location on these days');
  });

  it('says dialogue and action are left out only when a frame shown has some', () => {
    expect(linesOf(harborLights(), choice(WEB_SECTIONS, { leaveOutText: true })).noText).toBe('No dialogue or action');
    expect(webPageContents(harborLights(), p, choice(), 'Harbor Lights').text).toBe(true);
    // Day 2's 2A has action; day 3 has no frame.
    expect(webPageContents(harborLights(), p, choice(WEB_SECTIONS, { dayId: IDS.day3, leaveOutText: true }), 'Harbor Lights').text).toBe(false);
    expect(linesOf(harborLights(), choice(['schedule'], { leaveOutText: true })).noText).toBeUndefined();
  });

  it('has nothing to show with nothing chosen, or nothing for the choice', () => {
    expect(webPageContents(harborLights(), p, choice([]), 'Harbor Lights').something).toBe(false);
    expect(webPageContents(harborLights(), p, choice(['storyboard'], { dayId: IDS.day3 }), 'Harbor Lights').something).toBe(false);
    expect(webPageContents(harborLights(), p, choice(['schedule'], { dayId: IDS.day3 }), 'Harbor Lights').something).toBe(true);
  });
});

describe('the list against the file: titles, places, the watermark and people', () => {
  /** quiet() with these records added, or these props set. */
  const withRecords = (extra: readonly SbdRecord[]) => {
    const records = quiet();
    for (const record of extra) records[record.id] = record;
    return records;
  };
  const named = (records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice, id: string, title = titleOf(records)) =>
    webPageContents(records, p, picked, title).typed.some((text) => text.id === id);
  const contactsLine = (records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice, title = titleOf(records)) =>
    webPageContents(records, p, picked, title).lines.find((l) => l.key === 'contacts')?.text;

  it('names a phone in the run’s title when the project has none: the page prints it', async () => {
    const records = quiet();
    const project = records[p] as SbdRecord;
    const props = { ...project.props };
    delete props.title;
    records[p] = { ...project, props };
    const title = `Lou ${NUMBER} pier`;
    expect(exportTitle(props, title)).toBe(title);
    const words = await pageWords(records, choice(), title);
    expect(words).toContain(NUMBER);
    const contents = webPageContents(records, p, choice(), title);
    const place = contents.typed.find((text) => text.id === p && text.prop === 'title');
    expect(place?.name).toContain('Lou');
    expect(place?.name).not.toContain(NUMBER);
    expect(contactsLine(records, choice(), title)).not.toBe(t('departmentCopy.noContacts'));
    // With a title of its own, the file's name is in no page.
    expect(named(quiet(), choice(), p, 'harbor-lights')).toBe(false);
  });

  it('names no location the page doesn’t print: one nobody uses, another day’s, one on no sheet', async () => {
    const plain = t('departmentCopy.noContacts');
    // A scouted place nobody uses.
    const unused = withRecords([fixtureRecord('cove', 'location', p, { name: 'Cove', parking: PHONE, contact_phone: '555-0999' })]);
    expect(await pageWords(unused, choice())).not.toContain(NUMBER);
    expect(named(unused, choice(), 'cove')).toBe(false);
    expect(contactsLine(unused, choice())).toBe(plain);
    expect(webPageContents(unused, p, choice(WEB_SECTIONS, { leaveOutContacts: false }), 'Harbor Lights').locations).toBe(1);
    expect(JSON.stringify(webPageContents(unused, p, choice(), 'Harbor Lights').records)).not.toContain('Cove');
    // Another day's: on day 2's sheet, not on a page of day 1.
    const yard = withRecords([
      fixtureRecord('yard', 'location', p, { name: 'Yard', parking: PHONE }),
      fixtureRecord('fYard', 'shot', IDS.diner, { number: '2B', status: 'need', shoot_day_id: IDS.day2, location_id: 'yard' }),
    ]);
    const day1 = choice(WEB_SECTIONS, { dayId: IDS.day1 });
    expect(await pageWords(yard, day1)).not.toContain(NUMBER);
    expect(named(yard, day1, 'yard')).toBe(false);
    expect(contactsLine(yard, day1)).toBe(plain);
    const day2 = choice(WEB_SECTIONS, { dayId: IDS.day2 });
    expect(await pageWords(yard, day2)).toContain(NUMBER);
    expect(named(yard, day2, 'yard')).toBe(true);
    // The boat shed: its scene is on the page, but no frame on a sheet is shot there, so its parking prints nowhere.
    const shed = quiet();
    const shedRecord = shed[IDS.shed] as SbdRecord;
    shed[IDS.shed] = { ...shedRecord, props: { ...shedRecord.props, parking: PHONE } };
    expect(await pageWords(shed, choice())).not.toContain(NUMBER);
    expect(named(shed, choice(), IDS.shed)).toBe(false);
    expect(contactsLine(shed, choice())).toBe(plain);
  });

  it('names the watermark only when the page draws it, on the PDFs', () => {
    const marked = (appliesTo: string[]) => {
      const records = quiet();
      const project = records[p] as SbdRecord;
      records[p] = { ...project, props: { ...project.props, watermark: { text: PHONE, position: 'center', opacity: 0.3, applies_to: appliesTo } } };
      return records;
    };
    expect(named(marked(['png']), choice(), p)).toBe(false);
    expect(contactsLine(marked(['png']), choice())).toBe(t('departmentCopy.noContacts'));
    expect(webPageContents(marked(['png']), p, choice(), 'Harbor Lights').records[p]?.props.watermark).toBeUndefined();
    expect(named(marked(['pdf', 'png']), choice(), p)).toBe(true);
  });

  it('counts only the people whose contact a sheet prints', async () => {
    // The reviewer's case: nobody chose day 1's people, so everyone is on it; a cast member whose contact prints, with no
    // scene that day, is on no sheet.
    const records = Object.fromEntries(Object.entries(quiet()).filter(([id]) => id !== IDS.ida));
    const day = records[IDS.day1] as SbdRecord;
    const dayProps = { ...day.props };
    delete dayProps.people_ids;
    records[IDS.day1] = { ...day, props: dayProps };
    records.zia = fixtureRecord('zia', 'person', p, { name: 'Zia', departments: ['cast'], contact_on_sheet: true, phone: PHONE });
    const kept = choice(WEB_SECTIONS, { leaveOutContacts: false });
    const contents = webPageContents(records, p, kept, 'Harbor Lights');
    expect(contents.people).toBe(2);
    expect(contents.lines.find((l) => l.key === 'contacts')?.text).toBe('The phones and emails of 2 people, by the call sheets’ rule');
    expect(JSON.stringify(contents.records)).not.toContain(NUMBER);
    expect(await pageWords(records, kept)).not.toContain(NUMBER);
  });
});
