import { withoutContactsDropped } from './assistantView';
import { frameLens } from './cameraGear';
import { frameLocationId } from './location';
import { paletteOf } from './palette';
import { characterName, sceneCharacters } from './person';
import type { Props, SbdRecord } from './record';
import { projectStoryboard, sceneFields, shotFields, type DayNight, type IntExt, type ShotSize } from './storyboard';

// Copy image prompt (7.9, Phase 7 decision 12): one English paragraph built from the frame's data, for an image tool.
// English whatever the app's language, since image tools read it best: so nothing here goes through t(), on purpose.
// A fixed order, each part only when it is known: shot size, lens, movement, INT/EXT and time of day, location,
// characters, action, the scene's palette as colour words and hex, the aspect ratio; then the project's look line.
// It reads names, the action and numbers only: never a contact detail (an address, a phone, an email) or a file name.
// A pure function of the records, so it works with no assistant and offline.

type Records = Readonly<Record<string, SbdRecord>>;

/** The longest look line kept (docs/SBD_FORMAT.md, Project record props): a longer one is cut when read. */
export const MAX_LOOK = 1000;

/** The project's look line (film stock, references, what to avoid), trimmed and cut to 1,000 characters; '' for none. */
export function projectLook(props: Props | undefined): string {
  const look = props?.look;
  if (typeof look !== 'string') return '';
  return Array.from(look.trim()).slice(0, MAX_LOOK).join('').trim();
}

const SIZE_WORDS: Readonly<Record<ShotSize, string>> = {
  EWS: 'extreme wide shot',
  WS: 'wide shot',
  MS: 'medium shot',
  MCU: 'medium close-up',
  CU: 'close-up',
  ECU: 'extreme close-up',
  INSERT: 'insert shot',
};

const INT_EXT_WORDS: Readonly<Record<IntExt, string>> = { INT: 'interior', EXT: 'exterior', 'INT/EXT': 'interior and exterior' };

const DAY_NIGHT_WORDS: Readonly<Record<DayNight, string>> = { DAY: 'day', NIGHT: 'night', DAWN: 'dawn', DUSK: 'dusk', 'MAGIC HOUR': 'magic hour' };

// ---- Colour words ------------------------------------------------------------------------------------------------
//
// A small fixed table, by hue and lightness (HSL of the sRGB hex): a hue's name, a word for how light or dark it is,
// and "muted" for a greyish one. Near-greys (chroma under 0.08) are named by lightness alone. Three hue names change
// with lightness, as people say them: a dark orange or amber is brown, a dark yellow or lime is olive, a light red or
// magenta is pink. The hex always follows, so the word only has to be close.

/** Hue names by the hue they reach up to, in degrees. */
export const HUE_WORDS: readonly (readonly [number, string])[] = [
  [15, 'red'],
  [38, 'orange'],
  [52, 'amber'],
  [68, 'yellow'],
  [90, 'lime'],
  [160, 'green'],
  [200, 'teal'],
  [250, 'blue'],
  [285, 'violet'],
  [330, 'magenta'],
  [361, 'red'],
];

/** Greys by the lightness they reach up to (0 to 1). */
export const NEUTRAL_WORDS: readonly (readonly [number, string])[] = [
  [0.12, 'black'],
  [0.3, 'charcoal'],
  [0.45, 'dark grey'],
  [0.65, 'grey'],
  [0.85, 'light grey'],
  [1.01, 'white'],
];

/** How light a colour is, by the lightness it reaches up to: '' for the middle band, which needs no word. */
export const LIGHTNESS_WORDS: readonly (readonly [number, string])[] = [
  [0.25, 'deep'],
  [0.4, 'dark'],
  [0.7, ''],
  [0.85, 'light'],
  [1.01, 'pale'],
];

const NEUTRAL_CHROMA = 0.08;
const MUTED_SATURATION = 0.3;

const band = (table: readonly (readonly [number, string])[], value: number): string => table.find(([upTo]) => value < upTo)?.[1] ?? '';

/** "deep teal", "amber", "muted light blue", "charcoal": a `#RRGGBB` colour in a few English words; '' if it isn't one. */
export function colourWords(hex: string): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) return '';
  const value = parseInt(match[1], 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  const lightness = (max + min) / 2;
  if (chroma < NEUTRAL_CHROMA) return band(NEUTRAL_WORDS, lightness);
  const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
  const sector = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  const hue = sector * 60;
  let name = band(HUE_WORDS, hue);
  if (lightness < 0.35 && (name === 'orange' || name === 'amber')) name = 'brown';
  else if (lightness < 0.35 && (name === 'yellow' || name === 'lime')) name = 'olive';
  else if (lightness >= 0.7 && (name === 'red' || name === 'magenta')) name = 'pink';
  return [saturation < MUTED_SATURATION ? 'muted' : '', band(LIGHTNESS_WORDS, lightness), name].filter((w) => w !== '').join(' ');
}

// ---- The prompt --------------------------------------------------------------------------------------------------

/** A number as a focal length is written: 35, 24.5. */
const mm = (n: number): string => String(Math.round(n * 10) / 10);

/** Text on one line: line breaks, tabs and runs of spaces as one space. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A part as a sentence: its first letter a capital, ended with a full stop unless it ends a sentence already. */
const sentence = (part: string): string => {
  const capital = part.charAt(0).toUpperCase() + part.slice(1);
  return /[.!?…]["'”’)]*$/.test(capital) ? capital : `${capital}.`;
};

/** The frame's lens: a picked prime's focal length, else the focal length typed; "anamorphic" for a squeezing lens. */
function lensPart(records: Records, shot: SbdRecord): string | null {
  const lens = frameLens(records, shot);
  const range = lens?.fields.range ?? null;
  const focal = range && range.min === range.max ? range.min : shotFields(shot.props).lensMm;
  if (focal === null) return null;
  return lens && lens.fields.squeeze > 1 ? `${mm(focal)} mm anamorphic lens` : `${mm(focal)} mm lens`;
}

/** A location's or a character's name as typed, trimmed; '' when it has none. */
const nameOf = (record: SbdRecord | undefined): string => (record && typeof record.props.name === 'string' ? oneLine(record.props.name) : '');

/**
 * The image prompt for a frame, as one English paragraph; '' when the id names no live frame of this project. A frame
 * with nothing known still has its frame shape, which the project always has.
 */
export function imagePrompt(records: Records, projectId: string, shotId: string): string {
  const shot = records[shotId];
  if (shot?.type !== 'shot' || shot.trashedAt !== null) return '';
  const scene = shot.parentId ? records[shot.parentId] : undefined;
  const sceneOf = scene?.type === 'scene' && scene.trashedAt === null && scene.parentId === projectId ? scene : null;
  if (!sceneOf) return '';
  const fields = shotFields(shot.props);
  const heading = sceneFields(sceneOf.props);
  const parts: string[] = [];
  if (fields.size) parts.push(SIZE_WORDS[fields.size]);
  const lens = lensPart(records, shot);
  if (lens) parts.push(lens);
  // The typed parts go through the assistant view's free-text scrub: the paragraph is made to be pasted into someone
  // else's image tool, so a phone number or an email typed into the action never goes with it. Dropped, never replaced
  // by the assistant's "[contact left out]", which an image tool would read as part of the picture (round 3).
  const move = oneLine(withoutContactsDropped(fields.move));
  if (move) parts.push(`camera move: ${move}`);
  const time = [heading.intExt ? INT_EXT_WORDS[heading.intExt] : '', heading.dayNight ? DAY_NIGHT_WORDS[heading.dayNight] : ''].filter((w) => w !== '');
  if (time.length > 0) parts.push(time.join(', '));
  const locationId = frameLocationId(records, shot);
  const location = locationId ? oneLine(withoutContactsDropped(nameOf(records[locationId]))) : '';
  if (location) parts.push(`location: ${location}`);
  const characters = sceneCharacters(records, sceneOf)
    .map((c) => oneLine(characterName(c)))
    .filter((name) => name !== '');
  if (characters.length > 0) parts.push(`characters: ${characters.join(', ')}`);
  const action = oneLine(withoutContactsDropped(fields.action));
  if (action) parts.push(`action: ${action}`);
  const palette = paletteOf(sceneOf.props)?.colors ?? [];
  const colours = palette.map((c) => [colourWords(c.hex), c.hex].filter((w) => w !== '').join(' '));
  if (colours.length > 0) parts.push(`palette: ${colours.join(', ')}`);
  parts.push(`${projectStoryboard(records[projectId]?.props).aspectRatio} frame`);
  const look = oneLine(projectLook(records[projectId]?.props));
  if (look) parts.push(`look: ${look}`);
  return parts.map(sentence).join(' ');
}
