import { describe, expect, it } from 'vitest';
import { parseFountain } from './fountain';
import { markdownText } from './markdownText';

// More script formats (Kevin, Dec 12): a Markdown script's marks come off by rule, each rule beside its opposite, so the
// text left is one Fountain's own rules read as it stands. Made-up scripts only (Harbor Lights; MARA and TOM).

describe('markdownText: each rule and its opposite', () => {
  it.each([
    ['line ends of any kind become \\n', 'a\r\nb\rc\u2028d', 'a\nb\nc\nd'],
    ['spaces at a line’s end go', 'MARA   \nHello.\t ', 'MARA\nHello.'],
    ['spaces at a line’s start stay', '   Hello.', '   Hello.'],
    ['a code fence’s two lines become blank, its inside as written', 'a\n```js\n**x**  \n# y\n```\nb', 'a\n\n**x**  \n# y\n\nb'],
    ['a tilde fence too, up to 3 spaces in', '   ~~~~\n_x_\n   ~~~~\n_y_', '\n_x_\n\ny'],
    ['a fence never closed runs to the end', '```\n*a*\n[b](c)', '\n*a*\n[b](c)'],
    ['a shorter run doesn’t close a fence', '````\n```\n````', '\n```\n'],
    ['four spaces in is no fence', '    ```\n*a*', '    ```\na'],
    ['backticks on one line are inline code, no fence', '```a``` *b*', '```a``` b'],
    ['quote marks at a line’s start come off, nested too', '> MARA\n>> Hello.\n> > There.', 'MARA\nHello.\nThere.'],
    ['a > inside a line stays', 'TOM > MARA', 'TOM > MARA'],
    ['a rule of - * or _ becomes a blank line', 'a\n\n---\n\n* * *\n\n___\nb', 'a\n\n\n\n\n\n\nb'],
    ['a rule needs three', 'a\n\n--\n\n**', 'a\n\n--\n\n**'],
    ['a rule holds nothing else', '- - x', '- - x'],
    ['a list stays', '* one\n- two\n+ three\n1. four', '* one\n- two\n+ three\n1. four'],
    ['a heading’s underline of = becomes blank', 'Harbor Lights\n===\nb', 'Harbor Lights\n\nb'],
    ['a heading’s underline of - becomes blank', 'Harbor Lights\n---\nb', 'Harbor Lights\n\nb'],
    ['=== after a blank line stays: Fountain’s page break', 'a\n\n===\n\nb', 'a\n\n===\n\nb'],
    ['=== first stays', '===\nb', '===\nb'],
    ['a # heading loses its marks and gets a blank line either side', 'a\n## INT. DOCK - NIGHT\nb', 'a\n\nINT. DOCK - NIGHT\n\nb'],
    ['a closing run of #s comes off', '# INT. DOCK - NIGHT ##', 'INT. DOCK - NIGHT'],
    ['a scene number at its end stays', '# INT. DOCK - NIGHT #4A#', 'INT. DOCK - NIGHT #4A#'],
    ['no doubled blank line round a heading', 'a\n\n# b\n\nc', 'a\n\nb\n\nc'],
    ['seven #s is no heading', '####### a', '####### a'],
    ['#s with no space after are no heading', '#hashtag', '#hashtag'],
    ['a link becomes its words', 'See [the dock](https://example.com/dock).', 'See the dock.'],
    ['a link with a title too', 'See [the dock](https://example.com/dock "Harbor").', 'See the dock.'],
    ['a picture’s link too', '![MARA at the dock](mara.png)', 'MARA at the dock'],
    ['an address holds no space', '[a](b c)', '[a](b c)'],
    ['other brackets stay', '[a] (b) [c]', '[a] (b) [c]'],
    ['a note stays', 'Rain. [[a note]]', 'Rain. [[a note]]'],
    ['an empty address stays', '[a]()', '[a]()'],
    ['** comes off', '**INT. DOCK - NIGHT**', 'INT. DOCK - NIGHT'],
    ['* and *** come off', '*(quietly)* and ***loud***', '(quietly) and loud'],
    ['_ and __ come off', '_soft_ and __hard__', 'soft and hard'],
    ['emphasis over a paragraph’s lines', '**MARA\nHello.**', 'MARA\nHello.'],
    ['snake_case stays', 'snake_case_name', 'snake_case_name'],
    ['2 * 3 stays', '2 * 3 = 6', '2 * 3 = 6'],
    ['a row of underscores stays', 'Sign: ________', 'Sign: ________'],
    ['emphasis never crosses a blank line', '*a\n\nb*', '*a\n\nb*'],
    ['an escape comes off and what follows is plain', 'INT. KITCHEN \\- DAY \\*not\\* \\[x\\](y)', 'INT. KITCHEN - DAY *not* [x](y)'],
    ['a backslash before a letter stays', 'C:\\Users', 'C:\\Users'],
    ['a backslash at a line’s end comes off', 'MARA\\\nHello.\\', 'MARA\nHello.'],
    ['an escaped backslash stays one', 'a\\\\b', 'a\\b'],
    ['inline code stays as written', 'Type `**x**` and `[a](b)`', 'Type `**x**` and `[a](b)`'],
    ['entities and HTML stay', 'A &amp; B <b>bold</b> <span class="a_b">x</span>', 'A &amp; B <b>bold</b> <span class="a_b">x</span>'],
    ['a table stays', '| A | B |\n|---|---|\n| 1 | 2 |', '| A | B |\n|---|---|\n| 1 | 2 |'],
    ['a boneyard stays', 'Rain. /*cut this*/ Fog.', 'Rain. /*cut this*/ Fog.'],
    ['a boneyard over two lines of a paragraph stays', 'Rain. /*cut\nthis*/ Fog.', 'Rain. /*cut\nthis*/ Fog.'],
    ['a boneyard after a heading in ** stays, the ** off', '**INT. DOCK - NIGHT** /*old name*/', 'INT. DOCK - NIGHT /*old name*/'],
    ['a * before a / is no mark', '*this*/that', '*this*/that'],
    ['a * after a / is no mark', 'and/*or*', 'and/*or*'],
    ['a * with a / on neither side still is one', 'a / *b* / c', 'a / b / c'],
    ['/** and **/ are as before', '/**bold**/', '/bold/'],
  ])('%s', (_name, source, expected) => {
    expect(markdownText(source)).toBe(expected);
  });

  it('leaves a boneyard for Fountain to leave out', () => {
    const source = '**INT. DOCK - NIGHT** /*old name*/\n\nRain. /*cut\nthis*/ Fog.\n\n**MARA**\nHello.\n';
    const text = markdownText(source);
    expect(text).toBe('INT. DOCK - NIGHT /*old name*/\n\nRain. /*cut\nthis*/ Fog.\n\nMARA\nHello.\n');
    const scenes = parseFountain(text).scenes;
    expect(scenes.map((s) => [s.heading, s.characters])).toEqual([['INT. DOCK - NIGHT', ['MARA']]]);
    expect(parseFountain(markdownText('INT. DOCK - NIGHT\n\n/*CUT\nTHIS*/\n\nMARA\nHello.\n')).scenes.map((s) => s.characters)).toEqual([['MARA']]);
  });

  it('reads two million line ends in one pass', () => {
    const start = performance.now();
    expect(markdownText('\n'.repeat(2_000_000)).length).toBe(2_000_000);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('reads Google Docs’ escapes', () => {
    const source = '**INT\\. KITCHEN \\- DAY**\n\nMARA pours coffee\\. It costs \\$3\\.\n\n**MARA**  \n\\(quietly\\) Is it 1\\+1?';
    expect(markdownText(source)).toBe('INT. KITCHEN - DAY\n\nMARA pours coffee. It costs $3.\n\nMARA\n(quietly) Is it 1+1?');
  });
});

const CLAUDE = `# Harbor Lights

*A short film*

---

**INT. HARBOR OFFICE - NIGHT**

Rain on the glass. MARA (40s) counts the boats in.

**MARA**
*(quietly)*
Six out. Five back.

**TOM**
Then we wait.

## EXT. DOCK - DAWN

The fog lifts. TOM is gone.

**MARA (V.O.)**
He always came back.

> **CUT TO:**

**INT. HARBOR OFFICE - DAY**

MARA alone, by the radio.
`;

const TWIN = `Harbor Lights

A short film

INT. HARBOR OFFICE - NIGHT

Rain on the glass. MARA (40s) counts the boats in.

MARA
(quietly)
Six out. Five back.

TOM
Then we wait.

EXT. DOCK - DAWN

The fog lifts. TOM is gone.

MARA (V.O.)
He always came back.

CUT TO:

INT. HARBOR OFFICE - DAY

MARA alone, by the radio.
`;

describe('markdownText: a screenplay as Claude writes one', () => {
  it('finds its Fountain twin’s scenes and speakers exactly', () => {
    const scenes = parseFountain(markdownText(CLAUDE)).scenes;
    expect(scenes).toEqual(parseFountain(TWIN).scenes);
    expect(scenes.map((s) => [s.heading, s.characters])).toEqual([
      ['INT. HARBOR OFFICE - NIGHT', ['MARA', 'TOM']],
      ['EXT. DOCK - DAWN', ['MARA']],
      ['INT. HARBOR OFFICE - DAY', []],
    ]);
  });
});

// As fountain.ts's S1.3 scanners: a hostile line read in one pass, under the bound script.test.ts uses.
describe('markdownText on hostile lines', () => {
  const timed = (read: () => unknown): number => {
    const start = performance.now();
    read();
    return performance.now() - start;
  };

  it.each(['[', '[a](', '[a]( ', ']( ', '*', '* a', '**a', '_a_', '*_', '\\\\', '>', '#', '- ', '![', '[a](b "', '`', '` ``', '*a **a ', '**a *a ', 'a**b*'])(
    'reads %j at 100,000 repeats in one pass',
    (unit) => {
      const line = unit.repeat(100_000);
      expect(timed(() => markdownText(line))).toBeLessThan(1000);
      expect(timed(() => markdownText(`${line}\n${line}`))).toBeLessThan(1000);
    },
  );
});
