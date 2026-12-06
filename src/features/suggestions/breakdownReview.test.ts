import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, SbdRecord } from '../../core/model/record';
import { NO_SLATE_NUMBERS } from '../../core/model/shotNumbers';
import { onlyAddsLines, reviewSuggestion } from '../../core/model/suggestion';
import { breakdownChange } from '../../core/ops/breakdownEdits';
import { apply, getRecord, loadRecords, undo } from '../../core/ops/ops';
import { applySuggestion, applySuggestionChanges, bringInChangeFile, rejectSuggestion, rejectSuggestionChanges } from '../../core/ops/suggestions';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { groupReviews, restToApply, suggestionGroups, updateRows } from './review';

// A breakdown suggestion (7.7, Phase 7 decisions 5 and 9): an `update` of a scene's list whose `props` is the list as it
// was plus new lines. Apply adds them with the details' own edit; Reject writes only the decision; one made before the
// list changed is flagged changed since, and "Apply the rest", which takes one that only adds lines, never takes it
// then. The review shows the lines added. Made-up people and projects only: Robin Vale, "Harbor Lights".

const earlier = '2026-12-05T09:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, sortKey = 'V'): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: earlier,
  updatedAt: earlier,
});
const recordsOf = (...list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));

function harbor(props: Props = { breakdown_props: ['Rope'] }): Record<string, SbdRecord> {
  return recordsOf(record('p', 'project', null, { title: 'Harbor Lights' }), record('sc4', 'scene', 'p', { number: '4', name: 'Dock', ...props }, 'M'));
}

const suggestion = (id: string, sortKey: string, props: Props): SbdRecord =>
  record(
    id,
    'suggestion',
    'p',
    { status: 'pending', source: 'mcp', change_file_id: 'cf1', author: { name: 'Robin Vale', role: 'assistant' }, suggested_at: earlier, note: '', target_updated_at: earlier, ...props },
    sortKey,
  );

/** Lines added to scene 4's props list, as suggest_breakdown writes them: the list seen, then the new lines. */
const addsProps = (id: string, sortKey: string, saw: string[] | null, added: string[]): SbdRecord =>
  suggestion(id, sortKey, {
    kind: 'update',
    target_id: 'sc4',
    target_type: 'scene',
    target_label: 'SC 4',
    data: { props: { breakdown_props: [...(saw ?? []), ...added] }, before: { breakdown_props: saw } },
  });

beforeEach(() => {
  setLocale('en');
});

describe('a breakdown suggestion reviewed (7.7)', () => {
  it('applies with the details’ own edit, and its decision, in one group; Reject writes only the decision', () => {
    const records = { ...harbor(), ...recordsOf(addsProps('s1', 'a1', ['Rope'], ['Brass lantern', 'Ticket stub'])) };
    const review = reviewSuggestion(records, 'p', 's1');
    expect(review?.flags).toEqual([]);
    expect(review?.canApply).toBe(true);
    const { changes } = applySuggestionChanges(records, 'p', 's1', { by: 'Robin Vale' });
    expect(changes?.slice(0, -1)).toEqual(breakdownChange(records, 'sc4', 'props', { kind: 'lines', add: ['Brass lantern', 'Ticket stub'], remove: [] }).changes);
    expect(changes?.slice(0, -1)).toEqual([{ kind: 'update', id: 'sc4', set: { breakdown_props: ['Rope', 'Brass lantern', 'Ticket stub'] } }]);
    expect(changes?.at(-1)).toMatchObject({ kind: 'update', id: 's1', set: { status: 'approved', decided_by: 'Robin Vale' } });
    expect(rejectSuggestionChanges(records, 's1', { by: 'Robin Vale' })).toEqual([{ kind: 'update', id: 's1', set: { status: 'rejected', decided_by: 'Robin Vale' }, stamp: ['decided_at'] }]);
  });

  it('adds to a list the scene doesn’t have yet', () => {
    const records = { ...harbor({}), ...recordsOf(addsProps('s1', 'a1', null, ['Brass lantern'])) };
    expect(reviewSuggestion(records, 'p', 's1')?.flags).toEqual([]);
    expect(applySuggestionChanges(records, 'p', 's1', { by: 'Robin Vale' }).changes?.[0]).toEqual({ kind: 'update', id: 'sc4', set: { breakdown_props: ['Brass lantern'] } });
  });

  it('is flagged changed since when the list changed after it was made; applied over it, the person’s line stays', () => {
    // The assistant saw ['Rope']; a person has added Oar since.
    const records = { ...harbor({ breakdown_props: ['Rope', 'Oar'] }), ...recordsOf(addsProps('s1', 'a1', ['Rope'], ['Brass lantern', 'oar'])) };
    const review = reviewSuggestion(records, 'p', 's1');
    expect(review?.flags).toEqual([{ kind: 'changed_since', fields: [{ field: 'breakdown_props', then: ['Rope'], suggested: ['Rope', 'Brass lantern', 'oar'], now: ['Rope', 'Oar'] }] }]);
    expect(review?.canApply).toBe(true);
    // Oar is kept where the person put it, and isn't added twice.
    expect(review?.writes).toEqual([{ kind: 'update', id: 'sc4', set: { breakdown_props: ['Rope', 'Oar', 'Brass lantern'] } }]);
  });

  it('reads as nothing to change when every line is there already', () => {
    const records = { ...harbor({ breakdown_props: ['Rope', 'Brass lantern'] }), ...recordsOf(addsProps('s1', 'a1', ['Rope', 'Brass lantern'], ['brass LANTERN'])) };
    expect(reviewSuggestion(records, 'p', 's1')?.flags).toEqual([{ kind: 'no_change' }]);
  });

  it('“Apply the rest” takes one that only adds lines with no flag, never one changed since or one that takes a line off', () => {
    const records = {
      ...harbor({ breakdown_props: ['Rope'], breakdown_vfx: ['Sky replacement', 'Wire removal'] }),
      ...recordsOf(
        addsProps('s1', 'a1', ['Rope'], ['Brass lantern']),
        // Made when the wardrobe list was ['Wool cap']; it's empty now: changed since.
        suggestion('s2', 'a2', { kind: 'update', target_id: 'sc4', target_type: 'scene', data: { props: { breakdown_wardrobe: ['Wool cap', 'Oilskin'] }, before: { breakdown_wardrobe: ['Wool cap'] } } }),
        // Takes Wire removal off: an update a person decides one by one.
        suggestion('s3', 'a3', { kind: 'update', target_id: 'sc4', target_type: 'scene', data: { props: { breakdown_vfx: ['Sky replacement'] }, before: { breakdown_vfx: ['Sky replacement', 'Wire removal'] } } }),
        // Another field beside a list: never the rest's.
        suggestion('s4', 'a4', { kind: 'update', target_id: 'sc4', target_type: 'scene', data: { props: { name: 'Pier', breakdown_props: ['Rope', 'Net'] }, before: { name: 'Dock', breakdown_props: ['Rope'] } } }),
      ),
    };
    const [group] = suggestionGroups(records, 'p');
    if (!group) throw new Error('no group');
    const reviews = groupReviews(records, 'p', group, NO_SLATE_NUMBERS);
    expect(reviews.get('s2')?.flags.map((f) => f.kind)).toEqual(['changed_since']);
    expect(restToApply(group, reviews)).toEqual(['s1']);
    expect(['s1', 's2', 's3', 's4'].map((id) => onlyAddsLines(reviews.get(id)?.suggestion ?? (null as never)))).toEqual([true, true, false, false]);
  });

  it('is flagged unreadable on a list with an entry that isn’t text, and writes nothing over it', () => {
    const records = { ...harbor({ breakdown_props: ['Rope', { text: 'Oar', done: true }] }), ...recordsOf(addsProps('s1', 'a1', ['Rope'], ['Net'])) };
    const review = reviewSuggestion(records, 'p', 's1');
    expect(review?.flags).toContainEqual({ kind: 'invalid', field: 'breakdown_props', problem: 'unreadable' });
    expect(review?.canApply).toBe(false);
    expect(review?.writes ?? []).toEqual([]);
  });

  it('gives a created scene its lines by the details’ rule; a line outside the rule refuses the create', () => {
    const create = (id: string, lines: string[]) =>
      suggestion(id, 'a1', { kind: 'create', target_type: 'scene', target_label: 'New scene', data: { type: 'scene', parent_id: 'p', after_id: 'sc4', props: { name: 'Pier', breakdown_props: lines } } });
    // Repeats in another case are kept once.
    const once = { ...harbor(), ...recordsOf(create('s1', ['Rope', 'rope', 'ROPE', 'Oar'])) };
    const made = reviewSuggestion(once, 'p', 's1');
    expect(made?.flags).toEqual([]);
    expect(made?.writes.find((c) => c.kind === 'create')).toMatchObject({ record: { type: 'scene', props: { name: 'Pier', breakdown_props: ['Rope', 'Oar'] } } });
    // Untrimmed text, or a bidi override, isn't within the rule: the create is flagged and can't be applied.
    const bidi = `R${String.fromCharCode(0x202e)}epo`;
    const refused = { ...harbor(), ...recordsOf(create('s2', ['Rope', 'rope', ' Rope ', bidi])) };
    const review = reviewSuggestion(refused, 'p', 's2');
    expect(review?.flags).toContainEqual({ kind: 'invalid', field: 'breakdown_props', problem: 'type' });
    expect(review?.canApply).toBe(false);
    for (const line of [' Rope ', bidi]) {
      const alone = { ...harbor(), ...recordsOf(create('s3', ['Rope', line])) };
      expect(reviewSuggestion(alone, 'p', 's3')?.canApply, JSON.stringify(line)).toBe(false);
    }
  });

  it('shows the lines it adds, list by list, with the list as it is now', () => {
    const records = { ...harbor({ breakdown_props: ['Rope', 'Oar'] }), ...recordsOf(addsProps('s1', 'a1', ['Rope'], ['Brass lantern', 'Ticket stub'])) };
    const review = reviewSuggestion(records, 'p', 's1');
    if (!review) throw new Error('no review');
    const [row] = updateRows(records, review);
    expect(row).toMatchObject({ field: 'breakdown_props', label: 'Props', now: 'Rope, Oar', then: 'Rope', lines: { added: 'Brass lantern, Ticket stub', removed: null } });
    setLocale('es');
    expect(updateRows(records, review)[0]?.label).toBe('Utilería');
  });
});

describe('a breakdown suggestion from a change file, in a project file (7.7)', () => {
  let folder: TestFolder;
  let project: Project;
  const FILE = '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a77';
  const S1 = 'f2b7a1c0-0000-4c47-9a7e-000000000071';
  const S2 = 'f2b7a1c0-0000-4c47-9a7e-000000000072';
  const changeFile = () =>
    new TextEncoder().encode(
      JSON.stringify({
        format: 'storiiboard.changes',
        version: 1,
        id: FILE,
        project_id: project.projectId,
        created_by: 'mcp',
        people: [{ id: 'a', name: 'Robin Vale', role: 'assistant' }],
        suggestions: [
          { id: S1, kind: 'update', target: { id: 'sc4', type: 'scene', label: 'SC 4' }, author: 'a', data: { props: { breakdown_props: ['Rope', 'Brass lantern'] }, before: { breakdown_props: ['Rope'] } } },
          { id: S2, kind: 'update', target: { id: 'sc4', type: 'scene', label: 'SC 4' }, author: 'a', data: { props: { breakdown_vfx: ['Sky replacement'] }, before: { breakdown_vfx: null } } },
        ],
      }),
    );

  beforeEach(async () => {
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    await apply(project.file, [{ kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'a', props: { number: '4', name: 'Dock', breakdown_props: ['Rope'] } } }]);
  });
  afterEach(async () => {
    await project.close();
    folder.remove();
  });

  const scene = async () => (await getRecord(project.file, 'sc4'))?.props ?? {};
  const status = async (id: string) => (await getRecord(project.file, id))?.props.status;

  it('reads back, applies through the details’ own edit, and undoes; the other is rejected', async () => {
    const brought = await bringInChangeFile(project.file, project.projectId, changeFile());
    expect(brought.ok && brought.broughtIn.added).toBe(2);
    expect((await loadRecords(project.file)).filter((r) => r.type === 'suggestion')).toHaveLength(2);
    expect((await applySuggestion(project.file, project.projectId, S1, { author: 'Robin Vale' })).applied).toBe(true);
    expect((await scene()).breakdown_props).toEqual(['Rope', 'Brass lantern']);
    expect(await status(S1)).toBe('approved');
    expect(await rejectSuggestion(project.file, S2, { author: 'Robin Vale' })).toBe(true);
    expect(await status(S2)).toBe('rejected');
    expect(Object.hasOwn(await scene(), 'breakdown_vfx')).toBe(false);
    // Each decision undoes on its own.
    await undo(project.file);
    expect(await status(S2)).toBe('pending');
    await undo(project.file);
    expect(await status(S1)).toBe('pending');
    expect((await scene()).breakdown_props).toEqual(['Rope']);
  });
});
