import { characterName, eighthsFromLength, eighthsFromLines, parseHeading, printedLines, type Script, type ScriptScene } from './script';
import { t } from '../i18n';

// Final Draft (.fdx), an XML file of typed paragraphs: Scene Heading, Action, Character, Dialogue and so on, with each
// scene's number and length on the heading. Read with a small tag scanner rather than DOMParser, so it runs the same in
// the app, the MCP server and the tests; only the <Content> paragraphs are read (title page, headers and settings
// aren't the script).

interface Paragraph {
  type: string;
  number: string | null;
  /** SceneProperties' Length on a heading, as Final Draft writes it: `1 3/8`. */
  length: string | null;
  text: string;
  /** Where its <Paragraph> tag starts in the file's text. */
  at: number;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    // A number past Unicode is left as written rather than stopping the import.
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(attributes);
  const value = match?.[2] ?? match?.[3];
  return value === undefined ? null : decode(value);
}

/**
 * The paragraphs inside <Content> (the script's, or with `titlePage` the title page's), in order; a dual-dialogue
 * block's paragraphs come out one by one.
 */
function paragraphs(xml: string, titlePage = false): Paragraph[] {
  return scan(xml, titlePage).paragraphs;
}

interface Span {
  from: number;
  to: number;
}

interface Scanned {
  paragraphs: Paragraph[];
  /** Each <Content> read (the script's, or the title page's), from after its tag to its closing tag (or the end). */
  contents: Span[];
  /** Each <TitlePage> element, from its tag to after its closing tag (or the end). */
  titlePages: Span[];
}

/** One piece the tag scanner reads: a tag (its name and parts), text, or CDATA; `end` is just after it. */
export interface FdxToken {
  index: number;
  end: number;
  closing?: '' | '/';
  name?: string;
  attributes?: string;
  selfClosing?: '' | '/';
  text?: string;
  cdata?: string;
}

const NAME_START = /[A-Za-z]/;
const NAME_PART = /[\w:-]/;

/**
 * The file's tags, text and CDATA in order, in one pass (S1.3), read as this pattern reads them with matchAll:
 * `<(\/?)([A-Za-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>|([^<]+)|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>`
 * (comments and processing instructions, which carry nothing, aren't given). The pattern went back over the rest of
 * the file from every < it couldn't close, so a hostile script hung the window. Here a tag's search for its > walks
 * places outside quotes one by one (a quote jumps to its closing quote), and the walk from a place always ends the same
 * way, so the places of a walk that found no > are marked and a later walk stops at the first marked one. A comment's,
 * an instruction's or a CDATA's end is looked for once: with none after a place, there is none after any later one.
 */
export function* fdxTokens(xml: string): Generator<FdxToken> {
  // Places where a tag's walk to its > is known to find none (made on the first such walk).
  let noEnd: Uint8Array | null = null;
  // Per closing mark, the place from which none follows (xml.length + 1 while not known).
  const noneFrom = new Map<string, number>();
  const find = (mark: string, from: number): number => {
    if (from >= (noneFrom.get(mark) ?? xml.length + 1)) return -1;
    const at = xml.indexOf(mark, from);
    if (at === -1) noneFrom.set(mark, from);
    return at;
  };
  // A tag at `at` (a <), or null when it doesn't close.
  const tag = (at: number): FdxToken | null => {
    let i = at + 1;
    const closing = xml[i] === '/' ? '/' : '';
    if (closing === '/') i += 1;
    if (!NAME_START.test(xml[i] ?? '')) return null;
    const nameFrom = i;
    i += 1;
    while (i < xml.length && NAME_PART.test(xml[i] ?? '')) i += 1;
    const name = xml.slice(nameFrom, i);
    const attributesFrom = i;
    const walked: number[] = [];
    for (;;) {
      if (i >= xml.length || noEnd?.[i] === 1) break;
      const char = xml[i];
      if (char === '>') {
        return { index: at, end: i + 1, closing, name, attributes: xml.slice(attributesFrom, i), selfClosing: '' };
      }
      if (char === '/' && xml[i + 1] === '>') {
        return { index: at, end: i + 2, closing, name, attributes: xml.slice(attributesFrom, i), selfClosing: '/' };
      }
      walked.push(i);
      if (char === '"' || char === "'") {
        const close = find(char, i + 1);
        if (close === -1) break;
        i = close + 1;
      } else {
        i += 1;
      }
    }
    noEnd ??= new Uint8Array(xml.length);
    for (const place of walked) noEnd[place] = 1;
    return null;
  };
  let at = 0;
  while (at < xml.length) {
    if (xml[at] !== '<') {
      const next = xml.indexOf('<', at);
      const end = next === -1 ? xml.length : next;
      yield { index: at, end, text: xml.slice(at, end) };
      at = end;
      continue;
    }
    const read = tag(at);
    if (read) {
      yield read;
      at = read.end;
      continue;
    }
    if (xml.startsWith('<!--', at)) {
      const close = find('-->', at + 4);
      if (close !== -1) {
        at = close + 3;
        continue;
      }
    }
    if (xml.startsWith('<?', at)) {
      const close = find('?>', at + 2);
      if (close !== -1) {
        at = close + 2;
        continue;
      }
    }
    if (xml.startsWith('<![CDATA[', at)) {
      const close = find(']]>', at + 9);
      if (close !== -1) {
        yield { index: at, end: close + 3, cdata: xml.slice(at + 9, close) };
        at = close + 3;
        continue;
      }
    }
    // A < that starts nothing is passed over, as the pattern's search does.
    at += 1;
  }
}

/** The file read with the tag scanner: the paragraphs, and where the script's content and the title pages sit (7.7). */
function scan(xml: string, titlePage: boolean): Scanned {
  const out: Paragraph[] = [];
  const contents: Span[] = [];
  const titlePages: Span[] = [];
  const open: Paragraph[] = [];
  let inContent = false;
  // The title page has a <Content> of its own, which isn't the script. Counted by depth (round 4): a title page inside
  // another ends only where the outer one closes, so nothing between the two closing tags reads as the script.
  let titleDepth = 0;
  let inText = 0;
  for (const match of fdxTokens(xml)) {
    const { closing, name, attributes = '', selfClosing, text, cdata } = match;
    const paragraph = open.at(-1);
    const inTitlePage = titleDepth > 0;
    if (text !== undefined || cdata !== undefined) {
      if (paragraph && inText > 0 && inTitlePage === titlePage) paragraph.text += cdata ?? decode(text ?? '');
      continue;
    }
    if (name === 'TitlePage') {
      const end = match.end;
      if (closing === '/') {
        const last = titlePages.at(-1);
        if (titleDepth > 0) titleDepth -= 1;
        if (inTitlePage && titleDepth === 0 && last) last.to = end;
      } else if (selfClosing === '/') {
        if (!inTitlePage) titlePages.push({ from: match.index, to: end });
      } else {
        if (!inTitlePage) titlePages.push({ from: match.index, to: xml.length });
        titleDepth += 1;
      }
      continue;
    }
    // Inside a title page at any depth (or, reading the title page, outside every one), nothing else is read.
    if (inTitlePage !== titlePage) continue;
    if (name === 'Content') {
      const opens = closing !== '/' && selfClosing !== '/';
      if (opens && !inContent) contents.push({ from: match.end, to: xml.length });
      else if (!opens && inContent) {
        const last = contents.at(-1);
        if (last) last.to = match.index;
      }
      inContent = opens;
      continue;
    }
    if (!inContent || name === undefined) continue;
    if (name === 'Paragraph') {
      if (closing === '/') {
        const done = open.pop();
        if (done) out.push(done);
      } else if (selfClosing !== '/') {
        open.push({ type: attribute(attributes, 'Type') ?? '', number: attribute(attributes, 'Number'), length: null, text: '', at: match.index });
      }
    } else if (name === 'SceneProperties' && paragraph && closing !== '/') {
      paragraph.length = attribute(attributes, 'Length');
    } else if (name === 'Text' && selfClosing !== '/') {
      inText += closing === '/' ? -1 : 1;
    }
  }
  // A paragraph that only holds a dual-dialogue block closes after the ones inside it, with no text of its own.
  return { paragraphs: out.filter((p) => p.type !== '' || p.text.trim() !== ''), contents, titlePages };
}

/** Print widths in characters for Courier 12, as in fountain.ts. */
const WIDTH: Readonly<Record<string, number>> = { Action: 61, Dialogue: 35, Parenthetical: 25 };

/**
 * Where each of parseFdx's scenes starts in the file's text (7.7, read_script): its heading's <Paragraph> tag, in the
 * same order, by the same rule (a Scene Heading paragraph with text).
 */
export function fdxHeadingOffsets(xml: string): number[] {
  return paragraphs(xml)
    .filter((p) => p.type === 'Scene Heading' && p.text.replace(/\s+/g, ' ').trim() !== '')
    .map((p) => p.at);
}

/**
 * What an assistant reads of a Final Draft file (7.7 round 3, read_script): from the first scene heading's <Paragraph>
 * tag to the end of the script's <Content>, found by the same tag scanner the scenes are, so nothing outside the
 * script's paragraphs comes through (<HeaderAndFooter>, <SmartType>, revisions, the title page, anything after
 * </Content>), and a <TitlePage> inside that stretch is cut out as well, however its tag or its text is written. With no
 * heading, the script's whole <Content>; with none, nothing. `at`: each of parseFdx's scenes' heading in that text, in
 * order, null when it falls outside it.
 */
export function fdxScriptBody(xml: string): { text: string; at: (number | null)[] } {
  const { paragraphs: read, contents, titlePages } = scan(xml, false);
  const heads = read.filter((p) => p.type === 'Scene Heading' && p.text.replace(/\s+/g, ' ').trim() !== '').map((p) => p.at);
  const first = heads[0];
  const content = first === undefined ? contents[0] : contents.find((c) => c.from <= first && first <= c.to);
  if (!content) return { text: '', at: heads.map(() => null) };
  const from = first ?? content.from;
  const to = content.to;
  // The kept stretches: [from, to) with every title page taken out.
  const kept: Span[] = [];
  let at = from;
  for (const page of [...titlePages].sort((a, b) => a.from - b.from)) {
    if (page.to <= at || page.from >= to) continue;
    if (page.from > at) kept.push({ from: at, to: page.from });
    at = Math.max(at, page.to);
  }
  if (at < to) kept.push({ from: at, to });
  const placeOf = (offset: number): number | null => {
    let before = 0;
    for (const span of kept) {
      if (offset >= span.from && offset < span.to) return before + offset - span.from;
      before += span.to - span.from;
    }
    return null;
  };
  return { text: kept.map((span) => xml.slice(span.from, span.to)).join(''), at: heads.map(placeOf) };
}

/** A Final Draft script's scenes, in order. */
export function parseFdx(xml: string): Script {
  if (!/<FinalDraft\b/.test(xml)) throw new Error(t('script.notFdx'));
  const scenes: ScriptScene[] = [];
  let current: (ScriptScene & { lines: number; length: number | null }) | null = null;
  const close = () => {
    if (!current) return;
    const { lines, length, ...scene } = current;
    scenes.push({ ...scene, eighths: length ?? eighthsFromLines(lines) });
  };
  for (const paragraph of paragraphs(xml)) {
    const text = paragraph.text.replace(/\s+/g, ' ').trim();
    if (paragraph.type === 'Scene Heading') {
      // An empty heading paragraph is a slip in the file, not a scene.
      if (text === '') continue;
      close();
      current = {
        ...parseHeading(text),
        number: paragraph.number?.trim() || null,
        characters: [],
        eighths: 1,
        lines: 2,
        length: paragraph.length ? eighthsFromLength(paragraph.length) : null,
      };
      continue;
    }
    if (!current) continue;
    if (paragraph.type === 'Character') {
      const name = characterName(text);
      if (name !== '' && !current.characters.includes(name)) current.characters.push(name);
      current.lines += 2;
    } else {
      current.lines += printedLines(text, WIDTH[paragraph.type] ?? 61) + (paragraph.type === 'Action' ? 1 : 0);
    }
  }
  close();
  // The title page's first line with text on it, all its runs together.
  const title = paragraphs(xml, true)
    .map((p) => p.text.replace(/\s+/g, ' ').trim())
    .find((line) => line !== '');
  return { title: title ?? null, scenes };
}
