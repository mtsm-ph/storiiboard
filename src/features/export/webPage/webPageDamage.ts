import type { JsonValue, Props, RecordType, SbdRecord } from '../../../core/model/record';
import { IDS } from './webPageFixture';
import { webPageRich } from './webPageRich';

// A project damaged at random, for the web page's tests (Export as a web page): an imported or damaged file can hold
// records filed under something odd, in the Trash, gone, links swapped and odd values, and the page must print what the
// app prints of it, leave out what it must and stay its own markup. Seeded, so a seed is the same project on every run.
// Tests only: nothing in the app imports it.

type Records = Readonly<Record<string, SbdRecord>>;
type Made = Record<string, SbdRecord>;

const p = IDS.project;
const TRASHED_AT = '2026-12-09T10:00:00.000Z';

/** A small seeded generator (mulberry32): numbers from 0 up to 1. */
export function seededBy(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One damage: what it does in words, and the records it makes of others. */
export interface Damage {
  readonly what: string;
  readonly apply: (records: Records) => Records;
}

/** The type each link names. */
const REFS: Readonly<Record<string, RecordType>> = {
  media_id: 'media',
  lens_id: 'gear_item',
  gear_id: 'gear_item',
  body_id: 'gear_item',
  room_id: 'plan',
  location_id: 'location',
  shoot_day_id: 'shoot_day',
  setup_id: 'setup',
  cast_id: 'person',
  character_id: 'character',
  camera_id: 'plan_item',
  shown_shot_id: 'shot',
  wall_id: 'plan_item',
};
const REF_OWNERS: Partial<Readonly<Record<RecordType, readonly string[]>>> = {
  scene: ['room_id', 'location_id'],
  shot: ['media_id', 'lens_id', 'location_id', 'shoot_day_id', 'setup_id'],
  character: ['cast_id'],
  plan_item: ['gear_id', 'body_id', 'lens_id', 'character_id', 'camera_id', 'shown_shot_id', 'wall_id', 'media_id'],
};
const LIST_OWNERS: Partial<Readonly<Record<RecordType, readonly [string, RecordType]>>> = {
  scene: ['character_ids', 'character'],
  shoot_day: ['people_ids', 'person'],
  plan_item: ['shot_ids', 'shot'],
};
const ODD: readonly JsonValue[] = [null, 7, '', true, [], {}, 'never-was'];
const KINDS_OF: Partial<Readonly<Record<RecordType, readonly string[]>>> = {
  plan: ['room', 'blocking', 'setup', 'other'],
  media: ['image', 'video', 'pdf', 'other'],
  gear_item: ['gear', 'camera_body', 'lens', 'other'],
  plan_item: ['wall', 'door', 'window', 'icon', 'camera', 'light', 'flag', 'diffusion', 'north', 'sun', 'mark', 'underlay', 'measure', 'other'],
};
const DAMAGED_TYPES: readonly RecordType[] = ['scene', 'shot', 'setup', 'character', 'person', 'location', 'media', 'gear_item', 'shoot_day', 'callsheet', 'plan', 'plan_item', 'stroke'];

/**
 * What the page reads of the project's own record, each field by its path, with values of its own to try beside ODD's.
 * Never its title: with none, a sheet takes the project's `name`, which the page leaves out and prints nowhere.
 */
const PROJECT_FIELDS: readonly (readonly [readonly [string, ...string[]], readonly JsonValue[]])[] = [
  [['company'], ['Pier Films']],
  [['company', 'profile_id'], ['']],
  [['company', 'name'], [' ', 'Pier Films']],
  [['company', 'logo_id'], ['themeimg', 'pic1', 'plate', p]],
  [['theme'], ['dark']],
  [['theme', 'mode'], ['dark', 'dim']],
  [['theme', 'source'], ['default', 'manual']],
  [['theme', 'tokens'], []],
  [['theme', 'tokens', 'light'], []],
  [['theme', 'tokens', 'light', 'bg'], ['#abc', '#ABCDEF', 'red']],
  [['theme', 'tokens', 'dark', 'border'], ['#10101080', '#101010']],
  [['watermark'], ['DRAFT']],
  [['watermark', 'text'], [' ', 'DRAFT']],
  [['watermark', 'position'], ['top-left', 'middle']],
  [['watermark', 'opacity'], [0, 5, '0.5']],
  [['watermark', 'applies_to'], [['png'], ['png', 'pdf', 7], 'pdf']],
  [['aspect_ratio'], ['1.85:1', '4:3', 'wide']],
  [['setup_minutes'], [45, 0, 1.5, '20']],
];

const pickedWith =
  (next: () => number) =>
  <T>(from: readonly T[]): T => {
    const one = from[Math.floor(next() * from.length)];
    if (one === undefined) throw new Error('Nothing to pick from');
    return one;
  };

const say = (value: JsonValue | undefined): string => (value === undefined ? 'nothing' : JSON.stringify(value));

/** An object with `to` at `path` (nothing: taken out); as it is where the path doesn't reach. */
function withAt(value: Props, [key, ...rest]: readonly [string, ...string[]], to: JsonValue | undefined): Props {
  const others: Props = Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
  const [first, ...deeper] = rest;
  if (first === undefined) return to === undefined ? others : { ...others, [key]: to };
  const inner = value[key];
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) return value;
  return { ...others, [key]: withAt(inner, [first, ...deeper], to) };
}

/**
 * Every damage to the project's own record: each field above taken out, and given each value to try. It stays the
 * project, live and at the top, or there is nothing to export.
 */
export const PROJECT_DAMAGES: readonly Damage[] = PROJECT_FIELDS.flatMap(([path, values]) =>
  [undefined, ...values, ...ODD].map((to) => ({
    what: `the project’s ${path.join('.')} = ${say(to)}`,
    apply: (records: Records): Records => {
      const now = records[p];
      return now ? { ...records, [p]: { ...now, props: withAt(now.props, path, to) } } : records;
    },
  })),
);

/** One damage to one record of `base`, drawn with `next`. */
export function damageOf(base: Records, next: () => number): Damage {
  const pick = pickedWith(next);
  if (next() < 0.12) return pick(PROJECT_DAMAGES);
  const all = Object.values(base).filter((r) => r.id !== p);
  const ofType = (type: RecordType): string[] => all.filter((r) => r.type === type).map((r) => r.id);
  // A type first, then one of it, so the few people and places are met as often as the many items.
  const types = [...new Set(all.map((r) => r.type))].filter((t) => DAMAGED_TYPES.includes(t));
  const pickType = pick(types);
  const r = pick(all.filter((one) => one.type === pickType));
  const change =
    (to: (now: SbdRecord) => SbdRecord) =>
    (records: Records): Records => {
      const now = records[r.id];
      return now ? { ...records, [r.id]: to(now) } : records;
    };
  const setProp = (prop: string, value: JsonValue | undefined) =>
    change((now) => {
      const props: Props = Object.fromEntries(Object.entries(now.props).filter(([key]) => key !== prop));
      if (value !== undefined) props[prop] = value;
      return { ...now, props };
    });
  const trash = (): Damage => ({ what: `${r.type} ${r.id} in the Trash`, apply: change((now) => ({ ...now, trashedAt: TRASHED_AT, trashedBy: 'robin' })) });
  const roll = next();
  if (roll < 0.2) {
    const parentType = r.parentId === null ? 'project' : (base[r.parentId]?.type ?? 'project');
    const to = next() < 0.5 && parentType !== 'project' ? pick(ofType(parentType)) : next() < 0.15 ? 'never-was' : next() < 0.1 ? null : pick([p, ...all.map((one) => one.id)]);
    const toType = to === null ? 'nothing' : (base[to]?.type ?? 'missing');
    return { what: `${r.type} ${r.id} filed under ${String(to)} (${toType})`, apply: change((now) => ({ ...now, parentId: to })) };
  }
  if (roll < 0.32) return trash();
  if (roll < 0.4) {
    return {
      what: `${r.type} ${r.id} gone`,
      apply: (records) => Object.fromEntries(Object.entries(records).filter(([id]) => id !== r.id)),
    };
  }
  if (roll < 0.45) {
    const key = pick([pick(all).sortKey, '', 'zzzzzz', '!!']);
    return { what: `${r.type} ${r.id} sorted at ${say(key)}`, apply: change((now) => ({ ...now, sortKey: key })) };
  }
  const kinds = KINDS_OF[r.type];
  if (roll < 0.52 && kinds) {
    const kind = pick(kinds);
    return { what: `${r.type} ${r.id} made a ${kind}`, apply: setProp('kind', kind) };
  }
  if (roll < 0.6) {
    const props = Object.keys(r.props);
    if (props.length > 0) {
      const prop = pick(props);
      const value = next() < 0.5 ? undefined : pick(ODD);
      return { what: `${r.type} ${r.id} ${prop} = ${say(value)}`, apply: setProp(prop, value) };
    }
  }
  if (roll < 0.68 && r.type === 'scene') {
    const names: JsonValue[] = [pick(['Ana', 'Ben', 'ana ', 'Zoe']), pick<JsonValue>(['Ana', 'Ben', 'BEN', 7])];
    return {
      what: `scene ${r.id} on the older list ${say(names)}`,
      apply: change((now) => {
        const props: Props = { ...now.props, characters: names };
        delete props.character_ids;
        return { ...now, props };
      }),
    };
  }
  if (roll < 0.72 && r.type === 'character') {
    const name = pick(['Ana', 'Ben', 'ben', '', ' ']);
    return { what: `character ${r.id} named ${say(name)}`, apply: setProp('name', name) };
  }
  const list = LIST_OWNERS[r.type];
  if (roll < 0.8 && list) {
    const [prop, type] = list;
    const value: JsonValue[] = Array.from({ length: Math.floor(next() * 4) }, () => (next() < 0.8 ? pick(ofType(type)) : pick([...ODD, pick(all).id])));
    return { what: `${r.type} ${r.id} ${prop} = ${say(value)}`, apply: setProp(prop, value) };
  }
  const refs = REF_OWNERS[r.type];
  if (refs) {
    const prop = pick(refs);
    const type = REFS[prop];
    const value: JsonValue = type !== undefined && next() < 0.65 ? pick(ofType(type)) : next() < 0.7 ? pick(all).id : pick(ODD);
    const toType = typeof value === 'string' ? (base[value]?.type ?? 'missing') : 'odd';
    return { what: `${r.type} ${r.id} ${prop} = ${say(value)} (${toType})`, apply: setProp(prop, value) };
  }
  return trash();
}

/** `count` damages drawn one after another. */
export const damagesOf = (base: Records, next: () => number, count: number): Damage[] => Array.from({ length: count }, () => damageOf(base, next));

/** A copy of `base` with each damage done in turn. */
export function damaged(base: Records, damages: readonly Damage[]): Records {
  return damages.reduce((records, damage) => damage.apply(records), base);
}

/**
 * The rich sample with what it lacks for this: two characters of one name, with marks naming the second (a scene's
 * older list of names finds the first), and a camera and a light in a room (the light's watts from its gear).
 */
export function damageBase(): Records {
  const records: Made = { ...webPageRich() };
  const like = records.ana;
  if (!like) throw new Error('No character in the sample');
  const add = (id: string, type: RecordType, parentId: string, props: Props): void => {
    records[id] = { ...like, id, type, parentId, props, sortKey: 'zzzz' };
  };
  const recordOf = (id: string): SbdRecord => {
    const record = records[id];
    if (!record) throw new Error(`No ${id} in the sample`);
    return record;
  };
  add('ben2', 'character', p, { name: 'Ben', cast_id: IDS.robin });
  const mark = recordOf('markOldBen');
  add('markOldBen2', 'plan_item', mark.parentId ?? '', { ...mark.props, x: 1.5, character_id: 'ben2' });
  const bare = recordOf('markBare');
  add('markBare2', 'plan_item', bare.parentId ?? '', { ...bare.props, x: 2.5, character_id: 'ben2' });
  const nosetup = recordOf('nosetup');
  records.nosetup = { ...nosetup, props: { ...nosetup.props, character_ids: ['ben', 'ben2'] } };
  add('camRoom', 'plan_item', 'roomOld', { ...recordOf('camDefault').props, x: -2, name: 'Room camera' });
  const lightProps: Props = { ...recordOf('light2').props, x: 3, gear_id: 'fresnel', name: 'Room light' };
  delete lightProps.watts;
  add('lightRoom', 'plan_item', 'roomOld', lightProps);
  return records;
}

/**
 * The records less the one difference set aside: a frame marked AI whose `media_id` names a live record that isn't a
 * picture. The app's pictureIsAi says it is marked, over nothing; the page has no such picture, so it says not.
 */
export function withoutAiOverNothing(records: Records): Records {
  const out: Made = { ...records };
  for (const r of Object.values(records)) {
    const mediaId = r.props.media_id;
    if (r.type !== 'shot' || r.props.picture_ai !== true || typeof mediaId !== 'string') continue;
    const media = Object.hasOwn(records, mediaId) ? records[mediaId] : undefined;
    if (!media || media.trashedAt !== null || (media.type === 'media' && media.props.kind === 'image')) continue;
    const props: Props = { ...r.props };
    delete props.picture_ai;
    out[r.id] = { ...r, props };
  }
  return out;
}

/** The damages still needed for `fails` to hold: each one taken out in turn while it still holds without it. */
export function shrunk(damages: readonly Damage[], fails: (damages: readonly Damage[]) => boolean): Damage[] {
  let kept = [...damages];
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const without = kept.filter((_, n) => n !== i);
    if (fails(without)) kept = without;
  }
  return kept;
}
