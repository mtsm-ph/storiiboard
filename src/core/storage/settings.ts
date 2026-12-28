import { DEFAULT_LOCALE, isLocaleId, type LocaleId } from '../i18n';
import { isProjectRole, type ProjectRole } from '../model/departmentStatus';
import { companyProfilesOf, type CompanyProfile } from '../model/company';
import { DEPARTMENTS, type Department } from '../model/department';
import { planLayerStatesOf, type PlanLayerStates } from '../model/planLayers';
import { isRole, type Role } from '../model/role';
import { DEFAULT_KEEP, type BackupKeep } from './backups';
import { pathKey } from './paths';

// App settings that belong to the person, not the project: they never go into a .sbd file.
// They stay in the webview's localStorage, which the app keeps in its own data folder: public/theme-boot.js has to
// read the theme synchronously before first paint, which a file behind a Rust command can't offer. Lists that other
// tools may read, like the recent projects, go in app data files instead (appData.ts).

/**
 * The person on this computer (polish C), kept in these settings. Their name (or initials) also goes with each edit
 * they make into the project file's History (Kevin, Nov 5). Local until accounts come with the web companion (Phase 9).
 * Empty until they fill it in.
 */
export interface Profile {
  name: string;
  /** As the avatar shows them; worked out from the name until typed. */
  initials: string;
  /** Their usual role; a project's own "Your role" (polish 6) overrides it there. */
  role: Role | null;
  /** Edits carry the initials rather than the name, for people who'd rather not share their name. */
  historyInitials: boolean;
}

export const EMPTY_PROFILE: Profile = { name: '', initials: '', role: null, historyInitials: false };

/** At most this long, in characters: a name has to fit the sidebar's tooltip. */
export const MAX_PROFILE_NAME = 60;

/**
 * Profile text as kept: trimmed, without control or direction-override characters (which would flip the text beside a
 * name), and cut to `max` characters as people count them, never through the middle of an emoji.
 */
export function cleanProfileText(text: string, max: number): string {
  // Control characters and the bidi overrides and isolates; joiners stay (ZWJ in emoji, ZWNJ in Persian names).
  return Array.from(text.replace(/[\p{Cc}‪-‮⁦-⁩‎‏؜]/gu, '').trim())
    .slice(0, max)
    .join('')
    .trim();
}

function profileOf(value: unknown): Profile {
  const saved = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const text = (v: unknown, max: number) => (typeof v === 'string' ? cleanProfileText(v, max) : '');
  return {
    name: text(saved.name, MAX_PROFILE_NAME),
    initials: text(saved.initials, 3),
    role: isRole(saved.role) ? saved.role : null,
    historyInitials: saved.historyInitials === true,
  };
}

/** `project`, Follow project (the default since 1.15): the open project's own mode, or the OS with none open. */
export type ThemePreference = 'project' | 'system' | 'light' | 'dark';

/** Where the week starts (3.17): as this computer's region says, or Sunday or Monday whatever it says. */
export type WeekStartChoice = 'region' | 'sunday' | 'monday';
export const isWeekStartChoice = (value: unknown): value is WeekStartChoice => value === 'region' || value === 'sunday' || value === 'monday';

/** The units the call sheet's forecast is written in (4.4): by this computer's region, or metric or US whatever it says. */
export type WeatherUnitsChoice = 'region' | 'metric' | 'us';
export const isWeatherUnitsChoice = (value: unknown): value is WeatherUnitsChoice => value === 'region' || value === 'metric' || value === 'us';

/** The units a plan shows (6.2a): by this computer's region (feet and inches in the US), or metres or feet whatever it says. */
export type PlanUnitsChoice = 'region' | 'metres' | 'feet';
export const isPlanUnitsChoice = (value: unknown): value is PlanUnitsChoice => value === 'region' || value === 'metres' || value === 'feet';

/** The paper a call sheet's PDF is made for (4.6): by this computer's region, or Letter or A4 whatever it says. */
export type PaperChoice = 'region' | 'letter' | 'a4';
export const isPaperChoice = (value: unknown): value is PaperChoice => value === 'region' || value === 'letter' || value === 'a4';

/** The map app a call sheet's directions link opens (4.6, Settings → App). */
export type DirectionsApp = 'google' | 'apple' | 'osm';
export const isDirectionsApp = (value: unknown): value is DirectionsApp => value === 'google' || value === 'apple' || value === 'osm';

/** How a canvas is looked at on this computer (6.5.1): on paper, as it prints, or dark, a view only. */
export type CanvasViewChoice = 'paper' | 'dark';

/** One choice for every plan and one for every board and deck (a deck is a board), each on its own. */
export interface CanvasViews {
  plan: CanvasViewChoice;
  board: CanvasViewChoice;
}

/** Anything but `dark` reads as paper, each kind on its own, so an odd value never darkens a canvas nobody chose to. */
export function canvasViewsOf(value: unknown): CanvasViews {
  const saved = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { plan: saved.plan === 'dark' ? 'dark' : 'paper', board: saved.board === 'dark' ? 'dark' : 'paper' };
}

export interface Settings {
  theme: ThemePreference;
  /**
   * The theme was picked in the app (since 1.15). Before then every save wrote `system` along with whatever else
   * changed, so a `system` without this was the old default, not a choice, and reads as the new one.
   */
  themeChosen: boolean;
  /** How many backups to keep (CLAUDE.md: both numbers are in Settings). */
  backups: BackupKeep;
  /** Projects already told they're in a synced folder: the note shows once per project (src/app/projects/synced.ts). */
  syncNoted: string[];
  /** Keep a synced project's backups next to it, rather than in a folder on this computer (the default). */
  backupsNextToProject: boolean;
  /** The app's language (Settings → App). The person's, never the project's: a shared .sbd opens in each one's own. */
  language: LocaleId;
  /** Where the Calendar's week starts (3.17, Settings → App), in every language. */
  weekStart: WeekStartChoice;
  /** The forecast's units (4.4, Settings → App); the cache keeps MET's metric values. */
  weatherUnits: WeatherUnitsChoice;
  /** The units a plan shows (6.2a, Settings → App); the file always holds metres. */
  planUnits: PlanUnitsChoice;
  /** The paper a call sheet's PDF is made for (4.6, the Call sheet tile's Paper choice). */
  callSheetPaper: PaperChoice;
  /** Directions open in (4.6, Settings → App): the app a call sheet's directions link and QR code open. */
  directionsApp: DirectionsApp;
  /** The sidebar folded to its strip (polish 2), as the person last left it. */
  sidebarHidden: boolean;
  profile: Profile;
  /**
   * "Your role on this project" (polish 6, Settings → Project), by project id: it takes the place of the profile's
   * usual role there, until people and roles come with Phase 3. The person's, so it stays on this computer.
   */
  projectRoles: Readonly<Record<string, ProjectRole>>;
  /**
   * Who you are in each project's Cast and crew (3.5c), by project id: a person record's id. Their role and departments
   * then take the place of `projectRoles` for approvals and Seen. Yours, so it stays on this computer, never in the file.
   */
  projectSelves: Readonly<Record<string, string>>;
  /** The PDF storyboard prints each scene's palette in its heading (polish PP), as last chosen in Export. */
  pdfScenePalettes: boolean;
  /** Production companies saved once, to attach to any project (3.2); attaching copies one into the project. */
  companies: CompanyProfile[];
  /**
   * The department workspaces the sidebar lists (3.6a), opened from a department's row on a frame. The person's, as
   * their layouts are, so every project shows the same ones.
   */
  departmentWorkspaces: Department[];
  /**
   * The person's own workspaces (3.6d), in the sidebar's order: an id (`custom-` and a UUID), a name, and the layout
   * it was made from, as JSON the shell checks before using (src/app/shell/workspaceStore.ts). Theirs, as their
   * layouts are.
   */
  customWorkspaces: SavedCustomWorkspace[];
  /**
   * Tiles added to a built-in workspace's default since layouts could be saved (src/app/shell/docking/layoutStore.ts,
   * `TILES_ADDED`), as `workspace:tile`, once each has been put in this computer's saved layout. Offered once, so a tile
   * the person then closes stays closed.
   */
  tilesOffered: string[];
  /**
   * The plan's layers (6.8), one state for every plan on this computer: each shown, dimmed or hidden, and locked or not.
   * Null until the person first changes one (and in settings from before 6.8): then the start follows their department.
   */
  planLayers: PlanLayerStates | null;
  /** The web page's sections (Export as a web page), as last picked in Export, in the page's order. */
  webPageSections: WebPageSectionName[];
  /** "Leave out every phone and email" for the web page, as last set; on unless turned off. */
  webPageLeaveOutContacts: boolean;
}

/**
 * The web page's sections in the page's order (WEB_SECTIONS in src/core/model/webPage.ts, held equal to this by
 * webPageSettings.test.ts), named here so the settings read them without loading the page's model.
 */
export const WEB_PAGE_SECTION_NAMES = ['schedule', 'callSheets', 'storyboard', 'plans'] as const;
export type WebPageSectionName = (typeof WEB_PAGE_SECTION_NAMES)[number];

/** The sections stored, known names only, in the page's order; none stored, or none known: all four. */
export function webPageSectionsOf(value: unknown): WebPageSectionName[] {
  const stored = Array.isArray(value) ? value : [];
  const known = WEB_PAGE_SECTION_NAMES.filter((name) => stored.includes(name));
  return known.length > 0 ? known : [...WEB_PAGE_SECTION_NAMES];
}

export interface SavedCustomWorkspace {
  id: string;
  name: string;
  layout: unknown;
  /** The tiles' numbering, as tile ids; checked by the shell. */
  order?: unknown;
}

/** At most this many workspaces of the person's own; the newest are kept. */
export const MAX_CUSTOM_WORKSPACES = 50;

/** Named entries with a `custom-` id, each once, the newest kept; the layout is checked by the shell. A preset's too (6.5.8). */
export function customWorkspacesOf(value: unknown): SavedCustomWorkspace[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const kept: SavedCustomWorkspace[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { id, name, layout, order } = entry as Record<string, unknown>;
    // Cleaned as a profile's name is: no direction overrides to flip the sidebar, at most MAX_PROFILE_NAME long.
    const clean = typeof name === 'string' ? cleanProfileText(name, MAX_PROFILE_NAME) : '';
    if (typeof id !== 'string' || !id.startsWith('custom-') || seen.has(id) || clean === '') continue;
    seen.add(id);
    kept.push({ id, name: clean, layout, ...(order === undefined ? {} : { order }) });
  }
  return kept.slice(-MAX_CUSTOM_WORKSPACES);
}

/** The newest this many noted projects are remembered; an older one would be noted again, which is harmless. */
export const MAX_SYNC_NOTED = 500;

/** The newest this many projects' roles are remembered; an older one falls back to the usual role. */
export const MAX_PROJECT_ROLES = 500;

function projectRolesOf(value: unknown): Record<string, ProjectRole> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const kept = Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, ProjectRole] => isProjectRole(entry[1]));
  return Object.fromEntries(kept.slice(-MAX_PROJECT_ROLES));
}

/** Each project's pick of who you are in its Cast and crew: ids as text, the newest kept. */
function projectSelvesOf(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const kept = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '',
  );
  return Object.fromEntries(kept.slice(-MAX_PROJECT_ROLES));
}

/** The departments this version knows, each once, in the call sheet's order; anything else is left out. */
export function departmentWorkspacesOf(value: unknown): Department[] {
  if (!Array.isArray(value)) return [];
  return DEPARTMENTS.filter((d) => value.includes(d));
}

/** The ranges the Backups tile accepts. Keeping no recent copies would leave nothing to open. */
export const KEEP_LIMITS = { recent: { min: 1, max: 500 }, days: { min: 0, max: 365 } } as const;

function keepValue(value: unknown, field: keyof BackupKeep): number {
  const { min, max } = KEEP_LIMITS[field];
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : DEFAULT_KEEP[field];
}

/** Read before first paint by public/theme-boot.js too; keep the two in step. */
export const SETTINGS_KEY = 'storiiboard.settings';

export const DEFAULT_SETTINGS: Settings = {
  theme: 'project',
  themeChosen: false,
  backups: { ...DEFAULT_KEEP },
  syncNoted: [],
  backupsNextToProject: false,
  language: DEFAULT_LOCALE,
  weekStart: 'region',
  weatherUnits: 'region',
  planUnits: 'region',
  callSheetPaper: 'region',
  directionsApp: 'google',
  sidebarHidden: false,
  profile: EMPTY_PROFILE,
  projectRoles: {},
  projectSelves: {},
  pdfScenePalettes: false,
  companies: [],
  departmentWorkspaces: [],
  customWorkspaces: [],
  tilesOffered: [],
  planLayers: null,
  webPageSections: [...WEB_PAGE_SECTION_NAMES],
  webPageLeaveOutContacts: true,
};

type Reader = Pick<Storage, 'getItem'>;
type Writer = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    // Storage can be blocked (private mode, sandboxing); the app still runs on defaults.
    return undefined;
  }
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'project' || value === 'system' || value === 'light' || value === 'dark';
}

export function loadSettings(storage: Reader | undefined = browserStorage()): Settings {
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, backups: { ...DEFAULT_KEEP }, syncNoted: [] };
    const parsed: unknown = JSON.parse(raw);
    const saved = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const backups = typeof saved.backups === 'object' && saved.backups !== null ? (saved.backups as Record<string, unknown>) : {};
    const themeChosen = saved.themeChosen === true;
    const theme = isThemePreference(saved.theme) && (saved.theme !== 'system' || themeChosen) ? saved.theme : DEFAULT_SETTINGS.theme;
    return {
      theme,
      themeChosen,
      // Each number falls back on its own, so one bad value never costs the other.
      backups: { recent: keepValue(backups.recent, 'recent'), days: keepValue(backups.days, 'days') },
      syncNoted: Array.isArray(saved.syncNoted)
        ? saved.syncNoted.filter((p): p is string => typeof p === 'string').slice(-MAX_SYNC_NOTED)
        : [],
      backupsNextToProject: saved.backupsNextToProject === true,
      // A language this version doesn't have (saved by a newer one, say) reads as the default.
      language: isLocaleId(saved.language) ? saved.language : DEFAULT_LOCALE,
      weekStart: isWeekStartChoice(saved.weekStart) ? saved.weekStart : 'region',
      weatherUnits: isWeatherUnitsChoice(saved.weatherUnits) ? saved.weatherUnits : 'region',
      planUnits: isPlanUnitsChoice(saved.planUnits) ? saved.planUnits : 'region',
      callSheetPaper: isPaperChoice(saved.callSheetPaper) ? saved.callSheetPaper : 'region',
      directionsApp: isDirectionsApp(saved.directionsApp) ? saved.directionsApp : 'google',
      sidebarHidden: saved.sidebarHidden === true,
      profile: profileOf(saved.profile),
      projectRoles: projectRolesOf(saved.projectRoles),
      projectSelves: projectSelvesOf(saved.projectSelves),
      pdfScenePalettes: saved.pdfScenePalettes === true,
      companies: companyProfilesOf(saved.companies),
      departmentWorkspaces: departmentWorkspacesOf(saved.departmentWorkspaces),
      customWorkspaces: customWorkspacesOf(saved.customWorkspaces),
      tilesOffered: Array.isArray(saved.tilesOffered)
        ? [...new Set(saved.tilesOffered.filter((k): k is string => typeof k === 'string'))]
        : [],
      planLayers: planLayerStatesOf(saved.planLayers),
      webPageSections: webPageSectionsOf(saved.webPageSections),
      webPageLeaveOutContacts: saved.webPageLeaveOutContacts !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS, backups: { ...DEFAULT_KEEP }, syncNoted: [] };
  }
}

export function saveSettings(patch: Partial<Settings>, storage: Writer | undefined = browserStorage()): Settings {
  const next = { ...loadSettings(storage), ...patch };
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked store only loses the preference, never the session.
  }
  return next;
}

/**
 * Paper or Dark (6.5.1), one for every plan and one for every board on this computer: a view, never a prop, an op or
 * anything in a project; exports and prints are always on paper. Kept in this computer's storage beside the settings,
 * under a key of its own, read as defensively.
 */
export const CANVAS_VIEW_KEY = 'storiiboard.canvasView';

export const DEFAULT_CANVAS_VIEWS: CanvasViews = { plan: 'paper', board: 'paper' };

export function loadCanvasViews(storage: Reader | undefined = browserStorage()): CanvasViews {
  try {
    const raw = storage?.getItem(CANVAS_VIEW_KEY);
    return raw ? canvasViewsOf(JSON.parse(raw)) : { ...DEFAULT_CANVAS_VIEWS };
  } catch {
    return { ...DEFAULT_CANVAS_VIEWS };
  }
}

export function saveCanvasViews(views: CanvasViews, storage: Writer | undefined = browserStorage()): CanvasViews {
  const next = canvasViewsOf(views);
  try {
    storage?.setItem(CANVAS_VIEW_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked store only loses the view, never the session.
  }
  return next;
}

/**
 * A backup a close was to make that failed (#244 round 4, Kevin, Nov 20): kept on this computer by the project's path
 * (`pathKey`), never in the project file, and said once in the status line the next time that project opens, then
 * forgotten. Under a key of its own beside the settings: a note, not a setting, never in a preset.
 */
export const CLOSE_BACKUP_FAILED_KEY = 'storiiboard.closeBackupFailed';

/** At most this many projects' notes are kept; the oldest goes first. A note's reason, at most this many characters. */
const MAX_CLOSE_NOTES = 20;
const MAX_CLOSE_REASON = 500;

function closeNotesOf(storage: Reader | undefined): [string, string][] {
  try {
    const raw = storage?.getItem(CLOSE_BACKUP_FAILED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is [string, string] => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string')
      : [];
  } catch {
    return [];
  }
}

function saveCloseNotes(notes: [string, string][], storage: Writer | undefined): void {
  try {
    storage?.setItem(CLOSE_BACKUP_FAILED_KEY, JSON.stringify(notes.slice(-MAX_CLOSE_NOTES)));
  } catch {
    // A full or blocked store only loses the note, never the session.
  }
}

/** Keeps why a close's backup of the project at `path` failed, in place of any earlier note for it. */
export function rememberCloseBackupFailure(path: string, reason: string, storage: Writer | undefined = browserStorage()): void {
  const key = pathKey(path);
  saveCloseNotes([...closeNotesOf(storage).filter(([at]) => at !== key), [key, reason.slice(0, MAX_CLOSE_REASON)]], storage);
}

/** The note kept for the project at `path`, or null; taking it forgets it, so it's said once. */
export function takeCloseBackupFailure(path: string, storage: Writer | undefined = browserStorage()): string | null {
  const key = pathKey(path);
  const notes = closeNotesOf(storage);
  const found = notes.find(([at]) => at === key);
  if (!found) return null;
  saveCloseNotes(notes.filter(([at]) => at !== key), storage);
  return found[1];
}

/**
 * Department's copies already described on this computer (D.2): the sheet that says what a copy is shows the first time
 * each one opens here, then never again. By the copy's `copy_id` (a file's `file_id` for a copy whose entry can't be
 * read). Kept under a key of its own beside the settings, as This is me is kept on this computer: bookkeeping, never in a
 * project and never in a preset.
 */
export const COPIES_SEEN_KEY = 'storiiboard.copiesSeen';

/** At most this many copies are remembered; the oldest goes first (one forgotten is only described again). */
export const MAX_COPIES_SEEN = 500;

/** A remembered key: text, at most this long. */
const MAX_COPY_SEEN_KEY = 100;

function copiesSeenOf(storage: Reader | undefined): string[] {
  try {
    const raw = storage?.getItem(COPIES_SEEN_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === 'string' && key !== '' && key.length <= MAX_COPY_SEEN_KEY).slice(-MAX_COPIES_SEEN)
      : [];
  } catch {
    return [];
  }
}

/** Whether the copy with this key has been described on this computer already. */
export function copySeen(key: string, storage: Reader | undefined = browserStorage()): boolean {
  return copiesSeenOf(storage).includes(key);
}

/** Remembers that the copy with this key has been described here, newest last. */
export function rememberCopySeen(key: string, storage: Writer | undefined = browserStorage()): void {
  if (key === '' || key.length > MAX_COPY_SEEN_KEY) return;
  const next = [...copiesSeenOf(storage).filter((k) => k !== key), key].slice(-MAX_COPIES_SEEN);
  try {
    storage?.setItem(COPIES_SEEN_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked store only means the sheet shows again next time, never a lost session.
  }
}

/**
 * Trackpad mode (6.5.3, Kevin, Nov 16), how a canvas reads the wheel on this computer: on, two fingers pan and a pinch
 * zooms; off, the wheel zooms. Kept under a key of its own beside the settings, as the canvas view is: never a prop of a
 * project and never in a preset. Null is never chosen, so the platform's default stays the default until someone picks.
 */
export const TRACKPAD_MODE_KEY = 'storiiboard.trackpadMode';

/** What is kept: true or false once chosen, null before. */
export type TrackpadModeChoice = boolean | null;

/** Anything but a real true or false (a string, a number, junk) reads as never chosen. */
export const trackpadChoiceOf = (value: unknown): TrackpadModeChoice => (value === true || value === false ? value : null);

/** Whether trackpad mode is on: the choice when there is one, else on on a Mac and off elsewhere. The one reader. */
export function trackpadModeOf(choice: unknown, platform: 'mac' | 'windows' | 'other'): boolean {
  return trackpadChoiceOf(choice) ?? platform === 'mac';
}

export function loadTrackpadMode(storage: Reader | undefined = browserStorage()): TrackpadModeChoice {
  try {
    const raw = storage?.getItem(TRACKPAD_MODE_KEY);
    return raw ? trackpadChoiceOf(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Keeps a choice; once made it is always true or false, never back to null. */
export function saveTrackpadMode(on: boolean, storage: Writer | undefined = browserStorage()): boolean {
  try {
    storage?.setItem(TRACKPAD_MODE_KEY, JSON.stringify(on));
  } catch {
    // A full or blocked store only loses the choice, never the session.
  }
  return on;
}

/**
 * The dot grid behind every board and deck (6.5.7a, Kevin, Nov 16), and whether a drag or a resize snaps to it: a view
 * on this computer, as Paper and Dark are, under a key of its own beside the settings. Never in a project, never an op,
 * never printed or exported. Snap is kept as chosen while the grid is off, and acts only while it is on.
 */
export const BOARD_GRID_KEY = 'storiiboard.boardGrid';

export interface BoardGrid {
  boardGrid: boolean;
  boardGridSnap: boolean;
}

export const DEFAULT_BOARD_GRID: BoardGrid = { boardGrid: false, boardGridSnap: false };

/** Only a real true turns either on: a string, a number or junk reads as off, each on its own. */
export function boardGridOf(value: unknown): BoardGrid {
  const saved = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { boardGrid: saved.boardGrid === true, boardGridSnap: saved.boardGridSnap === true };
}

export function loadBoardGrid(storage: Reader | undefined = browserStorage()): BoardGrid {
  try {
    const raw = storage?.getItem(BOARD_GRID_KEY);
    return raw ? boardGridOf(JSON.parse(raw)) : { ...DEFAULT_BOARD_GRID };
  } catch {
    return { ...DEFAULT_BOARD_GRID };
  }
}

export function saveBoardGrid(grid: BoardGrid, storage: Writer | undefined = browserStorage()): BoardGrid {
  const next = boardGridOf(grid);
  try {
    storage?.setItem(BOARD_GRID_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked store only loses the view, never the session.
  }
  return next;
}

/**
 * Projects opened on this computer as a twin of another (D.6b): a backup's copy, a named version's copy, or a Full archive
 * imported. A twin has the project's id and its list of copies, but that list may be older than the project's: until Kevin
 * answers on a project's identity, Update copy… is off in one, so a twin's older count can't write a stale update. Kept by
 * the file's path (`pathKey`) on this computer, never in the project: a twin moved or opened elsewhere isn't known as one.
 */
export const TWINS_KEY = 'storiiboard.twins';

/** At most this many twins are remembered; the oldest goes first. */
export const MAX_TWINS = 500;

/** A remembered path's key: text, at most this long. */
const MAX_TWIN_KEY = 4096;

function twinsOf(storage: Reader | undefined): string[] {
  try {
    const raw = storage?.getItem(TWINS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string' && key !== '' && key.length <= MAX_TWIN_KEY).slice(-MAX_TWINS) : [];
  } catch {
    return [];
  }
}

/** Whether the project at this path was opened here as a twin (a backup's or a version's copy, a Full archive). */
export function isTwin(path: string, storage: Reader | undefined = browserStorage()): boolean {
  return twinsOf(storage).includes(pathKey(path));
}

/** Remembers the project at this path as a twin, newest last. */
export function rememberTwin(path: string, storage: Writer | undefined = browserStorage()): void {
  const key = pathKey(path);
  if (key === '' || key.length > MAX_TWIN_KEY) return;
  try {
    storage?.setItem(TWINS_KEY, JSON.stringify([...twinsOf(storage).filter((k) => k !== key), key].slice(-MAX_TWINS)));
  } catch {
    // A full or blocked store only means Update copy… stays on there; the project's own count still guards the number.
  }
}
