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
import { exportTitle } from '../names';
import { callSheet } from '../../../core/model/callsheet';
import { issueState, type IssueState } from './callSheets';
import { cleanText, text } from './markup';
import { utf8Length, webPageBytes, webPageText, type WebPageInput } from './page';
import tokens from '../../../../design/tokens/tokens.json';
import { contrast, parseHex } from '../../../ui/theme/generator/color';
import { FAMILIES, type Surfaces } from '../../../ui/theme/generator/families';
import { pageColours, pagePolicy, styleSheet } from './style';
import { HOSTILE, shape, tokenize, typedEverywhere, words } from './pageTokens';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// The web page (Export as a web page), read back as text: its head byte for byte, one style sheet whose hash the policy
// names, no script, no handler, no style attribute, no address but its own; a strict tokenizer (the repo has no HTML
// parser) that finds the same elements and attributes with hostile words in every typed field as with plain ones; and
// the call sheets as the PDF prints them, by the same rules. The real parse, in both browsers, is the end-to-end test
// (e2e/webPage.spec.ts).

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
    // The run's title, as the window gives it.
    projectName: exportTitle(records[IDS.project]?.props, 'harbor-lights'),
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

  it('takes each typed word to a directions link, by an address and by a name, the apostrophe and a lone surrogate too', async () => {
    for (const word of ['Plain words', "12 O'Connell St", "Joe's Diner \uDC00", ...HOSTILE]) {
      const html = await page(typedEverywhere(word), choice(['callSheets'], { leaveOutContacts: true }));
      // As directionsLink writes the query (spaces run together, a lone surrogate U+FFFD), then the parser (`'` as %27).
      const typed = encodeURIComponent(word.trim().replace(/\s+/g, ' ').replace(/\p{Surrogate}/gu, '\uFFFD')).replace(/'/g, '%27');
      // The boat shed by its address and the yard by its name, each the typed word, on day 1's sheet.
      const links = [...sheetOf(html, 1).matchAll(/<a href="https:\/\/www\.google\.com\/maps\/dir\/\?api=1&amp;destination=([^"]*)"/g)].map((m) => m[1]);
      expect(links.filter((link) => link === typed.replace(/&/g, '&amp;')), JSON.stringify(word)).toHaveLength(2);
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
        '<meta charset="utf-8">\n<meta http-equiv="x-dns-prefetch-control" content="off">\n<meta name="robots" content="noindex, nofollow, noarchive">\n<meta name="referrer" content="no-referrer">\n' +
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
    // The policy and no DNS prefetch.
    expect(html.match(/http-equiv/g)).toHaveLength(2);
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
    // The section's own word.
    expect(nav).toContain('<a href="#section-1">Schedule</a>');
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
    // The directions link, its words the map app's name; printed, the address follows them.
    expect(day1).toContain('<a href="https://www.google.com/maps/dir/?api=1&amp;destination=40.700300,-74.012100" rel="noopener noreferrer nofollow">Google Maps</a>');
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
    // As issued: "Issued" once, then that nothing has changed.
    expect(sheetOf(html, 1)).toContain('<span class="mono stamp">Version 1 · Issued Thu, Dec 10 13:04 EST</span> · <span class="muted">Nothing has changed since version 1</span></p>');
    expect(sheetOf(html, 2)).toContain('Revised · Version 2 · Issued Thu, Dec 10 13:04 EST');
    expect(sheetOf(html, 2)).toContain('<span class="changed"><span aria-hidden="true">▲ </span>Changed since issued (v2)</span>');
    expect(sheetOf(html, 3)).toContain('Revised · Version 3 · Issued');
    // An issue this app has no recipe for makes no claim either way.
    expect(sheetOf(html, 3)).not.toContain('Nothing has changed');
    expect(sheetOf(html, 3)).not.toContain('Changed since');
    // A time that can't be read: the version alone, with no gap where the time would be.
    const unread = new Map<string, IssueState>([
      [IDS.day1, { kind: 'current', version: 2, issuedAt: null, zone: null }],
      [IDS.day2, { kind: 'changed', version: 2, issuedAt: null, zone: null }],
    ]);
    const timeless = await page(harborLights(), choice(['callSheets']), { issues: unread });
    expect(sheetOf(timeless, 1)).toContain('<span class="mono stamp">Issued · v2</span> · <span class="muted">Nothing has changed since version 2</span></p>');
    expect(sheetOf(timeless, 2)).toContain('<span class="mono stamp">Issued · v2</span> · <span class="changed">');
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
    expect(html).toMatch(/>Versión 1 · Emitida [^<]+<\/span> · <span class="muted">Nada ha cambiado desde la versión 1</);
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

// -- Colours, page breaks, encoding, names and the header ------------------------------------------------------------------

/** The style sheet's rules in order, each with the media it sits under ('' for none). */
function cssRules(sheet: string): { media: string; selector: string; body: string }[] {
  const out: { media: string; selector: string; body: string }[] = [];
  let at = 0;
  const walk = (media: string, end: number) => {
    while (at < end) {
      const open = sheet.indexOf('{', at);
      if (open < 0 || open >= end) break;
      const head = sheet.slice(at, open).trim();
      if (head.startsWith('@media')) {
        at = open + 1;
        // The block ends at its matching brace.
        let depth = 1;
        let close = at;
        while (depth > 0 && close < sheet.length) {
          if (sheet[close] === '{') depth += 1;
          else if (sheet[close] === '}') depth -= 1;
          close += 1;
        }
        walk(head, close - 1);
        at = close;
      } else {
        const close = sheet.indexOf('}', open);
        out.push({ media: media, selector: head, body: sheet.slice(open + 1, close) });
        at = close + 1;
      }
    }
  };
  walk('', sheet.length);
  return out;
}

describe('the style: issue colours, page breaks and frame shapes', () => {
  const rules = cssRules(styleSheet(undefined, FONTS));
  const changed = (applies: (media: string) => boolean) => rules.filter((rule) => rule.selector === '.changed' && applies(rule.media)).at(-1)?.body;

  it('says "Changed since issued" in the plain text colour in dark, in Truffle in light and on paper', () => {
    expect(changed((media) => media === '' || media.includes('prefers-color-scheme:dark'))).toBe('color:var(--text)');
    expect(changed((media) => media === '')).toBe('color:var(--warning)');
    // Printed with the reader's scheme dark, print's rule comes last and wins.
    expect(changed(() => true)).toBe('color:var(--warning)');
  });

  it('starts every section but the first on a new page, and every sheet and plan but the first of its section', () => {
    const print = rules.filter((rule) => rule.media === '@media print');
    expect(print.find((rule) => rule.body === 'break-before:page')?.selector).toBe('.section ~ .section,.sheet ~ .sheet,.plan ~ .plan');
    expect(rules.some((rule) => rule.selector === '.sheet' && rule.body.includes('break-before'))).toBe(false);
  });

  it('keeps a heading on the page of what follows it, on paper alone', () => {
    expect(rules.filter((rule) => rule.body === 'break-after:avoid').map((rule) => [rule.media, rule.selector])).toEqual([['@media print', 'h2,h3,h4']]);
  });

  it('writes each frame shape as two whole numbers', () => {
    expect(rules.find((rule) => rule.selector === '.aspect-2-39-1')?.body).toBe('aspect-ratio:239/100');
    expect(rules.find((rule) => rule.selector === '.aspect-16-9')?.body).toBe('aspect-ratio:16/9');
    expect(rules.find((rule) => rule.selector === '.aspect-9-16')?.body).toBe('aspect-ratio:9/16');
  });
});

describe('the page: its encoding, its sections’ names and its header', () => {
  it('is encoded part by part into the same bytes as its text', async () => {
    const records = harborLights();
    const dock = records[IDS.dock] as SbdRecord;
    records[IDS.dock] = { ...dock, props: { ...dock.props, name: 'Dock — 🎬 café ×2' } };
    const made = input(records);
    const bytes = await webPageBytes(made);
    expect(Buffer.from(bytes).equals(Buffer.from(new TextEncoder().encode(await webPageText(made))))).toBe(true);
    expect(utf8Length('a\u00e9\u20ac🎬\uD800')).toBe(1 + 2 + 3 + 4 + 3);
  });

  it('names its sections in the app’s own words, and is not made with nothing in it', async () => {
    setLocale('es');
    const nav = /<nav[^>]*>.*<\/nav>/s.exec(await page(harborLights(), choice(['schedule', 'callSheets'])))?.[0] ?? '';
    expect(nav).toContain('>Calendario</a>');
    expect(nav).toContain('>Hojas de llamado</a>');
    setLocale('en');
    const days: ReadonlySet<string> = new Set([IDS.day1, IDS.day2, IDS.day3]);
    const empty = Object.fromEntries(Object.entries(harborLights()).filter(([id]) => !days.has(id)));
    await expect(page(empty, choice(['schedule', 'callSheets']))).rejects.toThrow('Nothing to put in the page. Pick another section or day.');
  });

  it('names the one day in its header with the storyboard alone', async () => {
    const html = await page(harborLights(), choice(['storyboard'], { dayId: IDS.day2 }), { storyboard: { heading: 'Storyboard', body: text('x') } });
    expect(/<header[^>]*>.*<\/header>/s.exec(html)?.[0]).toContain('Day 2 · Tue, Dec 15');
  });
});

describe('the page’s panels, contrast, directions and scene headings', () => {
  const rules = cssRules(styleSheet(undefined, FONTS));
  const body = (selector: string, media = '') => rules.filter((rule) => rule.selector === selector && rule.media === media).map((rule) => rule.body);

  it('fills the sheets, the days and the contents with the panel colour, spaces a sheet’s sections and its heading', () => {
    expect(body('.sheet,.day')[0]).toContain('background:var(--surface)');
    expect(body('.contents')[0]).toContain('background:var(--surface)');
    expect(body('.sheet section')).toEqual(['margin-top:16px']);
    expect(body('.sheet h3 .mono')).toEqual(['display:block']);
    expect(body('.day h3 .mono')).toEqual(['margin-right:6px']);
    expect(body('.person:last-child,.scene:last-child')).toEqual(['border-bottom:0']);
    expect(body('body', '@media print')).toEqual(['max-width:none;padding:0 2px']);
    // Nothing reads the raised colour.
    expect(styleSheet(undefined, FONTS)).not.toContain('--raised');
  });

  it('holds text, muted and "Changed since issued" to 4.5:1 on the ground and the panel, in every family, light and dark', () => {
    const snake = (s: Surfaces) => ({ bg: s.bg, surface: s.surface, surface_raised: s.surfaceRaised, border: s.border, border_top: s.borderTop, text: s.text, text_muted: s.textMuted, text_inverse: s.textInverse, accent: '#DF5E27', accent_contrast: '#16150F' });
    const warning = tokens.color.warning;
    for (const family of FAMILIES) {
      const colours = pageColours({ source: 'image', tokens: { light: snake(family.light), dark: snake(family.dark) } });
      // The family's own colours, not the kit's fallback.
      expect(colours.light.bg, family.id).toBe(family.light.bg.toUpperCase());
      expect(colours.dark.surface, family.id).toBe(family.dark.surface.toUpperCase());
      // "Changed since issued" is Truffle in light (and printed), the text colour in dark.
      for (const [mode, changed] of [['light', warning], ['dark', colours.dark.text]] as const) {
        const c = colours[mode];
        for (const ground of [c.bg, c.surface]) {
          for (const [name, colour] of [['text', c.text], ['muted', c.muted], ['changed', changed]] as const) {
            expect(contrast(parseHex(colour), parseHex(ground)), `${family.id} ${mode} ${name} on ${ground}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('names the map app on the directions link, which the print rule follows with its address', async () => {
    const day1 = sheetOf(await page(harborLights(), choice(['callSheets']), { app: 'apple' }), 1);
    expect(day1).toContain('<a href="https://maps.apple.com/?daddr=40.700300,-74.012100" rel="noopener noreferrer nofollow">Apple Maps</a>');
    const print = rules.filter((rule) => rule.media === '@media print').map((rule) => rule.selector);
    expect(print).toContain('a[href^="http"]:not(.address)::after');
  });

  it('prints nothing after a scene’s heading when it has no length', async () => {
    const records = harborLights();
    const dock = records[IDS.dock] as SbdRecord;
    const props = { ...dock.props };
    delete props.page_eighths;
    records[IDS.dock] = { ...dock, props };
    expect(sheetOf(await page(records, choice(['callSheets'])), 1)).toContain('<strong>EXT. DOCK — DAY</strong></div>');
    expect(sheetOf(await page(harborLights(), choice(['callSheets'])), 1)).toContain('<strong>EXT. DOCK — DAY</strong><span class="mono">1 4/8 pg</span></div>');
  });
});
