import { afterEach, describe, expect, it } from 'vitest';
import { setLocale, t } from '../../../core/i18n';
import { COPY_TYPES, KEPT_EITHER_WAY } from '../../../core/model/departmentCopy';
import type { RecordType, SbdRecord } from '../../../core/model/record';
import { WEB_PAGE_PROPS, WEB_SECTIONS, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import type { ProjectFile } from '../../../core/storage/driver';
import { webPageContents } from './contents';
import { tokenize, TYPED, words } from './pageTokens';
import { makeWebPage } from './run';
import { standInParts, standInPictures } from './webPageStandIns';
import { harborLights, IDS } from './webPageFixture';

// What the window says will be in the web page (brief C), held to the page itself: "No phone numbers or emails" must be
// true of the file. For each typed field the page may print, one at a time, Harbor Lights holds a phone number in that
// field alone; the page is made by the run (stand-in drawing) with contacts left out, then kept; when the page's words
// hold the number, the list says so, and is never plain "No phone numbers or emails". And every prop the page carries is
// read by the typed-contacts table, or is on a short list here with its reason.

const p = IDS.project;
const NOW = new Date('2026-12-12T15:30:00Z');
const NO_FILE = { query: () => Promise.resolve([]), readBlob: () => Promise.resolve(null) } as unknown as ProjectFile;
const choice = (sections: readonly WebSection[] = WEB_SECTIONS, more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: true, leaveOutText: false, ...more });
const PHONE = 'Call 212 555 0199';
const NUMBER = '212 555 0199';

afterEach(() => {
  setLocale('en');
});

/** Harbor Lights with no hospital phone and no country, so nothing but the field under test holds a number left out. */
function quiet(): Record<string, SbdRecord> {
  const records = harborLights();
  const pier = records[IDS.pier] as SbdRecord;
  const props = { ...pier.props };
  delete props.hospital_phone;
  delete props.country_code;
  records[IDS.pier] = { ...pier, props };
  return records;
}

/** The record of each type whose typed field is tried: one the page prints. */
const TRIED: Readonly<Record<string, string>> = {
  project: p,
  scene: IDS.dock,
  shot: 'f1',
  location: IDS.pier,
  person: IDS.robin,
  character: 'ana',
  setup: IDS.setup,
  callsheet: 'cs1',
  note: 'n1',
};

async function pageWords(records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice): Promise<string> {
  const { pictures } = standInPictures();
  const { parts } = standInParts(pictures);
  const made = await makeWebPage({ records, projectId: p, title: 'harbor-lights', file: NO_FILE, choice: picked, now: NOW, signal: new AbortController().signal, progress: () => undefined }, parts);
  return words(tokenize(new TextDecoder().decode(made.bytes)));
}

describe('the window’s list, held to the page', () => {
  it('names every phone number the page holds, field by field, contacts left out and kept', async () => {
    const plain = t('departmentCopy.noContacts');
    expect(webPageContents(quiet(), p, choice()).lines.find((l) => l.key === 'contacts')?.text).toBe(plain);
    const seen: string[] = [];
    for (const [type, fields] of Object.entries(TYPED)) {
      const id = TRIED[type];
      if (id === undefined) throw new Error(`No record tried for ${type}`);
      for (const field of fields) {
        const records = quiet();
        const record = records[id] as SbdRecord;
        records[id] = { ...record, props: { ...record.props, [field]: PHONE } };
        for (const leaveOutContacts of [true, false]) {
          const picked = choice(WEB_SECTIONS, { leaveOutContacts });
          const where = `${type}.${field}, contacts ${leaveOutContacts ? 'left out' : 'kept'}`;
          if (!(await pageWords(records, picked)).includes(NUMBER)) continue;
          seen.push(where);
          const contents = webPageContents(records, p, picked);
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
    for (const where of ['shot.action, contacts left out', 'location.hospital_phone, contacts left out', 'callsheet.notes, contacts left out', 'person.phone, contacts kept', 'location.contact_phone, contacts kept']) {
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
  const linesOf = (records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice) => Object.fromEntries(webPageContents(records, p, picked).lines.map((l) => [l.key, l.text]));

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
    expect(webPageContents(harborLights(), p, choice()).text).toBe(true);
    // Day 2's 2A has action; day 3 has no frame.
    expect(webPageContents(harborLights(), p, choice(WEB_SECTIONS, { dayId: IDS.day3, leaveOutText: true })).text).toBe(false);
    expect(linesOf(harborLights(), choice(['schedule'], { leaveOutText: true })).noText).toBeUndefined();
  });

  it('has nothing to show with nothing chosen, or nothing for the choice', () => {
    expect(webPageContents(harborLights(), p, choice([])).something).toBe(false);
    expect(webPageContents(harborLights(), p, choice(['storyboard'], { dayId: IDS.day3 })).something).toBe(false);
    expect(webPageContents(harborLights(), p, choice(['schedule'], { dayId: IDS.day3 })).something).toBe(true);
  });
});
