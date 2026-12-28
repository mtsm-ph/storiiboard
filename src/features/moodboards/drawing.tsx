import type { ReactNode } from 'react';
import { Ellipse, Group, Line, Rect, Text } from 'react-konva';
import { t } from '../../core/i18n';
import { inkOn, isDark, mutedIn, wordsOn } from '../../ui/canvas/canvasPalette';
import { hitsPoint } from '../../ui/canvas/hitTest';
import { sectionContents } from '../../ui/canvas/sections';
import { isAttached, type CanvasItem, type CanvasLink, type DrawContext, type LinkEnd } from '../../ui/canvas/types';
import type { CardInfo } from './cards';
import { cssFamily, fontsStore } from './fonts';
import { isFrameKind, isShapeKind, isTextKind, BOARD_COLOURS, BOARD_INK, BOARD_MUTED, BOARD_PAPER, BOARD_WARNING, pageTitle, DEFAULT_FONT_FAMILY, LINE_HEIGHT, SECTION_COLOURS, SECTION_NAME_SIZE, SECTION_TAB_HEIGHT, sectionTitle, STICKY_COLOURS, STICKY_PADDING, type ItemFields } from './items';
import { linkLabel } from './links';
import { PictureNode } from './PictureNode';
import { DECK_FIELD_LABEL } from './pageFormats';
import type { FieldValue } from './deckFields';
import { drawLive } from './liveDraw';
import { isLiveKind, type LiveCardData } from './liveCards';
import { fontStyleOf, measureCreditLine, measureText } from './textFit';

// How each kind of board item is drawn, in its own box (0 to width by 0 to height). Colours a person gave an item are
// drawn as stored: board content is never themed. What was never given one reads as the board's own defaults, which the
// canvas passes in as fixed colours (ink text and outlines, the raised surface for an unfilled shape) on the board's
// fixed paper, in light and dark alike; the sticky colours are fixed too, with ink text on them. The board's own Dark
// view (6.5.1) is another palette passed in the same way: what reads the context's colours follows it, a colour of the
// item's own never does.

const STROKE = 1.5;

function shape(fields: ItemFields, { width, height, colours }: DrawContext): ReactNode {
  const common = { fill: fields.fill ?? colours.raised, stroke: fields.stroke ?? colours.ink, strokeWidth: STROKE, strokeScaleEnabled: false };
  switch (fields.kind) {
    case 'ellipse':
      return <Ellipse x={width / 2} y={height / 2} radiusX={width / 2} radiusY={height / 2} {...common} />;
    case 'triangle':
      return <Line points={[width / 2, 0, width, height, 0, height]} closed {...common} />;
    case 'diamond':
      return <Line points={[width / 2, 0, width, height / 2, width / 2, height, 0, height / 2]} closed {...common} />;
    default:
      return <Rect width={width} height={height} {...common} />;
  }
}

/** The text of a box or a sticky note, in the font it asks for, or Inter Tight where this computer lacks it. */
function words(fields: ItemFields, size: { width: number; height?: number }, fill: string, padding: number): ReactNode {
  return (
    <Text
      text={fields.text}
      width={size.width}
      {...(size.height === undefined ? {} : { height: size.height })}
      padding={padding}
      fontFamily={cssFamily(fields.fontFamily, fontsStore.getState(), { weight: fields.fontWeight, italic: fields.fontItalic })}
      fontStyle={fontStyleOf(fields.fontWeight, fields.fontItalic)}
      fontSize={fields.fontSize}
      lineHeight={LINE_HEIGHT}
      align={fields.align}
      fill={fill}
      listening={false}
    />
  );
}

const MONO = '"JetBrains Mono", monospace';

/** A picture: the stored picture in its box, the thumbnail or the full size by how large it is drawn. */
function picture(id: string, fields: ItemFields, card: CardInfo | null, context: DrawContext, fontsVersion: number): ReactNode {
  // Its kept part (6.5.7b): a crop drag's live one while it lasts, else its own.
  const crop = context.crop ?? fields.crop;
  // Past the box during a crop drag (round 2): the part being cut, dimmed, and no border.
  if (context.cutAway === true) return <PictureNode id={id} sha256={card?.sha256 ?? null} width={context.width} height={context.height} zoom={context.zoom} inView={context.inView} colours={context.colours} crop={crop} cutAway />;
  const look = pictureBorder(fields, context.width, context.height);
  return (
    <>
      <PictureNode id={id} sha256={card?.sha256 ?? null} width={context.width} height={context.height} zoom={context.zoom} inView={context.inView} colours={context.colours} crop={crop} />
      {/* The border (6.5.7b) on the box's edge, inside it, in board units, so it turns and scales with the picture and prints
          as drawn. No colour of its own: the ink of what it sits on, which the Dark view makes light. */}
      {look && <Rect x={look.x} y={look.y} width={look.width} height={look.height} stroke={fields.borderColor ?? context.colours.ink} strokeWidth={look.strokeWidth} listening={false} />}
      {fields.credit !== '' && <Group key={fontsVersion}>{creditLine(fields.credit, context.width, context.height, look?.strokeWidth ?? 0)}</Group>}
    </>
  );
}

/** A picture's credit (Kevin, Dec 12) is set at this size in board units (about 7 pt on a printed 16:9 page)… */
export const CREDIT_SIZE = 14;
/** …and smaller only where its words need it to leave the picture in view, never under this. */
export const CREDIT_MIN_SIZE = 6;
const CREDIT_PAD_X = 0.4;
const CREDIT_PAD_Y = 0.2;
const ELLIPSIS = '\u2026';

/** Where a picture's credit is drawn: its strip (in the picture's box), the lines on it, right-aligned, and their size. */
export interface CreditBox {
  x: number;
  y: number;
  width: number;
  height: number;
  size: number;
  /** The strip's padding round the words. */
  padX: number;
  padY: number;
  lines: string[];
}

/**
 * A picture's credit laid out in its box (Kevin, Dec 12): at the lower right, inside the border (`inset`, its stroke) when
 * there is one, on a strip just as wide as the widest line, so the picture stays in view. The words decide the size: the
 * first of 14, 13 … 6 board units at which they wrap at spaces to the box's width, no word broken at its characters, in a
 * strip at most a third of the box's height. Where none does, 6: the lines that fit in that third (a word too wide broken
 * at its characters), the last ending in an ellipsis when words are left over; always one line where one at 6 fits in the
 * box, even past the third. Null when there is nothing to draw or not even that fits. `measure` is a line's width at a
 * size; each line is measured once per size, and the words are wrapped at most nine times.
 */
export function creditBox(text: string, width: number, height: number, inset: number, measure: (line: string, size: number) => number): CreditBox | null {
  const words = text.trim();
  const roomX = width - 2 * inset;
  const roomY = height - 2 * inset;
  if (words === '' || !(roomX > 0) || !(roomY > 0)) return null;
  const third = roomY / 3;
  const measured = new Map<string, number>();
  const widthOf = (line: string, size: number): number => {
    const key = `${String(size)}|${line}`;
    const known = measured.get(key);
    if (known !== undefined) return known;
    const found = measure(line, size);
    measured.set(key, found);
    return found;
  };
  const stripHeight = (lines: number, size: number) => lines * size * LINE_HEIGHT + 2 * size * CREDIT_PAD_Y;
  const laidOut = (size: number, lines: string[]): CreditBox => {
    const padX = size * CREDIT_PAD_X;
    const padY = size * CREDIT_PAD_Y;
    const widest = Math.max(...lines.map((line) => widthOf(line, size)));
    const stripWidth = Math.min(roomX, widest + 2 * padX);
    const tall = stripHeight(lines.length, size);
    return { x: width - inset - stripWidth, y: height - inset - tall, width: stripWidth, height: tall, size, padX, padY, lines };
  };
  for (let size = CREDIT_SIZE; size > CREDIT_MIN_SIZE; size -= 1) {
    const lineRoom = roomX - 2 * size * CREDIT_PAD_X;
    if (lineRoom <= 0) continue;
    const wrapped = wrapCredit(words, (line) => widthOf(line, size) <= lineRoom + 1e-9, false);
    if (wrapped && stripHeight(wrapped.length, size) <= third + 1e-9) return laidOut(size, wrapped);
  }
  // At the smallest size: what fits in the third, a word broken where it must be, and at least one line.
  const size = CREDIT_MIN_SIZE;
  const lineRoom = roomX - 2 * size * CREDIT_PAD_X;
  if (stripHeight(1, size) > roomY + 1e-9 || widthOf(ELLIPSIS, size) > lineRoom) return null;
  const fits = (line: string) => widthOf(line, size) <= lineRoom + 1e-9;
  // Null here: one character alone is wider than the line, and would be drawn past the strip and the picture.
  const lines = wrapCredit(words, fits, true);
  if (!lines) return null;
  const most = Math.max(1, Math.floor((third - 2 * size * CREDIT_PAD_Y) / (size * LINE_HEIGHT) + 1e-9));
  const shown = lines.length > most ? [...lines.slice(0, most - 1), withEllipsis(lines.slice(most - 1).join(' '), fits)] : lines;
  return laidOut(size, shown);
}

// A character as a person sees it: an accent stays on its letter, a flag or a family emoji whole.
const segmenter = new Intl.Segmenter();
const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), (part) => part.segment);

/**
 * The words in lines that fit, broken at spaces. A word too wide for a line is broken at its characters (graphemes)
 * when `breakWords` is on; else there is no layout (null), and the next size down is tried. Null too when one character
 * alone is wider than a line: no line is ever wider than its room.
 */
function wrapCredit(text: string, fits: (line: string) => boolean, breakWords: boolean): string[] | null {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const joined = line === '' ? word : `${line} ${word}`;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line !== '') lines.push(line);
    if (fits(word)) {
      line = word;
      continue;
    }
    if (!breakWords) return null;
    let part = '';
    for (const character of graphemes(word)) {
      if (part !== '' && !fits(part + character)) {
        lines.push(part);
        part = '';
      }
      if (part === '' && !fits(character)) return null;
      part += character;
    }
    line = part;
  }
  if (line !== '') lines.push(line);
  return lines;
}

/**
 * The longest start of `text` that fits with an ellipsis after it (graphemes), found by halving: a longer start is never
 * narrower in practice, and stepping down from what halving found still gives a line that fits in a font where it is.
 */
function withEllipsis(text: string, fits: (line: string) => boolean): string {
  const characters = graphemes(text);
  const cut = (n: number) => `${characters.slice(0, n).join('').replace(/ +$/, '')}${ELLIPSIS}`;
  let low = 0;
  let high = characters.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(cut(middle))) low = middle;
    else high = middle - 1;
  }
  for (let n = low; n > 0; n -= 1) if (fits(cut(n))) return cut(n);
  return ELLIPSIS;
}

// Laid out once per text, box and fonts' version: a picture is drawn again on every frame of a pan or zoom, and a size
// measured before Inter Tight arrived (in the browser's stand-in) is measured again once it has.
const creditBoxes = new Map<string, CreditBox | null>();
function laidOutCredit(text: string, width: number, height: number, inset: number): CreditBox | null {
  const key = JSON.stringify([text, width, height, inset, fontsStore.getState().version]);
  if (creditBoxes.has(key)) return creditBoxes.get(key) ?? null;
  if (creditBoxes.size > 500) creditBoxes.clear();
  const box = creditBox(text, width, height, inset, measureCreditLine);
  creditBoxes.set(key, box);
  return box;
}

/**
 * The credit drawn: the board's ink on a strip of the board's paper, fixed colours in the Dark view too (as a video
 * card's bar is), so it reads the same on the board, in Present and in a deck's PDF and PNG. One Text, so a PDF holds the
 * words once, as text.
 */
function creditLine(text: string, width: number, height: number, inset: number): ReactNode {
  const box = laidOutCredit(text, width, height, inset);
  if (!box) return null;
  return (
    <>
      <Rect x={box.x} y={box.y} width={box.width} height={box.height} fill={BOARD_PAPER} listening={false} />
      <Text
        x={box.x + box.padX}
        y={box.y + box.padY}
        width={box.width - 2 * box.padX}
        text={box.lines.join('\n')}
        fontFamily={cssFamily(DEFAULT_FONT_FAMILY, fontsStore.getState(), { weight: 400, italic: false })}
        fontStyle="400"
        fontSize={box.size}
        lineHeight={LINE_HEIGHT}
        align="right"
        wrap="none"
        fill={BOARD_INK}
        listening={false}
      />
    </>
  );
}

/**
 * Where a picture's border is drawn (6.5.7b), when it has one on: a stroke `strokeWidth` wide whose outer edge is the
 * box's edge, so the item's size never changes (no wider than half the box's short side).
 */
export function pictureBorder(fields: Pick<ItemFields, 'border' | 'borderWidth'>, width: number, height: number): { x: number; y: number; width: number; height: number; strokeWidth: number } | null {
  if (!fields.border) return null;
  const stroke = Math.min(fields.borderWidth, width / 2, height / 2);
  return { x: stroke / 2, y: stroke / 2, width: width - stroke, height: height - stroke, strokeWidth: stroke };
}

/** A video card: its poster, with the file's name and length in a bar along the foot, or the missing flag in it. */
function videoCard(id: string, card: CardInfo | null, context: DrawContext): ReactNode {
  const { width, height, colours } = context;
  const bar = Math.min(40, Math.max(22, height / 4));
  const missing = card?.missing === true;
  return (
    <>
      <PictureNode id={id} sha256={card?.sha256 ?? null} width={width} height={height} zoom={context.print === true ? context.zoom : 0} inView colours={colours} />
      <Rect y={height - bar} width={width} height={bar} fill={missing ? BOARD_WARNING : BOARD_INK} listening={false} />
      <Group clipX={0} clipY={height - bar} clipWidth={width} clipHeight={bar}>
        <Text
          x={8}
          y={height - bar}
          width={Math.max(0, width - 16)}
          height={bar}
          verticalAlign="middle"
          text={missing ? `${t('moodboard.videoMissing')}  ${card.name}` : (card?.name ?? '')}
          fontFamily={MONO}
          fontSize={Math.min(14, bar * 0.45)}
          fontStyle="bold"
          wrap="none"
          ellipsis
          fill={BOARD_PAPER}
          listening={false}
        />
        {!missing && card?.duration && (
          <Text x={0} y={height - bar} width={width - 8} height={bar} verticalAlign="middle" align="right" text={card.duration} fontFamily={MONO} fontSize={Math.min(14, bar * 0.45)} fill={BOARD_PAPER} listening={false} />
        )}
      </Group>
      <Rect width={width} height={height} stroke={colours.ink} strokeWidth={1.5} strokeScaleEnabled={false} listening={false} />
    </>
  );
}

/** A link card: what it is, its title (or the host and path) and its address. Nothing is fetched to fill it. */
function linkCard(fields: ItemFields, { width, height, colours }: DrawContext): ReactNode {
  const label = linkLabel(fields.url, fields.title);
  const family = cssFamily(DEFAULT_FONT_FAMILY, fontsStore.getState(), { weight: 700, italic: false });
  return (
    <>
      {/* The address rides on the card's box, for a PDF export to make it a link (5.6a). */}
      {/* The card's paper and its ink words swap together in the Dark view (6.5.1): the card has no colour of its own. */}
      <Rect width={width} height={height} fill={colours.paper} stroke={colours.ink} strokeWidth={STROKE} strokeScaleEnabled={false} name="sb-link" {...{ sbUrl: fields.url }} />
      <Group clipX={0} clipY={0} clipWidth={width} clipHeight={height}>
        <Text x={12} y={10} width={width - 24} text={t('moodboard.link.label')} fontFamily={MONO} fontSize={10} letterSpacing={1} fill={colours.ink} listening={false} />
        <Text x={12} y={26} width={width - 24} height={Math.max(0, height - 52)} text={label} fontFamily={family} fontStyle="bold" fontSize={18} lineHeight={1.2} fill={colours.ink} ellipsis listening={false} />
        <Text x={12} y={height - 24} width={width - 24} height={16} text={fields.url} fontFamily={MONO} fontSize={11} wrap="none" ellipsis fill={colours.ink} listening={false} />
      </Group>
    </>
  );
}

/** A section: a tinted box with the board's ink outline, drawn under everything else on the board. */
function sectionBox(fields: ItemFields, { width, height, colours }: DrawContext): ReactNode {
  return <Rect width={width} height={height} fill={fields.color ?? SECTION_COLOURS[0]} stroke={colours.ink} strokeWidth={STROKE} strokeScaleEnabled={false} />;
}

/** A page: its own background (white unless changed) with the board's ink outline. */
function pageBox(fields: ItemFields, { width, height, colours, print }: DrawContext): ReactNode {
  // An export prints the page as the paper it is: its background, without the outline the screen draws round it.
  if (print === true) return <Rect width={width} height={height} fill={fields.background} />;
  return <Rect width={width} height={height} fill={fields.background} stroke={colours.ink} strokeWidth={STROKE} strokeScaleEnabled={false} />;
}

/** The size a field card's words are set at to fit its box: the size set, or smaller down to a floor of 60% of it, and whether they still overflow. */
const FIT_FLOOR = 0.6;
const fitted = new Map<string, { size: number; over: boolean }>();
export function fitFieldText(fields: ItemFields, text: string, width: number, height: number): { size: number; over: boolean } {
  // Measured once per text, face, size and box: a card is drawn again on every frame of a pan or zoom.
  const key = JSON.stringify([text, fields.fontFamily, fields.fontWeight, fields.fontItalic, fields.fontSize, fields.align, width, height]);
  const known = fitted.get(key);
  if (known) return known;
  const result = measureFit(fields, text, width, height);
  if (fitted.size >= 500) fitted.clear();
  fitted.set(key, result);
  return result;
}

function measureFit(fields: ItemFields, text: string, width: number, height: number): { size: number; over: boolean } {
  const floor = Math.max(4, fields.fontSize * FIT_FLOOR);
  let size = fields.fontSize;
  for (let guard = 0; guard < 12; guard += 1) {
    const needed = measureText({ text, fontFamily: fields.fontFamily, fontWeight: fields.fontWeight, fontItalic: fields.fontItalic, fontSize: size, align: fields.align, width });
    if (needed <= height) return { size, over: false };
    if (size <= floor) return { size: floor, over: true };
    size = Math.max(floor, size * 0.92);
  }
  return { size: floor, over: true };
}

/**
 * A field card (5.5): the project's words in the text style it was given. With nothing to show it draws the field's name in
 * muted ink on screen and nothing in a presentation. A dashed outline on screen marks the box, as an empty text box has.
 */
function fieldCard(fields: ItemFields, value: FieldValue | null, { width, height, colours, present }: DrawContext): ReactNode {
  const text = value?.text ?? '';
  const empty = text === '';
  if (empty && present === true) return null;
  const label = fields.field === '' ? '' : DECK_FIELD_LABEL[fields.field];
  // Long lists shrink to fit their box, down to 60% of the size set; past that, a mark on screen says there is more.
  const fit = empty ? { size: fields.fontSize, over: false } : fitFieldText(fields, text, width, height);
  return (
    <>
      {present !== true && <Rect width={width} height={height} stroke={colours.ink} strokeWidth={1} dash={[4, 3]} strokeScaleEnabled={false} listening={false} />}
      <Group clipX={0} clipY={0} clipWidth={width} clipHeight={height}>
        {words({ ...fields, fontSize: fit.size, text: empty ? label : text }, { width }, empty ? mutedIn(colours, BOARD_MUTED) : (fields.color ?? colours.ink), 0)}
      </Group>
      {fit.over && present !== true && (
        <Text x={width - 28} y={height - 22} width={26} height={20} align="center" text="..." fontFamily={MONO} fontStyle="bold" fontSize={14} fill={colours.ink} listening={false} />
      )}
    </>
  );
}

/** A section's (or a page's) name above its top left corner, in Inter Tight bold; "Section" when it has none. */
function sectionName(fields: ItemFields, width: number, colours: DrawContext['colours'], pageNumber = 0): ReactNode {
  return (
    <Text
      y={-SECTION_TAB_HEIGHT}
      width={width}
      height={SECTION_TAB_HEIGHT}
      verticalAlign="middle"
      paddingLeft={4}
      text={fields.kind === 'page' ? pageTitle(pageNumber, fields.name) : sectionTitle(fields.name)}
      fontFamily={cssFamily(DEFAULT_FONT_FAMILY, fontsStore.getState(), { weight: 700, italic: false })}
      fontStyle="bold"
      fontSize={SECTION_NAME_SIZE}
      wrap="none"
      ellipsis
      fill={colours.ink}
      listening={false}
    />
  );
}

/**
 * Gives each item its drawing. The item being edited in place is drawn without its text: the editor over it shows it.
 * The fonts version keys the text, so it is drawn again once a font it waited for has loaded.
 */
export interface DrawExtras {
  /** A page's number in the deck's order (5.5), for the tab above its corner. */
  pageNumbers?: ReadonlyMap<string, number>;
  /** What a field card shows now. */
  fieldOf?: (id: string) => FieldValue | null;
  /** Drawn for a presentation. */
  present?: boolean;
}

/** A frame's own fill: a page's background, a section's tint. */
const frameFill = (fields: ItemFields): string => (fields.kind === 'page' ? fields.background : (fields.color ?? SECTION_COLOURS[0]));

/**
 * The fill a board item DRAWS (6.5.1 round 3), that words with no colour of their own may sit on: a sticky's swatch, a
 * shape's own fill or, with none, the palette's raised surface it is drawn in, a link card's paper; null for anything
 * else (a text box draws none; a picture's pixels aren't known here, so words over one take the frame's ink).
 */
function drawnFill(fields: ItemFields, colours: DrawContext['colours']): string | null {
  if (fields.kind === 'sticky') return fields.color ?? STICKY_COLOURS[0];
  if (isShapeKind(fields.kind)) return fields.fill ?? colours.raised;
  if (fields.kind === 'link') return colours.paper;
  return null;
}

/**
 * What each item with no colour of its own sits on (6.5.1 rounds 2 and 3), for the Dark view's contrast rule (inkOn):
 * `frame`, the fill of the innermost page or section whose box holds the item's CENTRE (so a text box running past a
 * page's edge, its centre on the page, reads as on the page); with its centre in none, the innermost that holds it by
 * the board's own rule for what a frame holds (sections.ts `sectionContents`, its box wholly inside), a rule a box whose
 * centre is outside never meets, so in practice the centre decides. `fill`, for words, the fill drawn by the topmost item
 * under them (drawn before them) whose box holds their centre. Null for the bare canvas. Worked out only when the Dark
 * view asks, in its palette (a fill-less shape is the palette's raised surface).
 */
export function fillsUnder(items: readonly CanvasItem[], fieldsOf: (id: string) => ItemFields | null, colours: DrawContext['colours']): Map<string, { frame: string | null; fill: string | null }> {
  const frames = items.flatMap((item) => {
    const fields = fieldsOf(item.id);
    return fields && isFrameKind(fields.kind) ? [{ item, fields }] : [];
  });
  const innermost = (holders: typeof frames) => holders.reduce<(typeof frames)[number] | null>((best, f) => (best === null || f.item.width * f.item.height < best.item.width * best.item.height ? f : best), null);
  const out = new Map<string, { frame: string | null; fill: string | null }>();
  items.forEach((item, index) => {
    const fields = fieldsOf(item.id);
    if (!fields) return;
    const centre = { x: item.x + item.width / 2, y: item.y + item.height / 2 };
    const others = frames.filter((f) => f.item.id !== item.id);
    const inner = innermost(others.filter((f) => hitsPoint(f.item, centre))) ?? innermost(others.filter((f) => sectionContents(f.item, [item]).length === 1));
    let fill: string | null = null;
    if (isTextKind(fields.kind) || fields.kind === 'field_card') {
      for (let i = index - 1; i >= 0 && fill === null; i -= 1) {
        const under = items[i];
        const own = under ? fieldsOf(under.id) : null;
        if (under && own && !isFrameKind(own.kind) && hitsPoint(under, centre)) fill = drawnFill(own, colours);
      }
    }
    out.set(item.id, { frame: inner ? frameFill(inner.fields) : null, fill });
  });
  return out;
}

/**
 * The default ink of each connector with no colour of its own in the Dark view (6.5.1 round 3): where BOTH its ends lie
 * in the same page or section (an end attached to an item is that item's centre; a free end its point; the innermost
 * frame holding the point), the ink that reads on that frame's fill (inkOn). Ends in different frames, or out on the
 * bare board, take none: the canvas's light ink. Empty on paper and for a connector with a colour of its own.
 */
export function linkInks(links: readonly CanvasLink[], items: readonly CanvasItem[], fieldsOf: (id: string) => ItemFields | null, colours: DrawContext['colours']): Map<string, string> {
  const out = new Map<string, string>();
  if (!isDark(colours)) return out;
  const byId = new Map(items.map((item) => [item.id, item]));
  const frames = items.flatMap((item) => {
    const fields = fieldsOf(item.id);
    return fields && isFrameKind(fields.kind) ? [{ item, fields }] : [];
  });
  const frameAt = (end: LinkEnd) => {
    const item = isAttached(end) ? byId.get(end.item) : undefined;
    if (isAttached(end) && !item) return null;
    const point = item ? { x: item.x + item.width / 2, y: item.y + item.height / 2 } : (end as { x: number; y: number });
    const holders = frames.filter((f) => f.item.id !== item?.id && hitsPoint(f.item, point));
    return holders.reduce<(typeof frames)[number] | null>((best, f) => (best === null || f.item.width * f.item.height < best.item.width * best.item.height ? f : best), null);
  };
  for (const link of links) {
    if (link.color !== null) continue;
    const from = frameAt(link.from);
    const to = frameAt(link.to);
    if (from && to && from.item.id === to.item.id) out.set(link.id, inkOn(colours, frameFill(from.fields)));
  }
  return out;
}

export function withDrawing(
  items: readonly CanvasItem[],
  fieldsOf: (id: string) => ItemFields | null,
  cardOf: (id: string) => CardInfo | null,
  liveOf: (id: string) => LiveCardData | null,
  editingId: string | null,
  fontsVersion: number,
  extras: DrawExtras = {},
): CanvasItem[] {
  // Only the Dark view reads what lies under an item (6.5.1 round 2): on paper, and in every export, nothing is worked out.
  let under: Map<string, { frame: string | null; fill: string | null }> | null = null;
  const underOf = (id: string, colours: DrawContext['colours']) => (under ??= fillsUnder(items, fieldsOf, colours)).get(id) ?? { frame: null, fill: null };
  /**
   * The context for what has no colour of its own on what lies under it: its own context on paper, and in Dark where the
   * light ink reads. Where the paper ink reads better (a light fill underneath), the whole paper palette (round 4): ink,
   * raised, muted and halo go together, so a field card's empty label and a picture's placeholder read as on Paper.
   */
  const inked = (context: DrawContext, background: string | null): DrawContext => {
    const ink = inkOn(context.colours, background);
    return ink === context.colours.ink ? context : { ...context, colours: BOARD_COLOURS };
  };
  return items.map((item) => {
    const fields = fieldsOf(item.id);
    if (!fields) return item;
    const hidden = item.id === editingId;
    const darkUnder = (colours: DrawContext['colours']): string | null => {
      if (!isDark(colours)) return null;
      const at = underOf(item.id, colours);
      return at.fill ?? at.frame;
    };
    return {
      ...item,
      // A section's name is drawn by the canvas beside it (outside its box, so the handles don't take it in); not while it is typed.
      ...(isFrameKind(fields.kind) && item.section
        ? { section: { ...item.section, drawTab: ({ colours }: { colours: DrawContext['colours'] }) => <Group key={fontsVersion}>{!hidden && sectionName(fields, item.section?.tab.width ?? item.width, { ...colours, ink: inkOn(colours, darkUnder(colours)) }, extras.pageNumbers?.get(item.id) ?? 0)}</Group> } }
        : {}),
      draw: (drawn) => {
        // A sticky's default outline sits on its own swatch; a link card's words on its own paper (they swap together);
        // a live card (a shot or scene card, a palette, a brand card) is drawn exactly as on Paper, its pictures'
        // placeholders included (round 3): it gets the board's paper colours; anything else on what lies under it.
        const dark = isDark(drawn.colours);
        const context = fields.kind === 'sticky' ? inked(drawn, dark ? (fields.color ?? STICKY_COLOURS[0]) : null) : fields.kind === 'link' ? drawn : isLiveKind(fields.kind) ? (dark ? { ...drawn, colours: BOARD_COLOURS } : drawn) : inked(drawn, darkUnder(drawn.colours));
        if (fields.kind === 'section') return sectionBox(fields, context);
        if (fields.kind === 'page') return pageBox(fields, context);
        if (fields.kind === 'field_card') return <Group key={fontsVersion}>{fieldCard(fields, extras.fieldOf?.(item.id) ?? null, { ...context, ...(extras.present ? { present: true } : {}) })}</Group>;
        if (fields.kind === 'text') {
          return (
            <Group key={fontsVersion}>
              {fields.text === '' && context.present !== true && <Rect width={context.width} height={context.height} stroke={context.colours.ink} strokeWidth={1} dash={[4, 3]} strokeScaleEnabled={false} />}
              {!hidden && words(fields, { width: context.width }, fields.color ?? context.colours.ink, 0)}
            </Group>
          );
        }
        if (fields.kind === 'sticky') {
          // Any fill (6.5.7a): its words in ink or paper, whichever reads on it, the same in every view and export.
          const fill = fields.color ?? STICKY_COLOURS[0];
          return (
            <Group key={fontsVersion}>
              <Rect width={context.width} height={context.height} fill={fill} stroke={context.colours.ink} strokeWidth={STROKE} strokeScaleEnabled={false} />
              <Group clipX={0} clipY={0} clipWidth={context.width} clipHeight={context.height}>
                {!hidden && words(fields, { width: context.width, height: context.height }, wordsOn(fill), STICKY_PADDING)}
              </Group>
            </Group>
          );
        }
        if (isLiveKind(fields.kind)) {
          const live = liveOf(item.id);
          return <Group key={fontsVersion}>{live && drawLive(item.id, live, context)}</Group>;
        }
        if (fields.kind === 'picture') return picture(item.id, fields, cardOf(item.id), context, fontsVersion);
        if (fields.kind === 'video') return <Group key={fontsVersion}>{videoCard(item.id, cardOf(item.id), context)}</Group>;
        if (fields.kind === 'link') return <Group key={fontsVersion}>{linkCard(fields, context)}</Group>;
        return shape(fields, context);
      },
    };
  });
}
