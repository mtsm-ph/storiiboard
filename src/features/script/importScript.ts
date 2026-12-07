import { projectScript, type ScriptFormat } from '../../core/model/keptScript';
import type { Props, SbdRecord } from '../../core/model/record';
import type { Change } from '../../core/ops/ops';
import { keyAfterKeys, keyBetween } from '../../core/ops/order';
import { numberScriptScenes, scriptSceneName, type PlannedStatus } from '../../core/script/importNumbers';
import type { Script, ScriptScene } from '../../core/script/script';
import { locations, trashedLocationNamed } from '../storyboard/board';
import { t } from '../../core/i18n';

export type { PlannedStatus };

// From a parsed script to the project (1.17): a scene shell for every scene the board doesn't have yet, with its
// location and speaking characters found or created along the way, all in one op group so one undo takes the import
// back. The preview shows this plan before anything is written.

type Records = Readonly<Record<string, SbdRecord>>;

export interface PlannedScene {
  scene: ScriptScene;
  /** The number it gets: the script's own, or for one the script doesn't number, the one the script would give it. */
  number: string;
  status: PlannedStatus;
  /** Why its number isn't the one printed, when it isn't. */
  note: string | null;
}

export interface ImportPlan {
  title: string | null;
  scenes: PlannedScene[];
  /** Places the import creates, and those it links to because the project has them already (by name, any case). */
  locations: { created: string[]; linked: string[] };
  characters: { created: string[]; linked: string[] };
}

const key = (name: string) => name.trim().toLowerCase();

function liveNames(records: Records, projectId: string, type: 'location' | 'character'): Map<string, { id: string; name: string }> {
  const found =
    type === 'location'
      ? locations(records, projectId)
      : Object.values(records)
          .filter((r) => r.type === 'character' && r.parentId === projectId && r.trashedAt === null)
          .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
          .map((r) => ({ id: r.id, name: typeof r.props.name === 'string' ? r.props.name : '' }))
          .filter((c) => c.name !== '');
  // Two of one name: the first, by place, as the schema 12 upgrade matched them.
  const byName = new Map<string, { id: string; name: string }>();
  for (const entry of found) if (!byName.has(key(entry.name))) byName.set(key(entry.name), entry);
  return byName;
}

/** The location a scene points at: only a heading with INT or EXT names a place (a forced `FLASHBACK` doesn't). */
const placeOf = (scene: ScriptScene) => (scene.intExt !== null && scene.location.trim() !== '' ? scene.location.trim() : null);

/** What an import of this script would do to the project, for the preview and for `importChanges`. */
export function planImport(records: Records, projectId: string, script: Script): ImportPlan {
  // The numbers and statuses by the import's rule (src/core/script/importNumbers.ts, which Suggest coverage reads too).
  const numbered = numberScriptScenes(records, projectId, script.scenes);
  const planned = script.scenes.flatMap((scene, index): PlannedScene[] => {
    const at = numbered[index];
    if (!at) return [];
    // A number printed but not kept says why: it can't be a scene number, or the script prints it twice.
    const note = at.kept || scene.number === null ? null : at.own === null ? t('script.notASceneNumber', { number: scene.number }) : t('script.printedTwice', { number: at.own });
    return [{ scene, number: at.number, status: at.status, note }];
  });

  const sort = (names: Iterable<string>) => [...names].sort((a, b) => a.localeCompare(b));
  const split = (wanted: Map<string, string>, have: Map<string, { id: string; name: string }>) => ({
    created: sort([...wanted].filter(([k]) => !have.has(k)).map(([, name]) => name)),
    linked: sort([...wanted].filter(([k]) => have.has(k)).map(([k, name]) => have.get(k)?.name ?? name)),
  });
  const importing = planned.filter((p) => p.status === 'new').map((p) => p.scene);
  const places = new Map<string, string>();
  const people = new Map<string, string>();
  for (const scene of importing) {
    const place = placeOf(scene);
    if (place && !places.has(key(place))) places.set(key(place), place);
    for (const name of scene.characters) if (!people.has(key(name))) people.set(key(name), name);
  }
  return {
    title: script.title,
    scenes: planned,
    locations: split(places, liveNames(records, projectId, 'location')),
    characters: split(people, liveNames(records, projectId, 'character')),
  };
}

/** A scene's `character_ids`, in the script's order, once each; none for a scene without speakers, as the upgrade. */
function characterIdsOf(names: readonly string[], ids: ReadonlyMap<string, string>): Props {
  const list = [...new Set(names.flatMap((name) => ids.get(key(name)) ?? []))];
  return list.length > 0 ? { character_ids: list } : {};
}

/** A script's text as the project keeps it (7.7), ready for its record: stored by the SHA-256 of its UTF-8 bytes. */
export interface KeptScriptText {
  sha256: string;
  byteSize: number;
  sourceName: string;
  format: ScriptFormat;
  importedAt: string;
}

/**
 * The kept script's part of an import's op group (7.7, docs/SBD_FORMAT.md "The kept script"): the project's live script
 * updated in place to this text, so History keeps the one it replaces, or one made when the project has none. Nothing
 * when the live one is this text already.
 */
export function keptScriptChanges(records: Records, projectId: string, kept: KeptScriptText): Change[] {
  const props: Props = {
    file: kept.sha256,
    source_name: kept.sourceName,
    format: kept.format,
    byte_size: kept.byteSize,
    imported_at: kept.importedAt,
  };
  const live = projectScript(records, projectId);
  if (live) return live.props.file === kept.sha256 ? [] : [{ kind: 'update', id: live.id, set: props }];
  const siblings = Object.values(records)
    .filter((r) => r.parentId === projectId)
    .map((r) => r.sortKey);
  return [{ kind: 'create', record: { id: crypto.randomUUID(), type: 'media', parentId: projectId, sortKey: keyAfterKeys(siblings), props: { kind: 'script', ...props } } }];
}

/** The one op group an import writes: new locations and characters, then the scenes after the board's last. */
export function importChanges(records: Records, projectId: string, plan: ImportPlan): Change[] {
  const changes: Change[] = [];
  const keysOf = (type: SbdRecord['type']) =>
    Object.values(records)
      .filter((r) => r.type === type && r.parentId === projectId)
      .map((r) => r.sortKey);
  // `after` is null for a type's first: it goes after the board's last readable key of that type (6.23: an odd imported
  // one never makes the import throw); each next one after the one made before it.
  const create = (type: SbdRecord['type'], props: Props, after: string | null) => {
    const id = crypto.randomUUID();
    const sortKey = after === null ? keyAfterKeys(keysOf(type)) : keyBetween(after, null);
    changes.push({ kind: 'create', record: { id, type, parentId: projectId, sortKey, props } });
    return { id, sortKey };
  };

  const placeIds = new Map([...liveNames(records, projectId, 'location')].map(([k, v]) => [k, v.id]));
  let placeKey: string | null = null;
  for (const name of plan.locations.created) {
    // One in the Trash by that name comes back, its address and contact with it, rather than a second (3.3).
    const trashed = trashedLocationNamed(records, projectId, name);
    if (trashed) {
      changes.push({ kind: 'restore', id: trashed.id });
      placeIds.set(key(name), trashed.id);
      continue;
    }
    const made = create('location', { name }, placeKey);
    placeKey = made.sortKey;
    placeIds.set(key(name), made.id);
  }
  // A scene lists its characters by id (3.13): the project's own by name, trimmed and in any case, or those made here.
  const characterIds = new Map([...liveNames(records, projectId, 'character')].map(([k, v]) => [k, v.id]));
  let personKey: string | null = null;
  for (const name of plan.characters.created) {
    const made = create('character', { name }, personKey);
    personKey = made.sortKey;
    characterIds.set(key(name), made.id);
  }

  let sceneKey: string | null = null;
  for (const { scene, number, status } of plan.scenes) {
    if (status !== 'new') continue;
    const place = placeOf(scene);
    const props: Props = {
      number,
      name: scriptSceneName(scene),
      page_eighths: scene.eighths,
      ...characterIdsOf(scene.characters, characterIds),
      ...(scene.intExt ? { int_ext: scene.intExt } : {}),
      ...(scene.dayNight ? { day_night: scene.dayNight } : {}),
      ...(place ? { location_id: placeIds.get(key(place)) ?? null } : {}),
    };
    sceneKey = create('scene', props, sceneKey).sortKey;
  }
  return changes;
}
