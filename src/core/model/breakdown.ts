import type { MessageKey } from '../i18n';
import type { JsonValue, Props } from './record';

// A scene's breakdown (7.7, Phase 7 decision 9): five lists of plain lines on the scene record (props, wardrobe,
// vehicles, stunts, VFX), shown and edited in the scene's details, and suggested by an assistant (`suggest_breakdown`).
// A line is text, not a record: "a record per item would be a new record type: not now". docs/SBD_FORMAT.md, Scene
// breakdown, has the rule; this is its one reader.

export const BREAKDOWN_LISTS = ['props', 'wardrobe', 'vehicles', 'stunts', 'vfx'] as const;
export type BreakdownList = (typeof BREAKDOWN_LISTS)[number];

/** Each list's prop on the scene record. */
export const BREAKDOWN_PROP: Readonly<Record<BreakdownList, string>> = {
  props: 'breakdown_props',
  wardrobe: 'breakdown_wardrobe',
  vehicles: 'breakdown_vehicles',
  stunts: 'breakdown_stunts',
  vfx: 'breakdown_vfx',
};

/** Each list's name, as its heading in the scene's details. */
export const BREAKDOWN_LABEL: Readonly<Record<BreakdownList, MessageKey>> = {
  props: 'breakdown.list.props',
  wardrobe: 'breakdown.list.wardrobe',
  vehicles: 'breakdown.list.vehicles',
  stunts: 'breakdown.list.stunts',
  vfx: 'breakdown.list.vfx',
};

/** Longest line, in UTF-16 units (what `.length` counts, and what a change file's reader counts). */
export const MAX_LINE = 200;
/** Most lines one list holds. */
export const MAX_LINES = 200;

/** The list a scene prop is, or null for any other prop. */
export function breakdownListOf(prop: string): BreakdownList | null {
  return BREAKDOWN_LISTS.find((list) => BREAKDOWN_PROP[list] === prop) ?? null;
}

/** A line break of any kind: CR, LF, and the line and paragraph separators U+2028 and U+2029, in a run. */
export const LINE_BREAK = /[\r\n\u{2028}\u{2029}]+/u;

// A lone surrogate (half of a pair with no other half): JSON writes it as `\udxxx`, and it shows as nothing readable.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * A control or format character a line never holds: every `\p{Cc}` and `\p{Cf}` (a bidi override, a zero-width space)
 * except the zero-width non-joiner and joiner (U+200C, U+200D), which Persian, Devanagari and emoji sequences need to
 * read right (7.7 round 3). The joiners by their codes, so no invisible character sits in the source.
 */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/gu;
const JOINERS: ReadonlySet<number> = new Set([0x200c, 0x200d]);
const isJoiner = (char: string): boolean => JOINERS.has(char.charCodeAt(0));
const holdsNotInALine = (text: string): boolean => [...text.matchAll(CONTROL_OR_FORMAT)].some((match) => !isJoiner(match[0]));

/** The joiners, anywhere; and spaces or joiners at either end (round 4: a joiner joins only what is between). */
const ANY_JOINER = /[\u{200C}\u{200D}]/gu;
const ENDS = /^[\s\u{200C}\u{200D}]+|[\s\u{200C}\u{200D}]+$/gu;
const withoutJoiners = (text: string): string => text.replace(ANY_JOINER, '');
/** A line trimmed of spaces and of joiners at its ends: '' for a line of only those. */
export const trimmed = (text: string): string => text.replace(ENDS, '');

/**
 * Whether a stored or sent line is within the rule as written (docs/SBD_FORMAT.md, Scene breakdown): trimmed text (of
 * spaces, and of joiners at its ends) of at most MAX_LINE units, one line, no control or format character but the two
 * joiners (holdsNotInALine), no lone surrogate, and something left once the joiners are taken out (round 4).
 */
export function lineWithinRule(value: JsonValue | undefined): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_LINE &&
    value === trimmed(value) &&
    withoutJoiners(value) !== '' &&
    !holdsNotInALine(value) &&
    !LINE_BREAK.test(value) &&
    !new RegExp(LONE_SURROGATE.source).test(value)
  );
}

/**
 * A line as kept: line breaks become spaces, other control and format characters (the joiners kept, as the rule keeps
 * them) and lone surrogates go, trimmed (spaces, and joiners at the ends), at most MAX_LINE units (never cutting a
 * surrogate pair in two). '' for nothing left, joiners alone included (round 4).
 */
export function cleanLine(text: string): string {
  const kept = trimmed(
    text
      .replace(new RegExp(LINE_BREAK.source, 'gu'), ' ')
      .replace(CONTROL_OR_FORMAT, (char) => (isJoiner(char) ? char : ''))
      .replace(LONE_SURROGATE, ''),
  );
  let out = '';
  for (const char of kept) {
    if (out.length + char.length > MAX_LINE) break;
    out += char;
  }
  const line = trimmed(out);
  return withoutJoiners(line) === '' ? '' : line;
}

/**
 * Two lines are the same when they read the same ignoring case, the spaces around them and the joiners (round 4: a
 * joiner changes how a line is drawn, never which line it is).
 */
export const sameLine = (a: string, b: string): boolean =>
  withoutJoiners(a).trim().toLowerCase() === withoutJoiners(b).trim().toLowerCase();

/** One list as stored: its lines (only the text ones), and whether it can be written (absent, or a list of text). */
export interface StoredLines {
  lines: string[];
  /**
   * False when the prop holds something other than a list, or a list with any entry that isn't text (a newer version's,
   * `{ text, done }` say): never written over, since writing its text lines back would drop the rest.
   */
  writable: boolean;
}

/** A list of a scene's props, as the details show it. Absent is empty. */
export function breakdownLines(props: Props, list: BreakdownList): StoredLines {
  const stored = props[BREAKDOWN_PROP[list]];
  if (stored === undefined || stored === null) return { lines: [], writable: true };
  if (!Array.isArray(stored)) return { lines: [], writable: false };
  const lines = stored.filter((line): line is string => typeof line === 'string');
  return { lines, writable: lines.length === stored.length };
}

/** Whether a stored list can't be read here: something other than a list, or a list with an entry that isn't text. */
export const unreadableLines = (stored: JsonValue | undefined): boolean =>
  stored !== undefined && stored !== null && (!Array.isArray(stored) || stored.some((line) => typeof line !== 'string'));

/** All five lists of a scene, by list. */
export function sceneBreakdown(props: Props): Record<BreakdownList, StoredLines> {
  return Object.fromEntries(BREAKDOWN_LISTS.map((list) => [list, breakdownLines(props, list)])) as Record<BreakdownList, StoredLines>;
}

/**
 * `lines` with `adds` after them: each add cleaned, left out when empty or already there (ignoring case, in the list or
 * earlier in the adds), and only while the list has room (MAX_LINES).
 */
export function withLines(lines: readonly string[], adds: readonly string[]): string[] {
  const out = [...lines];
  for (const add of adds) {
    const line = cleanLine(add);
    if (line === '' || out.length >= MAX_LINES || out.some((kept) => sameLine(kept, line))) continue;
    out.push(line);
  }
  return out;
}
