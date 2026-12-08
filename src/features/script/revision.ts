import { t } from '../../core/i18n';
import { sizeLabel } from '../../core/model/attachment';
import { sceneCharacters } from '../../core/model/person';
import type { JsonValue, Props, SbdRecord } from '../../core/model/record';
import { sceneFields, sceneLabel } from '../../core/model/storyboard';
import { APP_SOURCE, cleanText, lastWritten, REVISION_AT } from '../../core/model/suggestion';
import { SCRIPT_REVISION } from '../../core/model/suggestionScope';
import type { Change } from '../../core/ops/ops';
import { keyAfter, keyAfterKeys } from '../../core/ops/order';
import { liveNamed } from '../../core/ops/revisionEdits';
import type { CoverageAuthor } from '../../core/ops/coverageSuggestions';
import { numberScriptScenes, sceneKey, scriptSceneName } from '../../core/script/importNumbers';
import type { Script, ScriptScene } from '../../core/script/script';
import { board, trashedLocationNamed } from '../storyboard/board';

// A revised script (7.11, Phase 7 decision 17; docs/SBD_FORMAT.md "Suggestions from a revised script"): importing a
// script into a project that already keeps one compares the new script with the board, by scene number as the import
// numbers scenes (src/core/script/importNumbers.ts), and proposes its changed, new and dropped scenes as pending
// suggestions, never edits: one op group with the kept script's update, `source` `app` and `scope` `script_revision`, a
// `change_file_id` of their own. A dropped scene is a suggested trash, never a deletion; frames are never touched.
//
// Which board scenes are the script's (round 2): the previous kept script is numbered against the board as the first
// import numbered it, and a board scene is the script's where that previous scene matches it (`same`), or (round 3)
// where it matches under another heading (`taken`) but a revision's update of that scene, in any status, proposed
// that kept scene's heading or replaced it (rounds 3 and 4). Any other scene under a number the script printed
// (`taken`) is never the script's: it is never changed and never dropped, and a new script's row under that number says "Number taken on the board", as the first import's does.
//
// - Changed: a live scene of the script's whose INT/EXT, place, time of day, name or characters the script changed
//   (against the previous kept script, field by field) and the board doesn't already hold: one `update` of only those
//   fields. A field the script didn't change is never suggested, so a hand edit stays (a relinked place, a renamed
//   scene, a character added by hand). Characters are sets: the board's list plus what the script added, minus what it
//   removed. When the previous script can't be read, or didn't have the scene, it compares with the board as it is,
//   and for characters only adds (round 3): a character on the board is never suggested off without a previous scene.
// - New: a number the board doesn't have, live or in the Trash: one `create`, with the script's number, placed after
//   the board's scene the script puts before it (or the group's create before it, else the board's last).
// - Dropped: a live scene of the script's whose number the new script hasn't: one `trash`. A scene added by hand is
//   never suggested for the Trash.
// - A number in the Trash: nothing, named in the preview ("restore it yourself").
// - A character the script names that the project has no live one of: its own `create` holding only its name; a place
//   likewise, unless one of its name is in the Trash, which the scene names as it is (flagged until it's restored).

type Records = Readonly<Record<string, SbdRecord>>;

/** What a revision does with one of the new script's scenes; `taken`: its number is a board scene that isn't the script's. */
export type RevisionStatus = 'changed' | 'new' | 'same' | 'taken' | 'trashed';

export interface RevisionRow {
  scene: ScriptScene;
  number: string;
  status: RevisionStatus;
}

/** A board scene the revision changes: the fields that differ, with what the scene holds now. */
export interface ChangedScene {
  sceneId: string;
  number: string;
  name: string;
  props: Map<string, JsonValue>;
  before: Map<string, JsonValue>;
  /**
   * For a change of characters: the board's characters it keeps, by id and in the board's order, and the names the
   * script added (`props`' `character_ids` holds the names of both, as the preview and the tests read them).
   */
  characters?: { keep: string[]; add: string[] };
}

/** A scene the revision adds, its links by name until the group is written. */
export interface NewScene {
  number: string;
  scene: ScriptScene;
  /** The live board scene it goes after, or null: after the scene the group adds before it, else the board's last. */
  afterSceneId: string | null;
  /** Index into `created` of the new scene before it in the script, when that's what it follows. */
  afterNew: number | null;
}

export interface RevisionPlan {
  rows: RevisionRow[];
  changed: ChangedScene[];
  created: NewScene[];
  /** Live board scenes the previous kept script had and this one doesn't, in board order. */
  dropped: SbdRecord[];
  /** Whether the previous kept script was read: when it wasn't, it compares with the board and drops nothing. */
  previousRead: boolean;
  /** Numbers the new script has that are in the Trash: left alone. */
  inTrash: string[];
  /** Names of places the script names that the project has only in the Trash. */
  trashedPlaces: string[];
  /** Characters and places the group adds, each once, in the script's order. */
  newCharacters: string[];
  newPlaces: string[];
}

const nameKey = (name: string): string => name.trim().toLowerCase();

/** The place a heading names: only one with INT or EXT does, as the import reads it. */
const placeOf = (scene: ScriptScene): string | null => (scene.intExt !== null && scene.location.trim() !== '' ? scene.location.trim() : null);

/** The live scene holding a number, whatever its case. */
function liveSceneNumbered(records: Records, projectId: string, number: string): SbdRecord | null {
  const wanted = number.toUpperCase();
  return board(records, projectId).find((s) => sceneFields(s.record.props).number.toUpperCase() === wanted)?.record ?? null;
}

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The headings a revised script has given a board scene (7.11 rounds 3 and 4), by the scene's id, as the board matches a
 * heading (sceneKey): for every live `suggestion` the app made from a revision (`source` `app`, `scope`
 * `script_revision`), an `update` of a scene in any status, the heading it proposed (`data.props`' `int_ext` and
 * `name`) and the one it replaced (`data.before`'s), each field it doesn't hold read from the board as it is now. Only
 * while the scene still has the number the revision saw (`data.at`, Kevin, Dec 8; matched as the import matches
 * numbers, whatever the case): a scene renumbered by hand since, or an update without text there (one written before
 * Dec 8), claims nothing, so it reads as Number taken (the safe side).
 */
function revisionHeadings(records: Records, projectId: string): Map<string, Set<string>> {
  const headings = new Map<string, Set<string>>();
  for (const record of Object.values(records)) {
    if (record.type !== 'suggestion' || record.parentId !== projectId || record.trashedAt !== null) continue;
    const { source, scope, kind, target_type: type, target_id: id, data } = record.props;
    if (source !== APP_SOURCE || scope !== SCRIPT_REVISION || kind !== 'update' || type !== 'scene' || typeof id !== 'string') continue;
    const scene = Object.hasOwn(records, id) ? records[id] : undefined;
    if (scene?.type !== 'scene' || !isObject(data)) continue;
    const now = sceneFields(scene.props);
    const at = data[REVISION_AT];
    if (typeof at !== 'string' || at === '' || at.toUpperCase() !== now.number.toUpperCase()) continue;
    const keys = headings.get(id) ?? new Set<string>();
    for (const side of [data.props, data.before]) {
      if (!isObject(side)) continue;
      const intExt = Object.hasOwn(side, 'int_ext') ? side.int_ext : now.intExt;
      const name = Object.hasOwn(side, 'name') ? side.name : now.name;
      keys.add(sceneKey(typeof intExt === 'string' ? intExt : null, typeof name === 'string' ? name : ''));
    }
    headings.set(id, keys);
  }
  return headings;
}

/** A script's characters by name key, each once, in order. */
const characterKeys = (names: readonly string[]): string[] => [...new Set(names.map(nameKey).filter((k) => k !== ''))];

/**
 * What a revision of `script` would suggest, from the records as they are and the previous kept script's scenes (null
 * when it can't be read: nothing is then dropped). Pure: the preview and the write both read it.
 */
export function planRevision(records: Records, projectId: string, script: Script, previous: readonly ScriptScene[] | null): RevisionPlan {
  const numbered = numberScriptScenes(records, projectId, script.scenes);
  const rows: RevisionRow[] = [];
  const changed: ChangedScene[] = [];
  const created: NewScene[] = [];
  const inTrash: string[] = [];
  const trashedPlaces = new Map<string, string>();
  const newCharacters = new Map<string, string>();
  const newPlaces = new Map<string, string>();

  /** A place's id now, or null when the group adds it; one only in the Trash is named as it is. */
  const placeWanted = (name: string): void => {
    if (liveNamed(records, projectId, 'location', name) !== null) return;
    if (trashedLocationNamed(records, projectId, name)) {
      if (!trashedPlaces.has(nameKey(name))) trashedPlaces.set(nameKey(name), name);
    } else if (!newPlaces.has(nameKey(name))) newPlaces.set(nameKey(name), name);
  };
  const charactersWanted = (names: readonly string[]): void => {
    for (const name of names) {
      if (nameKey(name) === '' || liveNamed(records, projectId, 'character', name) !== null || newCharacters.has(nameKey(name))) continue;
      newCharacters.set(nameKey(name), name.trim());
    }
  };

  // The board scenes that are the script's: the previous kept script's scenes, numbered against the board as the first
  // import numbered them, that the board matches (`same`); and one the board has under that number for another heading
  // (`taken`) only when a revision's update of that very scene (round 3), pending, applied or rejected, proposed the kept
  // scene's heading or replaced it (round 4): the script claimed it then, and a heading change not applied (or a rename
  // applied from a script too large to keep) mustn't cost it its ownership. A scene that was never the script's has no
  // such suggestion, and one a revision touched that later took this number by hand had another heading there.
  const claimed = revisionHeadings(records, projectId);
  const ours = new Map<string, ScriptScene>();
  if (previous) {
    numberScriptScenes(records, projectId, previous).forEach((at, index) => {
      const was = previous[index];
      const key = at.number.toUpperCase();
      if (!was || ours.has(key)) return;
      if (at.status === 'same') ours.set(key, was);
      else if (at.status === 'taken') {
        const there = liveSceneNumbered(records, projectId, at.number);
        if (there && claimed.get(there.id)?.has(sceneKey(was.intExt, scriptSceneName(was)))) ours.set(key, was);
      }
    });
  }

  let after: { sceneId: string } | { created: number } | null = null;
  script.scenes.forEach((scene, index) => {
    const at = numbered[index];
    if (!at) return;
    if (at.status === 'trashed') {
      rows.push({ scene, number: at.number, status: 'trashed' });
      inTrash.push(at.number);
      return;
    }
    if (at.status === 'new') {
      rows.push({ scene, number: at.number, status: 'new' });
      created.push({
        number: at.number,
        scene,
        afterSceneId: after && 'sceneId' in after ? after.sceneId : null,
        afterNew: after && 'created' in after ? after.created : null,
      });
      after = { created: created.length - 1 };
      const place = placeOf(scene);
      if (place) placeWanted(place);
      charactersWanted(scene.characters);
      return;
    }
    // On the board under this number (`same`, or `taken` by a scene whose heading changed).
    const record = liveSceneNumbered(records, projectId, at.number);
    if (!record) return;
    after = { sceneId: record.id };
    const was = ours.get(at.number.toUpperCase());
    // A number the board has for a scene that was never the script's: left alone, as the first import left it.
    if (at.status === 'taken' && !was) {
      rows.push({ scene, number: at.number, status: 'taken' });
      return;
    }
    // What the script had before: the previous kept script's scene, or (unread, or a scene it didn't have) the board as
    // it is, so every field the board doesn't hold reads as changed by the script (characters: only added, below).
    const fields = sceneFields(record.props);
    const asked = new Map<string, JsonValue>();
    const before = new Map<string, JsonValue>();
    const differs = (field: string, value: JsonValue) => {
      asked.set(field, value);
      before.set(field, record.props[field] ?? null);
    };
    // Each field is suggested only where the script changed it and the board doesn't hold the new value already.
    if (scene.intExt !== null && (!was || was.intExt !== scene.intExt) && scene.intExt !== fields.intExt) differs('int_ext', scene.intExt);
    if ((!was || was.dayNight !== scene.dayNight) && scene.dayNight !== fields.dayNight) differs('day_night', scene.dayNight);
    const name = scriptSceneName(scene);
    if (name !== '' && (!was || scriptSceneName(was) !== name) && name !== fields.name) differs('name', name);
    const place = placeOf(scene);
    const wasPlace = was ? placeOf(was) : null;
    const nowPlace = fields.locationId !== null && Object.hasOwn(records, fields.locationId) ? records[fields.locationId] : undefined;
    const nowName = nowPlace?.type === 'location' && typeof nowPlace.props.name === 'string' ? nowPlace.props.name : null;
    if (place && (!was || wasPlace === null || nameKey(wasPlace) !== nameKey(place)) && (nowName === null || nameKey(nowName) !== nameKey(place))) {
      placeWanted(place);
      differs('location_id', place);
    }
    // Characters as sets (the script's order is the speaking order, and an order alone isn't a change of characters):
    // the board's, plus what the script added, minus what it removed. One added by hand is never taken off. With no
    // previous scene to compare with (round 3), only adds: what the script names that the board lacks, nothing taken off.
    // A stored id that isn't a live character (one in the Trash) isn't listed here; Apply keeps it at the end of the list.
    const onBoard = sceneCharacters(records, record);
    const boardName = (c: SbdRecord): string => (typeof c.props.name === 'string' ? c.props.name : '');
    const have = characterKeys(onBoard.map(boardName));
    const wanted = characterKeys(scene.characters);
    const had = was ? characterKeys(was.characters) : [];
    const removed = new Set(was ? had.filter((k) => !wanted.includes(k)) : []);
    const adding = new Map<string, string>();
    for (const n of scene.characters) {
      const k = nameKey(n);
      if (k !== '' && !had.includes(k) && !have.includes(k) && !adding.has(k)) adding.set(k, n.trim());
    }
    const added = [...adding.values()];
    const keep = onBoard.filter((c) => !removed.has(nameKey(boardName(c))));
    if (added.length > 0 || keep.length !== onBoard.length) {
      charactersWanted(added);
      differs('character_ids', [...keep.map(boardName), ...added]);
    }
    if (asked.size > 0) {
      rows.push({ scene, number: at.number, status: 'changed' });
      const characters = asked.has('character_ids') ? { keep: keep.map((c) => c.id), add: added } : undefined;
      changed.push({ sceneId: record.id, number: fields.number, name: fields.name, props: asked, before, ...(characters ? { characters } : {}) });
    } else rows.push({ scene, number: at.number, status: 'same' });
  });

  // Dropped: only a board scene that is the script's (the previous kept script matched it), never one added by hand.
  const kept = new Set(numbered.map((n) => n.number.toUpperCase()));
  const dropped = board(records, projectId)
    .map((s) => s.record)
    .filter((record) => {
      const number = sceneFields(record.props).number.toUpperCase();
      return number !== '' && ours.has(number) && !kept.has(number);
    });

  return {
    rows,
    changed,
    created,
    dropped,
    previousRead: previous !== null,
    inTrash,
    trashedPlaces: [...trashedPlaces.values()],
    newCharacters: [...newCharacters.values()],
    newPlaces: [...newPlaces.values()],
  };
}

/** The counts the preview, the status line and History say. */
export const revisionCounts = (plan: RevisionPlan): { changed: number; new: number; dropped: number } => ({
  changed: plan.changed.length,
  new: plan.created.length,
  dropped: plan.dropped.length,
});

/** Whether a revision suggests anything. */
export const revisionSuggests = (plan: RevisionPlan): boolean => plan.changed.length + plan.created.length + plan.dropped.length > 0;

/**
 * What the status line says once a revision is written: its counts, or the text kept alone; and, for a text over 5 MB,
 * that it wasn't kept and the script kept before stays (round 2). Null when it says nothing.
 */
export function revisionNotice(
  sent: { changed: number; new: number; dropped: number; groupId: string | null },
  { scriptKept, tooBig, name, undo }: { scriptKept: boolean; tooBig: number | null; name: string; undo: string },
): string | null {
  let said: string | null = null;
  if (sent.groupId !== null) said = t('script.revisionSent', { changed: sent.changed, new: sent.new, dropped: sent.dropped });
  else if (scriptKept) said = t('script.revisionKept', { name, undo });
  if (said === null) return null;
  return tooBig === null ? said : `${said} ${t('script.revisionNotKept', { size: sizeLabel(tooBig) })}`;
}

/**
 * The suggestions' creates for a revision, in one group (`change_file_id`), under the project after its other
 * suggestions: new characters and places first, then the scenes in the script's order, then the drops. A scene names a
 * new character or place by that create's suggestion id, which reads as what it made once applied.
 */
export function revisionChanges(
  records: Records,
  projectId: string,
  plan: RevisionPlan,
  { author, now }: { author: CoverageAuthor; now: Date },
): { changes: Change[]; groupId: string } {
  const groupId = crypto.randomUUID();
  const keys = Object.values(records)
    .filter((record) => record.parentId === projectId && record.type === 'suggestion')
    .map((record) => record.sortKey);
  let key: string | null = null;
  const by: Record<string, JsonValue> = { name: cleanText(author.name, 100), role: cleanText(author.role, 40) };
  if (author.personId !== null) by.person_id = author.personId;
  const changes: Change[] = [];
  const suggest = (props: Props): string => {
    const id = crypto.randomUUID();
    key = (key === null ? null : keyAfter(key)) ?? keyAfterKeys(key === null ? keys : [...keys, key]);
    changes.push({
      kind: 'create',
      record: {
        id,
        type: 'suggestion',
        parentId: projectId,
        sortKey: key,
        props: { ...props, status: 'pending', source: APP_SOURCE, scope: SCRIPT_REVISION, change_file_id: groupId, author: { ...by }, note: '', suggested_at: now.toISOString() },
      },
    });
    return id;
  };

  const characterIds = new Map<string, string>();
  for (const name of plan.newCharacters) {
    const id = suggest({ kind: 'create', target_id: null, target_type: 'character', target_label: cleanText(name, 200), data: { type: 'character', parent_id: projectId, after_id: null, props: { name } } });
    characterIds.set(nameKey(name), id);
  }
  const placeIds = new Map<string, string>();
  for (const name of plan.newPlaces) {
    const id = suggest({ kind: 'create', target_id: null, target_type: 'location', target_label: cleanText(name, 200), data: { type: 'location', parent_id: projectId, after_id: null, props: { name } } });
    placeIds.set(nameKey(name), id);
  }
  const placeId = (name: string): string | null =>
    liveNamed(records, projectId, 'location', name) ?? trashedLocationNamed(records, projectId, name)?.id ?? placeIds.get(nameKey(name)) ?? null;
  const characters = (names: readonly string[]): string[] => [
    ...new Set(names.flatMap((name) => liveNamed(records, projectId, 'character', name) ?? characterIds.get(nameKey(name)) ?? [])),
  ];

  // Changed and new scenes in the script's order, so a new scene can follow the one before it.
  const board0 = board(records, projectId).map((s) => s.record);
  const lastLive = board0.at(-1)?.id ?? null;
  const madeFor = new Map<number, string>();
  const changedById = new Map(plan.changed.map((c) => [c.sceneId, c]));
  let newAt = 0;
  for (const row of plan.rows) {
    if (row.status === 'changed') {
      const sceneId = liveSceneNumbered(records, projectId, row.number)?.id;
      const change = sceneId ? changedById.get(sceneId) : undefined;
      if (!sceneId || !change) continue;
      const props: Record<string, JsonValue> = {};
      for (const [field, value] of change.props) {
        if (field === 'location_id') {
          const id = typeof value === 'string' ? placeId(value) : null;
          if (id !== null) props.location_id = id;
        } else if (field === 'character_ids') {
          // The board's own characters by their ids (a hand-added one, a namesake), then the script's added ones.
          const named = change.characters ?? { keep: [], add: Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [] };
          props.character_ids = [...new Set([...named.keep, ...characters(named.add)])];
        } else props[field] = value;
      }
      const record = records[sceneId];
      if (Object.keys(props).length === 0 || !record) continue;
      const before = Object.fromEntries([...change.before].filter(([field]) => Object.hasOwn(props, field)));
      // The number the scene has as this revision sees it (Kevin, Dec 8): its claim holds only while it keeps it. A
      // scene without one (it can't be, since it was found by number) would record nothing, so it claims nothing.
      const at = sceneFields(record.props).number;
      suggest({
        kind: 'update',
        target_id: sceneId,
        target_type: 'scene',
        target_label: cleanText(`${sceneLabel(change.number)} ${change.name}`, 200),
        target_updated_at: record.updatedAt,
        data: { props, before, ...(at !== '' ? { [REVISION_AT]: at } : {}) },
      });
    } else if (row.status === 'new') {
      const index = newAt;
      newAt += 1;
      const made = plan.created[index];
      if (!made) continue;
      const { scene } = made;
      const place = placeOf(scene);
      const location = place ? placeId(place) : null;
      const ids = characters(scene.characters);
      const props: Record<string, JsonValue> = {
        number: made.number,
        name: scriptSceneName(scene),
        page_eighths: scene.eighths,
        ...(scene.intExt ? { int_ext: scene.intExt } : {}),
        ...(scene.dayNight ? { day_night: scene.dayNight } : {}),
        ...(location !== null ? { location_id: location } : {}),
        ...(ids.length > 0 ? { character_ids: ids } : {}),
      };
      // After the board's scene the script puts before it, or the group's new scene before it; else the board's last
      // (never first: a person adds a scene after one, or at the end).
      const afterId = made.afterNew !== null ? (madeFor.get(made.afterNew) ?? lastLive) : (made.afterSceneId ?? lastLive);
      const id = suggest({
        kind: 'create',
        target_id: null,
        target_type: 'scene',
        target_label: cleanText(`${sceneLabel(made.number)} ${scriptSceneName(scene)}`, 200),
        data: { type: 'scene', parent_id: projectId, after_id: afterId, props },
      });
      madeFor.set(index, id);
    }
  }
  for (const scene of plan.dropped) {
    const fields = sceneFields(scene.props);
    suggest({
      kind: 'trash',
      target_id: scene.id,
      target_type: 'scene',
      target_label: cleanText(`${sceneLabel(fields.number)} ${fields.name}`, 200),
      target_updated_at: lastWritten(records, scene),
      data: {},
    });
  }
  return { changes, groupId };
}
