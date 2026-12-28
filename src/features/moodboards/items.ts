import { t, tn } from '../../core/i18n';
import type { Props, SbdRecord } from '../../core/model/record';
import type { Change } from '../../core/ops/ops';
import { keyAfterKeys, keyBetween } from '../../core/ops/order';
import { atLeastMinimum, MIN_SIZE, normalisedRotation, pasted, tidy } from '../../ui/canvas/placement';
import { sectionContents } from '../../ui/canvas/sections';
import type { CanvasColours, CanvasItem, Geometry, GeometryChange, ReorderMode, SectionLook } from '../../ui/canvas/types';
import { reordered, sortKeysFor } from '../../ui/canvas/zOrder';
import { boxForCrop, cleanCrop, isWhole, MIN_KEPT, WHOLE, type CropRect } from '../../ui/canvas/cropping';
import { INK, PAPER, PAPER_COLOURS, RAISED } from '../../ui/canvas/paperColours';
import { cardUrl, linkLabel } from './links';
import { clipMediaOf, mediaChildOf, mediaCopyChanges, type ClipMedia } from './itemMedia';
import { mediaFields } from '../../core/media/store';
import { videoFields } from '../../core/media/video';
import { connectorsAttachedTo } from './connectorFields';
import { isLiveKind, liveCardData, liveLabel, LIVE_KINDS, projectIdOf, type LiveKind } from './liveCards';
import { DECK_FIELD_LABEL, DEFAULT_PAGE_BACKGROUND, ratioLocked, pageSize, isDeckField, isPageFormat, isPaper, type DeckField, type PageFormat, type PageOrientation } from './pageFormats';

// A board's items (docs/SBD_FORMAT.md, Boards): `board_item` records under their board. 5.0 had one kind, a rectangle;
// 5.1a adds fill and stroke to the shapes (rectangle, ellipse, triangle, diamond), text boxes and sticky notes. Z order
// is the sibling order: the first is at the back, and bringing to the front is a `move` to the last key.

type Records = Readonly<Record<string, SbdRecord>>;

export const SHAPE_KINDS = ['rect', 'ellipse', 'triangle', 'diamond'] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];
/** 5.1b: a picture (with its `media` child), a video card (with its video `media`) and a link card. */
export const MEDIA_KINDS = ['picture', 'video', 'link'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export type ItemKind = ShapeKind | 'text' | 'sticky' | MediaKind | 'section' | LiveKind | 'page' | 'field_card';
const KINDS: readonly string[] = [...SHAPE_KINDS, 'text', 'sticky', ...MEDIA_KINDS, 'section', ...LIVE_KINDS, 'page', 'field_card'];
/** A section (5.3) and a deck's page (5.5) are frames: drawn under the connectors and the items, picked by their tab or edge, upright, and they hold what lies wholly inside them. */
export const isFrameKind = (kind: ItemKind): kind is 'section' | 'page' => kind === 'section' || kind === 'page';

/** A picture, video, live card or page keeps its shape when resized (a page keeps its format's ratio). */
export const keepsRatio = (kind: ItemKind): boolean => kind === 'picture' || kind === 'video' || isLiveKind(kind) || kind === 'page';
/** Text boxes, sticky notes and field cards carry a font, a size and an alignment. */
export const hasTextStyle = (kind: ItemKind): kind is 'text' | 'sticky' | 'field_card' => kind === 'text' || kind === 'sticky' || kind === 'field_card';
export { isLiveKind, type LiveKind };
export const isShapeKind = (kind: ItemKind): kind is ShapeKind => (SHAPE_KINDS as readonly string[]).includes(kind);
export const isMediaKind = (kind: ItemKind): kind is MediaKind => (MEDIA_KINDS as readonly string[]).includes(kind);

export type Align = 'left' | 'center' | 'right';
export const ALIGNS: readonly Align[] = ['left', 'center', 'right'];

/** The six sticky colours, each light enough for ink text to pass AA (4.5:1; tested). Fixed: board content isn't themed. */
export const STICKY_COLOURS = ['#FFE97A', '#FFC9A8', '#FFB8C8', '#BFE8B0', '#B5DDF5', '#D9C8F0'] as const;
/** The six section tints (5.3), light enough for ink to pass AA (4.5:1; tested) and not to be taken for a sticky. Fixed: board content isn't themed. */
export const SECTION_COLOURS = ['#E4E8D2', '#DCE6EE', '#EEDDD2', '#E6DDEE', '#F2E7C9', '#D6EADF'] as const;
/** The ink on a sticky note, whatever the theme (the brand's ink). */
export const STICKY_INK = '#16150F';
// Board content is never themed (M5): the board's own paper, ink and raised surface are fixed, the light theme's, in
// both themes. A text box with no `color` is ink; an unfilled shape is the raised surface with an ink outline.
export const BOARD_PAPER = PAPER;
export const BOARD_INK = INK;
export const BOARD_RAISED = RAISED;
/** The muted ink (the brand's muted text), for a card's second line, fixed like the rest of a board's content. */
export const BOARD_MUTED = '#5E5A52';
/** Truffle, the warning colour (paper text on it), fixed like the rest of a board's content. */
export const BOARD_WARNING = '#A35139';
/** A presentation's stage and its chrome (5.5): black with white marks, whatever the theme, as a screen in a dark room is. */
export const PRESENT_BLACK = '#000000';
export const PRESENT_WHITE = '#FFFFFF';
/** What the canvas draws a board in: fixed, so a board looks the same in light and dark and prints as seen. */
export const BOARD_COLOURS: CanvasColours = PAPER_COLOURS;
/** Swatches for shapes and text: the brand's inks and papers, then a few hues for a board's own use. */
export const SWATCHES: readonly string[] = ['#16150F', '#5E5A52', '#C9C1B1', '#EEE9DF', '#FFFFFF', '#DF5E27', '#FFB162', '#A35139', '#2F6B4F', '#2C5F8A', '#6B4C9A', '#C23B5A'];
export const DEFAULT_FONT_FAMILY = 'Inter Tight';
export const DEFAULT_FONT_SIZE = 24;
export const DEFAULT_STICKY_FONT_SIZE = 20;
/** Konva's line height and the editor's, so the text drawn and the text typed take the same room. */
export const LINE_HEIGHT = 1.2;
/** A sticky note's padding in world units. */
export const STICKY_PADDING = 12;

export interface ItemFields extends Geometry {
  kind: ItemKind;
  /** Shapes: `#RRGGBB`, or null for the board's raised colour (5.0's unfilled rectangle). */
  fill: string | null;
  /** Shapes: `#RRGGBB`, or null for the board's ink outline. */
  stroke: string | null;
  /**
   * A text box's colour (null: the board's ink), or a sticky note's: any `#RRGGBB` from 6.5.7a, one of the six swatches
   * or a colour of its own, the first swatch when none is stored or it isn't a colour.
   */
  color: string | null;
  text: string;
  fontFamily: string;
  fontWeight: number;
  fontItalic: boolean;
  fontSize: number;
  align: Align;
  /** A link card's address (http or https) and the title a person typed for it; '' for none. */
  url: string;
  title: string;
  /** A section's name (5.3); may be empty, and the section then shows "Section". */
  name: string;
  /** The frame a shot card shows, and the scene a scene or palette card shows (5.4); '' for any other kind. */
  shotId: string;
  sceneId: string;
  /** A page's format and, for paper, its orientation, and its background `#RRGGBB` (5.5); defaults for any other kind. */
  format: PageFormat;
  orientation: PageOrientation;
  background: string;
  /** The field a field card shows (5.5); '' for any other kind. */
  field: DeckField | '';
  /** A picture's kept part (6.5.7b), fractions of the picture; null for the whole picture, and for any other kind. */
  crop: CropRect | null;
  /** A picture's border (6.5.7b): on or off, its colour (null: the board's ink) and width in board units. */
  border: boolean;
  borderColor: string | null;
  borderWidth: number;
  /** A picture's credit (Kevin, Dec 12): plain text on one line, read by `cleanCredit`; '' for none, and for any other kind. */
  credit: string;
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** A border's width, board units: 1 to 40, 2 when none is stored or it isn't a number (6.5.7b). */
export const BORDER_WIDTH_MIN = 1;
export const BORDER_WIDTH_MAX = 40;
export const DEFAULT_BORDER_WIDTH = 2;
export const cleanBorderWidth = (value: unknown): number => {
  const n = num(value);
  return n === null ? DEFAULT_BORDER_WIDTH : Math.min(BORDER_WIDTH_MAX, Math.max(BORDER_WIDTH_MIN, n));
};

/** A picture's credit is at most this many characters, counted in code points (docs/SBD_FORMAT.md, "A board picture's credit"). */
export const CREDIT_MAX = 200;

/**
 * A picture's credit as stored and as read: control characters (line ends and tabs among them) and the line and paragraph
 * separators become spaces, runs of spaces one, none at the ends, then cut at 200 code points (never half a surrogate
 * pair). Anything but text is none. It is shown as plain text, never read as a link or markup.
 */
export function cleanCredit(value: unknown): string {
  if (typeof value !== 'string') return '';
  const flat = value.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/ {2,}/g, ' ').replace(/^ +| +$/g, '');
  const points = Array.from(flat);
  return points.length <= CREDIT_MAX ? flat : points.slice(0, CREDIT_MAX).join('').replace(/ +$/, '');
}

/**
 * A picture's stored `crop` (6.5.7b), or null for the whole picture: four numbers, x and y from 0, width and height
 * above 0, x + width and y + height at most 1. Anything else (a missing number, a part past the picture) reads as
 * uncropped, so an odd value never hides the picture.
 */
export function cropOf(value: unknown): CropRect | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const x = num(v.x);
  const y = num(v.y);
  const width = num(v.width);
  const height = num(v.height);
  if (x === null || y === null || width === null || height === null) return null;
  const slack = 1e-9;
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 + slack || y + height > 1 + slack) return null;
  const crop = cleanCrop({ x, y, width, height });
  // Less than 1% of the picture either way (round 2) is no crop a person made: read as the whole picture.
  return isWhole(crop) || crop.width < MIN_KEPT - 1e-9 || crop.height < MIN_KEPT - 1e-9 ? null : crop;
}

/** A colour as stored: `#RRGGBB`, upper case; anything else is nothing. */
export function hexColour(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : null;
}

/** What a person typed into a hex field: with or without the #, three or six digits; null when it isn't a colour. */
export function parseHex(input: string): string | null {
  const text = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(text)) return `#${text.replace(/./g, '$&$&')}`.toUpperCase();
  return hexColour(`#${text}`);
}

/** A font weight as CSS has it, 100 to 900 in steps of 100. */
export const cleanWeight = (value: unknown): number => {
  const n = num(value);
  return n === null ? 400 : Math.min(900, Math.max(100, Math.floor((n + 50) / 100) * 100));
};

export const cleanSize = (value: unknown, fallback: number): number => {
  const n = num(value);
  return n === null || n <= 0 ? fallback : Math.min(1000, Math.max(4, n));
};

/** An item's props, or null when they aren't an item this version knows (a kind from a later version stays in the file, unseen). */
export function itemFields(props: SbdRecord['props']): ItemFields | null {
  const kind = typeof props.kind === 'string' && KINDS.includes(props.kind) ? (props.kind as ItemKind) : null;
  if (kind === null) return null;
  const x = num(props.x);
  const y = num(props.y);
  const width = num(props.width);
  const height = num(props.height);
  if (x === null || y === null || width === null || height === null) return null;
  const sticky = kind === 'sticky';
  const section = kind === 'section';
  const frame = isFrameKind(kind);
  const page = kind === 'page';
  const format = page && isPageFormat(props.format) ? props.format : '16:9';
  return {
    kind,
    x,
    y,
    width: atLeastMinimum(width),
    height: atLeastMinimum(height),
    // A section and a page are always upright.
    rotation: frame ? 0 : (num(props.rotation) ?? 0),
    fill: hexColour(props.fill),
    stroke: hexColour(props.stroke),
    // A sticky takes any colour (6.5.7a); what isn't a colour reads as the first swatch. A section only its six tints.
    color: sticky
      ? (hexColour(props.color) ?? STICKY_COLOURS[0])
      : section
        ? (SECTION_COLOURS.find((c) => c === hexColour(props.color)) ?? SECTION_COLOURS[0])
        : hexColour(props.color),
    text: typeof props.text === 'string' ? props.text : '',
    fontFamily: typeof props.font_family === 'string' && props.font_family.trim() !== '' ? props.font_family : DEFAULT_FONT_FAMILY,
    fontWeight: cleanWeight(props.font_weight),
    fontItalic: props.font_italic === true,
    fontSize: cleanSize(props.font_size, sticky ? DEFAULT_STICKY_FONT_SIZE : DEFAULT_FONT_SIZE),
    align: ALIGNS.find((a) => a === props.align) ?? 'left',
    url: kind === 'link' && typeof props.url === 'string' ? props.url : '',
    title: kind === 'link' && typeof props.title === 'string' ? props.title : '',
    name: frame && typeof props.name === 'string' ? props.name : '',
    shotId: kind === 'shot_card' && typeof props.shot_id === 'string' ? props.shot_id : '',
    sceneId: (kind === 'scene_card' || kind === 'palette_card') && typeof props.scene_id === 'string' ? props.scene_id : '',
    format,
    orientation: page && isPaper(format) && props.orientation === 'landscape' ? 'landscape' : 'portrait',
    background: page ? (hexColour(props.background) ?? DEFAULT_PAGE_BACKGROUND) : '',
    field: kind === 'field_card' && isDeckField(props.field) ? props.field : '',
    crop: kind === 'picture' ? cropOf(props.crop) : null,
    border: kind === 'picture' && props.border === true,
    borderColor: kind === 'picture' ? hexColour(props.border_color) : null,
    borderWidth: kind === 'picture' ? cleanBorderWidth(props.border_width) : DEFAULT_BORDER_WIDTH,
    credit: kind === 'picture' ? cleanCredit(props.credit) : '',
  };
}

/** The board's live items, back to front. */
export function itemsOf(records: Records, boardId: string, withTrashed = false): SbdRecord[] {
  return Object.values(records)
    .filter((r) => r.type === 'board_item' && r.parentId === boardId && (withTrashed || r.trashedAt === null) && itemFields(r.props) !== null)
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
}

/** A sticky colour by its name, in the language in use. */
export function stickyColourName(hex: string): string {
  const names = [t('moodboard.sticky.yellow'), t('moodboard.sticky.peach'), t('moodboard.sticky.pink'), t('moodboard.sticky.green'), t('moodboard.sticky.blue'), t('moodboard.sticky.lilac')];
  const at = STICKY_COLOURS.findIndex((c) => c === hex);
  return names[at] ?? hex;
}

/** A section tint by its name, in the language in use. */
export function sectionColourName(hex: string): string {
  const names = [t('moodboard.section.sage'), t('moodboard.section.blue'), t('moodboard.section.clay'), t('moodboard.section.lilac'), t('moodboard.section.sand'), t('moodboard.section.mint')];
  const at = SECTION_COLOURS.findIndex((c) => c === hex);
  return names[at] ?? hex;
}

/** A text box's position after its height changes: the top edge of the box, as it is turned, stays where it was. */
export function keepTop(g: Geometry, height: number): { x: number; y: number } {
  const turn = (g.rotation * Math.PI) / 180;
  const half = (height - g.height) / 2;
  const cx = g.x + g.width / 2 - Math.sin(turn) * half;
  const cy = g.y + g.height / 2 + Math.cos(turn) * half;
  return { x: tidy(cx - g.width / 2), y: tidy(cy - height / 2) };
}

export const KIND_LABEL: Readonly<Record<ItemKind, () => string>> = {
  rect: () => t('moodboard.item.rect'),
  ellipse: () => t('moodboard.item.ellipse'),
  triangle: () => t('moodboard.item.triangle'),
  diamond: () => t('moodboard.item.diamond'),
  text: () => t('moodboard.item.text'),
  sticky: () => t('moodboard.item.sticky'),
  picture: () => t('moodboard.item.picture'),
  video: () => t('moodboard.item.video'),
  link: () => t('moodboard.item.link'),
  section: () => t('moodboard.item.section'),
  shot_card: () => t('moodboard.item.shot_card'),
  scene_card: () => t('moodboard.item.scene_card'),
  palette_card: () => t('moodboard.item.palette_card'),
  brand_card: () => t('moodboard.item.brand_card'),
  page: () => t('moodboard.item.page'),
  field_card: () => t('moodboard.item.field_card'),
};

export const isTextKind = (kind: ItemKind): kind is 'text' | 'sticky' => kind === 'text' || kind === 'sticky';

/** What a screen reader hears for an item: a card by its own name, "Link: Look book", "Video: A001.MP4", "Picture: IMG_4012.JPG". */
export function announcedAs(records: Records, id: string, fields: ItemFields): string {
  if (isLiveKind(fields.kind)) return liveLabel(liveCardData(records, projectIdOf(records, id), { kind: fields.kind, shotId: fields.shotId, sceneId: fields.sceneId }));
  const named = (key: 'moodboard.announce.picture' | 'moodboard.announce.video' | 'moodboard.announce.link', name: string) => (name.trim() === '' ? KIND_LABEL[fields.kind]() : t(key, { name }));
  if (fields.kind === 'link') return named('moodboard.announce.link', linkLabel(fields.url, fields.title));
  if (fields.kind === 'picture') {
    const media = mediaChildOf(records, id, 'image');
    return named('moodboard.announce.picture', (media ? mediaFields(media.props)?.sourceName : '') ?? '');
  }
  if (fields.kind === 'video') {
    const media = mediaChildOf(records, id, 'video');
    return named('moodboard.announce.video', (media ? videoFields(media.props)?.sourceName : '') ?? '');
  }
  if (fields.kind === 'field_card') return fields.field === '' ? KIND_LABEL.field_card() : t('moodboard.announce.fieldCard', { field: DECK_FIELD_LABEL[fields.field] });
  return KIND_LABEL[fields.kind]();
}

/** A section's name is set in this size, in Inter Tight, above its top left corner (5.3). */
export const SECTION_NAME_SIZE = 16;
export const SECTION_TAB_HEIGHT = 24;

/** Measures a section's name in Inter Tight bold at its size; set by textFit.ts, which has Konva to measure with. */
let nameWidth: ((text: string) => number) | null = null;
export const setNameMeasurer = (measure: ((text: string) => number) | null): void => {
  nameWidth = measure;
};

/** What a section is called where it shows: its name, or "Section" when it has none. */
export const sectionTitle = (name: string): string => (name.trim() === '' ? t('moodboard.item.section') : name);

/** What a page is called where it shows: its number and its name, "3 The look" (just "3" when it has none). */
export const pageTitle = (number: number, name: string): string => `${String(number)} ${name.trim()}`.trim();

/** The name tab above a section's (or a page's) corner, relative to it: as wide as its name needs (an estimate, no wider than the section). */
export function sectionTab(fields: Pick<ItemFields, 'name' | 'width'> & { kind?: ItemKind }, pageNumber = 0): SectionLook['tab'] {
  const title = fields.kind === 'page' ? pageTitle(pageNumber, fields.name) : sectionTitle(fields.name);
  // Measured in the face it is drawn in where the page can (textFit.ts); an estimate where it can't.
  const wanted = Math.ceil((nameWidth?.(title) ?? title.length * SECTION_NAME_SIZE * 0.6) + 16);
  return { x: 0, y: -SECTION_TAB_HEIGHT, width: Math.min(fields.width, Math.max(72, wanted)), height: SECTION_TAB_HEIGHT };
}

/** What the canvas draws, back to front (without drawing: src/features/moodboards/drawing.tsx adds that). */
export function canvasItems(records: Records, boardId: string): CanvasItem[] {
  const live = itemsOf(records, boardId).flatMap((record) => {
    const fields = itemFields(record.props);
    return fields ? [{ id: record.id, ...fields }] : [];
  });
  // A page's number is its place among the deck's pages: the pages' sibling order (5.5).
  const numbers = pageNumbers(live);
  return live.map((fields): CanvasItem => {
    const { id } = fields;
    return {
      id,
      x: fields.x,
      y: fields.y,
      width: fields.width,
      height: fields.height,
      rotation: fields.rotation,
      // A section is announced with its name and how many items it holds (5.3).
      label:
        fields.kind === 'page'
          ? fields.name.trim() === ''
            ? t('moodboard.announce.page', { number: numbers.get(id) ?? 0 })
            : t('moodboard.announce.pageNamed', { number: numbers.get(id) ?? 0, name: fields.name.trim() })
          : fields.kind === 'section'
          ? fields.name.trim() === ''
            ? tn('moodboard.announce.sectionUnnamed', sectionContents(fields, live).length)
            : tn('moodboard.announce.section', sectionContents(fields, live).length, { name: fields.name.trim() })
          : announcedAs(records, id, fields),
      // A page's name is typed on its tab, as a section's is.
      editable: isTextKind(fields.kind) || isFrameKind(fields.kind),
      // A shot or scene card jumps back to the storyboard, a palette card opens its editor, the brand kit's Settings (5.4).
      // A field card opens where its value is edited (5.5).
      openable: fields.kind === 'video' || fields.kind === 'link' || isLiveKind(fields.kind) || fields.kind === 'field_card',
      // A picture, video, live card or page keeps its shape when resized (a page keeps its format's ratio).
      keepRatio: keepsRatio(fields.kind),
      // A sticky, shape or text box can be copied with a connector (5.2).
      quick: isTextKind(fields.kind) || isShapeKind(fields.kind),
      // A picture can be cropped (6.5.7b): its kept part, the whole picture when it has no crop.
      ...(fields.kind === 'picture' ? { crop: fields.crop ?? WHOLE } : {}),
      ...(isFrameKind(fields.kind) ? { section: { tab: sectionTab(fields, numbers.get(id) ?? 0) } } : {}),
    };
  });
}

/** Each live page's number, 1 for the first in the deck's order; `items` runs in the sibling order. */
export function pageNumbers(items: readonly { id: string; kind: ItemKind }[]): Map<string, number> {
  return new Map(items.filter((item) => item.kind === 'page').map((item, i) => [item.id, i + 1]));
}

const geometryProps = (g: Geometry) => ({ x: g.x, y: g.y, width: g.width, height: g.height, rotation: g.rotation });

/**
 * A text box as it is measured: how tall it is for its text, font and width. The page measures with Konva
 * (src/features/moodboards/textFit.ts); tests and anywhere without a canvas use the estimate below.
 */
export interface TextBox {
  text: string;
  fontFamily: string;
  fontWeight: number;
  fontItalic: boolean;
  fontSize: number;
  align: Align;
  width: number;
}
export type MeasureText = (box: TextBox) => number;

/** Without a canvas: an average glyph is about 0.55 of the size wide; lines break at spaces. Never less than one line. */
export const estimateTextHeight: MeasureText = (box) => {
  const perLine = Math.max(1, Math.floor(box.width / (box.fontSize * 0.55)));
  let lines = 0;
  for (const paragraph of box.text.split('\n')) {
    let used = 0;
    let count = 1;
    for (const word of paragraph.split(' ')) {
      const need = word.length + (used > 0 ? 1 : 0);
      if (used + need > perLine && used > 0) {
        count += 1;
        used = word.length;
      } else used += need;
    }
    lines += count;
  }
  return tidy(Math.max(1, lines) * box.fontSize * LINE_HEIGHT);
};

// Every sibling holds a key: the Trash's, the kinds this version doesn't show and the connectors (which sit at the back) too,
// so a new item never ties with one of them.
// Past an odd imported key, after the last one that can be read (6.23).
const keyAfterItems = (records: Records, boardId: string): string =>
  keyAfterKeys(
    Object.values(records)
      .filter((r) => r.type === 'board_item' && r.parentId === boardId)
      .map((r) => r.sortKey),
  );

/** An item to make: its place and kind, and whatever style it begins with (the rest is the kind's default). */
export type ItemSeed = Geometry & { kind: ItemKind } & Partial<Omit<ItemFields, keyof Geometry | 'kind'>>;

/** The props written for a new item: its kind's own, nothing it doesn't use. */
export function propsFor(seed: ItemSeed): Props {
  const props: Props = { kind: seed.kind, ...geometryProps(seed) };
  if (isShapeKind(seed.kind)) {
    if (seed.fill) props.fill = seed.fill;
    if (seed.stroke) props.stroke = seed.stroke;
    return props;
  }
  // A copy of a picture keeps its crop, its border (6.5.7b) and its credit; only what differs from the whole picture, no
  // border and no credit is written.
  if (seed.kind === 'picture') return { ...props, ...pictureLookProps(seed) };
  if (seed.kind === 'video') return props;
  // A live card names its record and nothing else (5.4): what it draws is read from the project each time.
  if (seed.kind === 'shot_card') return { ...props, shot_id: seed.shotId ?? '' };
  if (seed.kind === 'scene_card' || seed.kind === 'palette_card') return { ...props, scene_id: seed.sceneId ?? '' };
  if (seed.kind === 'brand_card') return props;
  if (seed.kind === 'page') {
    // A page is upright, in one of the formats; paper also says which way up. Its contents are worked out, never stored.
    const format = seed.format ?? '16:9';
    props.rotation = 0;
    props.format = format;
    if (isPaper(format)) props.orientation = seed.orientation ?? 'portrait';
    props.name = seed.name ?? '';
    props.background = seed.background ?? DEFAULT_PAGE_BACKGROUND;
    return props;
  }
  if (seed.kind === 'section') {
    props.rotation = 0;
    props.name = seed.name ?? '';
    props.color = seed.color ?? SECTION_COLOURS[0];
    return props;
  }
  if (seed.kind === 'link') {
    props.url = seed.url ?? '';
    if (seed.title) props.title = seed.title;
    return props;
  }
  // A field card's words come from the project (5.5): it stores which field, and the text's style.
  if (seed.kind === 'field_card') props.field = seed.field ? seed.field : 'title';
  else props.text = seed.text ?? '';
  props.font_family = seed.fontFamily ?? DEFAULT_FONT_FAMILY;
  props.font_weight = seed.fontWeight ?? 400;
  props.font_italic = seed.fontItalic ?? false;
  props.font_size = seed.fontSize ?? (seed.kind === 'sticky' ? DEFAULT_STICKY_FONT_SIZE : DEFAULT_FONT_SIZE);
  props.align = seed.align ?? 'left';
  // A sticky's fill is what it stores (6.5.7a): a copy of one in a colour of its own keeps that colour.
  if (seed.kind === 'sticky') props.color = hexColour(seed.color) ?? STICKY_COLOURS[0];
  else if (seed.color) props.color = seed.color;
  return props;
}

/** A picture's crop, border and credit props as stored (6.5.7b): none for the whole picture, a border never set and no credit. */
function pictureLookProps(seed: Partial<Pick<ItemFields, 'crop' | 'border' | 'borderColor' | 'borderWidth' | 'credit'>>): Props {
  const out: Props = {};
  const crop = cropOf(seed.crop);
  if (crop) out.crop = { ...crop };
  if (seed.border === true) out.border = true;
  const colour = hexColour(seed.borderColor);
  if (colour) out.border_color = colour;
  if (seed.borderWidth !== undefined && seed.borderWidth !== DEFAULT_BORDER_WIDTH) out.border_width = cleanBorderWidth(seed.borderWidth);
  const credit = cleanCredit(seed.credit);
  if (credit !== '') out.credit = credit;
  return out;
}

/** Items made at the front, in order, each after the last. A given id is used for the first (an item typed into before it existed). */
export function createItems(records: Records, boardId: string, seeds: readonly ItemSeed[], firstId?: string): { ids: string[]; changes: Change[] } {
  let previous: string | null = null;
  const ids: string[] = [];
  const changes: Change[] = [];
  for (const seed of seeds) {
    const id = ids.length === 0 && firstId ? firstId : crypto.randomUUID();
    const sortKey: string = previous === null ? keyAfterItems(records, boardId) : keyBetween(previous, null);
    previous = sortKey;
    ids.push(id);
    changes.push({ kind: 'create', record: { id, type: 'board_item', parentId: boardId, sortKey, props: propsFor(seed) } });
  }
  return { ids, changes };
}

/** Rectangles made at the front, in order, each after the last. */
export function createRects(records: Records, boardId: string, geometries: readonly Geometry[]): { ids: string[]; changes: Change[] } {
  return createItems(records, boardId, geometries.map((g) => ({ ...g, kind: 'rect' as const })));
}

const boxOf = (fields: ItemFields, width = fields.width, text = fields.text): TextBox => ({
  text,
  fontFamily: fields.fontFamily,
  fontWeight: fields.fontWeight,
  fontItalic: fields.fontItalic,
  fontSize: fields.fontSize,
  align: fields.align,
  width,
});

/**
 * A finished move, resize or rotate: one update per item that changed, all one op group. An item whose props already
 * equal the new ones is left out, so the canvas never writes an empty step. A text box's height follows its text: when
 * its width changed it is worked out again for the new width.
 */
export function geometryChanges(records: Records, changes: readonly GeometryChange[], measure: MeasureText = estimateTextHeight): Change[] {
  return changes.flatMap((c): Change[] => {
    const record = records[c.id];
    if (record?.type !== 'board_item' || record.trashedAt !== null) return [];
    // Against the item as it reads (a missing rotation is 0), so a drag back to where it began writes nothing.
    const now = itemFields(record.props);
    let next = c;
    if (now?.kind === 'text') {
      if (c.width === now.width && c.height !== now.height) {
        // A text box is as tall as its text: stretching it by the top or bottom handle snaps back.
        next = { ...c, x: now.x, y: now.y, height: now.height };
      } else if (c.width !== now.width) {
        const height = Math.max(MIN_SIZE, measure(boxOf(now, c.width)));
        next = { ...c, ...keepTop(c, height), height };
      }
    }
    // A section and a page are always upright.
    if (now && isFrameKind(now.kind)) next = { ...next, rotation: 0 };
    // A page keeps its format's ratio (5.5): the width asked for decides, else the height asked for does.
    if (now?.kind === 'page') {
      const exact = pageSize(now.format, now.orientation);
      next = c.width !== now.width || c.height === now.height ? { ...next, ...ratioLocked(now.format, now.orientation, c.width) } : { ...next, width: tidy((c.height * exact.width) / exact.height), height: c.height };
    }
    const set = geometryProps(next);
    if (now && Object.entries(set).every(([key, value]) => now[key as keyof typeof now] === value)) return [];
    return [{ kind: 'update', id: c.id, set }];
  });
}

/** A size or rotation typed in the properties strip (S5.1). */
export interface TypedGeometry {
  width?: number;
  height?: number;
  rotation?: number;
}

/** The size a typed width or height gives: an item that keeps its shape brings its other side along. */
function typedSize(now: ItemFields, patch: TypedGeometry): { width: number; height: number } {
  let width = patch.width ?? now.width;
  let height = patch.height ?? now.height;
  if (keepsRatio(now.kind) && now.width > 0 && now.height > 0) {
    if (patch.width !== undefined) height = (width * now.height) / now.width;
    else if (patch.height !== undefined) width = (height * now.width) / now.height;
  }
  return { width: tidy(width), height: tidy(height) };
}

/**
 * The side a shape-keeping item's typed size would bring under the least an item can be, when the side typed is itself
 * big enough: the refusal then names that side, as "not a size" would puzzle someone who typed 10.
 */
export function derivedSideTooSmall(now: ItemFields, patch: TypedGeometry): 'width' | 'height' | null {
  if (!keepsRatio(now.kind)) return null;
  const typed = patch.width ?? patch.height;
  if (typed === undefined || !Number.isFinite(typed) || typed < MIN_SIZE) return null;
  const { width, height } = typedSize(now, patch);
  if (patch.width !== undefined) return height < MIN_SIZE ? 'height' : null;
  return width < MIN_SIZE ? 'width' : null;
}

/**
 * One item's size or rotation as typed in the properties strip (S5.1), as the box a finished resize or turn hands
 * `geometryChanges`: its middle stays where it is, and an item that keeps its shape when its handles resize it keeps it
 * here too. Null when the id isn't a live item, or a size is under the least an item can be.
 */
export function typedGeometry(records: Records, id: string, patch: TypedGeometry): GeometryChange | null {
  const record = records[id];
  const now = record?.type === 'board_item' && record.trashedAt === null ? itemFields(record.props) : null;
  if (!now) return null;
  for (const size of [patch.width, patch.height]) {
    if (size !== undefined && (!Number.isFinite(size) || size < MIN_SIZE)) return null;
  }
  if (patch.rotation !== undefined && !Number.isFinite(patch.rotation)) return null;
  const { width, height } = typedSize(now, patch);
  if (width < MIN_SIZE || height < MIN_SIZE) return null;
  const cx = now.x + now.width / 2;
  const cy = now.y + now.height / 2;
  const rotation = patch.rotation === undefined ? now.rotation : normalisedRotation(patch.rotation);
  return { id, x: tidy(cx - width / 2), y: tidy(cy - height / 2), width, height, rotation };
}

/**
 * A nudge: a distance, added to each item as it is when the edit is written, so two quick presses make 2 units, not the
 * same 1 twice.
 */
export function nudgeChanges(records: Records, ids: readonly string[], dx: number, dy: number): Change[] {
  return ids.flatMap((id): Change[] => {
    const fields = records[id]?.type === 'board_item' && records[id].trashedAt === null ? itemFields(records[id].props) : null;
    if (!fields) return [];
    return geometryChanges(records, [{ id, ...fields, x: tidy(fields.x + dx), y: tidy(fields.y + dy) }]);
  });
}

/**
 * A reorder of the selected items: `move`s for them alone, to keys that give the new order. Sections are drawn under
 * everything else (5.3), so they are reordered among sections only, and the other items among themselves: a section sent
 * to the front is the front of the sections.
 */
export function reorderChanges(records: Records, boardId: string, selected: readonly string[], mode: ReorderMode): Change[] {
  const live = itemsOf(records, boardId);
  // A page's place is the deck's page order (5.5), changed in the Pages panel: the order commands leave pages alone.
  const sections = live.filter((r) => itemFields(r.props)?.kind === 'section').map((r) => r.id);
  const others = live.filter((r) => itemFields(r.props)?.kind !== 'section' && itemFields(r.props)?.kind !== 'page').map((r) => r.id);
  let now = records;
  const out: Change[] = [];
  for (const ids of [sections, others]) {
    const chosen = new Set(selected.filter((id) => ids.includes(id)));
    if (chosen.size === 0) continue;
    const moves = reorderAmong(now, boardId, ids, chosen, mode);
    out.push(...moves);
    // The second group is worked out against the keys the first one gave.
    now = { ...now, ...Object.fromEntries(moves.flatMap((m) => (m.kind === 'move' && now[m.id] ? [[m.id, { ...(now[m.id] as SbdRecord), sortKey: m.sortKey }]] : []))) };
  }
  return out;
}

/** One group of items (back to front) reordered: the chosen ones among them go forward, backward, to the front or to the back. */
function reorderAmong(records: Records, boardId: string, liveIds: readonly string[], chosen: ReadonlySet<string>, mode: ReorderMode): Change[] {
  const nextLive = reordered(liveIds, chosen, mode);
  // Already where it was asked to go among the items that show: nothing to write, whatever the Trash holds.
  if (nextLive.every((id, i) => id === liveIds[i])) return [];
  // Every sibling holds a key, the Trash's and the kinds this version doesn't show too: they never move, and a new key
  // is made between them, or it could equal one of theirs and tie when they come back.
  const all = Object.values(records)
    .filter((r) => r.type === 'board_item' && r.parentId === boardId)
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
    .map((r) => r.id);
  const fixed = all.filter((id) => !chosen.has(id));
  let after: string[];
  if (mode === 'front') after = [...fixed, ...nextLive.filter((id) => chosen.has(id))];
  else if (mode === 'back') after = [...nextLive.filter((id) => chosen.has(id)), ...fixed];
  else {
    after = [...fixed];
    // Each moved item goes right after the item before it in the new live order.
    nextLive.forEach((id, i) => {
      if (!chosen.has(id)) return;
      const before = nextLive[i - 1];
      after.splice(before === undefined ? 0 : after.indexOf(before) + 1, 0, id);
    });
  }
  const keys = sortKeysFor(all, after, new Map(all.map((id) => [id, records[id]?.sortKey ?? ''])), chosen);
  return [...keys].map(([id, sortKey]): Change => ({ kind: 'move', id, parentId: boardId, sortKey }));
}

/** The items to the Trash, in one group, and the connectors attached to them with them (5.2). */
export function trashItemsChanges(records: Records, ids: readonly string[]): Change[] {
  const live = ids.filter((id) => records[id]?.type === 'board_item' && records[id].trashedAt === null);
  const also = connectorsAttachedTo(records, live).filter((r) => !live.includes(r.id));
  return [...live, ...also.map((r) => r.id)].map((id): Change => ({ kind: 'trash', id }));
}

/** What Copy keeps: the selected items, kind, geometry and style, back to front; a picture or video card's media too. */
export type ClipItem = ItemFields & { media: ClipMedia | null };

export function clipOf(records: Records, boardId: string, selected: readonly string[]): ClipItem[] {
  return itemsOf(records, boardId).flatMap((record) => {
    const fields = selected.includes(record.id) ? itemFields(record.props) : null;
    if (!fields) return [];
    return [{ ...fields, media: fields.kind === 'picture' || fields.kind === 'video' ? clipMediaOf(records, record.id, fields.kind) : null }];
  });
}

/**
 * Pasted at the pointer or offset 16 units from the originals, at the front. A picture or video card gets a new media
 * record naming the same stored file (no second copy of the bytes).
 */
export function pasteChanges(
  records: Records,
  boardId: string,
  clip: readonly ClipItem[],
  at: { x: number; y: number } | null,
): { ids: string[]; changes: Change[]; videos: { from: string; to: string }[] } {
  const placed = pasted(clip, at);
  const made = createItems(records, boardId, placed);
  const videos: { from: string; to: string }[] = [];
  const changes = made.changes.flatMap((change, i) => {
    const media = placed[i]?.media;
    const id = made.ids[i];
    if (!media || !id) return [change];
    const copied = mediaCopyChanges(id, media);
    if (copied.video) videos.push(copied.video);
    return [change, ...copied.changes];
  });
  return { ids: made.ids, changes, videos };
}

/** A property change from the properties strip: what each kind takes of it is decided in `styleChanges`. */
export interface StylePatch {
  /** Shapes. */
  fill?: string;
  stroke?: string;
  /** Text boxes. */
  textColor?: string;
  /** Sticky notes. */
  stickyColor?: string;
  /** Sections (5.3): one of the six tints. */
  sectionColor?: string;
  /** Pages (5.5): the page's background, `#RRGGBB`. */
  pageBackground?: string;
  /** Text boxes and sticky notes. */
  fontFamily?: string;
  fontWeight?: number;
  fontItalic?: boolean;
  fontSize?: number;
  align?: Align;
}

/**
 * A style change on several items: one update per item that has something to change, all one op group. Shapes take
 * fill and stroke; text boxes the text colour; stickies their colour; both the font and alignment. A text box whose
 * font or size changed gets its height worked out again.
 */
export function styleChanges(records: Records, ids: readonly string[], patch: StylePatch, measure: MeasureText = estimateTextHeight): Change[] {
  return ids.flatMap((id): Change[] => {
    const record = records[id];
    const now = record?.type === 'board_item' && record.trashedAt === null ? itemFields(record.props) : null;
    // Pictures, video cards and links have no style to set here (a link's words are linkChanges); nor have live cards.
    if (!now || isMediaKind(now.kind) || isLiveKind(now.kind)) return [];
    const wanted: Record<string, string | number | boolean | undefined> = {};
    if (isShapeKind(now.kind)) {
      wanted.fill = patch.fill;
      wanted.stroke = patch.stroke;
    } else if (now.kind === 'section') {
      // Only the six tints are sections' colours.
      wanted.color = SECTION_COLOURS.find((c) => c === patch.sectionColor);
    } else if (now.kind === 'page') {
      // A page's background (5.5): board content, never themed.
      wanted.background = hexColour(patch.pageBackground) ?? undefined;
    } else {
      // A sticky takes any `#RRGGBB` (6.5.7a): one of its six swatches or a colour of its own.
      wanted.color = now.kind === 'sticky' ? (hexColour(patch.stickyColor) ?? undefined) : patch.textColor;
      wanted.font_family = patch.fontFamily;
      wanted.font_weight = patch.fontWeight;
      wanted.font_italic = patch.fontItalic;
      wanted.font_size = patch.fontSize === undefined ? undefined : cleanSize(patch.fontSize, now.fontSize);
      wanted.align = patch.align;
    }
    const current: Record<string, unknown> = {
      fill: now.fill,
      stroke: now.stroke,
      color: now.color,
      font_family: now.fontFamily,
      font_weight: now.fontWeight,
      font_italic: now.fontItalic,
      font_size: now.fontSize,
      align: now.align,
      background: now.background,
    };
    const set: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(wanted)) {
      if (value !== undefined && current[key] !== value) set[key] = value;
    }
    if (Object.keys(set).length === 0) return [];
    if (now.kind === 'text' && ('font_family' in set || 'font_weight' in set || 'font_italic' in set || 'font_size' in set)) {
      const after: ItemFields = {
        ...now,
        fontFamily: typeof set.font_family === 'string' ? set.font_family : now.fontFamily,
        fontWeight: typeof set.font_weight === 'number' ? set.font_weight : now.fontWeight,
        fontItalic: typeof set.font_italic === 'boolean' ? set.font_italic : now.fontItalic,
        fontSize: typeof set.font_size === 'number' ? set.font_size : now.fontSize,
      };
      const height = Math.max(MIN_SIZE, measure(boxOf(after)));
      if (height !== now.height) Object.assign(set, { height, ...keepTop(now, height) });
    }
    return [{ kind: 'update', id, set }];
  });
}

/** Editing in place ended on an item that exists: its text (and a text box's height with it), if either changed. */
export function textEditChanges(records: Records, id: string, text: string, measure: MeasureText = estimateTextHeight): Change[] {
  const record = records[id];
  const now = record?.type === 'board_item' && record.trashedAt === null ? itemFields(record.props) : null;
  // A section's or a page's name is one line: line breaks typed into it become spaces.
  if (now && isFrameKind(now.kind)) {
    const name = text.replace(/\s*\n\s*/g, ' ');
    return name === now.name ? [] : [{ kind: 'update', id, set: { name } }];
  }
  if (!now || !isTextKind(now.kind)) return [];
  const set: Record<string, string | number> = {};
  if (text !== now.text) set.text = text;
  if (now.kind === 'text') {
    const height = Math.max(MIN_SIZE, measure(boxOf(now, now.width, text)));
    if (height !== now.height) Object.assign(set, { height, ...keepTop(now, height) });
  }
  return Object.keys(set).length === 0 ? [] : [{ kind: 'update', id, set }];
}

/** A link card's address and title, edited in the properties strip: only what changed. The address must be an http(s) one. */
export function linkChanges(records: Records, id: string, patch: { url?: string; title?: string }): Change[] {
  const record = records[id];
  const now = record?.type === 'board_item' && record.trashedAt === null ? itemFields(record.props) : null;
  if (now?.kind !== 'link') return [];
  const set: Record<string, string> = {};
  const url = patch.url === undefined ? undefined : cardUrl(patch.url);
  // An address that isn't http or https is never written.
  if (patch.url !== undefined && url === null) return [];
  if (url !== undefined && url !== null && url !== now.url) set.url = url;
  const unset: string[] = [];
  if (patch.title !== undefined && patch.title !== now.title) {
    if (patch.title === '') unset.push('title');
    else set.title = patch.title;
  }
  if (Object.keys(set).length === 0 && unset.length === 0) return [];
  return [{ kind: 'update', id, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset.length > 0 ? { unset } : {}) }];
}

/** A new text box or sticky note with what was typed in it: a text box's height is its text's. */
export function seedWithText(seed: ItemSeed, text: string, measure: MeasureText = estimateTextHeight): ItemSeed {
  if (seed.kind !== 'text') return { ...seed, text };
  const fields = itemFields(propsFor({ ...seed, text }));
  return { ...seed, text, height: fields ? Math.max(MIN_SIZE, measure(boxOf(fields))) : seed.height };
}

/** The live picture item a crop or border edit is for, as it reads; null for anything else. */
function pictureNow(records: Records, id: string): ItemFields | null {
  const record = records[id];
  const now = record?.type === 'board_item' && record.trashedAt === null ? itemFields(record.props) : null;
  return now?.kind === 'picture' ? now : null;
}

const sameGeometry = (a: Geometry, b: Geometry): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.rotation === b.rotation;
const sameCrop = (a: CropRect | null, b: CropRect | null): boolean => (a === null || b === null ? a === b : a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

/**
 * A picture's box and kept part together (6.5.7b: a crop drag, typed crop fields, Reset crop), in one update so one undo
 * restores both. The whole picture is written as no `crop` at all. Nothing when neither changed.
 */
export function cropChanges(records: Records, id: string, geometry: Geometry, crop: CropRect): Change[] {
  const now = pictureNow(records, id);
  if (!now) return [];
  const next = cropOf(crop);
  // A crop the reader would refuse (under 1% of the picture, round 2) is never written, nor taken as the whole picture.
  if (next === null && !isWhole(cleanCrop(crop))) return [];
  const box = { x: tidy(geometry.x), y: tidy(geometry.y), width: Math.max(MIN_SIZE, tidy(geometry.width)), height: Math.max(MIN_SIZE, tidy(geometry.height)), rotation: now.rotation };
  if (sameGeometry(now, box) && sameCrop(now.crop, next)) return [];
  return [{ kind: 'update', id, set: { ...geometryProps(box), ...(next ? { crop: { ...next } } : {}) }, ...(next ? {} : { unset: ['crop'] }) }];
}

/** Reset crop (6.5.7b): the whole picture, its box grown back round it so the part that showed stays where it was. */
export function resetCropChanges(records: Records, id: string): Change[] {
  const now = pictureNow(records, id);
  if (!now?.crop) return [];
  return cropChanges(records, id, boxForCrop(now, now.crop, WHOLE), WHOLE);
}

/** A crop as its four fields show it (6.5.7b): how much is cut off the left, top, right and bottom, in percent. */
export interface CropEdges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const percent = (fraction: number): number => Math.round(fraction * 10000) / 100;

export function cropEdgesOf(crop: CropRect | null): CropEdges {
  const c = crop ?? WHOLE;
  return { left: percent(c.x), top: percent(c.y), right: percent(1 - c.x - c.width), bottom: percent(1 - c.y - c.height) };
}

/**
 * One crop field typed (6.5.7b): that side cut by its percent, the others as they are, the picture where it is on the
 * board. Refused (nothing) for a number outside 0 to 100, or a cut that would leave less than the least size a side.
 */
export function cropEdgeChanges(records: Records, id: string, edge: keyof CropEdges, value: number): Change[] {
  const now = pictureNow(records, id);
  if (!now || !Number.isFinite(value) || value < 0 || value > 100) return [];
  const crop = now.crop ?? WHOLE;
  // From the stored fractions (round 2), so the other three sides stay exactly where they are, never moved to their
  // rounded percents.
  const v = value / 100;
  const next =
    edge === 'left'
      ? { ...crop, x: v, width: crop.x + crop.width - v }
      : edge === 'right'
        ? { ...crop, width: 1 - v - crop.x }
        : edge === 'top'
          ? { ...crop, y: v, height: crop.y + crop.height - v }
          : { ...crop, height: 1 - v - crop.y };
  // The least size a side, as the picture is drawn now (its pixels' size on the board), and at least 1% of the picture.
  const fullWidth = now.width / crop.width;
  const fullHeight = now.height / crop.height;
  if (next.width * fullWidth < MIN_SIZE || next.height * fullHeight < MIN_SIZE || next.width < MIN_KEPT || next.height < MIN_KEPT) return [];
  const clean = cleanCrop(next);
  return cropChanges(records, id, boxForCrop(now, crop, clean), clean);
}

/**
 * A border change from the picture's fields (6.5.7b): on or off, a colour (null: back to the default, the board's ink,
 * by taking `border_color` off), a width (1 to 40); one update, only what changed.
 */
export function borderChanges(records: Records, id: string, patch: { border?: boolean; color?: string | null; width?: number }): Change[] {
  const now = pictureNow(records, id);
  if (!now) return [];
  const set: Props = {};
  const unset: string[] = [];
  if (patch.border !== undefined && patch.border !== now.border) set.border = patch.border;
  if (patch.color === null) {
    if (records[id]?.props.border_color !== undefined) unset.push('border_color');
  } else {
    const colour = patch.color === undefined ? null : hexColour(patch.color);
    if (colour !== null && colour !== now.borderColor) set.border_color = colour;
  }
  if (patch.width !== undefined && Number.isFinite(patch.width)) {
    const width = cleanBorderWidth(Math.round(patch.width * 100) / 100);
    if (width !== now.borderWidth) set.border_width = width;
  }
  if (Object.keys(set).length === 0 && unset.length === 0) return [];
  return [{ kind: 'update', id, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset.length > 0 ? { unset } : {}) }];
}

/**
 * A picture's credit typed in the properties strip: cleaned by `cleanCredit`, one update; emptied, `credit` is taken off
 * the record; nothing when it reads as it does now.
 */
export function creditChanges(records: Records, id: string, text: string): Change[] {
  const now = pictureNow(records, id);
  if (!now) return [];
  const credit = cleanCredit(text);
  if (credit === now.credit) return [];
  return credit === '' ? [{ kind: 'update', id, unset: ['credit'] }] : [{ kind: 'update', id, set: { credit } }];
}
