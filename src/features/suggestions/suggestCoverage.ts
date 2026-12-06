import { showInfo } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { NO_AUTHOR, profileStore } from '../../app/settings/profileStore';
import { projectSelfStore } from '../../app/settings/projectRole';
import { t, tn } from '../../core/i18n';
import { readScriptText } from '../../core/media/store';
import type { KeptScriptText } from '../../core/model/coverage';
import { keptScriptFields, projectScript } from '../../core/model/keptScript';
import type { SbdRecord } from '../../core/model/record';
import { initialsOf } from '../../core/model/role';
import { sceneFields, sceneLabel } from '../../core/model/storyboard';
import { coverageSuggestionChanges, type CoverageAuthor, type CoverageGroup } from '../../core/ops/coverageSuggestions';
import type { ProjectFile } from '../../core/storage/driver';
import { openSuggestions } from './suggestionsFocus';

// "Suggest coverage" on a scene (7.8, Phase 7 decision 11), from the scene's menu on the board and its details: one
// group of pending `create` suggestions, made by the rule (src/core/model/coverage.ts) and written as one op group
// through the store's queue, never applied. Then the Suggestions tile opens on the group, and the status line says how
// many were proposed. A scene whose earlier coverage still waits gets nothing new, and says so.

type Records = Readonly<Record<string, SbdRecord>>;

/**
 * The kept script's text (7.7a), or null when there is none or its bytes can't be read: the rule then reads none. Read
 * by the MCP server's own reader (readScriptText): only a text blob within 5 MB, asked before any bytes are read, so a
 * record naming a stored PDF or picture is never loaded.
 */
export async function keptText(file: ProjectFile, records: Records, projectId: string): Promise<KeptScriptText | null> {
  const record = projectScript(records, projectId);
  const fields = record ? keptScriptFields(record.props) : null;
  if (!fields || fields.file === '') return null;
  try {
    const text = await readScriptText(file, fields.file);
    return text === null ? null : { text, format: fields.format };
  } catch {
    return null;
  }
}

/**
 * Who makes it: the live person picked with This is me on this project, signed as an approval is (approvalNow): their
 * name, or their initials when the profile asks for initials. Else no name (''), which reads as this app here and as
 * no name in a version before 7.8; never `local`, the op log's word, which such a version would show as a name.
 */
export function coverageAuthor(records: Records, projectId: string): CoverageAuthor {
  const selfId = projectSelfStore.getState()[projectId];
  const person = selfId && Object.hasOwn(records, selfId) ? records[selfId] : undefined;
  if (person?.type === 'person' && person.trashedAt === null && person.parentId === projectId) {
    const name = typeof person.props.name === 'string' ? person.props.name.trim() : '';
    const signed = profileStore.getState().historyInitials ? initialsOf(name) : name;
    return { name: signed === NO_AUTHOR ? '' : signed, role: typeof person.props.role === 'string' ? person.props.role : '', personId: person.id };
  }
  return { name: '', role: '', personId: null };
}

/** Makes the scene's coverage suggestions. Resolves to the group made, or null when nothing was written. */
export async function suggestCoverage(sceneId: string): Promise<CoverageGroup | null> {
  const store = projectStore.getState();
  const opened = store.project;
  if (!opened) return null;
  const projectId = opened.projectId;
  const script = await keptText(opened.file, store.records, projectId);
  let made: CoverageGroup | null = null;
  const written = await projectStore.getState().applyWith((records) => {
    // Another file opened meanwhile (a copy keeps the id): nothing goes into it.
    if (projectStore.getState().project !== opened) return { changes: [] };
    made = coverageSuggestionChanges(records, projectId, sceneId, { script, author: coverageAuthor(records, projectId), now: new Date() });
    return { changes: made.changes };
  });
  const group = made as CoverageGroup | null;
  if (!group) return null;
  const scene = projectStore.getState().records[sceneId];
  const name = scene ? sceneLabel(sceneFields(scene.props).number) : '';
  if (group.refusal === 'pending') {
    showInfo(t('coverage.pending', { scene: name }));
    return null;
  }
  if (!written || group.groupId === null) return null;
  openSuggestions(group.groupId, projectId);
  showInfo(tn('coverage.proposed', group.count, { scene: name }), { step: true });
  return group;
}
