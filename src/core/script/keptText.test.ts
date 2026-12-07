import { describe, expect, it } from 'vitest';
import { parseFdx } from './fdx';
import { parseFountain } from './fountain';
import { keptScriptScenes } from './keptText';
import { BOM } from './parse';
import { parseScreenplayPdf, pdfItemsOfText, pdfLayoutText, type PdfText } from './pdfLayout';

// The kept script's scenes (7.7, read_script): the import's own parser on the kept text, each heading with where it
// starts. Made-up scripts only.

const FOUNTAIN = `Title: Harbor Lights
Author: Robin Vale

INT. TICKET OFFICE - DAWN #12#

Mara counts the till.

MARA
Last run tonight.

/* INT. CUT SCENE - DAY

Never shot. */

EXT. DECK - NIGHT

.FLASHBACK - THE PIER

Water.

INT. TICKET OFFICE - DAWN [[a note]]

She's back.
`;

const FDX = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
  <Content>
    <Paragraph Number="12" Type="Scene Heading"><SceneProperties Length="1 3/8"/><Text>INT. TICKET OFFICE - DAWN</Text></Paragraph>
    <Paragraph Type="Action"><Text>Mara counts the till.</Text></Paragraph>
    <Paragraph Type="Scene Heading"><Text></Text></Paragraph>
    <Paragraph Type="Character"><Text>MARA</Text></Paragraph>
    <Paragraph Type="Dialogue"><Text>Last run tonight.</Text></Paragraph>
    <Paragraph Number="13" Type="Scene Heading"><Text>EXT. </Text><Text>DECK - NIGHT</Text></Paragraph>
    <Paragraph Type="Action"><Text>Wind.</Text></Paragraph>
  </Content>
</FinalDraft>
`;

/** A line of Courier 12 at a row and an x, in points, as pdfLayout.test.ts lays one out. */
const at = (page: number, row: number, x: number, text: string): PdfText => ({ page, x, y: 720 - row * 12, width: text.length * 7.2, text });

const PDF: PdfText[] = [
  at(1, 20, 250, 'HARBOR LIGHTS'),
  at(1, 23, 270, 'Written by'),
  at(1, 24, 266, 'Robin Vale'),

  at(2, 0, 540, '2.'),
  at(2, 2, 72, '12'),
  at(2, 2, 108, 'INT. TICKET OFFICE - DAWN'),
  at(2, 2, 540, '12'),
  at(2, 4, 108, 'Mara counts the till.'),
  at(2, 6, 252, 'MARA'),
  at(2, 7, 180, 'Last run'),
  at(2, 7, 245, 'tonight.'),
  at(2, 9, 432, 'CUT TO:'),
  at(2, 11, 72, '13'),
  at(2, 11, 108, 'EXT. DECK - NIGHT'),
  at(2, 11, 540, '13'),
  at(2, 13, 108, 'Wind.'),

  at(3, 0, 540, '3.'),
  at(3, 2, 108, 'INT. TICKET OFFICE - CONTINUOUS'),
  at(3, 4, 252, "MARA (CONT'D)"),
  at(3, 5, 180, 'Still here?'),
];

describe('a kept script’s scenes', () => {
  it('finds a Fountain script’s headings where they start, past the boneyard and a note', () => {
    const scenes = keptScriptScenes(FOUNTAIN, 'fountain');
    expect(scenes.map((s) => [s.number, s.heading])).toEqual(parseFountain(FOUNTAIN).scenes.map((s) => [s.number, s.heading]));
    expect(scenes.map((s) => s.heading)).toEqual(['INT. TICKET OFFICE - DAWN', 'EXT. DECK - NIGHT', 'FLASHBACK - THE PIER', 'INT. TICKET OFFICE - DAWN']);
    expect(scenes[0]?.number).toBe('12');
    // Each offset is its heading's line: the forced one at its dot, the one heading a second time at its own line.
    const starts = scenes.map((s) => FOUNTAIN.slice(s.at ?? -1, (s.at ?? -1) + 22));
    expect(starts).toEqual(['INT. TICKET OFFICE - D', 'EXT. DECK - NIGHT\n\n.FL', '.FLASHBACK - THE PIER\n', 'INT. TICKET OFFICE - D']);
    expect(scenes[3]?.at).toBe(FOUNTAIN.lastIndexOf('INT. TICKET OFFICE - DAWN [[a note]]'));
    // Never inside the boneyard, whose heading isn't a scene.
    expect(scenes.some((s) => s.heading === 'INT. CUT SCENE - DAY')).toBe(false);
  });

  it('reads Windows line ends and a byte-order mark as the import does', () => {
    const windows = `${BOM}${FOUNTAIN.replace(/\n/g, '\r\n')}`;
    const scenes = keptScriptScenes(windows, 'fountain');
    expect(scenes).toHaveLength(4);
    for (const scene of scenes) expect(windows.slice(scene.at ?? -1).replace(/^\./, '').startsWith(scene.heading.slice(0, 10))).toBe(true);
  });

  it('finds a Final Draft script’s headings at their paragraphs, by parseFdx’s own rule', () => {
    const scenes = keptScriptScenes(FDX, 'fdx');
    expect(scenes.map((s) => [s.number, s.heading])).toEqual(parseFdx(FDX).scenes.map((s) => [s.number, s.heading]));
    expect(scenes.map((s) => [s.number, s.heading])).toEqual([
      ['12', 'INT. TICKET OFFICE - DAWN'],
      ['13', 'EXT. DECK - NIGHT'],
    ]);
    for (const scene of scenes) expect(FDX.slice(scene.at ?? -1).startsWith('<Paragraph Number="1')).toBe(true);
    // Text that isn't Final Draft's XML has no scenes, rather than stopping the read.
    expect(keptScriptScenes('INT. TICKET OFFICE - DAWN', 'fdx')).toEqual([]);
  });

  it('keeps a PDF’s text laid out as its page, so the layout reader finds the same scenes in it', () => {
    const text = pdfLayoutText(PDF);
    // As the page sets it: the scene number in the margin, the heading at the action margin, a cue further in.
    // Columns of 7.2 points: the number at 72 pt is column 10, the heading at 108 pt column 15, the right number column 75.
    const heading = `${' '.repeat(10)}12${' '.repeat(3)}INT. TICKET OFFICE - DAWN`;
    expect(text.split('\n')).toContain(`${heading.padEnd(75)}12`);
    expect(text.split('\n')).toContain(`${' '.repeat(35)}MARA`);
    expect(text.split('\n')).toContain(`${' '.repeat(25)}Last run tonight.`);
    expect(text.split('\n').filter((line) => line === '\f')).toHaveLength(2);
    const fromPdf = parseScreenplayPdf(PDF);
    const fromText = parseScreenplayPdf(pdfItemsOfText(text));
    expect(fromText).toEqual(fromPdf);
    const scenes = keptScriptScenes(text, 'pdf');
    expect(scenes.map((s) => [s.number, s.heading])).toEqual(fromPdf.scenes.map((s) => [s.number, s.heading]));
    // Each offset is where its heading's words start on their line, after the number in the margin.
    expect(scenes.map((s) => text.slice(s.at ?? -1).split('\n')[0])).toEqual([
      `${'INT. TICKET OFFICE - DAWN'.padEnd(60)}12`,
      `${'EXT. DECK - NIGHT'.padEnd(60)}13`,
      'INT. TICKET OFFICE - CONTINUOUS',
    ]);
  });

  it('reads a PDF with no text as an empty text with no scenes', () => {
    expect(pdfLayoutText([])).toBe('');
    expect(keptScriptScenes('', 'pdf')).toEqual([]);
  });
});
