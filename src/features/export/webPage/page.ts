import { getLocale, t } from '../../../core/i18n';
import { callSheet, issueTime } from '../../../core/model/callsheet';
import type { SbdRecord } from '../../../core/model/record';
import { dayLabel } from '../../../core/model/shootDay';
import { webPageDays, type WebPageChoice } from '../../../core/model/webPage';
import type { WeatherUnits } from '../../../core/net/weather';
import type { DirectionsApp } from '../../../core/storage/settings';
import type { PdfForecast } from '../../callsheets/callSheetPdf';
import { sheetCompany } from '../../callsheets/sheetCompany';
import { callSheetsMarkup, sheetDayLabel, type HeldMap, type IssueState, type SheetDay } from './callSheets';
import { noCredits, sectionId, sheetId } from './context';
import { documentStrings, el, jump, picture, text, type Child, type Markup } from './markup';
import { scheduleMarkup } from './schedule';
import { CLASS, pagePolicy, styleHash, styleSheet, type StyleFonts } from './style';

// The web page itself (Export as a web page): one self-contained .html file, pure (everything it draws comes in, pictures
// as bytes). Its head starts with its own policy (no script, no request, pictures and fonts from `data:` only, its one
// style sheet by hash), then the charset, no DNS prefetch, noindex, no-referrer, the viewport, the app's own icon as a
// `data:` address (so a browser never asks a host for one), the title and the style. The body: a header with the
// company, the run's title and when it was exported; the contents; a section for each chosen part; the credits that
// apply and the fonts' licence. Ids and anchors come from counters, and no record id is anywhere in it.

type Records = Readonly<Record<string, SbdRecord>>;

/** A section another brief writes (the storyboard, the plans), from the same records: its heading and its markup. */
export interface WrittenSection {
  heading: string;
  body: Markup;
}

export interface WebPageInput {
  /** The page's own records (webPageRecords): every section is written from these alone. */
  records: Records;
  projectId: string;
  choice: WebPageChoice;
  /**
   * The run's title, the page's `<title>` and `<h1>`: the window's (the project's title when it isn't blank, else the
   * file's name), as the plans' headers and the file's name take it, so what the window lists is what the page says.
   */
  projectName: string;
  app: DirectionsApp;
  units: WeatherUnits;
  /** Each location's zone looked up from its place (by location id), as the call sheet reads them. */
  zones: ReadonlyMap<string, string | null>;
  /** By day id, then location id: the forecast this computer holds. */
  forecasts: ReadonlyMap<string, ReadonlyMap<string, PdfForecast>>;
  /** By day id: how its sheet stands against its newest issue (issueState), read from the project's own records. */
  issues: ReadonlyMap<string, IssueState>;
  /** By location id: the map picture this computer holds. */
  maps: ReadonlyMap<string, HeldMap>;
  /** The company's logo as PNG bytes (companyLogoBytes), or null. */
  logo: Uint8Array | null;
  fonts: StyleFonts;
  /** The two fonts' licence files, as bundled (their first line is each one's copyright). */
  licences: { interTight: string; jetBrainsMono: string };
  /** The app's own 32 px icon, PNG. */
  icon: Uint8Array;
  now: Date;
  storyboard?: WrittenSection | null;
  plans?: WrittenSection | null;
}

const firstLine = (file: string): string => file.split(/\r?\n/, 1)[0]?.trim() ?? '';
const afterFirstLine = (file: string): string => file.split(/\r?\n/).slice(1).join('\n').trim();

/** The page's text (for tests: the export encodes it part by part, webPageBytes). */
export async function webPageText(input: WebPageInput): Promise<string> {
  return (await webPageStrings(input)).join('');
}

/**
 * The page's strings in order. A section with nothing to show (no day, no sheet, no frame, no plan) is left out of the
 * page and of its contents; a page with no section at all isn't made, and says why in words the window can show.
 */
async function webPageStrings(input: WebPageInput): Promise<string[]> {
  const { records, projectId, choice } = input;
  const project = records[projectId];
  const title = input.projectName;
  const days = webPageDays(records, projectId, choice);
  const credits = noCredits();
  const contacts = !choice.leaveOutContacts;

  // The call sheets first: the schedule links to them, and both need their ids.
  const sheetDays: SheetDay[] = [];
  if (choice.sections.has('callSheets')) {
    for (const [index, day] of days.entries()) {
      const sheet = callSheet(records, projectId, day.record.id, undefined, input.zones);
      if (!sheet) continue;
      sheetDays.push({ sheet, id: sheetId(index), forecasts: input.forecasts.get(day.record.id) ?? new Map(), issue: input.issues.get(day.record.id) ?? { kind: 'never' } });
    }
  }

  const sections: { heading: string; body: Markup; days?: readonly { id: string; label: string }[] }[] = [];
  if (choice.sections.has('schedule') && days.length > 0) {
    const sheetIds = choice.sections.has('callSheets') ? days.map((_, index) => sheetId(index)) : null;
    sections.push({ heading: t('webPage.section.schedule'), body: scheduleMarkup({ records, projectId, days, sheetIds }) });
  }
  if (choice.sections.has('callSheets') && sheetDays.length > 0) {
    const body = callSheetsMarkup({ days: sheetDays, projectName: input.projectName, app: input.app, units: input.units, maps: input.maps, contacts, now: input.now, credits });
    sections.push({ heading: t('webPage.section.callSheets'), body, days: sheetDays.map((day) => ({ id: day.id, label: sheetDayLabel(day.sheet) })) });
  }
  if (choice.sections.has('storyboard') && input.storyboard) sections.push(input.storyboard);
  if (choice.sections.has('plans') && input.plans) sections.push(input.plans);
  if (sections.length === 0) throw new Error(t('webPage.nothing'));

  const company = sheetCompany(records, projectId);
  const logo = input.logo ? picture(input.logo, 'image/png', { alt: company?.name ?? '', width: 140, height: 40, class: CLASS.logo }) : null;
  const oneDay = choice.dayId === null ? undefined : days[0];
  const header = el(
    'header',
    { class: CLASS.top },
    logo,
    el(
      'div',
      {},
      company && company.name !== '' ? el('p', { class: CLASS.company }, company.name) : null,
      el('h1', {}, title),
      el('p', { class: `${CLASS.exported} ${CLASS.muted}` }, t('webPage.exported', { when: issueTime(input.now, null) })),
      oneDay ? el('p', { class: CLASS.mono }, dayLabel(oneDay)) : null,
    ),
  );

  const nav = el(
    'nav',
    { class: CLASS.contents, 'aria-label': t('webPage.contents') },
    el('p', { class: CLASS.label }, t('webPage.contents')),
    el(
      'ul',
      {},
      ...sections.map((section, index) =>
        el(
          'li',
          {},
          jump(sectionId(index), text(section.heading)),
          section.days && section.days.length > 0 ? el('ul', {}, ...section.days.map((day) => el('li', {}, jump(day.id, text(day.label))))) : null,
        ),
      ),
    ),
  );

  const main = el(
    'main',
    {},
    ...sections.map((section, index) => el('section', { class: CLASS.section, id: sectionId(index), 'aria-labelledby': `${sectionId(index)}-heading` }, el('h2', { id: `${sectionId(index)}-heading` }, section.heading), section.body)),
  );

  const mapCredits = [...credits.maps].filter((credit) => credit !== t('callSheet.osmCredit'));
  const creditLines: Child[] = [
    credits.met ? el('p', {}, t('callSheet.weatherCredit')) : null,
    credits.osm ? el('p', {}, t('callSheet.osmCredit')) : null,
    ...mapCredits.map((credit) => el('p', {}, credit)),
    el('p', {}, t('callSheet.pdf.madeWith')),
  ];
  const footer = el(
    'footer',
    {},
    ...creditLines,
    el(
      'details',
      { class: CLASS.licence },
      el('summary', {}, t('webPage.fontLicence')),
      el('p', {}, firstLine(input.licences.interTight)),
      el('p', {}, firstLine(input.licences.jetBrainsMono)),
      el('pre', {}, afterFirstLine(input.licences.interTight)),
    ),
  );

  const style = styleSheet(project?.props.theme, input.fonts);
  const policy = pagePolicy(await styleHash(style));
  return documentStrings({ lang: getLocale(), policy, title, icon: input.icon, style, body: el('body', {}, header, nav, main, footer) });
}

/** How many bytes a string is in UTF-8 (a lone surrogate as U+FFFD's three, as TextEncoder writes it). */
export function utf8Length(value: string): number {
  let length = 0;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c < 0x80) length += 1;
    else if (c < 0x800) length += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length && (value.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      length += 4;
      i += 1;
    } else length += 3;
  }
  return length;
}

/**
 * The page as UTF-8 bytes, encoded part by part into one array of their summed length: joined into one string first, a
 * long board was held three times over (the parts, the string, its bytes), and a string has a length limit.
 */
export async function webPageBytes(input: WebPageInput): Promise<Uint8Array> {
  const strings = await webPageStrings(input);
  const bytes = new Uint8Array(strings.reduce((n, part) => n + utf8Length(part), 0));
  const encoder = new TextEncoder();
  let at = 0;
  for (const part of strings) at += encoder.encodeInto(part, bytes.subarray(at)).written;
  if (at !== bytes.length) throw new Error('The web page was not encoded whole.');
  return bytes;
}
