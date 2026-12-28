import { describe, expect, it } from 'vitest';
import { docxText } from './docxText';
import { parseFountain } from './fountain';

// More script formats (Kevin, Dec 12): a Word document's paragraphs as lines, a blank line put only where Fountain's
// rules need one and Word left only spacing. Each rule beside its opposite; made-up scripts only (Harbor Lights).

describe('docxText', () => {
  it.each<[string, string[], string]>([
    ['paragraphs are lines in order', ['Rain.', 'Fog.'], 'Rain.\nFog.'],
    ['a line break inside a paragraph is a line', ['Rain.\nFog.'], 'Rain.\nFog.'],
    ['styled spacing with no blank paragraph gets blanks round a heading', ['Rain.', 'INT. DOCK - NIGHT', 'Fog.'], 'Rain.\n\nINT. DOCK - NIGHT\n\nFog.'],
    ['a heading first gets no blank before it', ['INT. DOCK - NIGHT', 'Fog.'], 'INT. DOCK - NIGHT\n\nFog.'],
    ['a heading last gets no blank after it', ['Rain.', 'INT. DOCK - NIGHT'], 'Rain.\n\nINT. DOCK - NIGHT'],
    [
      'a document with its own blank paragraphs is unchanged',
      ['INT. DOCK - NIGHT', '', 'Rain.', '', 'MARA', 'Hello.', '', 'EXT. PIER - DAY'],
      'INT. DOCK - NIGHT\n\nRain.\n\nMARA\nHello.\n\nEXT. PIER - DAY',
    ],
    ['a blank paragraph of spaces counts as blank', ['Rain.', '  ', 'INT. DOCK - NIGHT', ' '], 'Rain.\n  \nINT. DOCK - NIGHT\n '],
    ['a heading in small letters', ['Rain.', 'int. dock - night', 'Fog.'], 'Rain.\n\nint. dock - night\n\nFog.'],
    ['a heading on a paragraph’s last line gets a blank after', ['Rain.\nEXT. PIER - DAY', 'Fog.'], 'Rain.\nEXT. PIER - DAY\n\nFog.'],
    ['two headings in a row get one blank between', ['INT. DOCK - NIGHT', 'EXT. PIER - DAY'], 'INT. DOCK - NIGHT\n\nEXT. PIER - DAY'],
    ['a cue gets a blank before', ['Rain.', 'MARA', 'Hello.'], 'Rain.\n\nMARA\nHello.'],
    ['a cue with (V.O.)', ['Rain.', 'MARA (V.O.)', 'Hello.'], 'Rain.\n\nMARA (V.O.)\nHello.'],
    ['a cue with a lowercase extension', ['Rain.', "TOM (cont'd)", 'Hello.'], "Rain.\n\nTOM (cont'd)\nHello."],
    ['SAMMY JR. is a cue', ['Rain.', 'SAMMY JR.', 'Hello.'], 'Rain.\n\nSAMMY JR.\nHello.'],
    ['BANG! is no cue', ['Rain.', 'BANG!', 'Glass everywhere.'], 'Rain.\nBANG!\nGlass everywhere.'],
    ['FADE OUT. is no cue', ['Rain.', 'FADE OUT.', 'Fog.'], 'Rain.\nFADE OUT.\nFog.'],
    ['SUPER: 1987 is no cue', ['Rain.', 'SUPER: 1987', 'Fog.'], 'Rain.\nSUPER: 1987\nFog.'],
    ['CUT TO: is no cue', ['Rain.', 'CUT TO:', 'Fog.'], 'Rain.\nCUT TO:\nFog.'],
    ['a line in capitals longer than 40 is no cue', ['Rain.', 'THE WHOLE HARBOR GOES DARK AT ONCE AND STAYS DARK', 'Fog.'], 'Rain.\nTHE WHOLE HARBOR GOES DARK AT ONCE AND STAYS DARK\nFog.'],
    ['a cue’s extension doesn’t count toward 40', ['Rain.', `${'A'.repeat(40)} (V.O.)`, 'Hi.'], `Rain.\n\n${'A'.repeat(40)} (V.O.)\nHi.`],
    ['two capital lines in a row: the first is no cue', ['Rain.', 'MARA', 'TOM', 'Hello.'], 'Rain.\nMARA\n\nTOM\nHello.'],
    ['a capital line last is no cue', ['Rain.', 'MARA'], 'Rain.\nMARA'],
    ['a capital line before a blank is no cue', ['Rain.', 'MARA', '', 'Fog.'], 'Rain.\nMARA\n\nFog.'],
    ['a capital line before a heading is no cue', ['Rain.', 'MARA', 'INT. DOCK - NIGHT'], 'Rain.\nMARA\n\nINT. DOCK - NIGHT'],
    ['a cue and its line in one paragraph', ['Rain.', 'MARA\nHello.'], 'Rain.\n\nMARA\nHello.'],
    ['nothing is trimmed', ['  Rain.  ', '\tMARA', 'Hello.\t'], '  Rain.  \n\n\tMARA\nHello.\t'],
  ])('%s', (_name, paragraphs, expected) => {
    expect(docxText(paragraphs)).toBe(expected);
  });

  it('gives a Word script its Fountain twin’s scenes and speakers', () => {
    const word = ['Harbor Lights', 'INT. HARBOR OFFICE - NIGHT #1#', 'Rain on the glass.', 'MARA', '(quietly)', 'Six out.', 'TOM', 'Then we wait.', 'EXT. DOCK - DAWN #2#', 'Fog.'];
    const twin = 'Harbor Lights\n\nINT. HARBOR OFFICE - NIGHT #1#\n\nRain on the glass.\n\nMARA\n(quietly)\nSix out.\n\nTOM\nThen we wait.\n\nEXT. DOCK - DAWN #2#\n\nFog.\n';
    expect(parseFountain(docxText(word)).scenes).toEqual(parseFountain(twin).scenes);
  });

  it('reads 200,000 paragraphs, the most Rust hands over, quickly, and a million in one pass', () => {
    const paragraphs = Array.from({ length: 200_000 }, (_, i) => (i % 4 === 0 ? 'INT. DOCK - NIGHT' : i % 4 === 1 ? 'MARA' : 'Hello.'));
    const start = performance.now();
    const text = docxText(paragraphs);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(text.startsWith('INT. DOCK - NIGHT\n\nMARA\nHello.\nHello.\n\nINT. DOCK - NIGHT')).toBe(true);
    // Five times as many, of one letter each and empty: nothing spread into a call, which so many would overflow.
    const many = new Array<string>(1_000_000).fill('I');
    expect(docxText(many).length).toBe(2_000_000 - 1);
    expect(docxText(many.fill('')).length).toBe(1_000_000 - 1);
  });
});
