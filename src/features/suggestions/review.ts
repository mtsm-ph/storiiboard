import { localDateTime } from '../../app/format';
import { stretchLabel } from '../../core/model/availability';
import { personFields } from '../../core/model/person';
import { formatNumber, list, pluralKey, tn, t } from '../../core/i18n';
import { dayCallsheet } from '../../core/model/callsheet';
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment, type Department } from '../../core/model/department';
import type { JsonValue, SbdRecord } from '../../core/model/record';
import { keptFor, recordsOfType, recordsCache } from '../../core/model/recordIndex';
import { dayDateLabel, shootDayFields } from '../../core/model/shootDay';
import type { SlateNumbers } from '../../core/model/shotNumbers';
import { sceneFields, sceneLabel, shotFields } from '../../core/model/storyboard';
import { breakdownListOf, sameLine } from '../../core/model/breakdown';
import { APP_SOURCE, cleanText, COPY_SOURCE, keptSuggestion, onlyAddsLines, reviewSuggestion, revisionShownProps, type Suggestion, type SuggestionReview } from '../../core/model/suggestion';
import { DEPARTMENT_ROW_PREFIX, DEPARTMENT_ROWS, SCRIPT_REVISION_SCOPE, scopeField, scopeType } from '../../core/model/suggestionScope';
import { statusText } from '../../core/model/departmentStatus';
import { boardScene } from '../../core/ops/storyboardEdits';
import { line, valueText, type Line, type Part } from '../history/summary';
import { importGroupId } from './importGroup';

export { importGroupId };

// The review screen's readers (7.2, Phase 7 decision 5): the project's suggestions grouped by the change file that
// brought them in, newest import first, each group's suggestions in the file's order (the order bring-in gave them);
// each pending one reviewed against the records as they are now (7.0's reviewSuggestion); which of a group "Apply the
// rest" takes; and the words a suggestion is shown in. Pure, no page: the tile (SuggestionsTile.tsx) draws them.
//
// Cost (7.0's comment on loopsBack): reviewing N chained creates costs about N²/2 reads. A group's reviews are kept per
// records object and slate numbers (as recordIndex.ts keeps its readers), so a group is reviewed once per change of
// records, never on every render, and only the group a person is looking at is reviewed at all.

type Records = Readonly<Record<string, SbdRecord>>;

/** One import: the suggestions one change file brought in. */
export interface SuggestionGroup {
  /**
   * The change file's id; for a suggestion that names none, its own id: each such one is an import of its own. A copy's
   * by its copy and its file (importGroupId).
   */
  id: string;
  /** `source` as text: `mcp` for the assistant's, `change_file` otherwise. */
  source: string;
  /** The authors' names from the file, each once, as text, in the file's order. */
  authors: string[];
  /** When the first of them was brought in (its record's created_at). */
  broughtInAt: string;
  /** Every suggestion of the import, in the file's order. */
  ids: string[];
  /** The ones still waiting for a person, in the file's order. */
  pending: string[];
  /** A department copy's import (D.4d): the departments its suggestions are under, in the call sheet's order. */
  departments?: Department[];
  /** A department copy's import (D.5a): the copy it came from, by the id the bring-in verified; its name is read by it. */
  copyId?: string;
}

/** The department a copy's suggestion is under (D.4d), by its scope; null for any other. */
export function copyDepartment(suggestion: Suggestion): Department | null {
  if (suggestion.source !== COPY_SOURCE || suggestion.scope === null || !suggestion.scope.startsWith(DEPARTMENT_ROW_PREFIX)) return null;
  const department = suggestion.scope.slice(DEPARTMENT_ROW_PREFIX.length);
  return isDepartment(department) ? department : null;
}

/**
 * The departments a copy's suggestions are under (D.4d), by its id, in the call sheet's order: what the project's own list
 * gave them at bring-in, never a word from the file. Kept per records object.
 */
export function copyDepartmentsOf(records: Records, copyId: string | null): Department[] {
  if (copyId === null) return [];
  const found = keptFor(records, 'suggestions.copyDepartments', () => {
    const byCopy = new Map<string, Set<Department>>();
    for (const record of recordsOfType(records, 'suggestion')) {
      const suggestion = suggestionOf(record);
      const department = copyDepartment(suggestion);
      if (department === null || suggestion.copyId === null) continue;
      const found = byCopy.get(suggestion.copyId) ?? new Set<Department>();
      found.add(department);
      byCopy.set(suggestion.copyId, found);
    }
    return byCopy;
  }).get(copyId);
  return found === undefined ? [] : DEPARTMENTS.filter((d) => found.has(d));
}

/** A copy by its departments (D.4d), as the app joins a list: "the Wardrobe and Art copy". */
export const copyName = (departments: readonly Department[]): string => t('review.copyName', { copy: list(departments.map((d) => DEPARTMENT_LABELS[d])) });

const bySortKey = (a: SbdRecord, b: SbdRecord): number => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A suggestion read once per record object (7.0's reader, kept). */
export const suggestionOf = keptSuggestion;

/** The project's live suggestion records, in the order they were brought in. */
function projectSuggestions(records: Records, projectId: string): SbdRecord[] {
  return recordsOfType(records, 'suggestion')
    .filter((record) => record.parentId === projectId && record.trashedAt === null)
    .sort(bySortKey);
}

/** Every import, newest first: one pass over the suggestions, kept per records object. */
export function suggestionGroups(records: Records, projectId: string): readonly SuggestionGroup[] {
  return keptFor(records, `suggestions.groups:${projectId}`, () => {
    const groups = new Map<string, SuggestionGroup>();
    const last = new Map<string, string>();
    for (const record of projectSuggestions(records, projectId)) {
      const suggestion = suggestionOf(record);
      const id = importGroupId(suggestion, record.id);
      let group = groups.get(id);
      if (!group) {
        group = { id, source: suggestion.source, authors: [], broughtInAt: record.createdAt, ids: [], pending: [] };
        groups.set(id, group);
      }
      if (suggestion.source === COPY_SOURCE && suggestion.copyId !== null) group.copyId ??= suggestion.copyId;
      const department = copyDepartment(suggestion);
      const under = group.departments ?? [];
      if (department !== null && !under.includes(department)) group.departments = DEPARTMENTS.filter((d) => d === department || under.includes(d));
      group.ids.push(record.id);
      if (suggestion.status === 'pending') group.pending.push(record.id);
      const name = shownAuthor(suggestion);
      if (name !== '' && !group.authors.includes(name)) group.authors.push(name);
      if (record.createdAt !== '' && (group.broughtInAt === '' || record.createdAt < group.broughtInAt)) group.broughtInAt = record.createdAt;
      if (record.sortKey > (last.get(id) ?? '')) last.set(id, record.sortKey);
    }
    // A copy's import whose every change is outside its rows is named by its copy's other suggestions (D.4d review, H1).
    for (const group of groups.values()) {
      if (group.source !== COPY_SOURCE || (group.departments ?? []).length > 0) continue;
      const first = group.ids[0];
      const record = first === undefined ? undefined : records[first];
      const departments = record ? copyDepartmentsOf(records, suggestionOf(record).copyId) : [];
      if (departments.length > 0) group.departments = departments;
    }
    // Newest import first: a later bring-in places its suggestions after every earlier one's.
    const lastOf = (group: SuggestionGroup) => last.get(group.id) ?? '';
    return [...groups.values()].sort((a, b) => (lastOf(a) < lastOf(b) ? 1 : lastOf(a) > lastOf(b) ? -1 : 0));
  });
}

/** The import a suggestion belongs to, by its id; null when it's no suggestion of the project. */
export function groupOf(records: Records, projectId: string, suggestionId: string): SuggestionGroup | null {
  return suggestionGroups(records, projectId).find((group) => group.ids.includes(suggestionId)) ?? null;
}

/** Decided suggestions, newest decision first: the review log. */
export function decidedSuggestions(records: Records, projectId: string): readonly Suggestion[] {
  return keptFor(records, `suggestions.decided:${projectId}`, () =>
    projectSuggestions(records, projectId)
      .map(suggestionOf)
      .filter((suggestion) => suggestion.status === 'approved' || suggestion.status === 'rejected')
      .sort((a, b) => ((a.decidedAt ?? '') < (b.decidedAt ?? '') ? 1 : (a.decidedAt ?? '') > (b.decidedAt ?? '') ? -1 : 0)),
  );
}

// A group's reviews, kept per records object, and by the slate numbers they were made with.
const reviewed = recordsCache<Map<string, { slate: SlateNumbers; reviews: ReadonlyMap<string, SuggestionReview> }>>();
let groupReviewRuns = 0;

/** How many times a group has been reviewed: for tests, which check it is once per records object. */
export const groupReviewsRun = (): number => groupReviewRuns;

/** Each pending suggestion of a group, reviewed against the records as they are: once per records object and slate. */
export function groupReviews(records: Records, projectId: string, group: SuggestionGroup, slate: SlateNumbers): ReadonlyMap<string, SuggestionReview> {
  let byGroup = reviewed.get(records);
  if (!byGroup) {
    byGroup = new Map();
    reviewed.set(records, byGroup);
  }
  const key = `${projectId}\u0000${group.id}`;
  const known = byGroup.get(key);
  if (known && known.slate === slate) return known.reviews;
  groupReviewRuns += 1;
  const reviews = new Map<string, SuggestionReview>();
  for (const id of group.pending) {
    const review = reviewSuggestion(records, projectId, id, slate);
    if (review) reviews.set(id, review);
  }
  byGroup.set(key, { slate, reviews });
  return reviews;
}

/**
 * What "Apply the rest" takes (decision 5): the group's pending creates, in the file's order, that carry no flag at all,
 * but for waiting on another create the rest takes before it (a new scene's frames follow it; 7.11: a revised script's
 * new scene, the new characters and place it names); and (7.7) updates that
 * only add lines to a scene's breakdown lists, with no flag at all. Never a deletion, a move or any other update, and
 * never anything else flagged: changed since, can't be applied, gone, and every other flag.
 */
export function restToApply(group: SuggestionGroup, reviews: ReadonlyMap<string, SuggestionReview>): string[] {
  const taken: string[] = [];
  // A Set beside the list: a 2,000-create import asks it once per create.
  const has = new Set<string>();
  for (const id of group.pending) {
    const review = reviews.get(id);
    if (review?.suggestion.status !== 'pending') continue;
    if (onlyAddsLines(review.suggestion)) {
      if (review.flags.length === 0 && review.canApply) taken.push(id);
      continue;
    }
    if (review.suggestion.kind !== 'create') continue;
    const clean = review.flags.length === 0 ? review.canApply : review.flags.every((flag) => (flag.kind === 'waiting' || flag.kind === 'waiting_after' || flag.kind === 'waiting_link') && has.has(flag.on));
    if (clean) {
      taken.push(id);
      has.add(id);
    }
  }
  return taken;
}

/** The confirmation's list for a run: each suggestion's line as text, in the run's order, at most `listed`. */
export function restLines(records: Records, ids: readonly string[], reviews: ReadonlyMap<string, SuggestionReview>, listed: number): string[] {
  const lines = ids.slice(0, listed).map((id) => {
    const review = reviews.get(id);
    return `• ${review ? plain(headline(records, review.suggestion)) : ''}`;
  });
  if (ids.length > listed) lines.push(tn('review.andMore', ids.length - listed));
  return lines;
}

/** What "Reject the rest" takes: every pending suggestion of the group, any kind, in the file's order. */
export const restToReject = (group: SuggestionGroup): string[] => [...group.pending];

// Words. Every word from a suggestion is shown as text; numbers and values in mono (DESIGN.md).

const mono = (text: string): Part => ({ mono: text });
const recordOf = (records: Records, id: string | null): SbdRecord | null => (id !== null && Object.hasOwn(records, id) ? (records[id] ?? null) : null);
const live = (record: SbdRecord | null, type: SbdRecord['type']): SbdRecord | null => (record?.type === type && record.trashedAt === null ? record : null);

/** "SC 04", as the slate reads it. */
const sceneSlate = (scene: SbdRecord): string => sceneLabel(sceneFields(scene.props).number);

/** "SC 04 · 4B": a frame as the slate reads it. */
function frameSlate(records: Records, shot: SbdRecord): string {
  const scene = recordOf(records, shot.parentId);
  const number = shotFields(shot.props).number;
  return scene ? t('review.frameSlate', { scene: sceneSlate(scene), shot: number }) : number;
}

/** A day by its date, else as a shoot day. */
const dayName = (day: SbdRecord): string => dayDateLabel(shootDayFields(day.props).date) || t('history.undatedDay');

/**
 * A stretch of unavailable dates (D.3c review, M1): whose and which, read from the project, never from a label the copy
 * sent. A create's from its person and its dates; any other's from the stretch as stored (one gone: its dates unknown).
 */
function stretchLine(records: Records, suggestion: Suggestion): Line {
  const { data } = suggestion;
  const target = recordOf(records, suggestion.targetId);
  const creating = data?.kind === 'create';
  const personId = creating ? data.parentId : target?.type === 'availability' ? target.parentId : null;
  const person = recordOf(records, personId);
  const name = (person?.type === 'person' ? personFields(person.props).name.trim() : '') || t('history.aPerson');
  const from = creating ? data.props.get('from') : target?.type === 'availability' ? target.props.from : undefined;
  const to = creating ? data.props.get('to') : target?.type === 'availability' ? target.props.to : undefined;
  const dates = typeof from === 'string' && typeof to === 'string' ? stretchLabel(from, to) : '';
  return dates === '' ? line('review.target.stretchUndated', { person: name }) : line('review.target.stretch', { person: name, dates: mono(dates) });
}

/** The record a suggestion acts on, as it reads now; by the label the suggester saw (as text) once it's gone. */
export function targetLine(records: Records, suggestion: Suggestion): Line {
  if (suggestion.targetType === 'availability') return stretchLine(records, suggestion);
  const target = recordOf(records, suggestion.targetId);
  const fallback: Line = [suggestion.targetLabel || t('history.suggestion.anItem')];
  if (!target || suggestion.kind === 'create') return fallback;
  if (suggestion.targetType === 'callsheet') {
    if (target.type !== 'shoot_day') return fallback;
    // An undated day's sheet in its own words: "the call sheet for an undated day", never a sheet "for (undated)".
    const date = dayDateLabel(shootDayFields(target.props).date);
    return date === '' ? [t('review.target.callsheetUndated')] : line('review.target.callsheet', { day: mono(date) });
  }
  if (target.type !== suggestion.targetType) return fallback;
  if (target.type === 'shot') return [mono(frameSlate(records, target))];
  if (target.type === 'scene') {
    const name = sceneFields(target.props).name;
    return name === '' ? [mono(sceneSlate(target))] : [mono(sceneSlate(target)), ` ${name}`];
  }
  if (target.type === 'note') {
    const scene = recordOf(records, target.parentId);
    return scene ? line('review.target.note', { scene: mono(sceneSlate(scene)) }) : [t('review.aNote')];
  }
  if (target.type === 'shoot_day') return line('review.target.day', { day: mono(dayName(target)) });
  return fallback;
}

/** A frame or note as a place names it: "4B", or "a note". */
function itemName(record: SbdRecord): Part {
  return record.type === 'shot' ? mono(shotFields(record.props).number || '?') : t('review.aNote');
}

/** The scene a place is in: by its slate, or "the new scene" another suggestion adds. */
function sceneName(records: Records, sceneId: string | null, suggestion: Suggestion): Part {
  const scene = live(recordOf(records, sceneId), 'scene');
  if (scene) return mono(sceneSlate(scene));
  // A parent named by another suggestion of the file: that one's scene, once it has made one.
  const by = suggestion.afterSuggestion === null ? null : recordOf(records, suggestion.afterSuggestion);
  const made = by?.type === 'suggestion' ? live(recordOf(records, suggestionOf(by).createdId), 'scene') : null;
  return made ? mono(sceneSlate(made)) : t('review.newScene');
}

/**
 * Where a frame or note goes in a scene: after a live item, at the start (after_id null), after one another suggestion
 * adds, or at the end when what it went after is gone.
 */
function wherePlace(records: Records, suggestion: Suggestion, sceneId: string | null, afterId: string | null): Line {
  const scene = sceneName(records, sceneId, suggestion);
  if (afterId === null) return line('review.where.start', { scene });
  const after = recordOf(records, afterId);
  if (after?.type === 'suggestion') {
    const made = recordOf(records, suggestionOf(after).createdId);
    if (made && made.trashedAt === null) return line('review.where.after', { item: itemName(made), scene });
    return line('review.where.afterNew', { scene });
  }
  if (after && after.trashedAt === null && (after.type === 'shot' || after.type === 'note')) return line('review.where.after', { item: itemName(after), scene });
  return line('review.where.end', { scene });
}

/** Where a scene goes on the board: after a live scene, else at the end. */
function sceneWhere(records: Records, afterId: string | null): Line {
  const after = live(recordOf(records, afterId), 'scene');
  return after ? line('review.where.afterScene', { scene: mono(sceneSlate(after)) }) : [t('review.where.boardEnd')];
}

/** Where a frame or note is now: after the live item before it in its scene, or at its start. */
export function whereNow(records: Records, target: SbdRecord): Line {
  const scene = recordOf(records, target.parentId);
  if (!scene) return [t('history.suggestion.anItem')];
  const items = boardScene(records, scene).items.map((item) => (item.kind === 'shot' ? item.shot.record : item.note.record));
  const before = items[items.findIndex((record) => record.id === target.id) - 1];
  const name = mono(sceneSlate(scene));
  return before ? line('review.where.after', { item: itemName(before), scene: name }) : line('review.where.start', { scene: name });
}

/**
 * A folder by its own record's name as the project holds it (a root by its department); one a pending create of the same
 * copy makes, by the name that create gives it; else as "a folder", or the label the copy saw. Shown as text.
 */
function folderNamed(records: Records, id: string | null, copyId: string | null, label = ''): string {
  const folder = recordOf(records, id);
  if (folder?.type === 'folder') {
    const name = folder.props.name;
    if (typeof name === 'string' && name.trim() !== '') return cleanText(name, 200);
    if (isDepartment(folder.props.department)) return DEPARTMENT_LABELS[folder.props.department];
    return t('history.aFolder');
  }
  if (folder === null && id !== null && copyId !== null) {
    for (const r of recordsOfType(records, 'suggestion')) {
      if (r.props.source !== COPY_SOURCE || r.props.copy_id !== copyId || r.props.kind !== 'create' || r.props.target_id !== id) continue;
      const data = keptSuggestion(r).data;
      const name = data?.kind === 'create' ? cleanText(data.props.get('name'), 200) : '';
      if (name !== '') return name;
    }
  }
  return label || t('history.aFolder');
}

/** A copy's folder move in words: the folder and the folder it goes into, each by its name. */
function folderMoveLine(records: Records, suggestion: Suggestion, key: 'review.what.moveFolder'): Line {
  const to = suggestion.data?.kind === 'reorder' ? suggestion.data.parentId : null;
  return line(key, {}, { name: folderNamed(records, suggestion.targetId, suggestion.copyId, suggestion.targetLabel), to: folderNamed(records, to, suggestion.copyId) });
}

const CREATE_WORD: Readonly<Record<string, 'review.what.createShot' | 'review.what.createNote' | 'review.what.createScene'>> = {
  shot: 'review.what.createShot',
  note: 'review.what.createNote',
  scene: 'review.what.createScene',
};

/** What a suggestion does, in one line: "Move SC 04 · 4B to the Trash", "Add a frame after 4B in SC 04". */
export function headline(records: Records, suggestion: Suggestion): Line {
  const item = targetLine(records, suggestion);
  const { data } = suggestion;
  const join = (parts: Line): Part => lineOfParts(parts);
  if (suggestion.kind === null) return [t('history.suggestion.unknown')];
  // A stretch (D.3c review, M1): added or removed in Cast and crew's words; it never goes to the Trash.
  if (suggestion.targetType === 'availability' && suggestion.kind === 'create') return line('review.what.createStretch', { item: join(item) });
  if (suggestion.targetType === 'availability' && suggestion.kind === 'trash') return line('review.what.removeStretch', { item: join(item) });
  if (suggestion.kind === 'trash') return line('review.what.trash', { item: join(item) });
  if (suggestion.kind === 'update') return line('review.what.update', { item: join(item) });
  // A copy's folder move (version 3): "Move folder Fittings into Swatches", as History words a folder's move.
  if (suggestion.kind === 'reorder' && suggestion.targetType === 'folder') return folderMoveLine(records, suggestion, 'review.what.moveFolder');
  if (suggestion.kind === 'reorder') return line('review.what.reorder', { item: join(item) });
  if (data?.kind !== 'create') return line('review.what.createItem', { label: suggestion.targetLabel || t('history.suggestion.anItem') });
  // A revised script's new character or place (7.11), by the name it would have, as text.
  if (data.type === 'character' || data.type === 'location') {
    const name = cleanText(data.props.get('name'), 200) || t(data.type === 'character' ? 'history.aCharacter' : 'history.aLocation');
    return line(data.type === 'character' ? 'review.what.createCharacter' : 'review.what.createLocation', { name });
  }
  const key = Object.hasOwn(CREATE_WORD, data.type) ? CREATE_WORD[data.type] : undefined;
  // A department copy's new gear or settings (D.4d) by the name its copy gave it, as text.
  if (!key && suggestion.source === COPY_SOURCE && suggestion.targetLabel !== '') return line('review.what.createItem', { label: suggestion.targetLabel });
  if (!key) return line('review.what.createItem', { label: cleanText(data.type, 40) || t('history.suggestion.anItem') });
  const where = data.type === 'scene' ? sceneWhere(records, data.afterId) : wherePlace(records, suggestion, data.parentId, data.afterId);
  return line(key, { where: join(where) });
}

// A part holding a whole line, for a placeholder: its text, mono when the line is all one technical value.
function lineOfParts(parts: Line): Part {
  if (parts.length === 1 && parts[0] !== undefined) return parts[0];
  return parts.map((part) => (typeof part === 'string' ? part : part.mono)).join('');
}

/** A line as plain text, for the confirmation's list and for labels. */
export const plain = (parts: Line): string => parts.map((part) => (typeof part === 'string' ? part : part.mono)).join('');

/** Fields whose values are technical, set in mono. */
const MONO_FIELDS: ReadonlySet<string> = new Set(['lens_mm', 't_stop', 'call_time', 'wrap_time', 'department_calls', 'person_times', 'page_eighths', 'number']);

const PERSON_TIME_WORD = { call: 'callSheet.call', hmu_ready: 'callSheet.hmuReady', on_set: 'callSheet.onSet' } as const;

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);
const timeOr = (value: JsonValue | undefined): string => (typeof value === 'string' && value !== '' ? value : '—');

/** Text past this is cut in the review: what's stored is never changed. */
const MAX_SHOWN = 2000;
const cut = (text: string): string => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text);

/** A field's value in the board's words: ids by their records' names, a call sheet's calls and times by whose. */
export function fieldValue(records: Records, field: string, value: JsonValue | undefined): Part {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return '—';
  if (field === 'character_ids' && Array.isArray(value)) {
    // A rejected new character made nothing: left out, as Apply leaves it out (7.11 round 2).
    const names = value.filter((id) => typeof id !== 'string' || !rejectedAdd(records, id)).map((id) => (typeof id === 'string' ? (toAdd(records, id) ?? cleanText(live(recordOf(records, id), 'character')?.props.name, 200)) : '') || t('history.aCharacter'));
    return cut(names.join(', '));
  }
  if (field === 'location_id' && typeof value === 'string') {
    if (rejectedAdd(records, value)) return '—';
    const adding = toAdd(records, value);
    if (adding !== null) return adding;
    const location = live(recordOf(records, value), 'location');
    return location ? cleanText(location.props.name, 200) || t('history.aLocation') : t('history.aLocation');
  }
  if (field === 'shoot_day_id' && typeof value === 'string') {
    const day = live(recordOf(records, value), 'shoot_day');
    return day ? mono(dayName(day)) : t('history.aShootDay');
  }
  if (field === 'gear_ids' && Array.isArray(value)) {
    const names = value.map((id) => (typeof id === 'string' ? cleanText(recordOf(records, id)?.props.name, 200) : '') || t('history.aGearItem'));
    return cut(names.join(', '));
  }
  if (field === 'department_status' && isObject(value)) {
    // A frame's ticks (D.4d), by department: "Wardrobe: Working on it", as History says them.
    return cut(
      Object.entries(value)
        .map(([department, entry]) => `${isDepartment(department) ? DEPARTMENT_LABELS[department] : cleanText(department, 40)}: ${statusText(entry)}`)
        .join('; '),
    );
  }
  if (field === 'department_calls' && isObject(value)) {
    return mono(
      cut(
        Object.entries(value)
          .map(([department, time]) => `${isDepartment(department) ? DEPARTMENT_LABELS[department] : cleanText(department, 40)} ${timeOr(time)}`)
          .join(', '),
      ),
    );
  }
  if (field === 'person_times' && isObject(value)) {
    return mono(
      cut(
        Object.entries(value)
          .map(([personId, times]) => {
            const name = cleanText(recordOf(records, personId)?.props.name, 100) || t('history.aPerson');
            const parts = isObject(times)
              ? Object.entries(times).map(([key, time]) => `${Object.hasOwn(PERSON_TIME_WORD, key) ? t(PERSON_TIME_WORD[key as keyof typeof PERSON_TIME_WORD]) : cleanText(key, 40)} ${timeOr(time)}`)
              : ['—'];
            return `${name}: ${parts.join(', ')}`;
          })
          .join('; '),
      ),
    );
  }
  const text = cut(valueText(field, value));
  return MONO_FIELDS.has(field) && text !== '—' ? mono(text) : text;
}

/** A revised script's new character or place (7.11) that was rejected: it made nothing, so a scene's list leaves it out. */
function rejectedAdd(records: Records, id: string): boolean {
  const by = recordOf(records, id);
  if (by?.type !== 'suggestion') return false;
  const other = suggestionOf(by);
  return other.status === 'rejected' && other.data?.kind === 'create' && (other.data.type === 'character' || other.data.type === 'location');
}

/**
 * A revised script's new character or place another suggestion adds (7.11), named by the name it would have: "Teo (to
 * add)" while pending, the record's own name once applied. Null when the id names no such suggestion.
 */
function toAdd(records: Records, id: string): string | null {
  const by = recordOf(records, id);
  if (by?.type !== 'suggestion') return null;
  const other = suggestionOf(by);
  if (other.data?.kind !== 'create' || (other.data.type !== 'character' && other.data.type !== 'location')) return null;
  const made = live(recordOf(records, other.createdId), other.data.type);
  if (made) return cleanText(made.props.name, 200) || t(other.data.type === 'character' ? 'history.aCharacter' : 'history.aLocation');
  return t('review.toAdd', { name: cleanText(other.data.props.get('name'), 200) || t(other.data.type === 'character' ? 'history.aCharacter' : 'history.aLocation') });
}

/** A field's name as a heading: the scope row's (History's words, which run in a sentence), with a capital; else as text. */
export function fieldLabel(targetType: string, field: string): string {
  // The script revision's row (7.11) holds every field of the assistant's, under the same names; then the departments'
  // rows (D.4d), whose fields a field of the same name names alike.
  for (const row of [SCRIPT_REVISION_SCOPE, ...Object.values(DEPARTMENT_ROWS)]) {
    const entry = scopeType(row, targetType);
    const rule = entry ? scopeField(entry, field) : null;
    if (!rule) continue;
    const name = t(rule.label);
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return cleanText(field, 40) || '?';
}

/** One field of an update: its value now and the suggested one; then too when it changed since. */
export interface FieldRow {
  field: string;
  label: string;
  now: Part;
  suggested: Part;
  /** Set when the field changed since it was suggested: what the suggester saw. */
  then: Part | null;
  /**
   * A scene's breakdown list (7.7): the lines it adds, and those it takes off (null for none), against what the suggester
   * saw. Only on those rows: the list is shown by what changes in it.
   */
  lines?: { added: Part; removed: Part | null };
}

/** A breakdown list's lines, the text ones. */
const textLines = (value: JsonValue | undefined): string[] => (Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : []);

/** The lines a breakdown list's update adds and takes off, against what the suggester saw, each as the review shows them. */
function lineChanges(suggested: JsonValue, saw: JsonValue | undefined): { added: Part; removed: Part | null } {
  const after = textLines(suggested);
  const before = textLines(saw);
  const added = after.filter((line) => !before.some((was) => sameLine(was, line)));
  const removed = before.filter((line) => !after.some((kept) => sameLine(kept, line)));
  const said = (lines: string[]) => cut(lines.map((line) => cleanText(line, 200)).join(', '));
  return { added: added.length === 0 ? '—' : said(added), removed: removed.length === 0 ? null : said(removed) };
}

/** An update's fields, each with now and suggested, and with then where it changed since (the flag's three values). */
export function updateRows(records: Records, review: SuggestionReview): FieldRow[] {
  const { suggestion } = review;
  if (suggestion.data?.kind !== 'update') return [];
  const isSheet = suggestion.targetType === 'callsheet';
  const target = recordOf(records, suggestion.targetId);
  const record = isSheet && target ? dayCallsheet(records, target.id) : target;
  const changed = new Map<string, { then: JsonValue; now: JsonValue }>();
  for (const flag of review.flags) if (flag.kind === 'changed_since') for (const field of flag.fields) changed.set(field.field, { then: field.then, now: field.now });
  // A revised script's scene (7.11 round 2) is shown with its links read as Apply reads them: what is read is what is written.
  return [...(revisionShownProps(records, suggestion) ?? suggestion.data.props)].map(([field, value]): FieldRow => {
    const was = changed.get(field);
    const stored = record?.props[field];
    // A call sheet's calls and times are edited key by key: only the keys named are shown.
    const now = was ? was.now : isObject(value) && isObject(stored) ? Object.fromEntries(Object.keys(value).map((key) => [key, Object.hasOwn(stored, key) ? (stored[key] ?? null) : null])) : (stored ?? null);
    const row: FieldRow = { field, label: fieldLabel(suggestion.targetType, field), now: fieldValue(records, field, now), suggested: fieldValue(records, field, value), then: was ? fieldValue(records, field, was.then) : null };
    if (suggestion.targetType === 'scene' && breakdownListOf(field) !== null) row.lines = lineChanges(value, suggestion.data?.kind === 'update' ? suggestion.data.before.get(field) : undefined);
    return row;
  });
}

/** A create's fields, each with its value. */
export function createRows(records: Records, suggestion: Suggestion): { field: string; label: string; value: Part }[] {
  if (suggestion.data?.kind !== 'create') return [];
  const type = suggestion.data.type;
  return [...(revisionShownProps(records, suggestion) ?? suggestion.data.props)].map(([field, value]) => ({ field, label: fieldLabel(type, field), value: fieldValue(records, field, value) }));
}

/** What a trash takes with it: a scene's live frames, notes and setups, counted; null when nothing goes with it. */
export function trashTakes(records: Records, suggestion: Suggestion): string | null {
  const scene = live(recordOf(records, suggestion.targetId), 'scene');
  if (suggestion.kind !== 'trash' || !scene || suggestion.targetType !== 'scene') return null;
  const count = (type: SbdRecord['type']) => recordsOfType(records, type).filter((record) => record.parentId === scene.id && record.trashedAt === null).length;
  const parts = [
    ['count.frames', count('shot')],
    ['count.notes', count('note')],
    ['count.setups', count('setup')],
  ] as const;
  const said = parts.filter(([, n]) => n > 0).map(([key, n]) => tn(key, n));
  return said.length === 0 ? null : t('review.goesWith', { items: said.join(', ') });
}

/** A reorder's place now and the place it asks for; none for a folder's move, whose line names both folders. */
export function reorderPlaces(records: Records, suggestion: Suggestion): { from: Line; to: Line } | null {
  const target = recordOf(records, suggestion.targetId);
  if (suggestion.data?.kind !== 'reorder' || !target || suggestion.targetType === 'folder') return null;
  return { from: whereNow(records, target), to: wherePlace(records, suggestion, suggestion.data.parentId, suggestion.data.afterId) };
}

/**
 * The author's name as shown: one made in this app (7.8) with no one picked as This is me has no name (''), so it reads
 * as this app; `local`, the op log's word for no name, which the first builds of 7.8 stored there, reads as none too.
 */
function shownAuthor(suggestion: Suggestion): string {
  // A department copy's (D.4d) carries its own log's author, `local` there too when nobody signed in.
  return (suggestion.source === APP_SOURCE || suggestion.source === COPY_SOURCE) && suggestion.author.name === 'local' ? '' : suggestion.author.name;
}

/** Who suggested it, as text: the author's name, else the source's word. */
export function authorName(suggestion: Suggestion): string {
  return shownAuthor(suggestion) || sourceWord(suggestion.source);
}

/**
 * Where a copy's suggestion came from (D.4d), as the detail says it: its copy, and the name it was sent under, which is
 * the copy's claim only ("From the Wardrobe copy, sent as Robin Vale"). Null for any other suggestion.
 */
export function copySentAs(records: Records, suggestion: Suggestion): string | null {
  if (suggestion.source !== COPY_SOURCE) return null;
  // One outside every row (scope `outside`) is named by the departments its copy's other suggestions are under.
  const department = copyDepartment(suggestion);
  const departments = department !== null ? [department] : copyDepartmentsOf(records, suggestion.copyId);
  if (departments.length === 0) return t('review.groupFrom', { from: sourceWord(COPY_SOURCE) });
  const copy = list(departments.map((d) => DEPARTMENT_LABELS[d]));
  // `local` is the copy's op log's word for no name (nobody signed in there), so it reads as none.
  const name = suggestion.author.name === 'local' ? '' : suggestion.author.name;
  return name === '' ? t('review.groupFromCopy', { copy }) : t('review.sentAs', { copy, name });
}

/** The source's word: the assistant's, this app's (Suggest coverage, 7.8), a department copy's (D.4d), or a change file's. */
export const sourceWord = (source: string): string =>
  t(source === 'mcp' ? 'review.source.assistant' : source === APP_SOURCE ? 'review.source.app' : source === COPY_SOURCE ? 'review.source.copy' : 'review.source.changeFile');

/** Who an import is from, as text, made when shown (so a language switch rewords it): its authors' names, else its source. */
export const fromWords = (authors: readonly string[], source: string): string => (authors.length > 0 ? list(authors) : sourceWord(source));

/**
 * Who an import is from with its source beside the names, as the group heading has it (7.6 round 2): "Robin Vale, through
 * the assistant", so an assistant's app that names itself as a person or as Storiiboard never reads as one. The source
 * alone when the file names no one.
 */
export const fromWithSource = (authors: readonly string[], source: string): string =>
  authors.length > 0 ? t('review.fromVia', { from: list(authors), source: sourceWord(source) }) : sourceWord(source);

// A group's own words. One made in this app (7.8, Suggest coverage) was suggested here, never brought in from a file.

const isApp = (group: SuggestionGroup): boolean => group.source === APP_SOURCE;

/** "Brought in 21 Nov, 10:02 · 6 of 6 to review" ("Suggested …" for this app's): the time and numbers in mono. */
export function groupLine(group: SuggestionGroup): Line {
  const when = localDateTime(new Date(group.broughtInAt));
  const count = line(pluralKey('review.groupCount', group.pending.length), {
    count: { mono: formatNumber(group.pending.length, 0) },
    total: { mono: formatNumber(group.ids.length, 0) },
  });
  return when === '' ? count : [...line(isApp(group) ? 'review.suggestedAt' : 'review.broughtIn', { when: { mono: when } }), ' · ', ...count];
}

/**
 * A closed group's Review, named by who it's from and when it came in, so two imports from one person read apart; one
 * of this app's by when it was suggested.
 */
export function openGroupName(group: SuggestionGroup, from: string): string {
  const when = localDateTime(new Date(group.broughtInAt));
  if (when === '') return t('review.openGroup', { from });
  return isApp(group) ? t('review.openSuggestedAt', { when }) : t('review.openGroupAt', { from, when });
}

/** The pending list's name: in the file's order, or for this app's, in the order suggested. */
export const groupListName = (group: SuggestionGroup, from: string): string => t(isApp(group) ? 'review.listOfSuggested' : 'review.listOf', { from });

/** Where the item lives, to show it: a frame, a scene (for a note, or a create's scene), or a day; null for none. */
export type ShowTarget = { kind: 'shot'; shotId: string; sceneId: string; label: Line } | { kind: 'scene'; sceneId: string; label: Line } | { kind: 'day'; dayId: string; label: Line };

export function showTarget(records: Records, suggestion: Suggestion): ShowTarget | null {
  // An applied create shows what it made.
  const made = suggestion.createdId === null ? null : recordOf(records, suggestion.createdId);
  const target = made && made.trashedAt === null ? made : recordOf(records, suggestion.targetId);
  const asShot = live(target, 'shot');
  const sceneOfShot = asShot ? live(recordOf(records, asShot.parentId), 'scene') : null;
  if (asShot && sceneOfShot) return { kind: 'shot', shotId: asShot.id, sceneId: sceneOfShot.id, label: [mono(shotFields(asShot.props).number || '?')] };
  const asScene = live(target, 'scene');
  if (asScene) return { kind: 'scene', sceneId: asScene.id, label: [mono(sceneSlate(asScene))] };
  const asNote = live(target, 'note');
  const noteScene = asNote ? live(recordOf(records, asNote.parentId), 'scene') : null;
  if (noteScene) return { kind: 'scene', sceneId: noteScene.id, label: [mono(sceneSlate(noteScene))] };
  const day = live(target, 'shoot_day');
  if (day) return { kind: 'day', dayId: day.id, label: [mono(dayName(day))] };
  // A pending create: the scene it goes in.
  if (suggestion.data?.kind === 'create' && suggestion.data.type !== 'scene') {
    const scene = live(recordOf(records, suggestion.data.parentId), 'scene');
    if (scene) return { kind: 'scene', sceneId: scene.id, label: [mono(sceneSlate(scene))] };
  }
  return null;
}
