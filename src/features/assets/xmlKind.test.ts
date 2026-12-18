import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { namesXml, xmlIsPlain } from './xmlKind';

// The page's side of the `.xml` rule (Kevin, Dec 18): the same list of cases Rust's xml_kind.rs is tested against, so the
// two can't drift. Made-up names only (Harbor Lights).

interface Case {
  name: string;
  text?: string;
  base64?: string;
  plain: boolean;
}

const cases = JSON.parse(readFileSync(new URL('../../../src-tauri/testdata/xml-kind-cases.json', import.meta.url), 'utf8')) as Case[];

const bytesOf = (entry: Case): Uint8Array => {
  if (entry.text !== undefined) return new TextEncoder().encode(entry.text);
  if (entry.base64 !== undefined) return new Uint8Array(Buffer.from(entry.base64, 'base64'));
  throw new Error(`${entry.name} has neither text nor base64`);
};

describe('whether an .xml may be kept and given back', () => {
  it('gives every case on the shared list its verdict', () => {
    expect(cases.length).toBeGreaterThanOrEqual(25);
    expect(cases.some((entry) => entry.plain)).toBe(true);
    expect(cases.some((entry) => !entry.plain)).toBe(true);
    const wrong = cases.filter((entry) => xmlIsPlain(bytesOf(entry)) !== entry.plain).map((entry) => entry.name);
    expect(wrong).toEqual([]);
  });

  it('finds a namespace anywhere in a long file', () => {
    const page = new TextEncoder().encode(`<shots>${' '.repeat(8180)}<x:s xmlns:x="http://www.w3.org/1999/xhtml"/></shots>`);
    expect(xmlIsPlain(page)).toBe(false);
    expect(xmlIsPlain(new TextEncoder().encode(`<shots>${' '.repeat(8180)}</shots>`))).toBe(true);
  });

  it('decodes each character reference once, however many leading zeros it has', () => {
    const namespace = (spelled: string): Uint8Array =>
      new TextEncoder().encode(`<shots><script xmlns="http://www${spelled}w3.org/1999/xhtml">alert(1)</script></shots>`);
    expect(xmlIsPlain(namespace('&#46;'))).toBe(false);
    expect(xmlIsPlain(namespace('&#x2e;'))).toBe(false);
    expect(xmlIsPlain(namespace('&#X2E;'))).toBe(false);
    expect(xmlIsPlain(namespace(`&#${'0'.repeat(10_000)}46;`))).toBe(false);
    expect(xmlIsPlain(namespace('&#38;#46;'))).toBe(true);
    expect(xmlIsPlain(namespace('&#46'))).toBe(true);
    expect(xmlIsPlain(namespace('&#x;'))).toBe(true);
    expect(xmlIsPlain(namespace('&#4294967342;'))).toBe(true);
  });

  it('takes only XML’s five named references, wherever they are', () => {
    const namespace = (spelled: string): Uint8Array =>
      new TextEncoder().encode(`<shots><script xmlns="http://www${spelled}w3.org/1999/xhtml">alert(1)</script></shots>`);
    expect(xmlIsPlain(namespace('&period;'))).toBe(false);
    expect(xmlIsPlain(namespace('&PERIOD;'))).toBe(false);
    // A reference resolves once: `&#38;period;` is the text `&period;`, and without its `;` it is no reference.
    expect(xmlIsPlain(namespace('&#38;period;'))).toBe(true);
    expect(xmlIsPlain(namespace('&period'))).toBe(true);
    const text = (body: string): Uint8Array => new TextEncoder().encode(`<shots><note>${body}</note></shots>`);
    for (const name of ['amp', 'lt', 'gt', 'quot', 'apos']) expect(xmlIsPlain(text(`Harbor &${name}; Lights`)), name).toBe(true);
    // XML's five are lower case only (Dec 18, fourth review): `&AMP;` and `&Quot;` are no more theirs than `&LT;`.
    for (const name of ['AMP', 'Quot', 'ampx', 'am', 'nbsp', 'a:b', 'é', '_x', 'r.d-1']) expect(xmlIsPlain(text(`Harbor &${name}; Lights`)), name).toBe(false);
    // Not a name after the `&`: left as it is.
    for (const body of ['fish & chips', '&1x;', '&-x;', '&;', '&&amp;']) expect(xmlIsPlain(text(body)), body).toBe(true);
  });

  it('is for names ending .xml, in any case', () => {
    expect(namesXml('Harbor Lights reel 1.xml')).toBe(true);
    expect(namesXml('Reel.XML')).toBe(true);
    expect(namesXml('Reel.fcpxml')).toBe(false);
    expect(namesXml('Reel.xml.txt')).toBe(false);
    // Not trimmed, as Rust's names_xml: a name ending in a space doesn't end .xml.
    expect(namesXml('Reel.xml ')).toBe(false);
  });
});
