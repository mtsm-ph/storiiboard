import Konva from 'konva';
import { cssFamily, fontsStore } from './fonts';
import { estimateTextHeight, LINE_HEIGHT, SECTION_NAME_SIZE, setNameMeasurer, type MeasureText, type TextBox } from './items';

// How tall a text box is for its text (5.1a): measured the way it is drawn, by Konva's own Text with the font the box is
// drawn in (a family this computer lacks is measured in Inter Tight, as it is shown). Used when an edit is written, so
// the stored height is the height the text takes; where there is no canvas to measure with, the estimate stands in.

/** Konva's font style string for a weight and slant: "italic 700". */
export const fontStyleOf = (weight: number, italic: boolean): string => `${italic ? 'italic ' : ''}${String(weight)}`;

export const measureText: MeasureText = (box: TextBox) => {
  try {
    const node = new Konva.Text({
      text: box.text,
      width: box.width,
      fontFamily: cssFamily(box.fontFamily, fontsStore.getState(), { weight: box.fontWeight, italic: box.fontItalic }),
      fontStyle: fontStyleOf(box.fontWeight, box.fontItalic),
      fontSize: box.fontSize,
      lineHeight: LINE_HEIGHT,
      align: box.align,
    });
    const height = node.height();
    node.destroy();
    return Number.isFinite(height) && height > 0 ? Math.round(Math.max(height, box.fontSize * LINE_HEIGHT) * 100) / 100 : estimateTextHeight(box);
  } catch {
    return estimateTextHeight(box);
  }
};

// A section's name tab is as wide as its name in Inter Tight bold, measured the way it is drawn (drawing.tsx).
setNameMeasurer((text) => {
  try {
    const node = new Konva.Text({ text, fontFamily: cssFamily('Inter Tight', fontsStore.getState(), { weight: 700, italic: false }), fontStyle: 'bold', fontSize: SECTION_NAME_SIZE });
    const width = node.getTextWidth();
    node.destroy();
    return Number.isFinite(width) && width > 0 ? width : text.length * SECTION_NAME_SIZE * 0.6;
  } catch {
    return text.length * SECTION_NAME_SIZE * 0.6;
  }
});

// Each line's width by size and the fonts' version: a crop drag lays the credit out again on every pointer move, and a
// Konva Text for each line measured was most of the work. Cleared when it holds too many.
const creditWidths = new Map<string, number>();
const CREDIT_WIDTHS_MAX = 5000;

/** How wide one line of a picture's credit is (Kevin, Dec 12), in Inter Tight at a size, measured as drawing.tsx draws it. */
export const measureCreditLine = (text: string, size: number): number => {
  const key = `${String(fontsStore.getState().version)}|${String(size)}|${text}`;
  const known = creditWidths.get(key);
  if (known !== undefined) return known;
  if (creditWidths.size >= CREDIT_WIDTHS_MAX) creditWidths.clear();
  const width = measuredCreditLine(text, size);
  creditWidths.set(key, width);
  return width;
};

function measuredCreditLine(text: string, size: number): number {
  try {
    const node = new Konva.Text({ text, fontFamily: cssFamily('Inter Tight', fontsStore.getState(), { weight: 400, italic: false }), fontStyle: '400', fontSize: size, wrap: 'none' });
    const width = node.getTextWidth();
    node.destroy();
    return Number.isFinite(width) && width > 0 ? width : Array.from(text).length * size * 0.55;
  } catch {
    return Array.from(text).length * size * 0.55;
  }
}
