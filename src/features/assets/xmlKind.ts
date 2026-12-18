// Whether an `.xml` file may be kept in Assets and given back (Kevin, Dec 13 and 18): only when its bytes aren't a web
// page or a drawing. A browser treats an `.xml` whose elements are in the XHTML or SVG namespace as a live page and runs
// its script, so the name alone can't keep "web pages and svg" off. Rust holds the same rule and is the wall
// (src-tauri/src/xml_kind.rs: Save a copy and a department's copy refuse such a file); both are tested against one list
// of cases (src-tauri/testdata/xml-kind-cases.json), so the two can't drift. The page refuses to add one, since Assets
// takes nothing it couldn't give back.
//
// The rule: the bytes are read as ASCII (UTF-16 by its mark or its first `<`, each code unit over 0x7F as `?`; a UTF-32,
// EBCDIC or UTF-7 start can't be read, so it isn't plain). Not plain when the text, without case, holds the XHTML or SVG
// namespace, an `<?xml-stylesheet` or an `<!ENTITY`; when an `xmlns` attribute's value holds `&` (a character reference
// can spell a namespace the scan can't see); or when the XML declaration names an encoding other than the five listed.
// Anything else is plain, text that isn't XML at all included.

const NEEDLES = ['www.w3.org/1999/xhtml', 'www.w3.org/2000/svg', '<?xml-stylesheet', '<!entity'];
const ENCODINGS = new Set(['utf-8', 'utf-16', 'us-ascii', 'iso-8859-1', 'windows-1252']);
/** How far into the text an XML declaration is looked for. */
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
const isNameChar = (c: string): boolean => /^[a-z0-9._-]$/.test(c);
/** Lower case, A to Z only, as Rust's `to_ascii_lowercase`. */
const lower = (text: string): string => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Whether the XML declaration at the start of `head` (lower case) names no encoding, or one of ENCODINGS. */
function declarationPlain(head: string): boolean {
  if (!head.startsWith('<?xml') || !isSpace(head.charAt(5))) return true;
  const rest = head.slice(5);
  const end = rest.indexOf('?>');
  const declaration = end === -1 ? rest : rest.slice(0, end);
  const at = declaration.indexOf('encoding');
  if (at === -1) return true;
  // encoding, spaces, =, spaces, a quote, the value, the same quote; anything else is an encoding the check can't trust.
  const named = /^[ \t\r\n]*=[ \t\r\n]*(["'])(.*?)\1/s.exec(declaration.slice(at + 'encoding'.length));
  return named !== null && ENCODINGS.has(named[2] ?? '');
}

/** The text as ASCII, lower case, from the bytes; null when the check can't read them. */
function asText(bytes: Uint8Array): string | null {
  const start = bytes.subarray(0, 4);
  if (UNREADABLE.some((s) => startsWith(start, s))) return null;
  const big = startsWith(start, [0xfe, 0xff]) || startsWith(start, [0x00, 0x3c]);
  const utf16 = big || startsWith(start, [0xff, 0xfe]) || startsWith(start, [0x3c, 0x00]);
  const skip = startsWith(start, [0xff, 0xfe]) || startsWith(start, [0xfe, 0xff]) ? 2 : !utf16 && startsWith(start, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  const text = utf16
    ? // Each code unit one character (a pair's two, an odd last byte none), any over 0x7F as `?`.
      new TextDecoder(big ? 'utf-16be' : 'utf-16le', { ignoreBOM: true })
        .decode(bytes.subarray(skip, skip + ((bytes.length - skip) & ~1)))
        .replace(/[\u0080-￿]/g, '?')
    : // Byte by byte as it is: a byte over 0x7F becomes some other character, never one the rule looks for.
      new TextDecoder('latin1').decode(bytes.subarray(skip));
  return lower(text);
}

/**
 * Whether an `xmlns` or `xmlns:name` attribute (spaces allowed around `=`) has a value holding `&`: one character at a
 * time, as Rust's scan reads it, so the two read every text alike (an `xmlns` inside a value starts nothing).
 */
function namespaceHoldsReference(text: string): boolean {
  type State = 'idle' | 'named' | 'prefix' | 'beforeEquals' | 'afterEquals' | '"' | "'";
  let state: State = 'idle';
  for (let at = 0; at < text.length; at += 1) {
    const c = text.charAt(at);
    const inValue = state === '"' || state === "'";
    if (inValue && c === '&') return true;
    if (inValue) state = c === state ? 'idle' : state;
    else if ((state === 'named' || state === 'prefix') && c === '=') state = 'afterEquals';
    else if ((state === 'named' || state === 'prefix' || state === 'beforeEquals') && isSpace(c)) state = 'beforeEquals';
    else if (state === 'named' && c === ':') state = 'prefix';
    else if (state === 'prefix' && isNameChar(c)) state = 'prefix';
    else if (state === 'beforeEquals' && c === '=') state = 'afterEquals';
    else if (state === 'afterEquals' && isSpace(c)) state = 'afterEquals';
    else if (state === 'afterEquals' && (c === '"' || c === "'")) state = c;
    else state = 'idle';
    if (state !== '"' && state !== "'" && text.endsWith('xmlns', at + 1)) state = 'named';
  }
  return false;
}

/** Whether bytes may be kept and given back under an `.xml` name. */
export function xmlIsPlain(bytes: Uint8Array): boolean {
  const text = asText(bytes);
  if (text === null) return false;
  if (NEEDLES.some((needle) => text.includes(needle))) return false;
  if (namespaceHoldsReference(text)) return false;
  const head = text.slice(0, DECLARATION_MOST);
  const closed = head.indexOf('?>');
  return declarationPlain(closed === -1 ? head : head.slice(0, closed + 2));
}

/** Whether a name ends `.xml`, in any case: the only names the check is for. */
export const namesXml = (name: string): boolean => /\.xml$/i.test(name.trim());
