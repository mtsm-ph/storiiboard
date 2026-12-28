import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import { callSheetIssues } from '../../../core/model/callsheet';
import type { JsonValue, SbdRecord } from '../../../core/model/record';
import { WEB_SECTIONS, webPageRecords, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import type { DaySummary } from '../../../core/net/weather';
import type { PdfForecast } from '../../callsheets/callSheetPdf';
import { callSheetFingerprint } from '../../callsheets/fingerprint';
import { callSheet } from '../../../core/model/callsheet';
import { issueState, type IssueState } from './callSheets';
import { cleanText } from './markup';
import { webPageText, type WebPageInput } from './page';
import { pageColours, pagePolicy, styleSheet } from './style';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// The web page (Export as a web page), read back as text: its head byte for byte, one style sheet whose hash the policy
// names, no script, no handler, no style attribute, no address but its own; a strict tokenizer (the repo has no HTML
// parser) that finds the same elements and attributes with hostile words in every typed field as with plain ones; and
// the call sheets as the PDF prints them, by the same rules. The real parse, in both browsers, is brief C's
// end-to-end test.

const ICON = new Uint8Array(readFileSync(new URL('../../../../src-tauri/icons/32x32.png', import.meta.url)));
const LICENCES = {
  interTight: readFileSync(new URL('../../../ui/fonts/intertight/OFL.txt', import.meta.url), 'utf8'),
  jetBrainsMono: readFileSync(new URL('../../../ui/fonts/jetbrainsmono/OFL.txt', import.meta.url), 'utf8'),
};
// Stand-ins for the fonts' bytes: the page never reads them, only carries them (a real export carries the bundled files).
const FONTS = { sans: new Uint8Array([1, 2, 3, 4]), mono: new Uint8Array([5, 6, 7, 8]) };
const NOW = new Date('2026-12-12T15:30:00Z');
const PIER_ZONE = new Map<string, string | null>([[IDS.pier, 'America/New_York']]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);

const choice = (sections: readonly WebSection[] = WEB_SECTIONS, more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: false, leaveOutText: false, ...more });

function input(records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice = choice(), more: Partial<WebPageInput> = {}): WebPageInput {
  return {
    records: webPageRecords(records, IDS.project, picked),
    projectId: IDS.project,
    choice: picked,
    projectName: 'harbor-lights',
    app: 'google',
    units: 'metric',
    zones: PIER_ZONE,
    forecasts: new Map(),
    issues: new Map(),
    maps: new Map(),
    logo: null,
    fonts: FONTS,
    licences: LICENCES,
    icon: ICON,
    now: NOW,
    ...more,
  };
}

const page = (records: Readonly<Record<string, SbdRecord>>, picked?: WebPageChoice, more?: Partial<WebPageInput>): Promise<string> => webPageText(input(records, picked, more));

afterEach(() => {
  setLocale('en');
});

// -- A strict tokenizer --------------------------------------------------------------------------------------------------

interface Token {
  kind: 'open' | 'close' | 'text';
  /** The tag, or the decoded text. */
  value: string;
  attributes: [string, string][];
}

const VOID = new Set(['meta', 'link', 'img', 'br']);
const RAW = new Set(['title', 'style']);
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#96': '`' };

/** Decodes the page's own entities; any other `&` is an error. */
function decode(raw: string): string {
  return raw.replace(/&([a-z0-9#]+);|&/g, (all, name: string | undefined) => {
    const value = name === undefined ? undefined : ENTITIES[name];
    if (value === undefined) throw new Error(`An entity the page never writes: ${all}`);
    return value;
  });
}

/** Tags, attributes in double quotes, text, and the raw text of title and style; anything else is an error. */
function tokenize(html: string): Token[] {
  if (!html.startsWith('<!doctype html>\n')) throw new Error('No doctype');
  const tokens: Token[] = [];
  let at = '<!doctype html>\n'.length;
  const stack: string[] = [];
  while (at < html.length) {
    if (html.startsWith('</', at)) {
      const match = /^<\/([a-z][a-z0-9]*)>/.exec(html.slice(at, at + 40));
      if (!match?.[1]) throw new Error(`A bad end tag at ${String(at)}: ${html.slice(at, at + 30)}`);
      if (stack.pop() !== match[1]) throw new Error(`An end tag out of order: ${match[1]}`);
      tokens.push({ kind: 'close', value: match[1], attributes: [] });
      at += match[0].length;
    } else if (html[at] === '<') {
      const name = /^<([a-z][a-z0-9]*)/.exec(html.slice(at, at + 40))?.[1];
      if (!name) throw new Error(`Not a tag at ${String(at)}: ${html.slice(at, at + 30)}`);
      at += name.length + 1;
      const attributes: [string, string][] = [];
      for (;;) {
        if (html[at] === '>') {
          at += 1;
          break;
        }
        const attribute = /^ ([a-z][a-z-]*)(?:="([^"<>]*)")?/.exec(html.slice(at, at + 4_000_000));
        if (!attribute?.[1]) throw new Error(`A bad attribute in ${name} at ${String(at)}: ${html.slice(at, at + 30)}`);
        attributes.push([attribute[1], decode(attribute[2] ?? '')]);
        at += attribute[0].length;
      }
      tokens.push({ kind: 'open', value: name, attributes });
      if (RAW.has(name)) {
        const end = html.indexOf(`</${name}>`, at);
        if (end < 0) throw new Error(`${name} never ends`);
        const raw = html.slice(at, end);
        if (raw.includes('<')) throw new Error(`Markup in ${name}`);
        tokens.push({ kind: 'text', value: name === 'title' ? decode(raw) : raw, attributes: [] });
        tokens.push({ kind: 'close', value: name, attributes: [] });
        at = end + name.length + 3;
      } else if (!VOID.has(name)) stack.push(name);
    } else {
      const end = html.indexOf('<', at);
      const raw = html.slice(at, end < 0 ? html.length : end);
      if (raw.includes('>')) throw new Error(`A bare > in text: ${raw.slice(0, 40)}`);
      tokens.push({ kind: 'text', value: decode(raw), attributes: [] });
      at += raw.length;
    }
  }
  if (stack.length > 0) throw new Error(`Never closed: ${stack.join(', ')}`);
  return tokens;
}

/** What the page is made of: its elements and their attributes' names, in order, without the text. */
const shape = (tokens: readonly Token[]): string[] => tokens.filter((t) => t.kind !== 'text').map((t) => (t.kind === 'close' ? `/${t.value}` : [t.value, ...t.attributes.map(([name]) => name)].join(' ')));
const words = (tokens: readonly Token[]): string => tokens.filter((t) => t.kind === 'text').map((t) => t.value).join('\u0001');

// -- Typed words everywhere -------------------------------------------------------------------------------------------

/** Every field a person types, by type, that the page's sections may print. */
const TYPED: Readonly<Record<string, readonly string[]>> = {
  project: ['title', 'name'],
  scene: ['number', 'name'],
  shot: ['number', 'action', 'dialogue'],
  location: ['name', 'address', 'parking', 'power', 'contact_name', 'contact_phone', 'hospital_name', 'hospital_address', 'hospital_phone'],
  person: ['name', 'title', 'phone', 'email'],
  character: ['name'],
  setup: ['name'],
  callsheet: ['notes', 'safety_notes'],
  note: ['text'],
};

/** Harbor Lights with `word` in every typed field, the company's name too. */
function typedEverywhere(word: string): Record<string, SbdRecord> {
  const records = harborLights();
  for (const record of Object.values(records)) {
    const fields = TYPED[record.type];
    if (!fields || record.trashedAt !== null) continue;
    const props = { ...record.props };
    for (const field of fields) if (typeof props[field] === 'string') props[field] = word;
    if (record.type === 'project' && typeof props.company === 'object' && props.company !== null && !Array.isArray(props.company)) props.company = { ...props.company, name: word };
    records[record.id] = { ...record, props };
  }
  return records;
}

const HOSTILE = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  "'><svg onload=alert(1)>",
  '</style><script>alert(1)</script>',
  '</title><script>alert(1)</script>',
  '--><script>alert(1)</script>',
  '<!-- comment',
  ']]><script>',
  '&lt;script&gt;',
  '<scr\u0000ipt>alert(1)</scr\u0000ipt>',
  'Dock\u202Ekcod',
  'Pier\uD800 9',
  '`${alert(1)}`',
  'javascript:alert(1)',
  '<a href="https://evil.example">x</a>',
  '<style>body{display:none}</style>',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  '<base href="https://evil.example/">',
];

describe('the page, read back by a strict tokenizer', () => {
  it('has the same elements and attributes with a hostile word in every typed field as with plain words, and the words read as typed', async () => {
    const plain = tokenize(await page(typedEverywhere('Plain words'), choice(WEB_SECTIONS, { leaveOutContacts: true })));
    expect(words(plain)).toContain('Plain words');
    for (const hostile of HOSTILE) {
      const tokens = tokenize(await page(typedEverywhere(hostile), choice(WEB_SECTIONS, { leaveOutContacts: true })));
      expect(shape(tokens), hostile).toEqual(shape(plain));
      const typed = cleanText(hostile);
      expect(tokens.find((t, i) => t.kind === 'text' && tokens[i - 1]?.value === 'title')?.value, hostile).toBe(typed);
      expect(tokens.find((t, i) => t.kind === 'text' && tokens[i - 1]?.value === 'h1')?.value, hostile).toBe(typed);
      // The sheet's own fields: a location's address, its parking, the general notes, a person's name.
      expect(words(tokens).split('\u0001').filter((w) => w === typed).length, hostile).toBeGreaterThan(8);
    }
  });

  it('has the same elements with contacts on, a hostile phone and email given as text, never as a link', async () => {
    const plain = tokenize(await page(typedEverywhere('Plain words')));
    for (const hostile of HOSTILE.slice(0, 4)) {
      const tokens = tokenize(await page(typedEverywhere(hostile)));
      expect(shape(tokens), hostile).toEqual(shape(plain));
    }
  });
});

describe('the page’s head and what it may hold', () => {
  it('starts with its policy, byte for byte, its hash the style element’s own', async () => {
    const html = await page(harborLights());
    const style = /<style>([^<]*)<\/style>/.exec(html)?.[1] ?? '';
    const hash = createHash('sha256').update(style, 'utf8').digest('base64');
    expect(html.startsWith(
      '<!doctype html>\n<html lang="en">\n<head>\n' +
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">\n` +
        '<meta charset="utf-8">\n<meta name="robots" content="noindex, nofollow, noarchive">\n<meta name="referrer" content="no-referrer">\n' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n<link rel="icon" type="image/png" href="data:image/png;base64,',
    )).toBe(true);
    expect(html).toContain('<title>Harbor Lights</title>');
    expect(pagePolicy(hash)).toBe(`default-src 'none'; img-src data:; font-src data:; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`);
    expect(() => pagePolicy("x'; script-src *")).toThrow();
  });

  it('holds one style element, no script, no handler, no style attribute and no address but its own', async () => {
    const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const html = await page(harborLights(), choice(), { logo, maps: new Map([[IDS.pier, { jpeg: JPEG, credit: '© OpenStreetMap contributors' }]]) });
    expect(html.match(/<style/g)).toHaveLength(1);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html.match(/http-equiv/g)).toHaveLength(1);
    expect(html.match(/url\(/g)?.length).toBe(html.match(/url\(data:/g)?.length);
    const sources = [...html.matchAll(/\ssrc="([^"]*)"/g)].map((m) => m[1] ?? '');
    // The logo, and Pier 9's map on day 1's sheet and on day 2's.
    expect(sources.length).toBe(3);
    for (const source of sources) expect(source.startsWith('data:image/')).toBe(true);
    const hrefs = [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => m[1] ?? '');
    for (const href of hrefs) expect(href, href).toMatch(/^(#[a-z][a-z0-9-]*|https:\/\/|tel:|mailto:|data:image\/png;base64,)/);
    expect(hrefs.some((h) => h.startsWith('tel:'))).toBe(true);
    expect(hrefs.some((h) => h.startsWith('mailto:'))).toBe(true);
    // No record id anywhere: the page's ids are its own counters.
    for (const id of ['pier', 'robin', 'mara', 'cs1', 'sc1', 'f1', 'd1']) expect(html).not.toMatch(new RegExp(`["#=]${id}["&]`));
    const ids = [...html.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1] ?? '');
    for (const id of ids) expect(id).toMatch(/^(section-\d+(-heading)?|day-\d+)$/);
  });

  it('with every phone and email left out, has no tel: or mailto: anywhere, the hospital’s phone given as text', async () => {
    const html = await page(harborLights(), choice(WEB_SECTIONS, { leaveOutContacts: true }));
    expect(html).not.toContain('tel:');
    expect(html).not.toContain('mailto:');
    expect(html).toContain('555-0111');
    for (const href of [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => m[1] ?? '')) expect(href).toMatch(/^(#|https:\/\/|data:image\/png;base64,)/);
  });

  it('says when it was exported, credits what it printed and carries the fonts’ licence, closed', async () => {
    const html = await page(harborLights());
    expect(html).toContain('Exported ');
    expect(html).toContain('Made with Storiiboard');
    expect(html).toContain('© OpenStreetMap contributors');
    expect(html).not.toContain('Data from MET Norway');
    expect(html).toContain('<details class="licence"><summary>Fonts: Inter Tight and JetBrains Mono, SIL Open Font License 1.1</summary>');
    expect(html).toContain('Copyright 2022 The Inter Project Authors');
    expect(html).toContain('Copyright 2020 The JetBrains Mono Project Authors');
    expect(html).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });

  it('lists each section in the contents, and each day under the call sheets', async () => {
    const html = await page(harborLights(), choice(['schedule', 'callSheets']));
    const nav = /<nav[^>]*>.*<\/nav>/s.exec(html)?.[0] ?? '';
    expect(nav).toContain('<a href="#section-1">Shoot days</a>');
    expect(nav).toContain('<a href="#section-2">Call sheets</a>');
    expect(nav).toContain('<a href="#day-1">Day 1 · Mon, Dec 14</a>');
    expect(nav).toContain('<a href="#day-3">Day 3</a>');
    // The schedule links each day to its sheet.
    expect(html).toContain('<a href="#day-2">Call sheet</a>');
    const alone = await page(harborLights(), choice(['schedule']));
    expect(alone).not.toContain('href="#day-');
  });
});

describe('the theme', () => {
  it('takes the project’s tokens, and falls back to the kit’s for a hostile one', () => {
    const tokens = (bg: JsonValue) => ({
      source: 'image',
      tokens: {
        light: { bg, surface: '#EEEEEE', surface_raised: '#DDDDDD', border: '#111111', border_top: '#111111', text: '#111111', text_muted: '#555555', text_inverse: '#EEEEEE', accent: '#DF5E27', accent_contrast: '#16150F' },
        dark: { bg: '#1B2331', surface: '#283244', surface_raised: '#344055', border: '#0B121D', border_top: '#E5EAF2', text: '#E5EAF2', text_muted: '#AAB1BE', text_inverse: '#1B2331', accent: '#6E8BD9', accent_contrast: '#16150F' },
      },
    });
    expect(pageColours(tokens('#F0F0F0')).light.bg).toBe('#F0F0F0');
    for (const hostile of ['#fff;}body{display:none}', 'url(https://evil.example/x.png)', 42, '#FFF', 'red', null]) {
      const colours = pageColours(tokens(hostile));
      expect(colours.light.bg, String(hostile)).toBe('#EEE9DF');
      const sheet = styleSheet(tokens(hostile), FONTS);
      expect(sheet).not.toContain('evil');
      expect(sheet).not.toContain('body{display:none}');
    }
    expect(pageColours(undefined).dark.bg).toBe('#1B2632');
    expect(styleSheet(undefined, FONTS)).toContain('@media (prefers-color-scheme:dark)');
    expect(styleSheet(undefined, FONTS)).toContain('@media print');
  });
});

// -- The call sheets -------------------------------------------------------------------------------------------------------

const summary = (more: Partial<DaySummary> = {}): PdfForecast => ({
  day: { state: 'summary', high: 9, low: 2, wind: 5, precipitation: 1.2, conditions: null, at: '07:00', from: null, until: null, ...more },
  fetchedAt: '2026-12-12T14:05:00Z',
});

/** The text of the day's sheet, from `<article … id="day-N"` to its end. */
const sheetOf = (html: string, n: number): string => {
  const start = html.indexOf(`id="day-${String(n)}"`);
  const end = html.indexOf('</article>', start);
  return start < 0 ? '' : html.slice(start, end);
};

describe('the call sheets', () => {
  it('give contacts by the print rule: crew’s as links, cast’s not at all, the location’s contact and the hospital', async () => {
    const day1 = sheetOf(await page(harborLights()), 1);
    expect(day1).toContain('<a href="tel:+15550100101">+1 (555) 010-0101</a>');
    expect(day1).toContain('<a href="mailto:robin@harbor.example">robin@harbor.example</a>');
    expect(day1).toContain('<a href="tel:5550102">555-0102</a>');
    expect(day1).not.toContain('555-0103');
    expect(day1).toContain('Lou');
    expect(day1).toContain('<a href="tel:5550104">555-0104</a>');
    expect(day1).toContain('<a href="tel:5550111">555-0111</a>');
    expect(day1).toContain('9 Harbor Walk<br>New York');
    expect(day1).toContain('Bring layers.');
    expect(day1).toContain('Watch the pier edge.');
    // The directions link, its words its own address.
    expect(day1).toContain('<a href="https://www.google.com/maps/dir/?api=1&amp;destination=40.700300,-74.012100" class="address" rel="noopener noreferrer nofollow">https://www.google.com/maps/dir/?api=1&amp;destination=40.700300,-74.012100</a>');
    // Cast times and the department's call.
    expect(day1).toContain('08:45');
    expect(day1).toContain('06:30');
    const none = sheetOf(await page(harborLights(), choice(WEB_SECTIONS, { leaveOutContacts: true })), 1);
    for (const contact of ['010-0101', 'robin@', '555-0102', '555-0104', 'Lou']) expect(none).not.toContain(contact);
    expect(none).toContain('555-0111');
  });

  it('say how each sheet stands against its issue, in the app’s own words', async () => {
    const at = new Date('2026-12-10T18:04:00Z');
    const issues = new Map<string, IssueState>([
      [IDS.day1, { kind: 'current', version: 1, issuedAt: at, zone: 'America/New_York' }],
      [IDS.day2, { kind: 'changed', version: 2, issuedAt: at, zone: 'America/New_York' }],
      [IDS.day3, { kind: 'unknown', version: 3, issuedAt: at, zone: null }],
    ]);
    const html = await page(harborLights(), choice(['callSheets']), { issues });
    expect(sheetOf(html, 1)).toContain('Version 1 · Issued Thu, Dec 10 13:04 EST');
    expect(sheetOf(html, 1)).toContain('Issued · v1');
    expect(sheetOf(html, 2)).toContain('Revised · Version 2 · Issued Thu, Dec 10 13:04 EST');
    expect(sheetOf(html, 2)).toContain('<span class="changed"><span aria-hidden="true">▲ </span>Changed since issued (v2)</span>');
    expect(sheetOf(html, 3)).toContain('Revised · Version 3 · Issued');
    expect(sheetOf(html, 3)).not.toContain('Issued · v');
    expect(sheetOf(html, 3)).not.toContain('Changed since');
    const never = await page(harborLights(), choice(['callSheets']));
    expect(sheetOf(never, 1)).toContain('Not issued');
  });

  it('read each issue state from the project’s own records', async () => {
    const records = harborLights();
    expect(await issueState(records, IDS.project, IDS.day2, PIER_ZONE, 'google', 'harbor-lights')).toEqual({ kind: 'never' });
    // The fixture's fingerprint is a marker: not what the sheet prints now.
    expect((await issueState(records, IDS.project, IDS.day1, PIER_ZONE, 'google', 'harbor-lights')).kind).toBe('changed');
    const sheet = callSheet(records, IDS.project, IDS.day1, undefined, PIER_ZONE);
    if (!sheet) throw new Error('no sheet');
    const issued = callSheetIssues(records, IDS.day1)[0]?.record;
    if (!issued) throw new Error('no issue');
    const current = { ...records, [issued.id]: { ...issued, props: { ...issued.props, fingerprint: await callSheetFingerprint(sheet, 'google', 'harbor-lights') } } };
    expect(await issueState(current, IDS.project, IDS.day1, PIER_ZONE, 'google', 'harbor-lights')).toEqual({ kind: 'current', version: 1, issuedAt: new Date('2026-12-10T18:04:00.000Z'), zone: 'America/New_York' });
    const unknown = { ...records, [issued.id]: { ...issued, props: { ...issued.props, fingerprint_version: 99 } } };
    expect((await issueState(unknown, IDS.project, IDS.day1, PIER_ZONE, 'google', 'harbor-lights')).kind).toBe('unknown');
  });

  it('print the weather only for a day the forecast covers, with when it was fetched and MET’s credit', async () => {
    const covered = await page(harborLights(), choice(['callSheets']), { forecasts: new Map([[IDS.day1, new Map([[IDS.pier, summary({ until: '16:00' })]])]]) });
    expect(sheetOf(covered, 1)).toContain('High');
    expect(sheetOf(covered, 1)).toContain('9°C');
    expect(sheetOf(covered, 1)).toContain('Until <span class="mono">16:00</span>');
    expect(sheetOf(covered, 1)).toContain('Forecast fetched <span class="mono">09:05</span> · Data from MET Norway');
    expect(covered).toContain('<p>Data from MET Norway</p>');
    const beyond = await page(harborLights(), choice(['callSheets']), { forecasts: new Map([[IDS.day1, new Map([[IDS.pier, { day: { state: 'beyond', lastDate: '2026-12-13' }, fetchedAt: '2026-12-12T14:05:00Z' }]])]]) });
    for (const html of [beyond, await page(harborLights(), choice(['callSheets']))]) {
      expect(sheetOf(html, 1)).not.toContain('Weather');
      expect(sheetOf(html, 1)).not.toContain('Forecast');
      expect(html).not.toContain('MET Norway');
    }
  });

  it('show the map this computer holds with its pin and credit, or say it wasn’t loaded here', async () => {
    const held = await page(harborLights(), choice(['callSheets']), { maps: new Map([[IDS.pier, { jpeg: JPEG, credit: 'Map tiles: tiles.example.com · Example Maps' }]]) });
    expect(sheetOf(held, 1)).toMatch(/<figure class="map"><img src="data:image\/jpeg;base64,[^"]+" alt="Pier 9" width="340" height="227"><span class="pin" aria-hidden="true"><\/span><\/figure><p class="credit">Map tiles: tiles.example.com · Example Maps<\/p>/);
    expect(held).toContain('<p>Map tiles: tiles.example.com · Example Maps</p>');
    const notHeld = await page(harborLights(), choice(['callSheets']));
    expect(sheetOf(notHeld, 1)).toContain('No map here: it wasn’t loaded on this computer.');
    expect(sheetOf(notHeld, 1)).not.toContain('<img');
    // Bytes that aren't a JPEG are no picture.
    const odd = await page(harborLights(), choice(['callSheets']), { maps: new Map([[IDS.pier, { jpeg: new TextEncoder().encode('<svg/>'), credit: 'x' }]]) });
    expect(sheetOf(odd, 1)).toContain('No map here');
  });

  it('say a day has no date, nothing left to shoot, and list two locations', async () => {
    const records = harborLights([
      fixtureRecord('d4', 'shoot_day', IDS.project, { date: '2026-12-16', people_ids: [] }),
      fixtureRecord('f4', 'shot', IDS.dock, { number: '1C', status: 'have', shoot_day_id: 'd4' }),
      fixtureRecord('f5', 'shot', IDS.diner, { number: '2B', status: 'need', shoot_day_id: IDS.day1 }),
    ]);
    const html = await page(records, choice(['callSheets']));
    expect(sheetOf(html, 1)).toContain('Boat shed');
    expect(sheetOf(html, 1)).toContain('Pier 9');
    expect(sheetOf(html, 3)).toContain('Nothing left to shoot on this day.');
    expect(sheetOf(html, 4)).toContain('No date yet');
  });

  it('read in Spanish', async () => {
    setLocale('es');
    const html = await page(harborLights(), choice(['schedule', 'callSheets']), { issues: new Map([[IDS.day2, { kind: 'current', version: 1, issuedAt: new Date('2026-12-10T18:04:00Z'), zone: 'America/New_York' }]]) });
    expect(html.startsWith('<!doctype html>\n<html lang="es">\n')).toBe(true);
    expect(html).toContain('Exportada ');
    expect(html).toContain('Contenido');
    expect(html).toContain('Sin emitir');
    expect(html).toContain('Emitida · v1');
    expect(html).toContain('Sin mapa: no se había cargado en esta computadora.');
    expect(html).toContain('Fuentes: Inter Tight y JetBrains Mono, SIL Open Font License 1.1');
  });
});

describe('the schedule', () => {
  it('gives each day its date, calls, scenes, locations and totals, nothing on who confirmed', async () => {
    const html = await page(harborLights(), choice(['schedule']));
    const day1 = html.slice(html.indexOf('Day 1'), html.indexOf('Day 2'));
    expect(day1).toContain('Monday, December 14, 2026');
    expect(day1).toContain('07:00');
    expect(day1).toContain('19:00');
    expect(day1).toContain('EXT. DOCK — DAY');
    expect(day1).toContain('Pier 9');
    // 1A and 1B share a setup; 1B is had already, so one frame to shoot, one setup at 20 minutes.
    expect(day1).toContain('1 frame');
    expect(day1).toContain('1 setup');
    expect(day1).toContain('about 20 min');
    expect(html).toContain('No date');
    expect(html).not.toContain('confirmed');
  });
});
