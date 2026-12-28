import { list, t, tn } from '../../../core/i18n';
import { holdsPhoneOrEmail } from '../../../core/model/assistantView';
import { callSheet } from '../../../core/model/callsheet';
import { nameWithoutContacts, SORT_KEY_PROP, typedContactsIn, typedContactsLine, type TypedContact } from '../../../core/model/departmentCopy';
import type { SbdRecord } from '../../../core/model/record';
import type { ShootDay } from '../../../core/model/shootDay';
import { shotFields } from '../../../core/model/storyboard';
import { webPageDays, webPageRecords, type WebPageChoice } from '../../../core/model/webPage';
import { dayPlanViews, printableViews, projectCandidates, type LeftOut, type PlanView } from '../planPages';
import { seenText } from './markup';
import { storyboardScenes, type PageScene } from './storyboard';

// What will be in the web page (Export as a web page): worked out from the page's own records
// (webPageRecords) for the choice as it stands, by the same readers the page is written with, so what the window lists is
// what the file holds. Pure, and light: the window imports it as the app starts; the drawing and the gathering stay in
// the run's own dynamic imports.

type Records = Readonly<Record<string, SbdRecord>>;

/** The plans the page prints, as the plan PDF's: every scene's, or one day's packet; and what was left out. */
export function webPlanViews(records: Records, projectId: string, dayId: string | null): { views: PlanView[]; leftOut: LeftOut } {
  return printableViews(records, dayId === null ? projectCandidates(records, projectId) : dayPlanViews(records, projectId, dayId));
}

/** What the page's sections hold, read from the page's own records. */
export interface WebPageParts {
  days: ShootDay[];
  scenes: PageScene[];
  plans: { views: PlanView[]; leftOut: LeftOut };
}

/** The page's days, the storyboard's scenes and the plans, each only for a chosen section. */
export function webPageParts(pageRecords: Records, projectId: string, choice: WebPageChoice): WebPageParts {
  return {
    days: webPageDays(pageRecords, projectId, choice),
    scenes: choice.sections.has('storyboard') ? storyboardScenes(pageRecords, projectId, choice.dayId) : [],
    plans: choice.sections.has('plans') ? webPlanViews(pageRecords, projectId, choice.dayId) : { views: [], leftOut: { setups: 0, scenes: 0 } },
  };
}

/**
 * Whether the page has anything to show: the one rule the run makes no page by and the window turns Save… off by. A
 * section with nothing is left out of the page; a page with no section isn't made.
 */
export function webPageShowsSomething(choice: WebPageChoice, parts: WebPageParts): boolean {
  return ((choice.sections.has('schedule') || choice.sections.has('callSheets')) && parts.days.length > 0) || parts.scenes.length > 0 || parts.plans.views.length > 0;
}

/** One line of the window's list: a key for tests and the window's own attribute, and its words. */
export interface ContentsLine {
  key: 'schedule' | 'callSheets' | 'storyboard' | 'plans' | 'contacts' | 'locationContacts' | 'typedContacts' | 'noText' | 'readable';
  text: string;
}

export interface WebPageContents {
  /** The page's own records for the choice. */
  records: Records;
  parts: WebPageParts;
  /** False: nothing to show, and no page is made. */
  something: boolean;
  /** A frame the storyboard would show has action or dialogue (read from the project, whatever the switch says). */
  text: boolean;
  /** Call sheets on the page. */
  sheets: number;
  /** People whose phone or email prints. */
  people: number;
  /** Locations whose contact prints. */
  locations: number;
  /** Locations on the page's sheets whose nearest hospital's phone prints (or whose typed address holds one). */
  hospitals: number;
  /** A sheet on the page prints an emergency number. */
  emergency: boolean;
  /** Texts that go as typed and hold a phone or an email: where each is, never what. */
  typed: TypedContact[];
  /** The list, in order. */
  lines: ContentsLine[];
}

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * The texts the page prints with their line breaks (markup.ts, lines()), as `type.prop`; every other is on one line, where
 * a line break shows as a space. So a number typed over two lines is whole on the page in a title, and not in an address.
 * (A plan's drawing breaks a name where it was typed, and its legend doesn't: the list reads a name on one line.)
 */
const KEEPS_LINES: ReadonlySet<string> = new Set([
  ...['shot.action', 'shot.dialogue', 'callsheet.notes', 'callsheet.safety_notes'],
  ...['location.address', 'location.parking', 'location.power', 'location.hospital_address'],
]);

/** A text as the page shows it where it prints that prop (none: on one line), to look for a phone or an email in. */
const asShown = (text: string, key = ''): string => seenText(text, KEEPS_LINES.has(key));

/**
 * What will be in the page for a choice: each chosen section counted, the contacts by the department copy window's rule
 * ("No phone numbers or emails" only when none go, the hospital's, the emergency numbers and texts typed with one named
 * as the exception), dialogue and action left out, and that anyone with the file can read it all.
 */
export function webPageContents(records: Records, projectId: string, choice: WebPageChoice, title: string): WebPageContents {
  const page = webPageRecords(records, projectId, choice);
  const parts = webPageParts(page, projectId, choice);
  const sheets = choice.sections.has('callSheets') ? parts.days.flatMap((day) => callSheet(page, projectId, day.record.id) ?? []) : [];

  const shown = parts.scenes.flatMap((scene) => scene.shots);
  const text = shown.some((shot) => {
    const own = Object.hasOwn(records, shot.id) ? records[shot.id] : undefined;
    const fields = shotFields(own?.props ?? {});
    return fields.action.trim() !== '' || fields.dialogue.trim() !== '';
  });

  const all = Object.values(page);
  const people = all.filter((r) => r.type === 'person' && (filled(r.props.phone) || filled(r.props.email))).length;
  const locations = all.filter((r) => r.type === 'location' && (filled(r.props.contact_name) || filled(r.props.contact_phone))).length;
  const hospitalIds = new Set<string>();
  let emergency = false;
  for (const sheet of sheets) {
    for (const location of sheet.locations) {
      if (location.safety.numbers.length > 0) emergency = true;
      const hospital = location.safety.hospital;
      if (hospital && (hospital.phone.trim() !== '' || holdsPhoneOrEmail(asShown(hospital.address, 'location.hospital_address')))) hospitalIds.add(location.record.id);
    }
  }
  const hospitals = hospitalIds.size;
  // Each text read as the page shows it: a number typed round a character the page drops is whole there. A copy's file
  // holds each record's sort key, which typedContactsIn reads too; the page only follows the order it gives.
  const typed = typedContactsIn({ records: all }, records, asShown).filter((text) => text.prop !== SORT_KEY_PROP);
  // The page's header prints the run's title (`title`). With the project's own title blank, that is the file's name, which
  // no record holds: when it holds a phone or an email, the project is one of the typed places, named as typedContactsIn
  // names a place (nameWithoutContacts).
  const project = Object.hasOwn(records, projectId) ? records[projectId] : undefined;
  const ownTitle = typeof project?.props.title === 'string' ? project.props.title : '';
  if (ownTitle.trim() === '' && holdsPhoneOrEmail(asShown(title))) typed.push({ type: 'project', id: projectId, prop: 'title', name: nameWithoutContacts(title, asShown) });
  const typedLine = typedContactsLine(typed);

  const lines: ContentsLine[] = [];
  if (choice.sections.has('schedule')) lines.push({ key: 'schedule', text: tn('count.shootDays', parts.days.length) });
  if (choice.sections.has('callSheets')) lines.push({ key: 'callSheets', text: tn('count.callSheets', sheets.length) });
  if (choice.sections.has('storyboard')) lines.push({ key: 'storyboard', text: list([tn('count.scenes', parts.scenes.length), tn('count.frames', shown.length)]) });
  if (choice.sections.has('plans')) lines.push({ key: 'plans', text: tn('webPage.plans', parts.plans.views.length) });

  if (choice.leaveOutContacts || people + locations + typed.length === 0) {
    // Left out, or none go: said as the copy's window says it, with what prints whatever the switch says (the hospital's,
    // the emergency numbers, texts typed with one) named as the exception.
    const except = [
      ...(hospitals > 0 ? [tn('departmentCopy.exceptHospital', hospitals)] : []),
      ...(emergency ? [t('webPage.exceptEmergency')] : []),
      ...(typedLine !== null ? [typedLine] : []),
    ];
    lines.push({ key: 'contacts', text: except.length > 0 ? t('departmentCopy.noContactsExcept', { parts: list(except) }) : t('departmentCopy.noContacts') });
  } else {
    if (people > 0) lines.push({ key: 'contacts', text: tn('webPage.contacts', people) });
    if (locations > 0) lines.push({ key: 'locationContacts', text: tn('departmentCopy.locationContacts', locations) });
    if (typedLine !== null) lines.push({ key: 'typedContacts', text: t('departmentCopy.typedContacts', { texts: typedLine }) });
  }
  if (choice.leaveOutText && text) lines.push({ key: 'noText', text: t('departmentCopy.noText') });
  lines.push({ key: 'readable', text: t('webPage.readable') });

  return { records: page, parts, something: webPageShowsSomething(choice, parts), text, sheets: sheets.length, people, locations, hospitals, emergency, typed, lines };
}
