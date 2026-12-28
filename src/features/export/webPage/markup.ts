import { base64 } from './base64';
import { CLASS_NAMES } from './style';

// The web page's writer (Export as a web page): the only code that makes markup. A project can come from someone else
// and the page goes to people outside the production, so nothing typed in a project may put markup, a script, a request
// or another kind of link into it. Everything here works by allow-list:
// - Markup is a brand no other file can make (a symbol this file never exports, checked again at run time), so a string
//   is never markup: whatever a section passes as a child is text, escaped.
// - Elements from a fixed list, attributes from a fixed list per name, each value checked; `href`, `src`, `style` and
//   any `on…` can't be asked for. Links come only from link() (http and https), jump() (`#id`), phone() and mail().
// - Text drops what could reorder or hide what it says (control characters, bidi controls and marks, lone surrogates).
// Everything is linear in what it is given: markup is a tree of parts joined once, at the end.

declare const brand: unique symbol;

/** A piece of the page this file made. */
export interface Markup {
  readonly [brand]: true;
}

type Part = string | Markup;

/** What each piece of markup holds: its parts in order (strings already written as markup). Only this file reads it. */
const held = new WeakMap<object, readonly Part[]>();

function mint(parts: readonly Part[]): Markup {
  const made = Object.freeze({}) as Markup;
  held.set(made, parts);
  return made;
}

/** Whether a value is markup this file made. */
export const isMarkup = (value: unknown): value is Markup => typeof value === 'object' && value !== null && held.has(value);

// -- Text -----------------------------------------------------------------------------------------------------------------

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

/** The most combining marks kept on one letter. */
const MOST_MARKS = 8;
/** A run long enough to hold more than 8 marks: marks and characters that draw nothing, together. */
const MARK_RUN = /[\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}]{9,}/gu;
const COMBINING = /^[\p{Mn}\p{Me}]$/u;

/**
 * Text as it can be shown: every kind of line break made a line feed (a carriage return, alone as an old Mac file has it
 * or before a line feed; a vertical tab, as Word pastes one; a form feed, a next line, a line or a paragraph separator),
 * so an address keeps its lines wherever it was typed, and in every browser alike; NUL and the other C0 and C1 controls
 * dropped (tab kept), DEL too; every character that only turns text round dropped: the bidi embeddings, overrides and
 * isolates (U+202A to U+202E, U+2066 to U+2069) and the marks nobody sees (U+200E, and U+200F and U+061C, which before a
 * phone number show its groups last to first); a lone surrogate made U+FFFD, at most 8 combining marks on a letter. One
 * pass, by code unit, then one for the marks, with no lookbehind (Safari before 16.4 can't parse one).
 */
export function cleanText(value: string): string {
  const out: string[] = [];
  let run = 0;
  const flush = (end: number) => {
    if (end > run) out.push(value.slice(run, end));
  };
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c === 0x0d || c === 0x0b || c === 0x0c || c === 0x85 || c === 0x2028 || c === 0x2029) {
      flush(i);
      if (c !== 0x0d || value.charCodeAt(i + 1) !== 0x0a) out.push('\n');
      run = i + 1;
      continue;
    }
    const control = (c < 0x20 && c !== 0x09 && c !== 0x0a) || (c >= 0x7f && c <= 0x9f);
    const bidi = (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0x200e || c === 0x200f || c === 0x061c;
    if (control || bidi) {
      flush(i);
      run = i + 1;
      continue;
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      flush(i);
      out.push('\uFFFD');
      run = i + 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      flush(i);
      out.push('\uFFFD');
      run = i + 1;
    }
  }
  flush(value.length);
  // Combining marks by the thousand stack up and paint over the lines above: at most 8 in a row, the rest dropped. Eight
  // leaves every script as it is written (Tibetan, Burmese and pointed Hebrew stay under it). A character nobody sees (a
  // zero-width joiner or space, a soft hyphen, a word joiner, a BOM, a tag letter) draws nothing, so the marks after it
  // still stack on the same letter: the run is of marks and those together, and only its marks are counted. Within a
  // run, the first 8 marks stay, later ones go, and every other character stays. One pass, linear: no backtracking
  // beyond the run itself.
  return out.join('').replace(MARK_RUN, (run) => {
    let marks = 0;
    let kept = '';
    for (const c of run) {
      if (COMBINING.test(c)) {
        marks += 1;
        if (marks > MOST_MARKS) continue;
      }
      kept += c;
    }
    return kept;
  });
}

/**
 * A text as a reader of the page reads it, for the window's list, which looks for a phone or an email in this and never
 * shows it: cleaned; without the characters that draw nothing, or the marks drawn over, under and round others (a number
 * typed in keycaps, or underlined digit by digit); its blanks run together. A text on one line has its line breaks run
 * together too, as a browser shows them; one the page prints by lines() (`keepsLines`) keeps each line apart.
 */
export function seenText(value: string, keepsLines = false): string {
  const read = cleanText(value).replace(/[\p{Default_Ignorable_Code_Point}\p{Mn}\p{Me}]+/gu, '');
  return read.replace(keepsLines ? /[\p{Zs}\t\u2800]+/gu : /[\p{Zs}\t\n\u2800]+/gu, ' ');
}

/** Text written for the page: cleaned, then `& < > " '` and the backtick escaped. */
const escaped = (value: string): string => cleanText(value).replace(/[&<>"'`]/g, (c) => ESCAPES[c] ?? '');

/** Words for the page, as text. */
export function text(value: string): Markup {
  return mint([escaped(value)]);
}

/** Text with its line breaks kept: each line as text, `<br>` between. */
export function lines(value: string): Markup {
  const parts: Part[] = [];
  for (const [n, line] of cleanText(value).split('\n').entries()) {
    if (n > 0) parts.push('<br>');
    parts.push(escaped(line));
  }
  return mint(parts);
}

/** Pieces side by side, as one. */
export function join(...children: readonly Child[]): Markup {
  return mint(children.flatMap(childParts));
}

// -- Elements ---------------------------------------------------------------------------------------------------------

/** Every element the page may hold. A link, a picture and the head's own are made by their functions below. */
const TAGS: ReadonlySet<string> = new Set([
  'body',
  'header',
  'nav',
  'main',
  'section',
  'article',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'p',
  'span',
  'div',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'details',
  'summary',
  'figure',
  'figcaption',
  'time',
  'strong',
  'small',
  'pre',
]);

export type Tag =
  | 'body'
  | 'header'
  | 'nav'
  | 'main'
  | 'section'
  | 'article'
  | 'footer'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'p'
  | 'span'
  | 'div'
  | 'ul'
  | 'ol'
  | 'li'
  | 'dl'
  | 'dt'
  | 'dd'
  | 'table'
  | 'thead'
  | 'tbody'
  | 'tr'
  | 'th'
  | 'td'
  | 'details'
  | 'summary'
  | 'figure'
  | 'figcaption'
  | 'time'
  | 'strong'
  | 'small'
  | 'pre';

/** What goes inside an element: markup, words, nothing, or a list of these. */
export type Child = Markup | string | null | false | undefined | readonly Child[];

/** The attributes an element may be given. None takes an address or a style. */
export interface Attributes {
  readonly class?: string;
  readonly id?: string;
  readonly lang?: string;
  readonly alt?: string;
  readonly scope?: 'row' | 'col' | 'rowgroup' | 'colgroup';
  readonly colspan?: number;
  readonly width?: number;
  readonly height?: number;
  readonly 'aria-label'?: string;
  readonly 'aria-labelledby'?: string;
  readonly 'aria-hidden'?: 'true';
  readonly role?: 'list' | 'listitem' | 'note' | 'img' | 'presentation' | 'group';
  readonly datetime?: string;
  readonly open?: boolean;
}

const ID = /^[a-z][a-z0-9-]*$/;
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$|^\d{2}:\d{2}$/;
const ROLES: ReadonlySet<string> = new Set(['list', 'listitem', 'note', 'img', 'presentation', 'group']);
const SCOPES: ReadonlySet<string> = new Set(['row', 'col', 'rowgroup', 'colgroup']);
const whole = (value: unknown, most: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= most;

/** Each attribute's check, by name; a value that fails it is a bug in the page's code, and throws. */
const CHECKS: Readonly<Record<keyof Attributes, (value: unknown) => boolean>> = {
  class: (value) => typeof value === 'string' && value.split(' ').every((name) => CLASS_NAMES.has(name)),
  id: (value) => typeof value === 'string' && ID.test(value),
  lang: (value) => typeof value === 'string' && LANG.test(value),
  alt: (value) => typeof value === 'string',
  scope: (value) => typeof value === 'string' && SCOPES.has(value),
  colspan: (value) => whole(value, 1000) && value >= 1,
  width: (value) => whole(value, 100_000),
  height: (value) => whole(value, 100_000),
  'aria-label': (value) => typeof value === 'string',
  'aria-labelledby': (value) => typeof value === 'string' && ID.test(value),
  'aria-hidden': (value) => value === 'true',
  role: (value) => typeof value === 'string' && ROLES.has(value),
  datetime: (value) => typeof value === 'string' && DATETIME.test(value),
  open: (value) => typeof value === 'boolean',
};

function attributeParts(attributes: Attributes): string {
  let written = '';
  for (const [name, value] of Object.entries(attributes) as [keyof Attributes, unknown][]) {
    if (value === undefined) continue;
    const check = Object.hasOwn(CHECKS, name) ? CHECKS[name] : undefined;
    if (!check || !check(value)) throw new Error(`The web page can't take ${name} here.`);
    if (value === false) continue;
    const said = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
    written += value === true ? ` ${name}` : ` ${name}="${escaped(said)}"`;
  }
  return written;
}

const isList = (child: Child): child is readonly Child[] => Array.isArray(child);

function childParts(child: Child): Part[] {
  if (child === null || child === false || child === undefined) return [];
  if (typeof child === 'string') return [escaped(child)];
  // A list goes in as one child: spread into arguments, a very long one (a scene of 65,536 frames) passes the most
  // arguments a call can have in WebKit, and the export would stop with the engine's own error.
  if (isList(child)) return child.flatMap(childParts);
  if (!isMarkup(child)) throw new Error('The web page takes only text and its own markup.');
  return [child];
}

/** An element from the list, its attributes checked, its children text or this file's markup. */
export function el(tag: Tag, attributes: Attributes, ...children: readonly Child[]): Markup {
  if (!TAGS.has(tag)) throw new Error(`The web page has no ${tag} element.`);
  return mint([`<${tag}${attributeParts(attributes)}>`, ...children.flatMap(childParts), `</${tag}>`]);
}

// -- Links ------------------------------------------------------------------------------------------------------------

/**
 * Only an address that is plainly a web address: no space, control, double quote, angle bracket, backtick or backslash
 * anywhere, the scheme first. The apostrophe alone is let through: encodeURIComponent leaves it as it is, so an address
 * such as "12 O'Connell St" or "Joe's Diner" would otherwise lose its directions link. It is harmless here: the address
 * is parsed next (URL.href writes it %27 in a query) and escaped after that (`&#39;`) inside a double-quoted attribute.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what's refused here
const WEB_ADDRESS = /^https?:\/\/[^\s"<>`\\\u0000-\u001f\u007f-\u009f]+$/i;

/** A link's own attributes: where it goes, and that it takes nothing of the page with it. */
const linkOpen = (href: string, className?: string): string =>
  `<a href="${escaped(href)}"${className === undefined ? '' : attributeParts({ class: className })} rel="noopener noreferrer nofollow">`;

/**
 * A web link: only an address that parses with protocol http: or https: and no user name or password, written as the
 * parser gives it (URL.href); anything else, the words alone.
 */
export function link(address: string, words: Child, options: { class?: string } = {}): Markup {
  if (!WEB_ADDRESS.test(address)) return join(words);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return join(words);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '' || url.hostname === '') return join(words);
  return mint([linkOpen(url.href, options.class), ...childParts(words), '</a>']);
}

/** A link to a place on the page: `#id`, an id the page made itself. */
export function jump(id: string, words: Child, options: { class?: string } = {}): Markup {
  if (!ID.test(id)) throw new Error('The web page jumps only to its own ids.');
  return mint([`<a href="#${id}"${options.class === undefined ? '' : attributeParts({ class: options.class })}>`, ...childParts(words), '</a>']);
}

/**
 * What a typed phone number may hold to be dialled: digits and the usual separators, a + at the start. Never `*` or `#`
 * (a phone runs codes such as `*21*…#` that forward its calls) and never `/` (two numbers typed in one field would join
 * into one wrong one).
 */
const PHONE = /^\+?[0-9 ().-]+$/;

/** The most digits a phone number has (E.164). */
const MOST_DIGITS = 15;

/**
 * A phone number: a `tel:` link of its digits (and a `+` first) when what was typed is only digits and the usual
 * separators, 3 to 15 digits; else the text. With `contacts` false (every phone and email left out) only ever the text.
 */
export function phone(number: string, contacts: boolean): Markup {
  const typed = number.trim();
  if (!contacts || !PHONE.test(typed)) return text(number);
  const digits = typed.replace(/[^0-9]/g, '');
  if (digits.length < 3 || digits.length > MOST_DIGITS) return text(number);
  return mint([`<a href="tel:${typed.startsWith('+') ? '+' : ''}${digits}">`, escaped(number), '</a>']);
}

/** One plain address: no space, comma, semicolon, question mark, percent sign or quote, so nothing else can come in. */
const EMAIL = /^([A-Za-z0-9._+-]{1,64})@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+)$/;

/**
 * An email address: a `mailto:` link for one plain address, percent-encoded, so no header, second address or subject can
 * come in; else the text. With `contacts` false, only ever the text.
 */
export function mail(address: string, contacts: boolean): Markup {
  const typed = address.trim();
  const match = EMAIL.exec(typed);
  if (!contacts || !match || typed.length > 254) return text(address);
  const [, local = '', domain = ''] = match;
  return mint([`<a href="mailto:${encodeURIComponent(local)}@${encodeURIComponent(domain)}">`, escaped(address), '</a>']);
}

// -- Pictures ---------------------------------------------------------------------------------------------------------

export type PictureType = 'image/jpeg' | 'image/png';

/** Whether the bytes start as a picture of that type does. */
export function picturedAs(bytes: Uint8Array, type: PictureType): boolean {
  if (type === 'image/png') return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

declare const encodedBrand: unique symbol;

/**
 * A picture's bytes checked and written as base64 as soon as it is made, so the bytes can be let go and a long board
 * isn't held twice. Only this file makes one, from bytes that start as their type does.
 */
export interface EncodedPicture {
  readonly [encodedBrand]: true;
}

const encodings = new WeakMap<object, { type: PictureType; base64: string }>();

/** The bytes as base64 for picture(), or null when they aren't that type's. */
export function encodePicture(bytes: Uint8Array, type: PictureType): EncodedPicture | null {
  if (!picturedAs(bytes, type)) return null;
  const made = Object.freeze({}) as EncodedPicture;
  encodings.set(made, { type, base64: base64(bytes) });
  return made;
}

/** How many characters an encoded picture's base64 has (for a page's size). */
export const encodedLength = (picture: EncodedPicture): number => encodings.get(picture)?.base64.length ?? 0;

/**
 * A picture inside the page, as a `data:` address, from its bytes or from encodePicture's; nothing when the bytes aren't
 * that type's.
 */
export function picture(source: Uint8Array | EncodedPicture, type: PictureType, options: { alt: string; width: number; height: number; class?: string }): Markup | null {
  let data: string;
  if (source instanceof Uint8Array) {
    if (!picturedAs(source, type)) return null;
    data = base64(source);
  } else {
    const encoded = encodings.get(source);
    if (!encoded || encoded.type !== type) return null;
    data = encoded.base64;
  }
  const { alt, width, height } = options;
  return mint([`<img src="data:${type};base64,`, data, `"${attributeParts({ alt, width: Math.round(width), height: Math.round(height), ...(options.class === undefined ? {} : { class: options.class }) })}>`]);
}

// -- The page -----------------------------------------------------------------------------------------------------------

/** The markup's text, for the page assembler alone: every part in order, joined once. */
export function markupText(markup: Markup): string {
  return markupStrings(markup).join('');
}

/** The markup's strings in order, unjoined: the page is encoded part by part (page.ts), never held as one string. */
export function markupStrings(markup: Markup): string[] {
  const out: string[] = [];
  const stack: Part[] = [markup];
  while (stack.length > 0) {
    const part = stack.pop() as Part;
    if (typeof part === 'string') {
      out.push(part);
      continue;
    }
    const parts = held.get(part);
    if (!parts) throw new Error('The web page takes only its own markup.');
    for (let i = parts.length - 1; i >= 0; i -= 1) stack.push(parts[i] as Part);
  }
  return out;
}

export interface DocumentParts {
  lang: string;
  /** The page's content security policy (pagePolicy). */
  policy: string;
  title: string;
  /** The app's own 32 px icon, PNG. */
  icon: Uint8Array;
  /** The one style sheet (style.ts), whose hash the policy names. */
  style: string;
  body: Markup;
}

/**
 * The whole document: the policy first in its head, then the charset, no DNS prefetch, robots, referrer, viewport, icon,
 * title and the one style element; then the body.
 */
export function documentText(parts: DocumentParts): string {
  return documentStrings(parts).join('');
}

/** The whole document's strings in order, unjoined (documentText's). */
export function documentStrings(parts: DocumentParts): string[] {
  if (!/^[A-Za-z-]{2,5}$/.test(parts.lang)) throw new Error('The web page needs a language.');
  if (!/^[\w\-' ;:./+=]+$/.test(parts.policy)) throw new Error('The web page needs its policy.');
  // The style sheet is the page's own; nothing in it may end its element or start another.
  if (/[<>]/.test(parts.style)) throw new Error('The style sheet holds markup.');
  if (!picturedAs(parts.icon, 'image/png')) throw new Error('The icon is not a PNG.');
  return [
    '<!doctype html>\n',
    `<html lang="${parts.lang}">\n`,
    '<head>\n',
    `<meta http-equiv="Content-Security-Policy" content="${parts.policy}">\n`,
    '<meta charset="utf-8">\n',
    // No host name looked up before a tap (Firefox may, for a page opened from disk).
    '<meta http-equiv="x-dns-prefetch-control" content="off">\n',
    '<meta name="robots" content="noindex, nofollow, noarchive">\n',
    '<meta name="referrer" content="no-referrer">\n',
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n',
    `<link rel="icon" type="image/png" href="data:image/png;base64,${base64(parts.icon)}">\n`,
    `<title>${escaped(parts.title)}</title>\n`,
    `<style>${parts.style}</style>\n`,
    '</head>\n',
    ...markupStrings(parts.body),
    '\n</html>\n',
  ];
}
