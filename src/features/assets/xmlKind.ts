// Whether an `.xml` file may be kept in Assets and given back (Kevin, Dec 13 and 18): only when its bytes aren't a web
// page, a drawing or an Office document. A browser treats XHTML, SVG and MathML elements in a local `.xml` as live and
// runs their script, and Office opens its own XML forms (`<?mso-application`, InfoPath's `<?mso-infoPathSolution`) as
// documents, so the name alone can't keep "web pages and svg" off. Rust holds the same rule and is the wall
// (src-tauri/src/xml_kind.rs: Save a copy and a department's copy refuse such a file); both are tested against one list
// of cases (src-tauri/testdata/xml-kind-cases.json), so the two can't drift. The page refuses to add one, since Assets
// takes nothing it couldn't give back.
//
// The rule, in this order (Dec 18, after break-it reviews; Rust's streaming form reaches the same verdicts):
// a. The bytes are read as ASCII: UTF-16 by its mark or its first `<` (each code unit over 0x7F as U+0080, which counts
//    as a name's character, as a byte over 0x7F does), anything else byte by byte. A UTF-32, EBCDIC or UTF-7 start
//    can't be read, so it isn't plain.
// b. A control character other than tab, line feed and carriage return isn't plain: XML allows none, and ESC drives
//    ISO-2022-JP, whose escapes print nothing and so could break a word the scan looks for but not the browser's.
// c. An XML declaration must close within its first 1024 characters, and name no encoding or one of the six listed.
// d. `<!` must start a comment, a CDATA section or the one DOCTYPE: no ENTITY, ATTLIST, ELEMENT or NOTATION anywhere,
//    so an internal subset can't give an element a namespace or spell one through an entity. The DOCTYPE must be bare:
//    `<!DOCTYPE`, white space, a name, white space or none, `>` (`<!DOCTYPE xmeml>`). No SYSTEM or PUBLIC identifier,
//    no quoted literal, no internal subset: with an external subset or a parameter-entity reference, an undeclared
//    entity isn't an error (XML 1.0, WFC Entity Declared) and a parser may drop it from an attribute value, so
//    `x&bogus;html` could read as `xhtml`; and a public identifier a browser knows switches on its HTML entity table.
//    A DOCTYPE not closed by the end of the file isn't plain.
// e. Numeric character references are decoded, once, as a parser does (`&#38;#46;` is the text `&#46;`), so a namespace
//    can't hide behind one.
// f. A named reference (`&`, an XML name, `;`) isn't plain unless it is one of XML's five exactly as XML spells them,
//    lower case (`&amp;` `&lt;` `&gt;` `&quot;` `&apos;`), wherever it is; the name is read before the text is
//    lower-cased, upper-case letters as name characters. With a bare DOCTYPE or none (rule d), no external subset can
//    exist, so any other one is a fatal error to every parser; the rule stays as a second lock, should a parser ever
//    resolve or drop one anyway. An `&` without a name and `;` after it is left as it is.
// g. The decoded text, without case, may not hold any of NEEDLES.
// Anything else is plain, text that isn't XML at all included.

const NEEDLES = [
  'www.w3.org/1999/xhtml',
  'www.w3.org/2000/svg',
  'www.w3.org/1998/math/mathml',
  '<?xml-stylesheet',
  '<?mso-',
];
const ENCODINGS = new Set(['utf-8', 'utf8', 'utf-16', 'us-ascii', 'iso-8859-1', 'windows-1252']);
/** The named references XML has without a DTD (rule f), exactly as XML spells them. */
const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);
/**
 * A named reference in the text as it is, case and all: an XML name's start (a letter in either case, `_`, `:`, any
 * character past ASCII, the UTF-16 reading's U+0080 included), its other characters (digits, `-` and `.` too), then `;`.
 */
const NAMED_REFERENCE = /&([A-Za-z_:\u0080-\uffff][A-Za-z0-9_:.\-\u0080-\uffff]*);/g;
/**
 * Each `<!doctype` in the lower-case text not followed by the bare form (rule d): white space, a name, white space or
 * none, `>`. Names as in NAMED_REFERENCE; the text is lower case here.
 */
const DOCTYPE_NOT_BARE = /<!doctype(?![ \t\r\n]+[a-z_:\u0080-\uffff][a-z0-9_:.\-\u0080-\uffff]*[ \t\r\n]*>)/;
/** How far into the text an XML declaration must close. */
const DECLARATION_MOST = 1024;
/** Starts the check can't read: UTF-32 by its mark or its first `<`, EBCDIC's `<?xm`, UTF-7's `<`. */
const UNREADABLE: readonly (readonly number[])[] = [
  [0x00, 0x00, 0xfe, 0xff],
  [0xff, 0xfe, 0x00, 0x00],
  [0x00, 0x00, 0x00, 0x3c],
  [0x3c, 0x00, 0x00, 0x00],
  [0x4c, 0x6f, 0xa7, 0x94],
  [0x2b, 0x41, 0x44, 0x77],
];

const startsWith = (bytes: Uint8Array, start: readonly number[]): boolean => bytes.length >= start.length && start.every((b, i) => bytes[i] === b);
const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\r' || c === '\n';
/** Lower case, A to Z only, as Rust's `to_ascii_lowercase`. */
const lower = (text: string): string => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * Whether the text (lower case) starts with no XML declaration, or with one that closes within DECLARATION_MOST
 * characters and names no encoding or one of ENCODINGS.
 */
function declarationPlain(text: string): boolean {
  if (!text.startsWith('<?xml') || !isSpace(text.charAt(5))) return true;
  const end = text.slice(0, DECLARATION_MOST).indexOf('?>');
  if (end === -1) return false;
  const declaration = text.slice(5, end);
  const at = declaration.indexOf('encoding');
  if (at === -1) return true;
  // encoding, spaces, =, spaces, a quote, the value, the same quote; anything else is an encoding the check can't trust.
  const named = /^[ \t\r\n]*=[ \t\r\n]*(["'])(.*?)\1/s.exec(declaration.slice(at + 'encoding'.length));
  return named !== null && ENCODINGS.has(named[2] ?? '');
}

/** The text as ASCII from the bytes, case as it is; null when the check can't read them. */
function asText(bytes: Uint8Array): string | null {
  const start = bytes.subarray(0, 4);
  if (UNREADABLE.some((s) => startsWith(start, s))) return null;
  const big = startsWith(start, [0xfe, 0xff]) || startsWith(start, [0x00, 0x3c]);
  const utf16 = big || startsWith(start, [0xff, 0xfe]) || startsWith(start, [0x3c, 0x00]);
  const skip = startsWith(start, [0xff, 0xfe]) || startsWith(start, [0xfe, 0xff]) ? 2 : !utf16 && startsWith(start, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  return utf16
    ? // Each code unit one character (a pair's two, an odd last byte none), any over 0x7F as U+0080 (rule a).
      new TextDecoder(big ? 'utf-16be' : 'utf-16le', { ignoreBOM: true })
        .decode(bytes.subarray(skip, skip + ((bytes.length - skip) & ~1)))
        .replace(/[\u0080-\uffff]/g, '\u0080')
    : // Byte by byte as it is: a byte over 0x7F becomes a character past ASCII: never one a needle holds, and a name's
      // character (rules d and f), as Rust's byte over 0x7F is.
      new TextDecoder('latin1').decode(bytes.subarray(skip));
}

/**
 * Numeric character references decoded once (`&#NNN;`, `&#xHH;`, `X` too), each under 0x80 as its character and any
 * other as `?`; a malformed one is left as it is.
 */
const decodeReferences = (text: string): string =>
  text.replace(/&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));/g, (_, hex: string | undefined, decimal: string | undefined) => {
    const value = hex === undefined ? Number.parseInt(decimal ?? '', 10) : Number.parseInt(hex, 16);
    return value < 0x80 ? String.fromCharCode(value) : '?';
  });

/** Whether bytes may be kept and given back under an `.xml` name. */
export function xmlIsPlain(bytes: Uint8Array): boolean {
  const raw = asText(bytes);
  if (raw === null) return false;
  // eslint-disable-next-line no-control-regex -- the rule is about control characters
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw)) return false;
  const text = lower(raw);
  if (!declarationPlain(text)) return false;
  if (/<!(?!--|\[cdata\[|doctype)/.test(text)) return false;
  if ((text.match(/<!doctype/g) ?? []).length > 1) return false;
  if (DOCTYPE_NOT_BARE.test(text)) return false;
  // Rule f on the text before lower case: `&LT;` isn't `&lt;`.
  for (const [, name] of raw.matchAll(NAMED_REFERENCE)) if (!XML_ENTITIES.has(name ?? '')) return false;
  const decoded = lower(decodeReferences(text));
  return !NEEDLES.some((needle) => decoded.includes(needle));
}

/** Whether a name ends `.xml`, in any case: the only names the check is for. Not trimmed, as Rust's `names_xml`. */
export const namesXml = (name: string): boolean => /\.xml$/i.test(name);
