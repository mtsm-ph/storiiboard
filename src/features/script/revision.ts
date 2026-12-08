import { sceneCharacters } from '../../core/model/person';
import type { JsonValue, Props, SbdRecord } from '../../core/model/record';
import { sceneFields, sceneLabel } from '../../core/model/storyboard';
import { APP_SOURCE, cleanText, lastWritten } from '../../core/model/suggestion';
import { SCRIPT_REVISION } from '../../core/model/suggestionScope';
import type { Change } from '../../core/ops/ops';
import { keyAfter, keyAfterKeys } from '../../core/ops/order';
import { liveNamed } from '../../core/ops/revisionEdits';
import type { CoverageAuthor } from '../../core/ops/coverageSuggestions';
import { numberScriptScenes, scriptSceneName } from '../../core/script/importNumbers';
import type { Script, ScriptScene } from '../../core/script/script';
import { board, trashedLocationNamed } from '../storyboard/board';

// A revised script (7.11, Phase 7 decision 17; docs/SBD_FORMAT.md "Suggestions from a revised script"): importing a
// script into a project that already keeps one compares the new script with the board, by scene number as the import
// numbers scenes (src/core/script/importNumbers.ts), and proposes its changed, new and dropped scenes as pending
// suggestions, never edits: one op group with the kept script's update, `source` `app` and `scope` `script_revision`, a
// `change_file_id` of their own. A dropped scene is a suggested trash, never a deletion; frames are never touched.
//
// - Changed: the board has a live scene with that number, and its INT/EXT, place, time of day, name or characters differ:
//   one `update` of only the fields that differ.
// - New: a number the board doesn't have, live or in the Trash: one `create`, with the script's number, placed after
//   the board's scene the script puts before it (or the group's create before it, else the board's last).
// - Dropped: a live scene whose number the previous kept script had and the new one hasn't: one `trash`. A scene added
//   by hand (its number not in the previous script) is never suggested for the Trash.
// - A number in the Trash: nothing, named in the preview ("restore it yourself").
// - A character the script names that the project has no live one of: its own `create` holding only its name; a place
//   likewise, unless one of its name is in the Trash, which the scene names as it is (flagged until it's restored).

type Records = Readonly<Record<string, SbdRecord>>;

/** What a revision does with one of the new script's scenes. */
export type RevisionStatus = 'changed' | 'new' | 'same' | 'trashed';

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
    // On the board under this number (`same`, or `taken` by a scene whose heading changed): compared field by field.
    const record = liveSceneNumbered(records, projectId, at.number);
    if (!record) return;
    after = { sceneId: record.id };
    const fields = sceneFields(record.props);
    const asked = new Map<string, JsonValue>();
    const before = new Map<string, JsonValue>();
    const differs = (field: string, value: JsonValue) => {
      asked.set(field, value);
      before.set(field, record.props[field] ?? null);
    };
    if (scene.intExt !== null && scene.intExt !== fields.intExt) differs('int_ext', scene.intExt);
    if (scene.dayNight !== fields.dayNight) differs('day_night', scene.dayNight);
    const name = scriptSceneName(scene);
    if (name !== '' && name !== fields.name) differs('name', name);
    const place = placeOf(scene);
    const nowPlace = fields.locationId !== null && Object.hasOwn(records, fields.locationId) ? records[fields.locationId] : undefined;
    const nowName = nowPlace?.type === 'location' && typeof nowPlace.props.name === 'string' ? nowPlace.props.name : null;
    if (place && (nowName === null || nameKey(nowName) !== nameKey(place))) {
      placeWanted(place);
      differs('location_id', place);
    }
    // Characters as sets: the script's order is the speaking order, and an order alone isn't a change of characters.
    const wanted = characterKeys(scene.characters);
    const have = characterKeys(sceneCharacters(records, record).map((c) => (typeof c.props.name === 'string' ? c.props.name : '')));
    if (wanted.length !== have.length || wanted.some((k) => !have.includes(k))) {
      charactersWanted(scene.characters);
      differs('character_ids', scene.characters);
    }
    if (asked.size > 0) {
      rows.push({ scene, number: at.number, status: 'changed' });
      changed.push({ sceneId: record.id, number: fields.number, name: fields.name, props: asked, before });
    } else rows.push({ scene, number: at.number, status: 'same' });
  });

  // Dropped: only what the previous kept script had (by the import's own numbering), never a scene added by hand.
  const kept = new Set(numbered.map((n) => n.number.toUpperCase()));
  const had = new Set(previous ? numberScriptScenes(records, projectId, previous).map((n) => n.number.toUpperCase()) : []);
  const dropped = board(records, projectId)
    .map((s) => s.record)
    .filter((record) => {
      const number = sceneFields(record.props).number.toUpperCase();
      return number !== '' && had.has(number) && !kept.has(number);
    });

  return {
    rows,
    changed,
    created,
    dropped,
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
        } else if (field === 'character_ids') props.character_ids = characters(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
        else props[field] = value;
      }
      const record = records[sceneId];
      if (Object.keys(props).length === 0 || !record) continue;
      const before = Object.fromEntries([...change.before].filter(([field]) => Object.hasOwn(props, field)));
      suggest({
        kind: 'update',
        target_id: sceneId,
        target_type: 'scene',
        target_label: cleanText(`${sceneLabel(change.number)} ${change.name}`, 200),
        target_updated_at: record.updatedAt,
        data: { props, before },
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
