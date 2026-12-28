import { describe, expect, it } from 'vitest';
import type { ScriptScene } from '../../core/script/script';
import { readScript, readWordScript, type ReadScript } from './chooseAndRead';

// More script formats (Kevin, Dec 12): the same script as a Fountain file, a plain text file (UTF-8, UTF-16 and
// Windows-1252), Markdown and a Word document's paragraphs gives the same scenes: number, heading, INT/EXT, place, time
// and speakers. Made-up scripts only (Harbor Lights; MARA and TOM), once in Spanish with its accents.

const ENGLISH = `INT. HARBOR OFFICE - NIGHT #1#

Rain on the glass. MARA counts the boats in.

MARA
(quietly)
Six out. Five back.

TOM
Then we wait.

EXT. DOCK - DAWN #2#

The fog lifts.

MARA (V.O.)
He always came back.
`;

const ENGLISH_MD = `# Harbor Lights

## INT. HARBOR OFFICE - NIGHT #1#

Rain on the glass. **MARA** counts the boats in.

**MARA**
*(quietly)*
Six out. Five back.

**TOM**
Then we wait.

---

**EXT. DOCK - DAWN #2#**

The fog lifts.

> **MARA (V.O.)**
> He always came back.
`;

const ENGLISH_WORD = [
  'Harbor Lights',
  'INT. HARBOR OFFICE - NIGHT #1#',
  'Rain on the glass. MARA counts the boats in.',
  'MARA',
  '(quietly)',
  'Six out. Five back.',
  'TOM',
  'Then we wait.',
  'EXT. DOCK - DAWN #2#',
  'The fog lifts.',
  'MARA (V.O.)',
  'He always came back.',
];

const SPANISH = `INT. CAFETERÍA DEL PUERTO - NOCHE

Llueve. MARÍA cuenta los barcos.

MARÍA
¿Seis fuera y cinco de vuelta?

TOMÁS
Esperamos.

EXT. MUELLE - AMANECER

La niebla se levanta.
`;

const SPANISH_MD = `**INT. CAFETERÍA DEL PUERTO - NOCHE**

Llueve. MARÍA cuenta los barcos.

**MARÍA**
¿Seis fuera y cinco de vuelta?

**TOMÁS**
Esperamos.

# EXT. MUELLE - AMANECER
La niebla se levanta.
`;

const SPANISH_WORD = ['INT. CAFETERÍA DEL PUERTO - NOCHE', 'Llueve. MARÍA cuenta los barcos.', 'MARÍA', '¿Seis fuera y cinco de vuelta?', 'TOMÁS', 'Esperamos.', 'EXT. MUELLE - AMANECER', 'La niebla se levanta.'];

const utf8 = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;
const utf16 = (text: string, bigEndian: boolean): ArrayBuffer => {
  const out = new Uint8Array(2 + text.length * 2);
  out.set(bigEndian ? [0xfe, 0xff] : [0xff, 0xfe]);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out.set(bigEndian ? [code >> 8, code & 0xff] : [code & 0xff, code >> 8], 2 + i * 2);
  }
  return out.buffer;
};
/** The text in Windows-1252, as an older Windows editor saves it (every character here is in it). */
const windows1252 = (text: string): ArrayBuffer => {
  const decoder = new TextDecoder('windows-1252');
  const codes = new Map<string, number>();
  for (let b = 0; b < 256; b += 1) codes.set(decoder.decode(new Uint8Array([b])), b);
  return new Uint8Array(Array.from(text, (char) => codes.get(char) ?? 0x3f)).buffer;
};

const what = (scenes: ScriptScene[]) =>
  scenes.map(({ number, heading, intExt, location, dayNight, otherTime, characters }) => ({ number, heading, intExt, location, dayNight, otherTime, characters }));

describe.each([
  { language: 'English', fountain: ENGLISH, markdown: ENGLISH_MD, word: ENGLISH_WORD },
  { language: 'Spanish', fountain: SPANISH, markdown: SPANISH_MD, word: SPANISH_WORD },
])('the same script in every format ($language)', ({ language, fountain, markdown, word }) => {
  const twins: [string, () => Promise<ReadScript>, ReadScript['format'], boolean][] = [
    ['.txt in UTF-8', () => readScript('Harbor Lights.txt', utf8(fountain)), 'txt', false],
    ['.txt in UTF-16 (little end first)', () => readScript('Harbor Lights.txt', utf16(fountain, false)), 'txt', false],
    ['.txt in UTF-16 (big end first)', () => readScript('Harbor Lights.TXT', utf16(fountain, true)), 'txt', false],
    ['.txt in Windows-1252', () => readScript('Harbor Lights.txt', windows1252(fountain)), 'txt', language === 'Spanish'],
    ['.md', () => readScript('Harbor Lights.md', utf8(markdown)), 'md', false],
    ['.docx', () => Promise.resolve(readWordScript(word)), 'docx', false],
  ];

  it.each(twins)('%s finds the Fountain file’s scenes', async (_name, read, format, wasWindows1252) => {
    const reference = await readScript('Harbor Lights.fountain', utf8(fountain));
    expect(reference.format).toBe('fountain');
    expect(reference.script.scenes.length).toBe(2);
    const twin = await read();
    expect(twin.format).toBe(format);
    // An English script in plain ASCII is UTF-8 too: only one with accents shows it was read as Windows-1252.
    expect(twin.windows1252).toBe(wasWindows1252);
    expect(what(twin.script.scenes)).toEqual(what(reference.script.scenes));
    // Its accents read right, in every encoding.
    expect(twin.text).toContain(language === 'Spanish' ? '¿Seis fuera y cinco de vuelta?' : 'Six out. Five back.');
  });
});
