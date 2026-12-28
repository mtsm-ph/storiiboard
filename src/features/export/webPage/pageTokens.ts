import type { SbdRecord } from '../../../core/model/record';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// The web page read back (Export as a web page): a small strict tokenizer the tests hold themselves (the repo has no HTML
// parser and gets none), Harbor Lights with one word in every typed field, and the hostile words tried there. Moved here
// from page.test.ts as it was, so the run's tests (run.test.ts) read the page with the same one. Tests only.

// -- A strict tokenizer --------------------------------------------------------------------------------------------------

export interface Token {
  kind: 'open' | 'close' | 'text';
  /** The tag, or the decoded text. */
  value: string;
  attributes: [string, string][];
}

const VOID = new Set(['meta', 'link', 'img', 'br']);
const RAW = new Set(['title', 'style']);
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#96': '`' };

/** Decodes the page's own entities; any other `&` is an error. */
function decode(raw: string): string {
  return raw.replace(/&([a-z0-9#]+);|&/g, (all, name: string | undefined) => {
    const value = name === undefined ? undefined : ENTITIES[name];
    if (value === undefined) throw new Error(`An entity the page never writes: ${all}`);
    return value;
  });
}

/** Tags, attributes in double quotes, text, and the raw text of title and style; anything else is an error. */
export function tokenize(html: string): Token[] {
  if (!html.startsWith('<!doctype html>\n')) throw new Error('No doctype');
  const tokens: Token[] = [];
  let at = '<!doctype html>\n'.length;
  const stack: string[] = [];
  while (at < html.length) {
    if (html.startsWith('</', at)) {
      const match = /^<\/([a-z][a-z0-9]*)>/.exec(html.slice(at, at + 40));
      if (!match?.[1]) throw new Error(`A bad end tag at ${String(at)}: ${html.slice(at, at + 30)}`);
      if (stack.pop() !== match[1]) throw new Error(`An end tag out of order: ${match[1]}`);
      tokens.push({ kind: 'close', value: match[1], attributes: [] });
      at += match[0].length;
    } else if (html[at] === '<') {
      const name = /^<([a-z][a-z0-9]*)/.exec(html.slice(at, at + 40))?.[1];
      if (!name) throw new Error(`Not a tag at ${String(at)}: ${html.slice(at, at + 30)}`);
      at += name.length + 1;
      const attributes: [string, string][] = [];
      for (;;) {
        if (html[at] === '>') {
          at += 1;
          break;
        }
        const attribute = /^ ([a-z][a-z-]*)(?:="([^"<>]*)")?/.exec(html.slice(at, at + 4_000_000));
        if (!attribute?.[1]) throw new Error(`A bad attribute in ${name} at ${String(at)}: ${html.slice(at, at + 30)}`);
        attributes.push([attribute[1], decode(attribute[2] ?? '')]);
        at += attribute[0].length;
      }
      tokens.push({ kind: 'open', value: name, attributes });
      if (RAW.has(name)) {
        const end = html.indexOf(`</${name}>`, at);
        if (end < 0) throw new Error(`${name} never ends`);
        const raw = html.slice(at, end);
        if (raw.includes('<')) throw new Error(`Markup in ${name}`);
        tokens.push({ kind: 'text', value: name === 'title' ? decode(raw) : raw, attributes: [] });
        tokens.push({ kind: 'close', value: name, attributes: [] });
        at = end + name.length + 3;
      } else if (!VOID.has(name)) stack.push(name);
    } else {
      const end = html.indexOf('<', at);
      const raw = html.slice(at, end < 0 ? html.length : end);
      if (raw.includes('>')) throw new Error(`A bare > in text: ${raw.slice(0, 40)}`);
      tokens.push({ kind: 'text', value: decode(raw), attributes: [] });
      at += raw.length;
    }
  }
  if (stack.length > 0) throw new Error(`Never closed: ${stack.join(', ')}`);
  return tokens;
}

/** What the page is made of: its elements and their attributes' names, in order, without the text. */
export const shape = (tokens: readonly Token[]): string[] => tokens.filter((t) => t.kind !== 'text').map((t) => (t.kind === 'close' ? `/${t.value}` : [t.value, ...t.attributes.map(([name]) => name)].join(' ')));
export const words = (tokens: readonly Token[]): string => tokens.filter((t) => t.kind === 'text').map((t) => t.value).join('\u0001');

// -- Typed words everywhere -------------------------------------------------------------------------------------------

/** Every field a person types, by type, that the page's sections may print. */
export const TYPED: Readonly<Record<string, readonly string[]>> = {
  project: ['title', 'name'],
  // A scene from before 1.6 kept its name as its heading.
  scene: ['number', 'name', 'heading'],
  shot: ['number', 'action', 'dialogue'],
  location: ['name', 'address', 'parking', 'power', 'contact_name', 'contact_phone', 'hospital_name', 'hospital_address', 'hospital_phone'],
  person: ['name', 'title', 'phone', 'email'],
  character: ['name'],
  setup: ['name'],
  // A camera body's name, in the plans' frames list.
  gear_item: ['name'],
  // A named item's, on the plan and in its legend.
  plan_item: ['name'],
  callsheet: ['notes', 'safety_notes'],
  note: ['text'],
};

/**
 * Harbor Lights with `word` in every typed field, the company's name too. Two frames of day 1 are shot at places with no
 * map place, so each typed word reaches a directions link: the boat shed's address, and the yard's name (it has no
 * address). A scene from before 1.6 holds its name as its heading, and the camera on the plan is named.
 */
export function typedEverywhere(word: string): Record<string, SbdRecord> {
  const records = harborLights([
    fixtureRecord('yard', 'location', IDS.project, { name: 'Yard' }),
    fixtureRecord('fShed', 'shot', IDS.dock, { number: '1C', status: 'need', shoot_day_id: IDS.day1, location_id: IDS.shed }),
    fixtureRecord('fYard', 'shot', IDS.dock, { number: '1D', status: 'need', shoot_day_id: IDS.day1, location_id: 'yard' }),
    fixtureRecord('cellar', 'scene', IDS.project, { number: '4', heading: 'Cellar' }),
  ]);
  const camera = records[IDS.camera] as SbdRecord;
  records[IDS.camera] = { ...camera, props: { ...camera.props, name: 'Main' } };
  for (const record of Object.values(records)) {
    const fields = TYPED[record.type];
    if (!fields || record.trashedAt !== null) continue;
    const props = { ...record.props };
    for (const field of fields) if (typeof props[field] === 'string') props[field] = word;
    if (record.type === 'project' && typeof props.company === 'object' && props.company !== null && !Array.isArray(props.company)) props.company = { ...props.company, name: word };
    records[record.id] = { ...record, props };
  }
  return records;
}

export const HOSTILE = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  "'><svg onload=alert(1)>",
  '</style><script>alert(1)</script>',
  '</title><script>alert(1)</script>',
  '--><script>alert(1)</script>',
  '<!-- comment',
  ']]><script>',
  '&lt;script&gt;',
  '<scr\u0000ipt>alert(1)</scr\u0000ipt>',
  'Dock\u202Ekcod',
  'Pier\uD800 9',
  '`${alert(1)}`',
  'javascript:alert(1)',
  '<a href="https://evil.example">x</a>',
  '<style>body{display:none}</style>',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  '<base href="https://evil.example/">',
  // An apostrophe and a lone surrogate, each in a directions link.
  "12 O'Connell St",
  "Joe's Diner \uDC00",
];
