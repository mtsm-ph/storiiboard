import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { JsonValue, Props, SbdRecord } from '../model/record';
import { folderHistoryAsk, keptSuggestion, reviewFlagWords, reviewSuggestion, type SuggestionFlag } from '../model/suggestion';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile } from './copyBringIn';
import { folderHistorySince } from './copyHistory';
import { moveFolder, newFolder, renameFolder, trashFolder } from './folderEdits';
import { apply, loadRecords, log, setCopyTrust, type Change } from './ops';
import { applySuggestion, rejectSuggestion } from './suggestions';
import { headline, reorderPlaces } from '../../features/suggestions/review';
import { restoreApplyCopy } from '../../features/suggestions/restoreApply';
import { loadSteps } from '../../features/history/steps';
import { lineText } from '../../features/history/summary';

// A copy's folder move (docs/SBD_FORMAT.md, "A move", "To build" bullets; "Version 3: a copy's folder moves"): Wardrobe's
// copy of Harbor Lights sends a `reorder` of one of its folders in a signed version 3 file. Brought in, its scope is
// judged from the project's records (the folder, both parents and the moved subtree, one department's own as the copy
// held them); at Apply, the engine's checks, `receives`, the Trash words, the unseen-since rule, the superseded rule and
// S7's waiting; a trusted copy's clean move applies on import. Made-up project and people: Harbor Lights, Robin Vale.

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256)).toString('base64url');
const COPY = '1a2b3c4d-0000-4000-8000-00000000e001';
/** A copy for Wardrobe and Camera together. */
const TWO = '1a2b3c4d-0000-4000-8000-00000000e002';
const TWO_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 5 + 9) % 256)).toString('base64url');
const at = '2026-12-12T08:00:00.000Z';
const group = (n: number) => `${String(n).padStart(8, '0')}-4444-4444-8444-444444444444`;
const N1 = '0a1b0000-0000-4000-8000-0000000000a1';
const N2 = '0a1b0000-0000-4000-8000-0000000000a2';

const SINCE = 'This folder or where it goes has changed since this move came in.';
const TRASHED = 'This folder, or where it was going, is in the Trash, so this move can’t be applied.';
const TRASH_BELOW = 'Something in this folder is in the Trash, so this move from a copy can’t be applied.';
const SUPERSEDED = 'A later move of this folder from the same copy has been applied.';

type Op = SignedBody['changes'][number]['ops'][number];
type Records = Record<string, SbdRecord>;

let folder: TestFolder;
let project: Project;
let projectId: string;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = id): Change => ({ kind: 'create', record: { id, type, parentId, sortKey, props } });
  const file = (id: string, folderId: string, props: Props, parentId = projectId) => make(id, 'media', parentId, { folder_id: folderId, ...props });
  const link = (id: string, folderId: string, more: Props = {}, parentId = projectId) => file(id, folderId, { kind: 'link', url: `https://example.com/${id}`, title: id, ...more }, parentId);
  await apply(project.file, [
    make('W', 'folder', projectId, { name: null, department: 'wardrobe' }, 'a'),
    make('C', 'folder', projectId, { name: null, department: 'camera' }, 'b'),
    make('WO', 'folder', 'W', { name: 'Fittings' }, 'a'),
    make('WOS', 'folder', 'WO', { name: 'Hangers' }, 'a'),
    make('WX', 'folder', 'W', { name: 'Swatches' }, 'b'),
    make('WY', 'folder', 'W', { name: 'Bins' }, 'c'),
    make('WL', 'folder', 'W', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['wardrobe'] }, 'd'),
    make('WD', 'folder', 'W', { name: 'For direction', sharing: 'sensitive', sharing_departments: ['direction'] }, 'e'),
    make('WP', 'folder', 'W', { name: 'Props' }, 'f'),
    make('WPS', 'folder', 'WP', { name: 'Director notes', sharing: 'sensitive', sharing_departments: ['direction'] }, 'a'),
    make('WS1', 'folder', 'W', { name: 'Old drafts' }, 'g'),
    make('WS2', 'folder', 'W', { name: 'Drafts' }, 'h'),
    make('WFR', 'folder', 'W', { name: 'Frame refs' }, 'i'),
    make('WOD', 'folder', 'W', { name: 'Odd' }, 'j'),
    make('WPI', 'folder', 'W', { name: 'Pictures' }, 'k'),
    make('WZ', 'folder', 'W', { name: 'Belts' }, 'l'),
    make('WZS', 'folder', 'WZ', { name: 'Buckles' }, 'a'),
    make('WZT', 'folder', 'WZ', { name: 'Rails' }, 'b'),
    make('CF', 'folder', 'C', { name: 'Lenses' }, 'a'),
    make('sc1', 'scene', projectId, { number: '1' }, 's'),
    make('f1', 'shot', 'sc1', { number: '1A' }, 'a'),
    make('coat', 'gear_item', projectId, { name: 'Pea coat', department: 'wardrobe' }, 'g'),
    link('spare', 'WOS'),
    link('leadopen', 'WL', { sharing: 'everybody' }),
    file('oldscript', 'WS1', { kind: 'script', file: 'a1'.repeat(32), source_name: 'Harbor Lights.fountain', format: 'fountain' }),
    file('draft', 'WS2', { kind: 'script', file: 'a2'.repeat(32), source_name: 'Harbor Lights v2.fountain', format: 'fountain' }),
    link('frameref', 'WFR', {}, 'f1'),
    link('oddref', 'WOD', {}, 'coat'),
    file('photo', 'WPI', { kind: 'image', file: 'a3'.repeat(32) }),
  ]);
  // In the Trash before the copy was made: the old script, and the frame the reference hangs on.
  await apply(project.file, [
    { kind: 'trash', id: 'oldscript' },
    { kind: 'trash', id: 'f1' },
  ]);
  const [setup] = (await log(project.file)).slice(-1);
  const madeAt = new Date(Date.parse(setup?.timestamp ?? '')).toISOString();
  const copies = {
    format: 1,
    copies: [
      { copy_id: COPY, departments: ['wardrobe'], made_at: madeAt, made_by: null, key: KEY, revoked_at: null, made: true },
      { copy_id: TWO, departments: ['wardrobe', 'camera'], made_at: madeAt, made_by: null, key: TWO_KEY, revoked_at: null, made: true },
    ],
  };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const records = async (): Promise<Records> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
const words = (flags: readonly SuggestionFlag[]) => flags.map((flag) => reviewFlagWords(flag, 'folder'));
const textOf = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

/** A copy's move of a folder, as Send my changes… writes it: no place among siblings, the target's time from the project. */
async function move(id: string, parentId: string): Promise<Op> {
  const record = (await records())[id];
  return { kind: 'reorder', target: { id, type: 'folder', label: '', updated_at: record?.updatedAt ?? at }, data: { parent_id: parentId, after_id: null } };
}
const create = (id: string, parentId: string, name: string): Op => ({ kind: 'create', target: { id, type: 'folder', label: '' }, data: { type: 'folder', parent_id: parentId, after_id: null, props: { name } } });

let sent = 0;

/** A signed file of the copy's changes, one change a list, brought in; trusted when asked. Its suggestions in order. */
async function bring(changes: Op[][], trusted = false, from: { copy: string; key: string } = { copy: COPY, key: KEY }): Promise<{ made: SbdRecord[]; applied: number }> {
  if (trusted) await setCopyTrust(project.file, from.copy, true);
  sent += 1;
  const id = `9e0f3c52-5a0e-4c47-9a7e-${String(sent).padStart(12, '0')}`;
  const body: SignedBody = {
    id,
    projectId,
    projectName: 'Harbor Lights',
    copyId: from.copy,
    createdAt: at,
    sender: { name: 'Robin Vale' },
    changes: changes.map((ops, n) => ({ group: group(sent * 100 + n), at, author: 'Robin Vale', ops })),
  };
  const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(await writeSignedChangeFile(body, from.key)), { author: 'Kevin' });
  if (!done.ok) throw new Error('Not brought in.');
  const applied = done.version === 2 ? done.broughtIn.applied : 0;
  const made = (await loadRecords(project.file)).filter((r) => r.type === 'suggestion' && r.props.change_file_id === id).sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
  return { made, applied };
}

/** A suggestion as Apply reads it: a copy's folder move with the project's History since it came in. */
async function reviewOf(id: string) {
  const recs = await records();
  const ask = folderHistoryAsk(recs, id);
  const review = reviewSuggestion(recs, projectId, id, undefined, 'full', ask === null ? undefined : await folderHistorySince(project.file, ask.copyId, ask.since));
  if (!review) throw new Error('No review.');
  return review;
}

/** One move brought in by the untrusted copy, its suggestion's id. */
async function oneMove(id: string, parentId: string): Promise<string> {
  const { made } = await bring([[await move(id, parentId)]]);
  expect(made).toHaveLength(1);
  return made[0]?.id ?? '';
}

for (const trusted of [false, true]) {
  const how = trusted ? 'trusted' : 'not trusted';
  describe(`a copy’s folder move brought in (${how})`, () => {
    it(`moves a folder of its own within its folders: ${trusted ? 'applied on import' : 'reviewed, then applied'}, at the end of its new folder`, async () => {
      const before = await records();
      const { made, applied } = await bring([[await move('WO', 'WX')]], trusted);
      expect(made[0]?.props).toMatchObject({ kind: 'reorder', scope: 'department:wardrobe', target_id: 'WO', data: { parent_id: 'WX', after_id: null } });
      if (trusted) expect(applied).toBe(1);
      else {
        expect(applied).toBe(0);
        expect((await records()).WO?.parentId).toBe('W');
        expect((await reviewOf(made[0]?.id ?? '')).canApply).toBe(true);
        expect((await applySuggestion(project.file, projectId, made[0]?.id ?? '')).applied).toBe(true);
      }
      const now = await records();
      // As the Assets tile's Move writes it: its key from the guarded helpers, never from the file.
      expect(now.WO?.parentId).toBe('WX');
      expect(moveFolder(before, projectId, 'WO', 'WX')).toEqual([{ kind: 'move', id: 'WO', parentId: 'WX', sortKey: now.WO?.sortKey }]);
      expect(now.WOS?.parentId).toBe('WO');
    });

    it('is outside the scope when the folder, its old parent or its new parent isn’t the department’s own as the copy held it', async () => {
      // Another department's folder; into another department's folder.
      // The old parent moved by the project since the copy was made: what is below it isn't as the copy held it.
      const { made, applied } = await bring([[await move('CF', 'WX')], [await move('WO', 'CF')]], trusted);
      await apply(project.file, moveFolder(await records(), projectId, 'WP', 'WY'));
      const late = await bring([[await move('WPS', 'WX')]], trusted);
      expect(applied + late.applied).toBe(0);
      for (const s of [...made, ...late.made]) expect(s.props.scope, textOf(s.props.target_id)).toBe('outside');
      const now = await records();
      expect([now.CF?.parentId, now.WO?.parentId, now.WPS?.parentId]).toEqual(['C', 'W', 'WP']);
    });

    it('is outside the scope for a copy of two departments moving a folder of one into a folder of the other', async () => {
      const from = { copy: TWO, key: TWO_KEY };
      const { made, applied } = await bring([[await move('WO', 'CF')], [await move('CF', 'WX')], [await move('WO', 'WY')]], trusted, from);
      expect(made.map((s) => s.props.scope)).toEqual(['outside', 'outside', 'department:wardrobe']);
      expect(applied).toBe(trusted ? 1 : 0);
      expect((await records()).WO?.parentId).toBe(trusted ? 'WY' : 'W');
    });

    it('A: a file in the Trash below the folder, its own value Everybody under a folder Sensitive for Wardrobe only, is outside; restoring it later changes nothing the copy did', async () => {
      await apply(project.file, [{ kind: 'trash', id: 'leadopen' }]);
      const { made, applied } = await bring([[await move('WL', 'WX')]], trusted);
      expect(applied).toBe(0);
      expect(made[0]?.props.scope).toBe('outside');
      const id = made[0]?.id ?? '';
      // A trash this copy's changes came in under: the Trash words win while the records show it.
      await bring([[await move('WO', 'WY')]]);
      expect(words((await reviewOf(id)).flags)).toEqual([TRASH_BELOW]);
      await apply(project.file, [{ kind: 'restore', id: 'leadopen' }]);
      const review = await reviewOf(id);
      expect(review.canApply).toBe(false);
      expect(review.flags).toEqual([{ kind: 'outside_scope', what: 'field', name: 'scope' }]);
      expect((await applySuggestion(project.file, projectId, id)).applied).toBe(false);
      const now = await records();
      expect(now.WL).toMatchObject({ parentId: 'W', props: { sharing: 'sensitive', sharing_departments: ['wardrobe'] } });
      expect(now.leadopen).toMatchObject({ trashedAt: null, props: { folder_id: 'WL', sharing: 'everybody' } });
    });

    it('B: a script in the Trash below, a second live script, a file on a frame in the Trash, an odd holder chain and a picture are each outside', async () => {
      const { made, applied } = await bring(
        [[await move('WS1', 'WX')], [await move('WS2', 'WX')], [await move('WFR', 'WX')], [await move('WOD', 'WX')], [await move('WPI', 'WX')]],
        trusted,
      );
      expect(applied).toBe(0);
      for (const s of made) expect(s.props.scope, textOf(s.props.target_id)).toBe('outside');
      const now = await records();
      for (const id of ['WS1', 'WS2', 'WFR', 'WOD', 'WPI']) expect(now[id]?.parentId, id).toBe('W');
    });

    it('is outside for a move into a folder Sensitive for another department, or of a folder holding one', async () => {
      const { made, applied } = await bring([[await move('WO', 'WD')], [await move('WP', 'WX')]], trusted);
      expect(applied).toBe(0);
      expect(made.map((s) => s.props.scope)).toEqual(['outside', 'outside']);
    });

    it('is outside when a folder or a file another department or the project put below it since the copy was made', async () => {
      await apply(project.file, newFolder(await records(), projectId, 'WOS', 'Belts', 'late-folder'));
      await apply(project.file, [{ kind: 'create', record: { id: 'late-link', type: 'media', parentId: projectId, sortKey: 'z', props: { kind: 'link', url: 'https://example.com/late', title: 'Late', folder_id: 'WY' } } }]);
      const { made, applied } = await bring([[await move('WO', 'WX')], [await move('WY', 'WX')]], trusted);
      expect(applied).toBe(0);
      expect(made.map((s) => s.props.scope)).toEqual(['outside', 'outside']);
    });
  });
}

describe('a copy’s folder move at Apply', () => {
  it('is outside once the department’s copy no longer gets the folder (receives)', async () => {
    const id = await oneMove('WO', 'WX');
    await apply(project.file, [{ kind: 'update', id: 'WO', set: { sharing: 'sensitive', sharing_departments: ['direction'] } }]);
    const review = await reviewOf(id);
    expect(review.canApply).toBe(false);
    expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
    expect((await applySuggestion(project.file, projectId, id)).applied).toBe(false);
  });

  it('refuses it when the subtree, the new parent or the old parent was written since it came in, with words of its own', async () => {
    const below = await oneMove('WO', 'WX');
    await apply(project.file, [{ kind: 'create', record: { id: 'late', type: 'media', parentId: projectId, sortKey: 'z', props: { kind: 'link', url: 'https://example.com/late', title: 'Late', folder_id: 'WOS' } } }]);
    expect(words((await reviewOf(below)).flags)).toEqual([SINCE]);

    const into = await oneMove('WX', 'WY');
    await apply(project.file, renameFolder(await records(), projectId, 'WY', 'Bins day 2'));
    expect(words((await reviewOf(into)).flags)).toContain(SINCE);

    const from = await oneMove('WZS', 'WY');
    await apply(project.file, renameFolder(await records(), projectId, 'WZ', 'Belts day 2'));
    expect(words((await reviewOf(from)).flags)).toContain(SINCE);
    for (const id of [below, into, from]) expect((await applySuggestion(project.file, projectId, id)).applied).toBe(false);
    const now = await records();
    expect([now.WO?.parentId, now.WX?.parentId, now.WZS?.parentId]).toEqual(['W', 'W', 'WZ']);
  });

  it('counts this copy’s own applied changes as no change since', async () => {
    const { made } = await bring([[await move('WO', 'WX')], [{ kind: 'update', target: { id: 'WX', type: 'folder', label: '', updated_at: (await records()).WX?.updatedAt ?? at }, data: { props: { name: 'Swatches day 2' }, before: { name: 'Swatches' } } }]]);
    const [moved, renamed] = made;
    expect((await applySuggestion(project.file, projectId, renamed?.id ?? '')).applied).toBe(true);
    expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(true);
    expect((await records()).WO?.parentId).toBe('WX');
  });

  it('says the Trash words for the folder, the new parent and the old parent in the Trash, never Restore and apply', async () => {
    const folderGone = await oneMove('WO', 'WX');
    const parentGone = await oneMove('WZS', 'WY');
    const oldGone = await oneMove('WZT', 'WX');
    await apply(project.file, trashFolder(await records(), projectId, 'WO'));
    await apply(project.file, trashFolder(await records(), projectId, 'WY'));
    // The old parent alone in the Trash: the folders below it stay live.
    await apply(project.file, [{ kind: 'trash', id: 'WZ' }]);
    expect((await records()).WZT?.trashedAt).toBeNull();
    for (const id of [folderGone, parentGone, oldGone]) {
      const review = await reviewOf(id);
      expect(review.canApply, id).toBe(false);
      expect(review.flags, id).toEqual([{ kind: 'cant_apply', why: 'move_trashed' }]);
      expect(words(review.flags)).toEqual([TRASHED]);
      expect(restoreApplyCopy(await records(), id)).toBeNull();
    }
  });

  it('says the Trash words, not the general outside words, for a move brought in while its folder or new parent is in the Trash', async () => {
    await apply(project.file, trashFolder(await records(), projectId, 'WO'));
    await apply(project.file, trashFolder(await records(), projectId, 'WY'));
    const { made } = await bring([[await move('WO', 'WX')], [await move('WZS', 'WY')]]);
    expect(made.map((s) => s.props.scope)).toEqual(['outside', 'outside']);
    // A change this copy's changes came in under Wardrobe, so the records name the copy's department.
    await bring([[await move('WZT', 'WX')]]);
    for (const s of made) {
      const review = await reviewOf(s.id);
      expect(review.canApply, s.id).toBe(false);
      expect(words(review.flags), s.id).toEqual([TRASHED]);
      expect(restoreApplyCopy(await records(), s.id)).toBeNull();
      expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(false);
    }
    // Restored, the records no longer show it: the general words for outside the scope.
    await apply(project.file, [{ kind: 'restore', id: 'WY' }]);
    expect((await reviewOf(made[1]?.id ?? '')).flags).toEqual([{ kind: 'outside_scope', what: 'field', name: 'scope' }]);
  });

  it('keeps a trusted move pending when the same file changed a file filed in the folder', async () => {
    const spare: Op = { kind: 'update', target: { id: 'spare', type: 'media', label: '', updated_at: (await records()).spare?.updatedAt ?? at }, data: { props: { title: 'Spare hangers' }, before: { title: 'spare' } } };
    const { made, applied } = await bring([[spare], [await move('WOS', 'WX')]], true);
    expect(made.map((s) => s.props.status)).toEqual(['approved', 'pending']);
    expect(applied).toBe(1);
    const now = await records();
    expect(now.spare?.props.title).toBe('Spare hangers');
    expect(now.WOS?.parentId).toBe('WO');
  });

  it('refuses an earlier move once a later one of the same folder from the same copy is applied', async () => {
    const { made } = await bring([[await move('WO', 'WX')], [await move('WO', 'WY')]]);
    const [earlier, later] = made;
    expect((await applySuggestion(project.file, projectId, later?.id ?? '')).applied).toBe(true);
    const review = await reviewOf(earlier?.id ?? '');
    expect(review.flags).toContainEqual({ kind: 'cant_apply', why: 'superseded' });
    expect(words(review.flags)).toContain(SUPERSEDED);
    expect((await applySuggestion(project.file, projectId, earlier?.id ?? '')).applied).toBe(false);
    expect((await records()).WO?.parentId).toBe('WY');
  });

  it('lets a later move apply after the earlier one', async () => {
    const { made } = await bring([[await move('WO', 'WX')], [await move('WO', 'WY')]]);
    const [earlier, later] = made;
    expect((await applySuggestion(project.file, projectId, earlier?.id ?? '')).applied).toBe(true);
    expect((await records()).WO?.parentId).toBe('WX');
    expect((await applySuggestion(project.file, projectId, later?.id ?? '')).applied).toBe(true);
    expect((await records()).WO?.parentId).toBe('WY');
  });

  it('still refuses a loop the project made since', async () => {
    const loop = await oneMove('WO', 'WX');
    await apply(project.file, moveFolder(await records(), projectId, 'WX', 'WOS'));
    expect((await reviewOf(loop)).flags).toContainEqual({ kind: 'cant_apply', why: 'into_itself' });
    expect((await applySuggestion(project.file, projectId, loop)).applied).toBe(false);
  });

  it('still refuses a move past 32 deep once the project put its new folder deeper since', async () => {
    const deep = await oneMove('WY', 'WX');
    // A chain 30 deep under Wardrobe's root (its last folder 31 deep), Swatches moved under it (32): Bins would be 33.
    let parent = 'W';
    for (let i = 1; i <= 30; i += 1) {
      await apply(project.file, newFolder(await records(), projectId, parent, `Level ${String(i)}`, `D${String(i)}`));
      parent = `D${String(i)}`;
    }
    await apply(project.file, moveFolder(await records(), projectId, 'WX', parent));
    expect((await records()).WX?.parentId).toBe(parent);
    expect((await reviewOf(deep)).flags).toContainEqual({ kind: 'cant_apply', why: 'too_deep' });
    expect((await applySuggestion(project.file, projectId, deep)).applied).toBe(false);
  });

  it('keeps Apply and Reject for a revoked copy’s pending move, never Restore and apply', async () => {
    const { made } = await bring([[await move('WO', 'WX')], [await move('WP', 'WY')]]);
    const [first, second] = made;
    await project.file.tx([{ sql: "UPDATE meta SET value = json_set(value, '$.copies[0].revoked_at', ?) WHERE key = ?", params: ['2026-12-12T09:00:00.000Z', COPIES_META_KEY] }]);
    expect((await reviewOf(first?.id ?? '')).canApply).toBe(true);
    expect(restoreApplyCopy(await records(), first?.id ?? '')).toBeNull();
    expect((await applySuggestion(project.file, projectId, first?.id ?? '')).applied).toBe(true);
    expect(await rejectSuggestion(project.file, second?.id ?? '')).toBe(true);
    const now = await records();
    expect([now.WO?.parentId, now.WP?.parentId]).toEqual(['WX', 'W']);
  });
});

describe('a copy’s folder move made in the copy (S7)', () => {
  it('waits on the pending create of its new parent, and applies once it is applied', async () => {
    const { made } = await bring([[create(N1, 'W', 'Looks')], [await move('WO', N1)]]);
    const [made1, moved] = made;
    expect(moved?.props).toMatchObject({ scope: 'department:wardrobe', after_suggestion: made1?.id });
    expect((await reviewOf(moved?.id ?? '')).flags).toEqual([{ kind: 'waiting_create', on: made1?.id }]);
    expect((await applySuggestion(project.file, projectId, made1?.id ?? '')).applied).toBe(true);
    expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(true);
    expect((await records()).WO?.parentId).toBe(N1);
  });

  it('waits on both creates: after the moved folder’s, still on the new parent’s; then applies', async () => {
    const { made } = await bring([[create(N1, 'W', 'Looks')], [create(N2, 'W', 'Racks')], [{ kind: 'reorder', target: { id: N1, type: 'folder', label: '', updated_at: at }, data: { parent_id: N2, after_id: null } }]]);
    const [first, second, moved] = made;
    expect(moved?.props).toMatchObject({ scope: 'department:wardrobe', after_suggestion: first?.id });
    expect((await reviewOf(moved?.id ?? '')).flags).toContainEqual({ kind: 'waiting_create', on: first?.id });
    expect((await applySuggestion(project.file, projectId, first?.id ?? '')).applied).toBe(true);
    expect((await reviewOf(moved?.id ?? '')).flags).toEqual([{ kind: 'waiting_create', on: second?.id }]);
    expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(false);
    expect((await applySuggestion(project.file, projectId, second?.id ?? '')).applied).toBe(true);
    expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(true);
    expect((await records())[N1]?.parentId).toBe(N2);
  });

  for (const rejected of ['the moved folder’s', 'the new parent’s'] as const) {
    it(`is never applied once ${rejected} create is rejected`, async () => {
      const { made } = await bring([[create(N1, 'W', 'Looks')], [create(N2, 'W', 'Racks')], [{ kind: 'reorder', target: { id: N1, type: 'folder', label: '', updated_at: at }, data: { parent_id: N2, after_id: null } }]]);
      const [first, second, moved] = made;
      const [reject, keep] = rejected === 'the moved folder’s' ? [first, second] : [second, first];
      expect(await rejectSuggestion(project.file, reject?.id ?? '')).toBe(true);
      expect((await applySuggestion(project.file, projectId, keep?.id ?? '')).applied).toBe(true);
      expect((await reviewOf(moved?.id ?? '')).canApply).toBe(false);
      expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(false);
    });
  }
});

describe('a copy’s folder move in words', () => {
  it('says “Move folder Fittings into Swatches” on the review screen, and History says it applied or rejected', async () => {
    const { made } = await bring([[await move('WO', 'WX')], [await move('WP', 'WY')]]);
    const [applied, rejected] = made;
    const recs = await records();
    const suggestion = keptSuggestion(recs[applied?.id ?? ''] as SbdRecord);
    expect(lineText(headline(recs, suggestion))).toBe('Move folder Fittings into Swatches');
    expect(reorderPlaces(recs, suggestion)).toBeNull();
    expect((await applySuggestion(project.file, projectId, applied?.id ?? '')).applied).toBe(true);
    expect(await rejectSuggestion(project.file, rejected?.id ?? '')).toBe(true);
    const lines = (await loadSteps(project.file, Number.MAX_SAFE_INTEGER)).steps.map((s) => lineText(s.line));
    expect(lines.slice(0, 2)).toEqual(['Rejected a suggestion: move folder Props into Bins', 'Applied a suggestion: move folder Fittings into Swatches']);
    setLocale('es');
    expect(lineText(headline(await records(), keptSuggestion((await records())[rejected?.id ?? ''] as SbdRecord)))).toBe('Mover la carpeta Props a Bins');
    expect(words([{ kind: 'cant_apply', why: 'superseded' }])).toEqual(['Ya se aplicó un movimiento posterior de esta carpeta desde la misma copia.']);
  });

  it('has words for each of its refusals, in English and Spanish', () => {
    const flags: SuggestionFlag[] = [
      { kind: 'cant_apply', why: 'move_trashed' },
      { kind: 'cant_apply', why: 'superseded' },
      { kind: 'outside_scope', what: 'trash_below', name: 'folder' },
      { kind: 'outside_scope', what: 'moved_since', name: 'folder' },
    ];
    expect(words(flags)).toEqual([TRASHED, SUPERSEDED, TRASH_BELOW, SINCE]);
    setLocale('es');
    for (const said of words(flags)) expect(said).not.toMatch(/suggestion\.|\{/);
  });
});
