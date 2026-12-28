import { describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import type { JsonValue, Props, SbdRecord } from '../../../core/model/record';
import { projectShootDays } from '../../../core/model/shootDay';
import { WEB_PAGE_PROPS, WEB_SECTIONS, webPageRecords, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import type { ProjectFile } from '../../../core/storage/driver';
import { exportTitle } from '../names';
import { watermarkFor } from '../watermark';
import { webPageContents } from './contents';
import { seenText } from './markup';
import { HOSTILE, tokenize, type Token } from './pageTokens';
import { makeWebPage } from './run';
import { damageBase, damaged, damagesOf, PROJECT_DAMAGES, seededBy, shrunk, withoutAiOverNothing, type Damage } from './webPageDamage';
import { IDS } from './webPageFixture';
import { choice, header, mixesWith, NOW, onlyTheDay, p, plansRead, READERS } from './webPageReaders';
import { standInParts, standInPictures } from './webPageStandIns';

// Export as a web page, a project damaged at random (an imported or damaged file): records filed under something odd, in
// the Trash, gone, links swapped, odd values. Whatever it holds, the page prints what the app prints; it prints no phone,
// email or text it leaves out and none the window doesn't name; and it stays its own markup, whatever the text holds.
// Fixed seeds, so a failure is the same project on every run; webPageDamage.ts makes the damage.

type Records = Readonly<Record<string, SbdRecord>>;
type Made = Record<string, SbdRecord>;

const NO_FILE = { query: () => Promise.resolve([]), readBlob: () => Promise.resolve(null) } as unknown as ProjectFile;

/** The page's bytes as text, or null when the window would make none. */
async function pageText(records: Records, picked: WebPageChoice): Promise<string | null> {
  const title = exportTitle(records[p]?.props, 'harbor-lights');
  if (!webPageContents(records, p, picked, title).something) return null;
  const { pictures } = standInPictures();
  const { parts } = standInParts(pictures);
  const made = await makeWebPage({ records, projectId: p, title, file: NO_FILE, choice: picked, now: NOW, signal: new AbortController().signal, progress: () => undefined }, parts);
  return new TextDecoder().decode(made.bytes);
}

/** The project's live days. */
const liveDays = (records: Records): string[] => projectShootDays(records, p).map((day) => day.record.id);

// -- What the app prints is what the page prints -------------------------------------------------------------------------

const THROWS = 'throws: ';

/** What a reading gives, as text; an error in words, which is a finding of its own: no damage stops the app's readers. */
function textOf(read: () => unknown): string {
  try {
    return JSON.stringify(read());
  } catch (error) {
    return `${THROWS}${String(error)}`;
  }
}

/** A section as it is read from `records`, under the page's header. */
const reads = (records: Records, section: WebSection, dayId: string | null): string => textOf(() => [header(records, dayId), READERS[section](records, dayId)]);

/** What the app prints of a section: the plans of one day from that day's frames alone (onlyTheDay says why). */
function appReads(given: Records, section: WebSection, dayId: string | null): string {
  const records = withoutAiOverNothing(given);
  return reads(section === 'plans' && dayId !== null ? onlyTheDay(records, dayId) : records, section, dayId);
}

/** Where the page reads otherwise than the app, in words, or null. */
function difference(given: Records, section: WebSection, mix: readonly WebSection[], dayId: string | null, own = appReads(given, section, dayId)): string | null {
  const records = withoutAiOverNothing(given);
  // The window offers only the project's own live days: a day lost while the damages are taken out one by one.
  if (dayId !== null && !liveDays(records).includes(dayId)) return null;
  const page = reads(webPageRecords(records, p, choice(mix, { dayId })), section, dayId);
  if (own === page && !own.startsWith(THROWS)) return null;
  let i = 0;
  while (i < own.length && own[i] === page[i]) i += 1;
  return `app: …${own.slice(Math.max(0, i - 60), i + 90)}\n  page: …${page.slice(Math.max(0, i - 60), i + 90)}`;
}

describe('a damaged project', () => {
  it('prints on the page what the app prints, in every section, for the whole project or one of its days', () => {
    setLocale('en');
    const base = damageBase();
    const whole = new Map<string, string>();
    const undamaged = (section: WebSection, dayId: string | null): string => {
      const key = `${section} ${String(dayId)}`;
      const known = whole.get(key) ?? appReads(base, section, dayId);
      whole.set(key, known);
      return known;
    };
    const found: string[] = [];
    let changed = 0;
    for (let seed = 1; seed <= 150; seed += 1) {
      const next = seededBy(seed);
      const damages = damagesOf(base, next, 1 + Math.floor(next() * 5));
      const records = damaged(base, damages);
      const days = liveDays(records);
      const dayId = next() < 0.5 || days.length === 0 ? null : (days[Math.floor(next() * days.length)] ?? null);
      for (const section of WEB_SECTIONS) {
        const mix = next() < 0.5 ? [section] : (mixesWith(section)[Math.floor(next() * 8)] ?? [section]);
        const own = appReads(records, section, dayId);
        if (own !== undamaged(section, dayId)) changed += 1;
        if (difference(records, section, mix, dayId, own) === null) continue;
        const needed = shrunk(damages, (some: readonly Damage[]) => difference(damaged(base, some), section, mix, dayId) !== null);
        const words = difference(damaged(base, needed), section, mix, dayId) ?? '';
        found.push(`seed ${String(seed)}, ${section} in ${mix.join('+')}, day ${String(dayId)}: ${needed.map((d) => d.what).join('; ')}\n  ${words}`);
      }
    }
    expect(found).toEqual([]);
    // Not passing by damaging nothing that is read: of the 600 readings, how many the damage changed.
    expect(changed).toBeGreaterThan(150);
  }, 20_000);

  it('prints on the page what the app prints, whatever each field of the project’s own record holds', () => {
    setLocale('en');
    const base = damageBase();
    const found = PROJECT_DAMAGES.flatMap((damage) => {
      const records = damaged(base, [damage]);
      return WEB_SECTIONS.flatMap((section) => {
        const words = difference(records, section, [section], null);
        return words === null ? [] : [`${damage.what}, ${section}\n  ${words}`];
      });
    });
    expect(found).toEqual([]);
    expect(PROJECT_DAMAGES.length).toBeGreaterThan(150);
  }, 20_000);
});

// -- Phones and emails ---------------------------------------------------------------------------------------------------

const NOT_TYPED: ReadonlySet<string> = new Set(['kind']);
/** Contacts the switch leaves out. */
const CONTACTS: ReadonlySet<string> = new Set(['person.phone', 'person.email', 'location.contact_name', 'location.contact_phone']);
/** Contacts the window counts rather than names. */
const COUNTS: ReadonlySet<string> = new Set([...CONTACTS, 'location.hospital_phone', 'location.hospital_address']);

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A prop no table knows, as a later version's file might hold it. */
const LATER = 'later_note';

/**
 * What a number is typed round, taken in turn: nothing, a character nobody sees, or a keycap's ring. The page drops a C1
 * control and a right-to-left mark, and keeps the others; either way its reader reads the number whole.
 */
const ROUND: readonly string[] = ['', '\u0090', '', '\uFE0F', '\u200F', '', '\u20E3'];

/**
 * The base with a number of its own in every text that is typed, in every list of words and every object (as a key, with
 * a time any reader would take), and in a prop no table knows on every record, those left out of the page too; in the
 * company's name and the watermark's words; everybody with a phone and an email that may print, every place a contact.
 * Some are typed round a character nobody sees (ROUND).
 */
function numbered(): { base: Records; numberOf: Map<string, string> } {
  const base: Made = { ...damageBase() };
  for (const r of Object.values(base)) {
    if (r.type === 'person') base[r.id] = { ...r, props: { ...r.props, phone: 'x', email: 'x', contact_on_sheet: true } };
    if (r.type === 'location') base[r.id] = { ...r, props: { ...r.props, contact_name: 'x', contact_phone: 'x' } };
  }
  const numberOf = new Map<string, string>();
  let n = 1000;
  for (const r of Object.values(base)) {
    if (!Object.hasOwn(WEB_PAGE_PROPS, r.type)) continue;
    const props: Props = { ...r.props, [LATER]: 'x' };
    for (const [prop, value] of Object.entries(props)) {
      const digits = String(n + 1);
      const hidden = ROUND[n % ROUND.length] ?? '';
      const words = `Call 212-5${hidden}55-${digits}`;
      if (Array.isArray(value)) {
        if (!value.every((one) => typeof one === 'string')) continue;
        props[prop] = [...value, words];
      } else if (isObject(value)) {
        props[prop] = { ...value, [words]: '06:30' };
      } else {
        if (typeof value !== 'string' || prop.endsWith('_id') || NOT_TYPED.has(prop)) continue;
        props[prop] = prop === 'email' ? `call${digits}@stu${hidden}dio.example` : words;
      }
      n += 1;
      numberOf.set(`${r.id}.${prop}`, `212-555-${digits}`);
    }
    if (r.id === p) {
      const company = props.company;
      const watermark = props.watermark;
      if (!isObject(company) || !isObject(watermark)) throw new Error('No company or watermark in the sample');
      props.company = { ...company, name: 'Call 212-777-0001' };
      props.watermark = { ...watermark, text: 'Call 212-777-0002' };
      numberOf.set(`${p}.company`, '212-777-0001');
      numberOf.set(`${p}.watermark`, '212-777-0002');
    }
    base[r.id] = { ...r, props };
  }
  return { base, numberOf };
}

describe('a damaged project’s phones and emails', () => {
  it('prints none left out, and every one it prints is named or counted in the window', async () => {
    setLocale('en');
    const { base, numberOf } = numbered();
    const wrong: string[] = [];
    let pages = 0;
    let printed = 0;
    for (let seed = 1; seed <= 120; seed += 1) {
      const next = seededBy(seed + 500_000);
      const damages = damagesOf(base, next, Math.floor(next() * 7));
      const records = damaged(base, damages);
      const days = liveDays(records);
      const dayId = next() < 0.5 || days.length === 0 ? null : (days[Math.floor(next() * days.length)] ?? null);
      const mix = WEB_SECTIONS.filter(() => next() < 0.6);
      const picked = choice(mix, { dayId, leaveOutContacts: next() < 0.5, leaveOutText: next() < 0.3 });
      const listed = webPageContents(records, p, picked, exportTitle(records[p]?.props, 'harbor-lights'));
      const made = await pageText(records, picked);
      if (made === null) continue;
      pages += 1;
      // Everything here is searched as a reader sees it, a number typed round a character nobody sees included.
      const raw = seenText(made);
      // What the file's bytes hold only as pictures: the plans' drawing, and the watermark on the frames.
      const drawn = seenText(JSON.stringify([mix.includes('plans') ? plansRead(listed.records, dayId) : null, mix.includes('storyboard') ? watermarkFor(listed.records[p]?.props, 'pdf') : null]));
      // The records the page is written from: nothing left out reaches even them.
      const held = seenText(JSON.stringify(listed.records));
      const says = `seed ${String(seed)}, ${mix.join('+')}, day ${String(dayId)}, contacts ${picked.leaveOutContacts ? 'left out' : 'kept'}, text ${picked.leaveOutText ? 'left out' : 'kept'}: ${damages.map((d) => d.what).join('; ')}`;
      for (const [key, number] of numberOf) {
        const dot = key.lastIndexOf('.');
        const id = key.slice(0, dot);
        const prop = key.slice(dot + 1);
        const type = base[id]?.type;
        if (type === undefined) continue;
        const field = `${type}.${prop}`;
        const rule = Object.hasOwn(WEB_PAGE_PROPS[type], prop) ? WEB_PAGE_PROPS[type][prop] : undefined;
        const looked = prop === 'email' ? `call${number.slice(-4)}@studio.example` : number;
        if ((!rule || rule.how === 'left_out') && held.includes(looked)) wrong.push(`${field} (${id}) is never in the page, and in its records; ${says}`);
        // In the file's own bytes, anywhere (a tel: link has the digits alone), and in the plans' drawing.
        if (!raw.includes(looked) && !raw.includes(number.replaceAll('-', '')) && !drawn.includes(looked)) continue;
        printed += 1;
        if (!rule || rule.how === 'left_out') wrong.push(`${field} (${id}) is never in the page, and printed; ${says}`);
        if (picked.leaveOutContacts && CONTACTS.has(field)) wrong.push(`${field} (${id}) printed though contacts are left out; ${says}`);
        if (picked.leaveOutText && (field === 'shot.action' || field === 'shot.dialogue')) wrong.push(`${field} (${id}) printed though text is left out; ${says}`);
        const named = listed.typed.some((typed) => typed.id === id && typed.prop === prop) || (COUNTS.has(field) && listed.records[id]?.props[prop] !== undefined);
        if (!named) wrong.push(`${field} (${id}) printed, not named; ${says}`);
        if (field === 'person.phone' && listed.people === 0) wrong.push(`a person’s phone printed, none counted; ${says}`);
        if (field === 'location.contact_phone' && listed.locations === 0) wrong.push(`a place’s contact printed, none counted; ${says}`);
        if (field === 'location.hospital_phone' && listed.hospitals === 0) wrong.push(`a hospital’s phone printed, none counted; ${says}`);
      }
    }
    expect(wrong).toEqual([]);
    // Not passing by printing nothing.
    expect(pages).toBeGreaterThan(60);
    expect(printed).toBeGreaterThan(1000);
  }, 20_000);
});

// -- Hostile text --------------------------------------------------------------------------------------------------------

const NASTY: readonly string[] = [
  ...HOSTILE,
  'https://evil.example/" onmouseover="alert(1)',
  'https://user:pass@evil.example/',
  'data:text/html,<script>1</script>',
  'tel:*21*1#',
  '+1 555 0100',
  'a@b.example',
  'a@b.example?bcc=x@y.example',
  'url(https://evil.example/x.png)',
  '}</style>',
  '#dc',
  'sheet-1',
  '__proto__',
  'constructor',
  '\u2028\u2029',
  '\uFEFF<b>',
  '𝕊\uDFFF',
];

/** A link the page may hold: its own anchors, the three maps' addresses, a phone, an email, its icon. */
function linkKind(tag: string, href: string): string | null {
  if (/^#[a-z0-9-]+$/.test(href)) return '#';
  if (/^https:\/\/(www\.google\.com|maps\.apple\.com|www\.openstreetmap\.org)\//.test(href)) return 'map';
  if (/^tel:\+?[0-9]{3,15}$/.test(href)) return 'tel';
  if (/^mailto:[^?&\s]+$/.test(href)) return 'mail';
  if (tag === 'link' && href.startsWith('data:image/png;base64,')) return 'icon';
  return null;
}

/**
 * How many a page has of each element every page has a set number of. An element of a kind the page uses itself passes the
 * list of what it may hold, so one made by a text (a `<meta>` that sends the reader elsewhere) is caught by its count.
 */
const frameOf = (tokens: readonly Token[]): string =>
  ['html', 'head', 'title', 'meta', 'link', 'style', 'body', 'main'].map((name) => `${String(tokens.filter((token) => token.kind === 'open' && token.value === name).length)} ${name}`).join(', ');

/** The hostile words through a damaged project's texts, each text by `share`'s chance. */
function hostile(records: Records, next: () => number): Records {
  const pick = (): string => NASTY[Math.floor(next() * NASTY.length)] ?? '';
  const share = next();
  const out: Made = { ...records };
  for (const r of Object.values(records)) {
    const props: Props = { ...r.props };
    for (const [prop, value] of Object.entries(props)) {
      if (typeof value === 'string' && prop !== 'kind' && next() < share && !(prop.endsWith('_id') && next() < 0.9) && !(prop === 'date' && next() < 0.7)) props[prop] = pick();
      else if (isObject(value) && next() < share) {
        const inner: { [key: string]: JsonValue } = {};
        for (const [key, each] of Object.entries(value)) {
          Object.defineProperty(inner, key, { value: typeof each === 'string' ? pick() : each, enumerable: true, writable: true, configurable: true });
          Object.defineProperty(inner, pick(), { value: pick(), enumerable: true, writable: true, configurable: true });
        }
        props[prop] = inner;
      } else if (Array.isArray(value) && value.every((one) => typeof one === 'string') && next() < 0.2) props[prop] = [...value, pick()];
    }
    out[r.id] = { ...r, props };
  }
  return out;
}

describe('a damaged project’s hostile text', () => {
  it('makes only the elements, attributes and links a clean page has, and the run never throws', async () => {
    setLocale('en');
    const base = damageBase();
    // What a clean page holds: its elements and each one's attributes, and how many of those every page has.
    const allowed = new Map<string, Set<string>>();
    const frames = new Set<string>();
    for (const more of [{}, { leaveOutContacts: true }, { dayId: IDS.day1 }, { sections: new Set<WebSection>(['schedule']) }]) {
      const tokens = tokenize((await pageText(base, choice(WEB_SECTIONS, more))) ?? '');
      frames.add(frameOf(tokens));
      for (const token of tokens) {
        if (token.kind !== 'open') continue;
        const names = allowed.get(token.value) ?? new Set<string>();
        for (const [name] of token.attributes) names.add(name);
        allowed.set(token.value, names);
      }
    }
    expect(allowed.size).toBeGreaterThan(10);
    expect(frames.size).toBe(1);
    const [frame] = frames;
    const wrong: string[] = [];
    const links = new Map<string, number>();
    let pages = 0;
    for (let seed = 1; seed <= 120; seed += 1) {
      const next = seededBy(seed + 900_000);
      const damages = damagesOf(base, next, Math.floor(next() * 4));
      const records = hostile(damaged(base, damages), next);
      const days = liveDays(records);
      const picked = choice(
        WEB_SECTIONS.filter(() => next() < 0.7),
        { dayId: next() < 0.7 || days.length === 0 ? null : (days[Math.floor(next() * days.length)] ?? null), leaveOutContacts: next() < 0.3, leaveOutText: next() < 0.2 },
      );
      const says = `seed ${String(seed)}: ${damages.map((d) => d.what).join('; ')}`;
      let html: string | null;
      try {
        html = await pageText(records, picked);
      } catch (error) {
        wrong.push(`the run throws: ${String(error).slice(0, 200)}; ${says}`);
        continue;
      }
      if (html === null) continue;
      pages += 1;
      try {
        const tokens = tokenize(html);
        if (frameOf(tokens) !== frame) wrong.push(`${frameOf(tokens)}, where a page has ${String(frame)}; ${says}`);
        for (const token of tokens) {
          if (token.kind !== 'open') continue;
          const names = allowed.get(token.value);
          if (!names) {
            wrong.push(`element ${token.value}; ${says}`);
            continue;
          }
          for (const [name, value] of token.attributes) {
            if (!names.has(name)) wrong.push(`${token.value} ${name}; ${says}`);
            if (name === 'href') {
              const kind = linkKind(token.value, value) ?? `other: ${value.slice(0, 80)}`;
              links.set(kind, (links.get(kind) ?? 0) + 1);
              if (!linkKind(token.value, value)) wrong.push(`link ${value.slice(0, 80)}; ${says}`);
            }
            if (name === 'src' && !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]*$/.test(value)) wrong.push(`src ${value.slice(0, 40)}; ${says}`);
          }
        }
      } catch (error) {
        wrong.push(`not the page's own markup: ${String(error).slice(0, 160)}; ${says}`);
      }
      const styles = html.match(/<style/g)?.length ?? 0;
      const policies = html.match(/http-equiv="Content-Security-Policy"/gi)?.length ?? 0;
      if (styles !== 1 || policies !== 1 || /<script/i.test(html) || /@import/i.test(html)) wrong.push(`${String(styles)} style sheets, ${String(policies)} policies or a script; ${says}`);
      const style = /<style[^>]*>([^]*?)<\/style>/.exec(html)?.[1] ?? '';
      const urls = [...style.matchAll(/url\(([^)]{0,30})/g)].map((m) => m[1] ?? '').filter((u) => !/^["']?data:font\/ttf;base64/.test(u));
      if (urls.length > 0) wrong.push(`style url ${urls.join(' ')}; ${says}`);
    }
    expect(wrong).toEqual([]);
    // Not passing by making few pages, or pages with no links.
    expect(pages).toBeGreaterThan(60);
    for (const kind of ['#', 'map', 'tel', 'mail']) expect(links.get(kind) ?? 0, kind).toBeGreaterThan(0);
  }, 20_000);
});
