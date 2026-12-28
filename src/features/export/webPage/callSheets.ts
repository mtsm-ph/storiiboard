import { getLocale, list, t, tn } from '../../../core/i18n';
import { callSheet, callSheetIssues, dayDateFull, issueStamp, type CallSheet, type SheetContact, type SheetLocation, type SheetZone } from '../../../core/model/callsheet';
import { DEPARTMENT_LABELS } from '../../../core/model/department';
import { directionsLink } from '../../../core/model/directions';
import { emergencyText } from '../../../core/model/emergencyNumbers';
import { LOCATION_STATUS_LABEL } from '../../../core/model/location';
import type { SbdRecord } from '../../../core/model/record';
import { ROLE_LABELS } from '../../../core/model/role';
import { dayDateLabel, isDayDate } from '../../../core/model/shootDay';
import { pageLabel, sceneLabel } from '../../../core/model/storyboard';
import type { SunBand, SunRange } from '../../../core/model/sunTimes';
import { distanceText } from '../../../core/net/hospitals';
import { precipitationText, temperatureText, windText, type DaySummary, type WeatherUnits } from '../../../core/net/weather';
import type { DirectionsApp } from '../../../core/storage/settings';
import type { PdfForecast } from '../../callsheets/callSheetPdf';
import { changedSince } from '../../callsheets/fingerprint';
import { momentWords } from '../../callsheets/momentWords';
import { MAP_HEIGHT, MAP_WIDTH, POINTS_PER_PIXEL } from '../../callsheets/sheetMap';
import { headingOf } from '../../storyboard/ScenesView';
import type { Credits } from './context';
import { el, join, lines, link, mail, phone, picture, type Child, type Markup } from './markup';
import { CLASS } from './style';

// The call sheets on the web page (Export as a web page): each day as callSheetPdf.ts prints it, block by block, in the
// same words and by the same "nothing to print" rules, written from the page's own records (webPageRecords) through
// callSheet. What differs, on purpose: no QR code (the directions link is there to tap); the weather only for a day the
// forecast covers; the map only as the picture this computer already holds, else one line; and whether the sheet is as
// issued, changed since, or never issued, read from the project's own records before anything was left out.

type Records = Readonly<Record<string, SbdRecord>>;

/** Whether a day's call sheet was issued, and how it stands now. */
export type IssueState = { kind: 'never' } | { kind: 'current' | 'changed' | 'unknown'; version: number; issuedAt: Date | null; zone: string | null };

/**
 * How a day's sheet stands against its newest issue (4.7), from the project's own records (contacts are in the
 * fingerprint, so this is read before anything is left out): never issued, or the issue's version and time with
 * current, changed or unknown (`changedSince`: an issue this app has no recipe for makes no claim).
 */
export async function issueState(
  records: Records,
  projectId: string,
  dayId: string,
  zones: ReadonlyMap<string, string | null>,
  app: DirectionsApp,
  projectName: string,
): Promise<IssueState> {
  const latest = callSheetIssues(records, dayId)[0];
  const sheet = callSheet(records, projectId, dayId, undefined, zones);
  if (!latest || !sheet) return { kind: 'never' };
  const at = new Date(latest.issuedAt);
  const issuedAt = Number.isNaN(at.getTime()) ? null : at;
  const zone = latest.zone !== '' ? latest.zone : (sheet.timesIn?.zone ?? null);
  const changed = await changedSince(latest, sheet, app, projectName).catch(() => null);
  return { kind: changed === null ? 'unknown' : changed ? 'changed' : 'current', version: latest.version, issuedAt, zone };
}

/** A location's map as this computer holds it: the composed picture and its credit. */
export interface HeldMap {
  jpeg: Uint8Array;
  credit: string;
}

/** One day's sheet and what was gathered for it. */
export interface SheetDay {
  sheet: CallSheet;
  /** Its id on the page (sheetId). */
  id: string;
  /** By location id: the forecast this computer holds for the day. */
  forecasts: ReadonlyMap<string, PdfForecast>;
  issue: IssueState;
}

export interface CallSheetsInput {
  days: readonly SheetDay[];
  projectName: string;
  app: DirectionsApp;
  units: WeatherUnits;
  /** By location id; a location with a place and no entry says its map wasn't loaded here. */
  maps: ReadonlyMap<string, HeldMap>;
  /** False with "Leave out every phone and email": then no `tel:` or `mailto:` anywhere, the hospital's included. */
  contacts: boolean;
  now: Date;
  credits: Credits;
}

const dash = (time: string): string => (time === '' ? '—' : time);
const label = (words: string): Markup => el('span', { class: CLASS.label }, words);
const mono = (words: string, className: string = CLASS.mono): Markup => el('span', { class: className }, words);
const zoneLine = ({ zone, source }: SheetZone): string => (source === 'computer' ? t('callSheet.timesInComputer', { zone }) : t('callSheet.timesIn', { zone }));

/** A field of a location: its label, then what it says. */
const field = (name: string, value: Child): Markup => el('div', { class: CLASS.row }, label(name), el('div', {}, value));

/** The issue line at the sheet's top: the stamp, and how it stands, in the app's own words. */
function issueLine(issue: IssueState): Markup {
  if (issue.kind === 'never') return el('p', { class: CLASS.muted }, t('webPage.neverIssued'));
  // An issue whose time can't be read (a hand-edited file) is named by its version alone.
  const stamp = issue.issuedAt ? issueStamp(issue.version, issue.issuedAt, issue.zone) : t('callSheet.issuedCurrent', { version: issue.version });
  const parts: Child[] = [el('span', { class: `${CLASS.mono} ${CLASS.stamp}` }, stamp)];
  // The stamp says "Issued" already, so a sheet as issued adds the app's other words for it.
  if (issue.kind === 'current') parts.push(' · ', el('span', { class: CLASS.muted }, t('callSheet.issueNothing', { version: issue.version })));
  // Truffle on a screen, plain in dark, with the ▲ as the mark either way (it reads without colour).
  if (issue.kind === 'changed') parts.push(' · ', el('span', { class: CLASS.changed }, el('span', { 'aria-hidden': 'true' }, '▲ '), t('callSheet.issuedChanged', { version: issue.version })));
  return el('p', {}, ...parts);
}

function rangeText(r: SunRange): string {
  const mark = (next: boolean, prev: boolean) => (next ? ' +1' : prev ? ' −1' : '');
  return `${r.start}${mark(r.startNext, r.startPrev)}–${r.end}${mark(r.endNext, r.endPrev)}`;
}

/** The day's sun at a location, as the PDF prints it: nothing without a place, a zone and a date. */
function sunBlock(location: SheetLocation): Markup | null {
  const { sun, zone } = location;
  if (!sun || !zone) return null;
  const clock = (time: string, next: boolean, prev: boolean) => `${time}${next ? ' +1' : prev ? ' −1' : ''}`;
  const rows: Child[] = [label(t('callSheet.sun'))];
  if (sun.state === 'normal') {
    rows.push(
      el(
        'div',
        { class: CLASS.times },
        el('span', {}, label(t('callSheet.sunrise')), ' ', mono(clock(sun.sunrise, sun.sunriseNext, sun.sunrisePrev))),
        el('span', {}, label(t('callSheet.sunset')), ' ', mono(clock(sun.sunset, sun.sunsetNext, sun.sunsetPrev))),
      ),
    );
  } else rows.push(el('p', {}, sun.state === 'up' ? t('callSheet.sunUp') : t('callSheet.sunDown')));
  const band = (name: string, value: SunBand, golden: boolean): Markup | null => {
    if (!value.allDay && !value.morning && !value.evening && !value.whole) return null;
    const parts: Child[] = [];
    const add = (words: string | null, time: string) => parts.push(' ', words ? el('span', { class: CLASS.muted }, `${words} `) : null, mono(time));
    if (value.allDay) add(null, t('callSheet.allDay'));
    if (value.whole) add(null, rangeText(value.whole));
    if (value.morning) add(t('callSheet.morning'), rangeText(value.morning));
    if (value.evening) add(t('callSheet.evening'), rangeText(value.evening));
    // Golden hour keeps its name in words as well as the colour, which a black-and-white print loses.
    return el('p', {}, el('span', { class: golden ? `${CLASS.label} ${CLASS.golden}` : CLASS.label }, name), ...parts);
  };
  rows.push(band(t('callSheet.goldenHour'), sun.golden, true), band(t('callSheet.blueHour'), sun.blue, false));
  rows.push(el('p', { class: `${CLASS.muted} ${CLASS.credit}` }, zoneLine(zone)));
  return el('div', { class: CLASS.box }, ...rows);
}

/** The forecast, only for a day it covers (`summary`); otherwise nothing is said about it. */
function weatherBlock(location: SheetLocation, sheet: CallSheet, forecasts: ReadonlyMap<string, PdfForecast>, input: CallSheetsInput): Markup | null {
  const { place, zone } = location;
  const held = forecasts.get(location.record.id);
  if (!place || !zone || !isDayDate(sheet.day.fields.date) || held?.day.state !== 'summary') return null;
  const s: DaySummary = held.day;
  const fact = (name: string, value: string): Markup => el('span', {}, label(name), ' ', mono(value));
  const facts = [
    s.high !== null ? fact(t('callSheet.weatherHigh'), temperatureText(s.high, input.units)) : null,
    s.low !== null ? fact(t('callSheet.weatherLow'), temperatureText(s.low, input.units)) : null,
    s.wind !== null ? fact(t('callSheet.weatherWind'), windText(s.wind, input.units)) : null,
    s.precipitation !== null ? fact(t('callSheet.weatherRain'), precipitationText(s.precipitation, input.units)) : null,
  ].filter((f): f is Markup => f !== null);
  const timed = (key: 'callSheet.weatherFrom' | 'callSheet.weatherUntil', time: string): Markup => {
    const MARK = '\u0001';
    const [before = '', after = ''] = t(key, { time: MARK }).split(MARK);
    return el('p', { class: CLASS.muted }, before, mono(time), after);
  };
  input.credits.met = true;
  const fetched = momentWords('callSheet.weatherFetched', 'callSheet.weatherFetchedOn', held.fetchedAt, zone.zone, input.now);
  return el(
    'div',
    { class: CLASS.box },
    label(t('callSheet.weather')),
    facts.length > 0 ? el('div', { class: CLASS.times }, ...facts) : null,
    s.conditions !== null ? el('p', {}, label(t('callSheet.weatherAt', { time: s.at })), ' ', t(s.conditions)) : null,
    s.from !== null ? timed('callSheet.weatherFrom', s.from) : null,
    s.until !== null ? timed('callSheet.weatherUntil', s.until) : null,
    el('p', { class: CLASS.credit }, ...fetched.map((part) => (part.mono ? mono(part.text) : part.text))),
  );
}

/** The safety box: the country's emergency number, and the hospital as kept. Always printed, for everyone. */
function safetyBlock(location: SheetLocation, input: CallSheetsInput): Markup {
  const { numbers, hospital } = location.safety;
  const parts: Child[] = [label(t('callSheet.safetyBox'))];
  parts.push(numbers.length === 0 ? el('p', {}, t('emergency.checkLocally')) : el('p', { class: CLASS.emergency }, emergencyText(numbers)));
  if (hospital) {
    parts.push(label(t('callSheet.nearestHospital')));
    parts.push(el('p', { class: CLASS.row }, el('strong', {}, hospital.name.trim()), hospital.distanceKm === null ? null : mono(distanceText(hospital.distanceKm, input.units))));
    if (hospital.address.trim() !== '') parts.push(el('p', { class: CLASS.address }, lines(hospital.address)));
    if (hospital.phone.trim() !== '') parts.push(el('p', { class: CLASS.mono }, phone(hospital.phone, input.contacts)));
    parts.push(
      hospital.emergency
        ? el('p', {}, t('hospital.emergencyRoom'))
        : el('p', {}, el('span', { class: CLASS.mono, 'aria-hidden': 'true' }, '▲ '), t('hospital.checkEmergencyRoom')),
    );
    if (hospital.fromSearch) input.credits.osm = true;
  }
  return el('div', { class: CLASS.safety }, ...parts);
}

/** The map: the picture this computer holds with the pin over its centre and its credit, or one line saying there's none. */
function mapBlock(location: SheetLocation, input: CallSheetsInput): Markup | null {
  if (!location.place) return null;
  const held = input.maps.get(location.record.id);
  const shown = held
    ? picture(held.jpeg, 'image/jpeg', { alt: location.fields.name, width: MAP_WIDTH / POINTS_PER_PIXEL, height: MAP_HEIGHT / POINTS_PER_PIXEL })
    : null;
  if (!held || !shown) return el('p', { class: CLASS.muted }, t('webPage.mapNotHeld'));
  input.credits.maps.add(held.credit);
  return join(el('figure', { class: CLASS.map }, shown, el('span', { class: CLASS.pin, 'aria-hidden': 'true' })), el('p', { class: CLASS.credit }, held.credit));
}

function locationBlock(location: SheetLocation, day: SheetDay, input: CallSheetsInput): Markup {
  const { fields, place } = location;
  if (place) input.credits.osm = true;
  const link = directionsLink(input.app, fields, place);
  const contactName = fields.contact_name.trim();
  const contactPhone = fields.contact_phone.trim();
  return el(
    'div',
    { class: CLASS.box },
    el('div', { class: CLASS.row }, el('h4', {}, fields.name || t('trash.unnamedLocation')), label(LOCATION_STATUS_LABEL[fields.status])),
    fields.address.trim() === ''
      ? el('p', {}, el('span', { class: CLASS.mono, 'aria-hidden': 'true' }, '▲ '), t('callSheet.noAddress'))
      : el('p', { class: CLASS.address }, lines(fields.address)),
    place ? field(t('callSheet.pdf.coordinates'), mono(`${place.latitude.toFixed(6)}, ${place.longitude.toFixed(6)}`)) : null,
    // The link's words are the map app's name, short enough for a phone; it has no `address` class, so the print rule
    // that writes a web link's address after its words writes it, and a printed page still says where it goes.
    link ? field(t('callSheet.pdf.directions'), linkTo(link, input.app)) : null,
    fields.parking.trim() !== '' ? field(t('callSheet.parking'), lines(fields.parking)) : null,
    fields.power.trim() !== '' ? field(t('callSheet.power'), lines(fields.power)) : null,
    contactName !== '' || contactPhone !== ''
      ? field(t('callSheet.contact'), join(contactName !== '' ? el('div', {}, contactName) : null, contactPhone !== '' ? el('div', { class: CLASS.mono }, phone(contactPhone, input.contacts)) : null))
      : null,
    mapBlock(location, input),
    sunBlock(location),
    weatherBlock(location, day.sheet, day.forecasts, input),
    safetyBlock(location, input),
  );
}

const APP_NAME: Readonly<Record<DirectionsApp, () => string>> = {
  google: () => t('app.directionsApp.google'),
  apple: () => t('app.directionsApp.apple'),
  osm: () => t('app.directionsApp.osm'),
};

/** The directions link, its words the map app's name. */
const linkTo = (address: string, app: DirectionsApp): Markup => link(address, APP_NAME[app]());

/** A person's phone and email as the sheet prints them, joined by a dot. */
function contactLine(contact: SheetContact | null, input: CallSheetsInput): Markup | null {
  if (!contact) return null;
  const parts: Child[] = [];
  if (contact.phone.trim() !== '') parts.push(phone(contact.phone, input.contacts));
  if (contact.email.trim() !== '') parts.push(parts.length > 0 ? ' · ' : null, mail(contact.email, input.contacts));
  return parts.length === 0 ? null : el('p', { class: `${CLASS.mono} ${CLASS.muted}` }, ...parts);
}

/** One day's call sheet, as the PDF prints it, block by block. */
export function sheetMarkup(day: SheetDay, input: CallSheetsInput): Markup {
  const { sheet, issue } = day;
  const date = dayDateFull(sheet.day.fields.date) || t('callSheet.noDate');
  const head = el(
    'header',
    {},
    issueLine(issue),
    el('h3', {}, el('span', { class: CLASS.mono }, t('callSheet.dayOf', { number: sheet.day.number, total: sheet.dayCount })), ' ', date),
    el(
      'div',
      { class: CLASS.times },
      el('div', {}, label(t('callSheet.crewCall')), el('div', { class: CLASS.big }, dash(sheet.day.fields.callTime))),
      el('div', {}, label(t('days.wrap')), el('div', { class: `${CLASS.mono} ${CLASS.stamp}` }, dash(sheet.day.fields.wrapTime))),
    ),
    sheet.timesIn ? el('p', { class: CLASS.muted }, zoneLine(sheet.timesIn)) : null,
  );

  const locations =
    sheet.locations.length === 0
      ? null
      : el(
          'section',
          {},
          el('h4', { class: CLASS.label }, t('callSheet.section.locations')),
          sheet.locations.map((location) => locationBlock(location, day, input)),
        );

  const scenes = sheet.nothingLeft
    ? el('section', {}, el('h4', { class: CLASS.label }, t('callSheet.section.scenes')), el('p', { class: CLASS.muted }, t('callSheet.nothingLeft')))
    : sheet.scenes.length === 0
      ? null
      : el(
          'section',
          {},
          el('h4', { class: CLASS.label }, t('callSheet.section.scenes')),
          sheet.scenes.map(({ fields, location, frames, characters }) =>
            el(
              'div',
              { class: CLASS.scene },
              el('div', { class: CLASS.row }, el('strong', { class: CLASS.mono }, sceneLabel(fields.number)), el('strong', {}, headingOf(fields)), fields.pageEighths === null ? null : mono(pageLabel(fields.pageEighths))),
              el('p', { class: CLASS.muted }, el('span', { class: CLASS.mono }, tn('count.frames', frames)), location === null ? null : ` ${t('callSheet.atLocation', { location })}`),
              characters.length === 0
                ? null
                : el(
                    'ul',
                    {},
                    characters.map((character) =>
                      el(
                        'li',
                        { class: CLASS.row },
                        el('strong', {}, character.name),
                        character.cast ? el('span', {}, character.cast.fields.name || t('people.unnamed')) : el('span', { class: CLASS.muted }, t('callSheet.notCast')),
                        character.cast && !character.onDay ? el('span', { class: CLASS.muted }, t('callSheet.notOnDay')) : null,
                      ),
                    ),
                  ),
            ),
          ),
        );

  const timeCell = (name: string, time: string): Markup => el('span', {}, label(name), ' ', el('span', { class: `${CLASS.mono} ${CLASS.stamp}` }, dash(time)));
  const cast =
    sheet.cast.length === 0
      ? null
      : el(
          'section',
          {},
          el('h4', { class: CLASS.label }, t('callSheet.section.cast')),
          sheet.cast.map(({ person, characters, times, contact }) =>
            el(
              'div',
              { class: CLASS.person },
              el('strong', {}, person.fields.name || t('people.unnamed')),
              el('div', { class: CLASS.times }, timeCell(t('callSheet.call'), times.call), timeCell(t('callSheet.hmuReady'), times.hmuReady), timeCell(t('callSheet.onSet'), times.onSet)),
              characters.length > 0 ? el('p', { class: CLASS.muted }, t('callSheet.plays', { characters: list(characters) })) : null,
              contactLine(contact, input),
            ),
          ),
        );

  const crew =
    sheet.crew.length === 0
      ? null
      : el(
          'section',
          {},
          el('h4', { class: CLASS.label }, t('callSheet.section.crew')),
          sheet.crew.map((group) =>
            el(
              'div',
              { class: CLASS.box },
              el(
                'div',
                { class: CLASS.row },
                el('strong', {}, (group.department ? DEPARTMENT_LABELS[group.department] : t('callSheet.noDepartment')).toLocaleUpperCase(getLocale())),
                group.call !== null ? timeCell(t('callSheet.call'), group.call) : null,
              ),
              group.people.map(({ fields, call, contact }) =>
                el(
                  'div',
                  { class: CLASS.person },
                  el('div', { class: CLASS.row }, el('strong', {}, fields.name || t('people.unnamed')), el('span', { class: CLASS.muted }, fields.title.trim() || (fields.role ? ROLE_LABELS[fields.role] : '')), el('span', { class: `${CLASS.mono} ${CLASS.stamp}` }, dash(call))),
                  contactLine(contact, input),
                ),
              ),
            ),
          ),
        );

  const noteParts = (
    [
      [t('callSheet.general'), sheet.notes.general],
      [t('callSheet.safety'), sheet.notes.safety],
    ] as const
  ).filter(([, words]) => words.trim() !== '');
  const notes =
    noteParts.length === 0
      ? null
      : el('section', {}, el('h4', { class: CLASS.label }, t('callSheet.section.notes')), ...noteParts.map(([name, words]) => el('div', { class: CLASS.box }, label(name), el('p', { class: CLASS.notes }, lines(words)))));

  return el('article', { class: CLASS.sheet, id: day.id, 'aria-label': t('callSheet.dayOf', { number: sheet.day.number, total: sheet.dayCount }) }, head, locations, scenes, cast, crew, notes);
}

/** "Mon, Nov 16" for the contents' list of sheets, or the day's number alone. */
export const sheetDayLabel = (sheet: CallSheet): string => {
  const date = dayDateLabel(sheet.day.fields.date);
  return date ? t('shootDay.labelDated', { number: sheet.day.number, date }) : t('shootDay.label', { number: sheet.day.number });
};

/** Every day's call sheet, in the page's order of days. */
export function callSheetsMarkup(input: CallSheetsInput): Markup {
  return join(input.days.map((day) => sheetMarkup(day, input)));
}
