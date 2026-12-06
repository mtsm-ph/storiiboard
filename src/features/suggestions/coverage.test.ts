import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { SbdRecord } from '../../core/model/record';
import { shotFields } from '../../core/model/storyboard';
import { keptSuggestion } from '../../core/model/suggestion';
import { coverageSuggestionChanges, type CoverageAuthor } from '../../core/ops/coverageSuggestions';
import { apply, loadRecords, log, undo } from '../../core/ops/ops';
import { applySuggestion } from '../../core/ops/suggestions';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { loadSlateNumbers } from '../../core/storage/slateNumbers';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { applyRest, type DecisionQueue } from './decide';
import { authorName, groupReviews, restToApply, sourceWord, suggestionGroups } from './review';

// Suggest coverage in a file (7.8, Phase 7 decision 11): one op group of pending creates, nothing applied; a second run
// refused while the first waits; each Apply makes its frame by the board's own edit (numbered by the scene's rule), one
// op group that undo takes back; Apply the rest takes the whole group, in order. Made-up project and people only:
// "Harbor Lights", Robin Vale, Mara and Theo.

type Records = Record<string, SbdRecord>;

const ROBIN: CoverageAuthor = { name: 'Robin Vale', role: 'director', personId: 'robin' };
const LOCAL: CoverageAuthor = { name: 'local', role: '', personId: null };
const now = new Date('2026-11-21T10:00:00.000Z');

describe('Suggest coverage in a file', () => {
  let folder: TestFolder;
  let project: Project;
  let queue: DecisionQueue;

  beforeEach(async () => {
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    const p = project.projectId;
    await apply(project.file, [
      { kind: 'create', record: { id: 'mara', type: 'character', parentId: p, sortKey: 'M', props: { name: 'MARA' } } },
      { kind: 'create', record: { id: 'theo', type: 'character', parentId: p, sortKey: 'V', props: { name: 'THEO' } } },
      { kind: 'create', record: { id: 'robin', type: 'person', parentId: p, sortKey: 'M', props: { name: 'Robin Vale', role: 'director' } } },
      {
        kind: 'create',
        record: { id: 'sc4', type: 'scene', parentId: p, sortKey: 'M', props: { number: '4', name: 'HARBOR OFFICE', int_ext: 'INT', character_ids: ['mara', 'theo'] } },
      },
    ]);
    // The store's queue, on the open file: each build gets the records as they are when its turn comes.
    let turn: Promise<unknown> = Promise.resolve();
    queue = {
      project: () => project,
      projectId: () => project.projectId,
      by: () => 'Robin Vale',
      applyWith: (build) => {
        const next = turn.then(async () => {
          const records = await read();
          const { changes } = build(records, await loadSlateNumbers(project.file));
          if (changes.length === 0) return false;
          await apply(project.file, changes, { author: 'Robin Vale' });
          return true;
        });
        turn = next.catch(() => undefined);
        return next;
      },
    };
  });
  afterEach(async () => {
    setLocale('en');
    await project.close();
    folder.remove();
  });

  const read = async (): Promise<Records> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
  const suggest = async (author: CoverageAuthor = ROBIN) => {
    const made = coverageSuggestionChanges(await read(), project.projectId, 'sc4', { script: null, author, now });
    if (made.changes.length > 0) await apply(project.file, made.changes, { author: author.name });
    return made;
  };
  const frames = (records: Records) =>
    Object.values(records)
      .filter((r) => r.type === 'shot' && r.parentId === 'sc4' && r.trashedAt === null)
      .sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));

  it('one op group of pending creates, one per frame, by the author, with nothing applied', async () => {
    const groups = (await log(project.file)).length;
    const made = await suggest();
    expect(made.refusal).toBeNull();
    expect(made.count).toBe(5);
    expect((await log(project.file)).length).toBe(groups + 1);
    const records = await read();
    expect(frames(records)).toEqual([]);
    const suggestions = Object.values(records).filter((r) => r.type === 'suggestion');
    expect(suggestions).toHaveLength(5);
    for (const s of suggestions) {
      expect(s.props).toMatchObject({
        kind: 'create',
        status: 'pending',
        source: 'app',
        change_file_id: made.groupId,
        target_type: 'shot',
        author: { name: 'Robin Vale', role: 'director', person_id: 'robin' },
        suggested_at: now.toISOString(),
      });
    }
    const [group] = suggestionGroups(records, project.projectId);
    expect(group?.id).toBe(made.groupId);
    expect(group?.pending).toHaveLength(5);
    expect(group?.authors).toEqual(['Robin Vale']);
    expect(group?.source).toBe('app');
    const datas = (group?.ids ?? []).map((id) => records[id]?.props.data);
    expect(datas).toEqual([
      { type: 'shot', parent_id: 'sc4', after_id: null, props: { size: 'WS', action: 'Master: MARA and THEO.' } },
      { type: 'shot', parent_id: 'sc4', after_id: group?.ids[0], props: { size: 'MS', action: 'Medium: MARA and THEO.' } },
      { type: 'shot', parent_id: 'sc4', after_id: group?.ids[1], props: { size: 'MCU', action: 'Single on MARA.' } },
      { type: 'shot', parent_id: 'sc4', after_id: group?.ids[2], props: { size: 'MCU', action: 'Single on THEO.' } },
      { type: 'shot', parent_id: 'sc4', after_id: group?.ids[3], props: { size: 'INSERT', action: 'Insert.' } },
    ]);
  });

  it('with no one picked as This is me, the author is local, shown as this app', async () => {
    await suggest(LOCAL);
    const records = await read();
    const [group] = suggestionGroups(records, project.projectId);
    expect(group?.authors).toEqual([]);
    expect(sourceWord('app')).toBe('this app');
    const first = Object.values(records).find((r) => r.type === 'suggestion');
    expect(first?.props.author).toEqual({ name: 'local', role: '' });
    expect(first && authorName(keptSuggestion(first))).toBe('this app');
    setLocale('es');
    expect(sourceWord('app')).toBe('esta aplicación');
  });

  it('the action is written in the app’s language when it is made, and stays so', async () => {
    setLocale('es');
    await suggest();
    setLocale('en');
    const records = await read();
    const actions = Object.values(records)
      .filter((r) => r.type === 'suggestion')
      .sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1))
      .map((r) => (r.props.data as { props: { action: string } }).props.action);
    expect(actions).toEqual(['Plano general: MARA y THEO.', 'Plano medio: MARA y THEO.', 'Plano individual de MARA.', 'Plano individual de THEO.', 'Inserto.']);
  });

  it('a second run while the first group waits makes nothing; once it is decided, it can run again', async () => {
    const first = await suggest();
    const groups = (await log(project.file)).length;
    const second = await suggest();
    expect(second).toMatchObject({ refusal: 'pending', changes: [], groupId: null, count: 0 });
    expect((await log(project.file)).length).toBe(groups);
    const records = await read();
    const [group] = suggestionGroups(records, project.projectId);
    if (!group) throw new Error('no group');
    const result = await applyRest(restToApply(group, groupReviews(records, project.projectId, group, await loadSlateNumbers(project.file))), queue);
    expect(result.done).toBe(first.count);
    expect((await suggest()).refusal).toBeNull();
  });

  it('a scene in the Trash gets nothing', async () => {
    await apply(project.file, [{ kind: 'trash', id: 'sc4' }]);
    const made = await suggest();
    expect(made).toMatchObject({ refusal: 'not_live', changes: [] });
    expect(Object.values(await read()).filter((r) => r.type === 'suggestion')).toEqual([]);
  });

  it('Apply makes the frame by the board’s edit, with its size and its characters in its action; undo takes it away', async () => {
    const made = await suggest();
    const [masterId] = suggestionGroups(await read(), project.projectId)[0]?.ids ?? [];
    if (!masterId) throw new Error('no suggestion');
    const groups = (await log(project.file)).length;
    const done = await applySuggestion(project.file, project.projectId, masterId, { author: 'Robin Vale' });
    expect(done.applied).toBe(true);
    expect((await log(project.file)).length).toBe(groups + 1);
    const [frame] = frames(await read());
    expect(frame && shotFields(frame.props)).toMatchObject({ number: '4A', size: 'WS', action: 'Master: MARA and THEO.', status: 'need' });
    expect((await read())[masterId]?.props).toMatchObject({ status: 'approved', created_id: frame?.id });
    await undo(project.file);
    expect(frames(await read())).toEqual([]);
    expect((await read())[masterId]?.props.status).toBe('pending');
    expect(made.count).toBe(5);
  });

  it('Apply the rest takes the whole group, one op group each, in order', async () => {
    await suggest();
    const records = await read();
    const [group] = suggestionGroups(records, project.projectId);
    if (!group) throw new Error('no group');
    const ids = restToApply(group, groupReviews(records, project.projectId, group, await loadSlateNumbers(project.file)));
    expect(ids).toEqual(group.ids);
    const groups = (await log(project.file)).length;
    const result = await applyRest(ids, queue);
    expect(result).toMatchObject({ done: 5, changed: 0, asIs: 0, stopped: false });
    expect((await log(project.file)).length).toBe(groups + 5);
    const made = frames(await read()).map((r) => shotFields(r.props));
    expect(made.map((f) => [f.number, f.size, f.action])).toEqual([
      ['4A', 'WS', 'Master: MARA and THEO.'],
      ['4B', 'MS', 'Medium: MARA and THEO.'],
      ['4C', 'MCU', 'Single on MARA.'],
      ['4D', 'MCU', 'Single on THEO.'],
      ['4E', 'INSERT', 'Insert.'],
    ]);
    // One undo takes back the last frame only.
    await undo(project.file);
    expect(frames(await read()).map((r) => shotFields(r.props).number)).toEqual(['4A', '4B', '4C', '4D']);
  });

  it('the first frame goes after the scene’s last frame', async () => {
    const p = project.projectId;
    await apply(project.file, [{ kind: 'create', record: { id: 'a', type: 'shot', parentId: 'sc4', sortKey: 'M', props: { number: '4A', status: 'need' } } }]);
    const made = await suggest();
    expect(made.changes[0]).toMatchObject({ kind: 'create', record: { parentId: p, props: { data: { after_id: 'a' } } } });
  });
});
