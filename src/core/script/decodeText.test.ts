import { describe, expect, it } from 'vitest';
import { decodeText } from './decodeText';
import { parseFountain } from './fountain';

const bytes = (...values: number[]): ArrayBuffer => new Uint8Array(values).buffer;
const utf8 = (text: string): number[] => Array.from(new TextEncoder().encode(text));
const utf16 = (text: string, bigEndian: boolean): number[] => {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (bigEndian) out.push(code >> 8, code & 0xff);
    else out.push(code & 0xff, code >> 8);
  }
  return out;
};

const LINE = 'INT. CAFETERÍA - NOCHE\n\nMARA\n¿Quién es?';

describe('decodeText', () => {
  it('reads UTF-8 with and without its mark, the mark never in the text', () => {
    expect(decodeText(bytes(...utf8(LINE)))).toEqual({ text: LINE, windows1252: false });
    expect(decodeText(bytes(0xef, 0xbb, 0xbf, ...utf8(LINE)))).toEqual({ text: LINE, windows1252: false });
  });

  it('reads UTF-16 by its mark, both ways round', () => {
    expect(decodeText(bytes(0xff, 0xfe, ...utf16(LINE, false)))).toEqual({ text: LINE, windows1252: false });
    expect(decodeText(bytes(0xfe, 0xff, ...utf16(LINE, true)))).toEqual({ text: LINE, windows1252: false });
  });

  it('reads anything else as Windows-1252, and says so', () => {
    // é, ñ, curly quotes, an en dash and the euro sign, as an older Windows editor saves them.
    const read = decodeText(bytes(...utf8('Jos'), 0xe9, 0x20, ...utf8('Pe'), 0xf1, 0x61, 0x20, 0x93, 0x68, 0x69, 0x94, 0x20, 0x96, 0x20, 0x80, 0x35));
    expect(read).toEqual({ text: 'José Peña “hi” – €5', windows1252: true });
  });

  it('reads a UTF-8 file cut inside a character as Windows-1252, never with a replacement character', () => {
    const cut = utf8('MARÍA').slice(0, 4);
    const read = decodeText(bytes(...cut));
    expect(read.windows1252).toBe(true);
    expect(read.text).not.toContain('\uFFFD');
    expect(read.text).toBe('MAR\u00c3');
  });

  it('takes UTF-8’s mark off before reading the rest as Windows-1252, so the first heading is still one', () => {
    const read = decodeText(bytes(0xef, 0xbb, 0xbf, ...utf8('INT. DOCK - NIGHT\n\nFog. Jos'), 0xe9, ...utf8('.\n')));
    expect(read.windows1252).toBe(true);
    expect(read.text.startsWith('INT.')).toBe(true);
    expect(read.text).toBe('INT. DOCK - NIGHT\n\nFog. José.\n');
    expect(parseFountain(read.text).scenes.map((scene) => scene.heading)).toEqual(['INT. DOCK - NIGHT']);
  });

  it('leaves a mark that isn’t at the start, UTF-8’s three bytes and no more, as Windows-1252 reads them', () => {
    // Its opposite: only a mark at the very start is one. Bytes that read as `ï»¿` further on are that text.
    const read = decodeText(bytes(...utf8('Jos'), 0xe9, 0xef, 0xbb, 0xbf));
    expect(read).toEqual({ text: 'Joséï»¿', windows1252: true });
  });

  it('leaves no U+FEFF in the middle, in UTF-8 and in UTF-16, so the heading after one is read', () => {
    const joined = 'INT. DOCK - NIGHT\n\nFog.\n\n\uFEFFEXT. PIER - DAY\n\nRain.\n';
    const clean = 'INT. DOCK - NIGHT\n\nFog.\n\nEXT. PIER - DAY\n\nRain.\n';
    expect(decodeText(bytes(...utf8(joined)))).toEqual({ text: clean, windows1252: false });
    expect(decodeText(bytes(0xef, 0xbb, 0xbf, ...utf8(joined)))).toEqual({ text: clean, windows1252: false });
    expect(decodeText(bytes(0xff, 0xfe, ...utf16(joined, false)))).toEqual({ text: clean, windows1252: false });
    expect(decodeText(bytes(0xfe, 0xff, ...utf16(joined, true)))).toEqual({ text: clean, windows1252: false });
    expect(parseFountain(decodeText(bytes(...utf8(joined))).text).scenes.map((scene) => scene.heading)).toEqual([
      'INT. DOCK - NIGHT',
      'EXT. PIER - DAY',
    ]);
    // Its opposite: a text with no mark comes back as it is.
    expect(decodeText(bytes(...utf8(clean))).text).toBe(clean);
  });

  it('reads an empty file as empty UTF-8', () => {
    expect(decodeText(bytes())).toEqual({ text: '', windows1252: false });
  });
});
