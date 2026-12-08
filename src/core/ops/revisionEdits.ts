import type { JsonValue, SbdRecord } from '../model/record';
import type { Change } from './ops';
import { keyAfterKeys } from './order';
import { locations } from './storyboardEdits';

// The edits a revised script's suggestions make (7.11, docs/SBD_FORMAT.md "Suggestions from a revised script"): a new
// character or place made as the script import makes one (src/features/script/importScript.ts: `{ name }`, after the
// project's others), a name the project has live already linked to rather than made twice, and a scene's characters
// written whole in the script's order. Core, so the engine (src/core/model/suggestion.ts) and the import share them.

type Records = Readonly<Record<string, SbdRecord>>;

/** A name as the import matches one: trimmed, any case. */
const nameKey = (name: string): string => name.trim().toLowerCase();

/**
 * The project's live character or place with this name, matched as the import matches names (trimmed, any case): for a
 * character the first by sort key, for a place the first of the Locations tile's list. Null when none has it.
 */
export function liveNamed(records: Records, projectId: string, type: 'character' | 'location', name: string): string | null {
  const wanted = nameKey(name);
  if (wanted === '') return null;
  if (type === 'location') return locations(records, projectId).find((location) => nameKey(location.name) === wanted)?.id ?? null;
  const found = Object.values(records)
    .filter((r) => r.type === 'character' && r.parentId === projectId && r.trashedAt === null && typeof r.props.name === 'string' && nameKey(r.props.name) === wanted)
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  return found[0]?.id ?? null;
}

/** A new character or place holding its name only, after the project's others of its type (those in the Trash too). */
export function namedRecordCreate(records: Records, projectId: string, type: 'character' | 'location', name: string): Extract<Change, { kind: 'create' }> & { record: { id: string } } {
  const keys = Object.values(records)
    .filter((r) => r.type === type && r.parentId === projectId)
    .map((r) => r.sortKey);
  return { kind: 'create', record: { id: crypto.randomUUID(), type, parentId: projectId, sortKey: keyAfterKeys(keys), props: { name: name.trim() } } };
}

const liveCharacter = (records: Records, id: JsonValue): boolean => {
  const record = typeof id === 'string' && Object.hasOwn(records, id) ? records[id] : undefined;
  return record?.type === 'character' && record.trashedAt === null;
};

/**
 * A scene's characters written whole, in the order given (7.11: no hand edit sets them, so this is the one edit for
 * it): every stored entry that isn't a live character (in the Trash, gone, not an id) kept at the end, as a gear list
 * keeps what a person can't see. Nothing when the scene isn't there, already reads so, or keeps something other than
 * a list there (a newer version's).
 */
export function sceneCharactersChange(records: Records, sceneId: string, ids: readonly string[]): Change[] {
  const scene = Object.hasOwn(records, sceneId) ? records[sceneId] : undefined;
  if (scene?.type !== 'scene') return [];
  const stored = scene.props.character_ids;
  if (stored !== undefined && !Array.isArray(stored)) return [];
  const was = stored ?? [];
  const kept = was.filter((id) => !liveCharacter(records, id) && !(typeof id === 'string' && ids.includes(id)));
  const list: JsonValue[] = [...new Set(ids)];
  list.push(...kept);
  if (JSON.stringify(list) === JSON.stringify(was)) return [];
  if (list.length === 0) return [{ kind: 'update', id: sceneId, unset: ['character_ids'] }];
  return [{ kind: 'update', id: sceneId, set: { character_ids: list } }];
}
