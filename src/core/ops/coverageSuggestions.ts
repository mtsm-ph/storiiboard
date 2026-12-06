import { coverageFor, type KeptScriptText } from '../model/coverage';
import { coverageAction } from '../model/coverageTemplates';
import { characterName } from '../model/person';
import type { JsonValue, SbdRecord } from '../model/record';
import { cleanText, keptSuggestion } from '../model/suggestion';
import type { Change } from './ops';
import { keyAfter, keyAfterKeys } from './order';
import { boardScene } from './storyboardEdits';

// Suggest coverage as suggestions (7.8, Phase 7 decision 11): the rule's frames (src/core/model/coverage.ts) become one
// group of pending `create` suggestions under the project, in one op group, so one undo takes the group back. Nothing
// is applied: a person reviews them in the Suggestions tile, one by one or with Apply the rest, as any other `create`.
// Their `source` is `app` (made in this app, not brought in), and the group is named by a `change_file_id` of its own,
// as an import's is, so the review screen groups them and each one's place can name the one before it.
//
// Each frame goes at the end of the scene, in the rule's order: the first after the scene's last live frame or note,
// each next after the one before it (`after_id` naming that suggestion, as a change file's creates do), so Apply the
// rest makes them in order and a frame applied alone waits for the one before it, as a chained import does.

type Records = Readonly<Record<string, SbdRecord>>;

/** The source of a suggestion made in this app (7.8), beside a change file's `change_file` and the assistant's `mcp`. */
export const APP_SOURCE = 'app';

/** Who makes it: the person picked with This is me, else `local` (the op log's word for no name). */
export interface CoverageAuthor {
  name: string;
  role: string;
  personId: string | null;
}

/** Why nothing was made: the scene isn't a live scene, or its coverage from an earlier run still waits for a person. */
export type CoverageRefusal = 'not_live' | 'pending';

export interface CoverageGroup {
  /** The suggestions' creates; [] when refused. */
  changes: Change[];
  /** The group's id (its `change_file_id`), or null when refused. */
  groupId: string | null;
  count: number;
  refusal: CoverageRefusal | null;
  /** Where "speaking" came from (coverage.ts), null when refused. */
  speakers: 'script' | 'stored' | null;
}

/**
 * Whether the scene has coverage still waiting: a pending `create` of a frame in it made in this app. The only in-app
 * suggestions are coverage's, so any such one is an earlier run's.
 */
export function pendingCoverage(records: Records, projectId: string, sceneId: string): boolean {
  return Object.values(records).some((record) => {
    if (record.type !== 'suggestion' || record.parentId !== projectId || record.trashedAt !== null) return false;
    const suggestion = keptSuggestion(record);
    return suggestion.source === APP_SOURCE && suggestion.status === 'pending' && suggestion.data?.kind === 'create' && suggestion.data.type === 'shot' && suggestion.data.parentId === sceneId;
  });
}

/**
 * The op group Suggest coverage writes for a scene: one pending `create` suggestion per frame the rule proposes, each
 * with its shot size and its action in the app's language now (coverageTemplates.ts), under the project after its
 * other suggestions. Refused, with nothing to write, for a scene not live or one whose earlier coverage still waits.
 */
export function coverageSuggestionChanges(
  records: Records,
  projectId: string,
  sceneId: string,
  { script, author, now }: { script: KeptScriptText | null; author: CoverageAuthor; now: Date },
): CoverageGroup {
  const refused = (refusal: CoverageRefusal): CoverageGroup => ({ changes: [], groupId: null, count: 0, refusal, speakers: null });
  const scene = Object.hasOwn(records, sceneId) ? records[sceneId] : undefined;
  const coverage = scene?.parentId === projectId ? coverageFor(records, sceneId, script) : null;
  if (!scene || !coverage) return refused('not_live');
  if (pendingCoverage(records, projectId, sceneId)) return refused('pending');

  const groupId = crypto.randomUUID();
  const keys = Object.values(records)
    .filter((record) => record.parentId === projectId && record.type === 'suggestion')
    .map((record) => record.sortKey);
  const items = boardScene(records, scene).items;
  const last = items.at(-1);
  let afterId: string | null = last ? (last.kind === 'shot' ? last.shot.record.id : last.note.record.id) : null;
  let key: string | null = null;
  const by: Record<string, JsonValue> = { name: cleanText(author.name, 100), role: cleanText(author.role, 40) };
  if (author.personId !== null) by.person_id = author.personId;
  const changes: Change[] = coverage.frames.map((frame): Change => {
    const names = frame.characterIds.map((id) => {
      const character = records[id];
      return character ? characterName(character) : '';
    });
    const action = coverageAction(frame, names);
    const id = crypto.randomUUID();
    key = (key === null ? null : keyAfter(key)) ?? keyAfterKeys(key === null ? keys : [...keys, key]);
    const props: Record<string, JsonValue> = {
      kind: 'create',
      target_id: null,
      target_type: 'shot',
      target_label: cleanText(action, 200),
      status: 'pending',
      source: APP_SOURCE,
      change_file_id: groupId,
      author: { ...by },
      note: '',
      data: { type: 'shot', parent_id: sceneId, after_id: afterId, props: { size: frame.size, action } },
      suggested_at: now.toISOString(),
    };
    afterId = id;
    return { kind: 'create', record: { id, type: 'suggestion', parentId: projectId, sortKey: key, props } };
  });
  return { changes, groupId, count: changes.length, refusal: null, speakers: coverage.speakers };
}
