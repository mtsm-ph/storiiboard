import { describe, expect, it } from 'vitest';
import { docxText } from './docxText';
import { parseFountain } from './fountain';

/** A scene's heading and speakers, as Fountain's rules read the text. */
const scenesOf = (text: string) => parseFountain(text).scenes.map((scene) => [scene.heading, scene.characters]);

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
    ['a heading on a paragraph’s last line gets a blank either side', ['Rain.\nEXT. PIER - DAY', 'Fog.'], 'Rain.\n\nEXT. PIER - DAY\n\nFog.'],
    ['a heading on a paragraph’s first line gets a blank after it inside the paragraph', ['Rain.', 'INT. DOCK - NIGHT\nFog rolls in.', 'MARA', 'Hello.'], 'Rain.\n\nINT. DOCK - NIGHT\n\nFog rolls in.\n\nMARA\nHello.'],
    ['a heading in a paragraph’s middle gets a blank either side', ['Rain.\nINT. DOCK - NIGHT\nFog.'], 'Rain.\n\nINT. DOCK - NIGHT\n\nFog.'],
    ['a cue in a paragraph’s middle gets a blank before', ['Rain.\nMARA\nHello.'], 'Rain.\n\nMARA\nHello.'],
    ['a line in capitals in a paragraph’s middle before another is no cue', ['Rain.\nMARA\nTOM'], 'Rain.\nMARA\nTOM'],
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

  it('finds a heading and its cue where Word ended the line before with Shift+Enter', () => {
    const text = docxText(['Rain.', 'INT. DOCK - NIGHT\nFog rolls in.', 'MARA', 'Hello.']);
    expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', ['MARA']]]);
  });

  it('finds the scene of a heading on a paragraph’s last line', () => {
    expect(scenesOf(docxText(['Rain.\nEXT. PIER - DAY', 'Fog.']))).toEqual([['EXT. PIER - DAY', []]]);
  });

  it('gives a script in one paragraph, every line end a soft one, its Fountain twin’s scenes and speakers', () => {
    const word = ['Harbor Lights', 'INT. HARBOR OFFICE - NIGHT #1#', 'Rain on the glass.', 'MARA', '(quietly)', 'Six out.', 'TOM', 'Then we wait.', 'EXT. DOCK - DAWN #2#', 'Fog.'];
    const twin = 'Harbor Lights\n\nINT. HARBOR OFFICE - NIGHT #1#\n\nRain on the glass.\n\nMARA\n(quietly)\nSix out.\n\nTOM\nThen we wait.\n\nEXT. DOCK - DAWN #2#\n\nFog.\n';
    const text = docxText([word.join('\n')]);
    expect(text).toBe(twin.slice(0, -1));
    expect(parseFountain(text).scenes).toEqual(parseFountain(twin).scenes);
    expect(scenesOf(text)).toEqual([
      ['INT. HARBOR OFFICE - NIGHT', ['MARA', 'TOM']],
      ['EXT. DOCK - DAWN', []],
    ]);
  });

  it('reads 200,000 paragraphs, the most Rust hands over, quickly, and twice as many in one pass', () => {
    const paragraphs = Array.from({ length: 200_000 }, (_, i) => (i % 4 === 0 ? 'INT. DOCK - NIGHT' : i % 4 === 1 ? 'MARA' : 'Hello.'));
    const start = performance.now();
    const text = docxText(paragraphs);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(text.startsWith('INT. DOCK - NIGHT\n\nMARA\nHello.\nHello.\n\nINT. DOCK - NIGHT')).toBe(true);
    // Twice as many, of one letter each and empty: nothing spread into a call, which so many would overflow.
    const many = new Array<string>(400_000).fill('I');
    expect(docxText(many).length).toBe(800_000 - 1);
    expect(docxText(many.fill('')).length).toBe(400_000 - 1);
  });
});

/** Every start and end of a direction the brief lists, each as a writer would type one. */
const DIRECTIONS = [
  'CLOSE ON MARA', 'CLOSER ON THE ROPE', 'CLOSE UP', 'CLOSE-UP - THE ROPE', 'CLOSEUP', 'CLOSE ANGLE', 'EXTREME CLOSE ON THE KNOT',
  'ANGLE ON TOM', 'ANOTHER ANGLE', 'NEW ANGLE', 'REVERSE ANGLE', 'LOW ANGLE', 'HIGH ANGLE', 'WIDE ON THE HARBOR', 'WIDE SHOT',
  'WIDE ANGLE', 'WIDER', 'TRACKING SHOT', 'AERIAL SHOT - THE HARBOR', 'INSERT - THE LETTER', 'INSERT', 'POV', 'POV: MARA',
  'BACK TO SCENE', 'MONTAGE', 'BEGIN MONTAGE', 'END MONTAGE', 'END OF MONTAGE', 'SERIES OF SHOTS', 'INTERCUT', 'FLASHBACK',
  'BEGIN FLASHBACK', 'END FLASHBACK', 'END OF FLASHBACK', 'DREAM SEQUENCE', 'LATER', 'LATER, AT THE DOCK', 'FADE IN', 'FADE OUT',
  'FADE TO BLACK', 'CUT TO', 'CUT BACK', 'SMASH CUT', 'MATCH CUT', 'JUMP CUT', 'HARD CUT', 'DISSOLVE', 'TITLE CARD',
  'OPENING TITLES', 'OPENING CREDITS', 'END CREDITS', 'THE END', 'PRIMER PLANO', 'PRIMERÍSIMO PRIMER PLANO', 'PLANO GENERAL',
  'CONTRAPLANO', 'DETALLE DE LA CUERDA', 'INSERTO', 'PUNTO DE VISTA', 'MONTAJE', 'SECUENCIA DE MONTAJE', 'FIN DEL MONTAJE',
  'FIN DE MONTAJE', 'SERIE DE PLANOS', 'FIN DEL FLASHBACK', 'FIN DE FLASHBACK', 'VOLVEMOS A MARÍA', 'DE VUELTA A LA ESCENA',
  'MÁS TARDE', 'FUNDIDO', 'CORTE A', 'DISOLVENCIA', 'DISUELVE A', 'CARTELA', 'INSERT (THE LETTER)', 'CLOSE ON—MARA', 'WIDER.',
  'CLOSE ON – MARA',
  // Its end, after a space.
  'MARA’S POV', 'MOMENTS LATER', 'YEARS EARLIER', 'AÑOS DESPUÉS', 'DÍAS ANTES', 'UN POCO MÁS TARDE', 'DISSOLVE TO:',
  // An accent typed apart (A + ´): compared composed.
  'MA\u0301S TARDE', 'PRIMERI\u0301SIMO PRIMER PLANO', 'AN\u0303OS DESPUE\u0301S',
];

describe('docxText: a direction is never a cue, nor what a speaker says', () => {
  it.each(DIRECTIONS)('%j before an ordinary line makes no speaker', (direction) => {
    const paragraphs = ['INT. DOCK - NIGHT', 'Rain.', direction, 'Hello.'];
    const text = docxText(paragraphs);
    expect(text).toBe(`INT. DOCK - NIGHT\n\nRain.\n${direction}\nHello.`);
    expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', []]]);
  });

  it.each(['LATERAL', 'INSERTA', 'PLANOS', 'BACKTON', 'SUPER', 'FIN', 'POVEDA', 'CUTTER', 'WIDERMAN'])(
    '%j before an ordinary line is a cue',
    (name) => {
      const text = docxText(['INT. DOCK - NIGHT', 'Rain.', name, 'Hello.']);
      expect(text).toBe(`INT. DOCK - NIGHT\n\nRain.\n\n${name}\nHello.`);
      expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', [name]]]);
    },
  );

  it('a direction in small letters is an ordinary line: the cue before it is one', () => {
    const text = docxText(['INT. DOCK - NIGHT', 'Rain.', 'MARA', 'Close on the boats.']);
    expect(text).toBe('INT. DOCK - NIGHT\n\nRain.\n\nMARA\nClose on the boats.');
    expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', ['MARA']]]);
  });

  it.each(['CLOSE ON MARA', 'CUT TO:', 'MOMENTS LATER', 'MÁS TARDE'])('a cue before %j isn’t one', (direction) => {
    const text = docxText(['INT. DOCK - NIGHT', 'Rain.', 'MARA', direction, 'Hello.']);
    expect(text).toBe(`INT. DOCK - NIGHT\n\nRain.\nMARA\n${direction}\nHello.`);
    expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', []]]);
  });
});

describe('docxText: where the writer sets cues apart, one without a blank line is no cue', () => {
  // Four cues set apart by blank paragraphs, then an action block with a line in capitals inside it.
  const SET_APART = ['INT. DOCK - NIGHT', '', 'Rain.', '', 'MARA', 'Hello.', '', 'TOM', 'Hi.', '', 'MARA', 'Go.', '', 'TOM', 'Wait.', ''];
  const BLOCK = ['Fog rolls in.', 'THE BOAT', 'drifts away.'];

  it('a line in capitals inside a block makes no new speaker', () => {
    const paragraphs = [...SET_APART, ...BLOCK];
    const text = docxText(paragraphs);
    expect(text).toBe(paragraphs.join('\n'));
    expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', ['MARA', 'TOM']]]);
  });

  it('the same script with no blank paragraphs still gives every cue', () => {
    const text = docxText([...SET_APART, ...BLOCK].filter((line) => line !== ''));
    expect(text).toBe('INT. DOCK - NIGHT\n\nRain.\n\nMARA\nHello.\n\nTOM\nHi.\n\nMARA\nGo.\n\nTOM\nWait.\nFog rolls in.\n\nTHE BOAT\ndrifts away.');
    expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', ['MARA', 'TOM', 'THE BOAT']]]);
  });

  it('three set apart and one without: all four are cues', () => {
    const paragraphs = ['INT. DOCK - NIGHT', '', 'Rain.', '', 'MARA', 'Hello.', '', 'TOM', 'Hi.', '', 'MARA', 'Go.', 'TOM', 'Wait.'];
    const text = docxText(paragraphs);
    expect(text).toBe('INT. DOCK - NIGHT\n\nRain.\n\nMARA\nHello.\n\nTOM\nHi.\n\nMARA\nGo.\n\nTOM\nWait.');
    expect(scenesOf(text)).toEqual([['INT. DOCK - NIGHT', ['MARA', 'TOM']]]);
  });

  it('a cue right after a heading counts on neither side, and still gets its blank line', () => {
    const paragraphs = [...SET_APART, 'EXT. PIER - DAY', 'MARA', 'Fog.', ...BLOCK];
    const text = docxText(paragraphs);
    expect(text).toBe(`${SET_APART.join('\n')}\nEXT. PIER - DAY\n\nMARA\nFog.\n${BLOCK.join('\n')}`);
    expect(scenesOf(text)).toEqual([
      ['INT. DOCK - NIGHT', ['MARA', 'TOM']],
      ['EXT. PIER - DAY', ['MARA']],
    ]);
  });
});
