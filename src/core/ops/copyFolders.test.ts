import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import { copyContentsMade } from '../model/departmentCopy';
import { subtreeReach } from '../model/sharing';
import type { JsonValue, Props, SbdRecord } from '../model/record';
import { folderHistoryAsk, proposedChange, reviewFlagWords, reviewSuggestion, sharesWider, type SuggestionFlag } from '../model/suggestion';
import { DEPARTMENT_ROWS, scopeType, type ScopeRow } from '../model/suggestionScope';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile, heldSince } from './copyBringIn';
import { folderHistorySince, ownApplyGroups } from './copyHistory';
import { moveFolder, newFolder } from './folderEdits';
import { apply, loadRecords, log, setCopyTrust, type Change } from './ops';
import { applySuggestion } from './suggestions';
import { readHeld } from '../../features/suggestions/restoreApply';

// What a department may change in its folder (D.7 part 2b; docs/SBD_FORMAT.md, "What a department may change in its
// folder"): Wardrobe's copy sends changes to its folders and files, brought into Harbor Lights from a signed file, each
// checked as it is and as it would be. Every case untrusted (a person applies it) and trusted (D.5b: applied in the
// bring-in when clean); a refused change is never applied either way. Made-up project and people: Harbor Lights,
// Robin Vale.

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256)).toString('base64url');
const COPY = '1a2b3c4d-0000-4000-8000-00000000d001';
/** A second Wardrobe copy (round 2, M-b): its applied changes are the project's to it, never this copy's own. */
const OTHER = '1a2b3c4d-0000-4000-8000-00000000d002';
const OTHER_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 5 + 9) % 256)).toString('base64url');
const at = '2026-12-12T08:00:00.000Z';
const group = (n: number) => `${String(n).padStart(8, '0')}-4444-4444-8444-444444444444`;
const NEW_FOLDER = '0a1b0000-0000-4000-8000-0000000000f1';
const NEW_LINK = '0a1b0000-0000-4000-8000-0000000000f2';
const NEW_PDF = '0a1b0000-0000-4000-8000-0000000000f3';
const NEW_ROOT = '0a1b0000-0000-4000-8000-0000000000f4';
const CAM_LINK = '0a1b0000-0000-4000-8000-0000000000f5';
const HASH = 'a1'.repeat(32);
const OLD_PDF = '0a1b0000-0000-4000-8000-0000000000f6';
const NEW_N = '0a1b0000-0000-4000-8000-0000000000f7';
const NEW_N_LINK = '0a1b0000-0000-4000-8000-0000000000f8';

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
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
  const link = (id: string, folderId: string, title: string, more: Props = {}) => make(id, 'media', projectId, { kind: 'link', url: `https://example.com/${id}`, title, folder_id: folderId, ...more }, id);
  await apply(project.file, [
    make('W', 'folder', projectId, { name: null, department: 'wardrobe' }, 'a'),
    make('C', 'folder', projectId, { name: null, department: 'camera' }, 'b'),
    make('PO', 'folder', projectId, { name: 'Office' }, 'c'),
    make('WF', 'folder', 'W', { name: 'Fittings' }, 'a'),
    make('WE', 'folder', 'W', { name: 'Shared', sharing: 'everybody' }, 'b'),
    make('WL', 'folder', 'W', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['wardrobe'] }, 'c'),
    make('WT', 'folder', 'W', { name: 'Old' }, 'd'),
    make('WO', 'folder', 'W', { name: 'Spare' }, 'e'),
    // Round 2, M-a: a folder in Spare.
    make('WOS', 'folder', 'WO', { name: 'Hangers' }, 'a'),
    make('WX', 'folder', 'W', { name: 'Racks' }, 'f'),
    // D.7 review M2: a folder holding a subfolder Sensitive for Direction alone.
    make('WP', 'folder', 'W', { name: 'Props' }, 'g'),
    make('WPS', 'folder', 'WP', { name: 'Director notes', sharing: 'sensitive', sharing_departments: ['direction'] }, 'a'),
    make('CF', 'folder', 'C', { name: 'Lenses' }, 'a'),
    link('wlink', 'WF', 'Swatches'),
    link('leadopen', 'WL', 'Lead', { sharing: 'everybody' }),
    link('secret', 'WT', 'Director', { sharing: 'sensitive', sharing_departments: ['direction'] }),
    link('spare', 'WO', 'Spare'),
    link('camlink', 'CF', 'Lens chart'),
    make('wpdf', 'media', projectId, { kind: 'pdf', file: HASH, source_name: 'Fittings.pdf', byte_size: 10, folder_id: 'WF' }, 'p'),
    make('script', 'media', projectId, { kind: 'script', file: HASH, source_name: 'Harbor Lights.fountain', format: 'fountain', folder_id: 'WF' }, 'q'),
    // D.7 review M1: a PDF of Fittings, in the Trash before the copy was made.
    make(OLD_PDF, 'media', projectId, { kind: 'pdf', file: HASH, source_name: 'Old fittings.pdf', byte_size: 10, folder_id: 'WF' }, 'r'),
  ]);
  await apply(project.file, [{ kind: 'trash', id: OLD_PDF }]);
  const [setup] = (await log(project.file)).slice(-1);
  const madeAt = new Date(Date.parse(setup?.timestamp ?? '')).toISOString();
  const copies = {
    format: 1,
    copies: [
      { copy_id: COPY, departments: ['wardrobe'], made_at: madeAt, made_by: null, key: KEY, revoked_at: null, made: true },
      { copy_id: OTHER, departments: ['wardrobe'], made_at: madeAt, made_by: null, key: OTHER_KEY, revoked_at: null, made: true },
    ],
  };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const records = async (): Promise<Records> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
/** A prop read as text, for a message. */
const textOf = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');
/** Every record but the suggestions, to compare the project before and after. */
const projectRecords = async (): Promise<SbdRecord[]> => (await loadRecords(project.file)).filter((r) => r.type !== 'suggestion');
const suggestions = async (): Promise<SbdRecord[]> =>
  (await loadRecords(project.file)).filter((r) => r.type === 'suggestion').sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));

/** An op as the copy sends it, the target's time read from the project, so a change since is never what it reads. */
async function update(id: string, props: Props, before: Props): Promise<Op> {
  const type = (await records())[id]?.type ?? 'media';
  return { kind: 'update', target: { id, type, label: '', updated_at: (await records())[id]?.updatedAt ?? at }, data: { props, before } };
}
async function trash(id: string): Promise<Op> {
  const record = (await records())[id];
  return { kind: 'trash', target: { id, type: record?.type ?? 'folder', label: '', updated_at: record?.updatedAt ?? at } };
}
const create = (id: string, type: string, parentId: string, props: Props): Op => ({ kind: 'create', target: { id, type, label: '' }, data: { type, parent_id: parentId, after_id: null, props } });

let sent = 0;

/** A file of the copy's changes, one change a list, signed and brought in; trusted when asked. Its suggestions. */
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
  return { made: (await suggestions()).filter((s) => s.props.change_file_id === id), applied };
}

/** A suggestion as the Suggestions tile reviews it: a copy's folder trash with the project's History since it came in. */
const reviewOf = async (id: string) => {
  const recs = await records();
  const ask = folderHistoryAsk(recs, id);
  const review = reviewSuggestion(recs, projectId, id, undefined, 'full', ask === null ? undefined : await folderHistorySince(project.file, ask.copyId, ask.since));
  if (!review) throw new Error('No review.');
  return review;
};

const WIDER = 'Only the project can share this more widely.';
const UNSEEN = 'This folder holds things your copy hasn’t seen.';
const STORED = 'Its file can’t come back in a change file yet: it stays in the copy.';
const words = (flags: readonly SuggestionFlag[], type: string) => flags.map((flag) => reviewFlagWords(flag, type));

for (const trusted of [false, true]) {
  const how = trusted ? 'trusted' : 'not trusted';

  describe(`what Wardrobe’s copy may change in its folder (${how})`, () => {
    it('applies each change its row allows: a subfolder, a rename, sharing within the department, a link, a file filed, a trash, its root’s sharing', async () => {
      const { made, applied } = await bring(
        [
          [create(NEW_FOLDER, 'folder', 'WF', { name: 'Swatches' })],
          [await update('WF', { name: 'Fittings day 1' }, { name: 'Fittings' })],
          [await update('WF', { sharing: 'sensitive', sharing_departments: ['wardrobe'] }, { sharing: null, sharing_departments: null })],
          [create(NEW_LINK, 'media', projectId, { kind: 'link', url: 'https://example.com/mood', title: 'Mood', folder_id: 'WF' })],
          [await update('wlink', { title: 'Swatch board', folder_id: 'WL' }, { title: 'Swatches', folder_id: 'WF' })],
          [await trash('WO')],
          [await update('W', { sharing: 'sensitive', sharing_departments: ['wardrobe'] }, { sharing: null, sharing_departments: null })],
        ],
        trusted,
      );
      expect(made).toHaveLength(7);
      for (const s of made) expect(s.props.scope, textOf(s.props.target_id)).toBe('department:wardrobe');
      if (trusted) expect(applied).toBe(7);
      else {
        for (const s of made) {
          const review = await reviewOf(s.id);
          expect(review.canApply, `${textOf(s.props.target_id)}: ${words(review.flags, textOf(s.props.target_type)).join(' ')}`).toBe(true);
          expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(true);
        }
      }
      const now = await records();
      expect(now[NEW_FOLDER]).toMatchObject({ type: 'folder', parentId: 'WF', props: { name: 'Swatches' } });
      expect(now.WF?.props).toMatchObject({ name: 'Fittings day 1', sharing: 'sensitive', sharing_departments: ['wardrobe'] });
      expect(now[NEW_LINK]).toMatchObject({ type: 'media', parentId: projectId, props: { kind: 'link', url: 'https://example.com/mood', title: 'Mood', folder_id: 'WF' } });
      expect(now.wlink?.props).toMatchObject({ title: 'Swatch board', folder_id: 'WL' });
      // The folder's Trash takes what it holds with it, as the Assets tile's Delete does.
      expect(now.WO?.trashedAt).not.toBeNull();
      expect(now.spare?.trashedAt).not.toBeNull();
      expect(now.W?.props).toMatchObject({ sharing: 'sensitive', sharing_departments: ['wardrobe'] });
    });

    it('refuses its root renamed, trashed or made, another department’s tree, the kept script, and a file’s path, hash, size and type, applying none', async () => {
      const before = await projectRecords();
      const { made, applied } = await bring(
        [
          [await update('W', { name: 'Costumes' }, { name: null })],
          [await trash('W')],
          [create(NEW_ROOT, 'folder', projectId, { name: 'Wardrobe 2', department: 'wardrobe' })],
          [await update('CF', { name: 'Glass' }, { name: 'Lenses' })],
          [create(CAM_LINK, 'media', projectId, { kind: 'link', url: 'https://example.com/glass', title: 'Glass', folder_id: 'CF' })],
          [await update('script', { source_name: 'Draft.fountain' }, { source_name: 'Harbor Lights.fountain' })],
          [await update('wpdf', { source_path: 'Fittings.pdf' }, {})],
          [await update('wpdf', { file: 'b2'.repeat(32) }, { file: HASH })],
          [await update('wpdf', { byte_size: 20 }, { byte_size: 10 })],
          [await update('wpdf', { mime: 'application/pdf' }, {})],
        ],
        trusted,
      );
      expect(applied).toBe(0);
      expect(made).toHaveLength(10);
      for (const s of made) expect((await reviewOf(s.id)).canApply, textOf(s.props.target_id)).toBe(false);
      const flagsOf = async (index: number) => (await reviewOf(made[index]?.id ?? '')).flags;
      expect(await flagsOf(0)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'name' });
      // The root's Trash would take the kept script filed in it, which is no department's: held back whole, with the
      // folder trash's words (the root's own refusal is read below, in the moves' cases).
      expect(made[1]?.props.scope).toBe('outside');
      expect(words(await flagsOf(1), 'folder')).toContain(UNSEEN);
      // A root made by a copy, another department's folder or file, the kept script: read under no row of the copy's.
      for (const index of [2, 3, 4, 5]) expect(made[index]?.props.scope, String(index)).toBe('outside');
      // A path is a prop no copy holds (D.1 never sends one), so it comes in outside; the rest are no field of the row.
      expect(made[6]?.props.scope).toBe('outside');
      expect(await flagsOf(7)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'file' });
      expect(await flagsOf(8)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'byte_size' });
      expect(await flagsOf(9)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'mime' });
      expect(await projectRecords()).toEqual(before);
    });

    it('never changes what an existing file is: its kind only on a create, and an address or a title only on a link', async () => {
      const before = await projectRecords();
      const { made, applied } = await bring(
        [
          [await update('wpdf', { kind: 'link' }, { kind: 'pdf' })],
          [await update('wpdf', { kind: 'link', url: 'https://example.com/fittings' }, { kind: 'pdf' })],
          [await update('wpdf', { url: 'https://example.com/fittings' }, {})],
          [await update('wpdf', { title: 'Fittings' }, {})],
          [await update('wlink', { kind: 'pdf' }, { kind: 'link' })],
        ],
        trusted,
      );
      expect(applied).toBe(0);
      expect(made).toHaveLength(5);
      for (const s of made) expect(s.props.scope, textOf(s.props.target_id)).toBe('department:wardrobe');
      const flagsOf = async (index: number) => (await reviewOf(made[index]?.id ?? '')).flags;
      // A pdf turned into a link, alone or with an address: `kind` is given on a create only.
      expect(await flagsOf(0)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'kind' });
      expect(await flagsOf(1)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'kind' });
      // An address or a title set on a pdf.
      expect(await flagsOf(2)).toContainEqual({ kind: 'invalid', field: 'url', problem: 'choice' });
      expect(await flagsOf(3)).toContainEqual({ kind: 'invalid', field: 'title', problem: 'choice' });
      // Nor is a link made into a pdf.
      expect(await flagsOf(4)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'kind' });
      for (const s of made) expect((await reviewOf(s.id)).canApply, textOf(s.props.target_id)).toBe(false);
      expect(await projectRecords()).toEqual(before);
    });

    it('makes a file only as a link: a create of another kind never makes one', async () => {
      const { made, applied } = await bring([[create(NEW_LINK, 'media', projectId, { kind: 'script', source_name: 'Draft.fountain', folder_id: 'WF' })]], trusted);
      expect(applied).toBe(0);
      expect((await reviewOf(made[0]?.id ?? '')).canApply).toBe(false);
      expect((await records())[NEW_LINK]).toBeUndefined();
    });

    it('refuses sharing more widely: by its sharing, by a move into a wider folder, out of a Sensitive one, and by its root’s sharing', async () => {
      const before = await projectRecords();
      const { made, applied } = await bring(
        [
          [await update('WF', { sharing: 'everybody' }, { sharing: null })],
          [await update('wlink', { folder_id: 'WE' }, { folder_id: 'WF' })],
          [await update('leadopen', { folder_id: 'WF' }, { folder_id: 'WL' })],
          [await update('W', { sharing: 'everybody' }, { sharing: null })],
        ],
        trusted,
      );
      expect(applied).toBe(0);
      for (const s of made) {
        const review = await reviewOf(s.id);
        expect(review.canApply).toBe(false);
        expect(words(review.flags, textOf(s.props.target_type)), textOf(s.props.target_id)).toContain(WIDER);
      }
      expect(await projectRecords()).toEqual(before);
    });

    it('lets the copy share what it made itself more widely', async () => {
      const { made, applied } = await bring(
        [[create(NEW_FOLDER, 'folder', 'WF', { name: 'Open' })], [await update('WF', { name: 'Fittings' }, { name: 'Fittings' })], [{ kind: 'update', target: { id: NEW_FOLDER, type: 'folder', label: '', updated_at: at }, data: { props: { sharing: 'everybody' }, before: { sharing: null } } }]],
        trusted,
      );
      const [makes, , shares] = made;
      if (trusted) expect(applied).toBeGreaterThanOrEqual(2);
      else {
        expect((await applySuggestion(project.file, projectId, makes?.id ?? '')).applied).toBe(true);
        expect((await reviewOf(shares?.id ?? '')).canApply).toBe(true);
        expect((await applySuggestion(project.file, projectId, shares?.id ?? '')).applied).toBe(true);
      }
      expect((await records())[NEW_FOLDER]?.props.sharing).toBe('everybody');
    });

    it('holds back a folder’s trash while it holds a file the copy never held, with the draft’s words', async () => {
      const before = await projectRecords();
      // Old holds a file Sensitive for direction alone: never in Wardrobe's copy.
      const { made, applied } = await bring([[await trash('WT')]], trusted);
      expect(applied).toBe(0);
      const review = await reviewOf(made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      expect(words(review.flags, 'folder')).toContain(UNSEEN);
      expect(await projectRecords()).toEqual(before);
    });

    it('refuses a stored file made in the copy, with its words, and makes none', async () => {
      const { made, applied } = await bring([[create(NEW_PDF, 'media', projectId, { kind: 'pdf', source_name: 'Notes.pdf', folder_id: 'WF' })]], trusted);
      expect(applied).toBe(0);
      expect(made[0]?.props.scope).toBe('department:wardrobe');
      const review = await reviewOf(made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      expect(words(review.flags, 'media')).toContain(STORED);
      expect((await records())[NEW_PDF]).toBeUndefined();
    });
  });
}

describe('a folder’s trash, as the project changes around it', () => {
  it('holds it back once something is put in the folder after the change came in', async () => {
    const { made } = await bring([[await trash('WO')]]);
    const id = made[0]?.id ?? '';
    expect((await reviewOf(id)).canApply).toBe(true);
    // The project files a new link in Spare after the change came in.
    await apply(project.file, [{ kind: 'create', record: { id: 'late', type: 'media', parentId: projectId, sortKey: 'z', props: { kind: 'link', url: 'https://example.com/late', title: 'Late', folder_id: 'WO' } } }]);
    const review = await reviewOf(id);
    expect(review.canApply).toBe(false);
    expect(words(review.flags, 'folder')).toContain(UNSEEN);
    expect((await applySuggestion(project.file, projectId, id)).applied).toBe(false);
    expect((await records()).WO?.trashedAt).toBeNull();
  });

  it('refuses it when something was put in the folder after the copy was made, before it came in', async () => {
    await apply(project.file, [{ kind: 'create', record: { id: 'late', type: 'media', parentId: projectId, sortKey: 'z', props: { kind: 'link', url: 'https://example.com/late', title: 'Late', folder_id: 'WO' } } }]);
    for (const trusted of [false, true]) {
      const { made, applied } = await bring([[await trash('WO')]], trusted);
      expect(applied).toBe(0);
      expect(made[0]?.props.scope).toBe('outside');
      const review = await reviewOf(made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      // Only History shows the file came after the copy: the records alone can't, so the words are outside the scope's.
      expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
    }
    expect((await records()).WO?.trashedAt).toBeNull();
  });
});

describe('a folder’s move, checked again at Apply against the project as it is then', () => {
  const WARDROBE: ScopeRow = DEPARTMENT_ROWS['department:wardrobe'] ?? { id: '', label: 'suggestionScope.assistant', types: {} };
  const move = (recs: Records, id: string, parentId: string, copyMade: ReadonlySet<string> = new Set()) =>
    proposedChange(recs, projectId, { kind: 'reorder', targetId: id, targetType: 'folder', targetUpdatedAt: recs[id]?.updatedAt ?? null, data: { kind: 'reorder', parentId, afterId: null }, copyMade }, WARDROBE);

  it('is in the row: a folder of its tree moves within it, as the Assets tile moves one', async () => {
    expect(scopeType(WARDROBE, 'folder')?.kinds).toContain('reorder');
    const recs = await records();
    const done = move(recs, 'WO', 'WX');
    expect(done.flags).toEqual([]);
    expect(done.writes).toEqual(moveFolder(recs, projectId, 'WO', 'WX'));
  });

  it('refuses a loop the project made since: the destination moved into the folder', async () => {
    expect(move(await records(), 'WO', 'WX').flags).toEqual([]);
    await apply(project.file, moveFolder(await records(), projectId, 'WX', 'WO'));
    const done = move(await records(), 'WO', 'WX');
    expect(done.writes).toEqual([]);
    expect(done.flags).toContainEqual({ kind: 'cant_apply', why: 'into_itself' });
    expect(words(done.flags, 'folder')).toContain('Can’t be applied: a folder can’t go into itself or into a folder below it.');
  });

  it('refuses a move past 32 deep once the project deepened the moved tree since', async () => {
    // A chain under Wardrobe's root 30 deep (the root counts 1, so its last folder is 31 deep), and Racks with one
    // folder in it: moved under the 30th, its tree ends at 32.
    const chain: string[] = [];
    let parent = 'W';
    for (let i = 1; i <= 29; i += 1) {
      const id = `D${String(i)}`;
      await apply(project.file, newFolder(await records(), projectId, parent, `Level ${String(i)}`, id));
      chain.push(id);
      parent = id;
    }
    await apply(project.file, newFolder(await records(), projectId, 'WX', 'Inner', 'WF1'));
    const last = chain.at(-1) ?? '';
    expect(move(await records(), 'WX', last).flags).toEqual([]);
    await apply(project.file, newFolder(await records(), projectId, 'WF1', 'Innermost', 'WF2'));
    const done = move(await records(), 'WX', last);
    expect(done.writes).toEqual([]);
    expect(done.flags).toContainEqual({ kind: 'cant_apply', why: 'too_deep' });
  });

  it('refuses its root moved, another department’s folder, and a move that shares more widely, but for what the copy made', async () => {
    const recs = await records();
    expect(move(recs, 'W', 'WF').flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
    // Nor is its root trashed, whatever it holds.
    const trashRoot = proposedChange(recs, projectId, { kind: 'trash', targetId: 'W', targetType: 'folder', targetUpdatedAt: recs.W?.updatedAt ?? null, data: { kind: 'trash' } }, WARDROBE);
    expect(trashRoot.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
    expect(trashRoot.writes).toEqual([]);
    expect(move(recs, 'CF', 'WX').flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
    expect(move(recs, 'WO', 'CF').flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
    expect(move(recs, 'WO', 'WE').flags).toContainEqual({ kind: 'outside_scope', what: 'wider', name: 'folder' });
    // An empty folder the copy made may go to everybody; one holding the project's files may not, made or not.
    expect(move(recs, 'WX', 'WE').flags).toContainEqual({ kind: 'outside_scope', what: 'wider', name: 'folder' });
    expect(move(recs, 'WX', 'WE', new Set(['WX'])).flags).toEqual([]);
    expect(move(recs, 'WO', 'WE', new Set(['WO'])).flags).toContainEqual({ kind: 'outside_scope', what: 'wider', name: 'folder' });
  });

  it('reads a copy’s move kept as a suggestion the same way, refused once the project made it a loop', async () => {
    const recs = await records();
    const id = 'aa000000-0000-4000-8000-000000000001';
    const props: Record<string, JsonValue> = {
      kind: 'reorder',
      target_id: 'WO',
      target_type: 'folder',
      target_label: 'Spare',
      target_updated_at: recs.WO?.updatedAt ?? at,
      data: { parent_id: 'WX', after_id: null },
      status: 'pending',
      source: 'copy',
      scope: 'department:wardrobe',
      copy_id: COPY,
      copy_group: group(9),
      change_file_id: '9e0f3c52-5a0e-4c47-9a7e-0000000000ff',
      author: { name: 'Robin Vale', role: '' },
      suggested_at: at,
    };
    await apply(project.file, [{ kind: 'create', record: { id, type: 'suggestion', parentId: projectId, sortKey: 'zz', props } }]);
    expect((await reviewOf(id)).canApply).toBe(true);
    await apply(project.file, moveFolder(await records(), projectId, 'WX', 'WO'));
    expect((await reviewOf(id)).flags).toContainEqual({ kind: 'cant_apply', why: 'into_itself' });
    expect((await applySuggestion(project.file, projectId, id)).applied).toBe(false);
    expect((await records()).WO?.parentId).toBe('W');
  });

  it('refuses Fittings, which holds the kept script and a PDF in the Trash, with the Trash words winning (version 3)', async () => {
    const recs = await records();
    const TRASH_BELOW = 'Something in this folder is in the Trash, so this move from a copy can’t be applied.';
    for (const to of ['WX', 'CF', 'WE']) {
      const done = move(recs, 'WF', to);
      expect(done.flags, to).toEqual([{ kind: 'outside_scope', what: 'trash_below', name: 'folder' }]);
      expect(done.writes).toEqual([]);
      expect(words(done.flags, 'folder')).toEqual([TRASH_BELOW]);
    }
    // Kept as suggestions, under the row and outside it: the same words, read again from the records.
    const suggestion = (id: string, scope: string, n: number): Change => ({
      kind: 'create',
      record: {
        id,
        type: 'suggestion',
        parentId: projectId,
        sortKey: `zz${String(n)}`,
        props: {
          kind: 'reorder',
          target_id: 'WF',
          target_type: 'folder',
          target_label: 'Fittings',
          target_updated_at: recs.WF?.updatedAt ?? at,
          data: { parent_id: 'WX', after_id: null },
          status: 'pending',
          source: 'copy',
          scope,
          copy_id: COPY,
          copy_group: group(90 + n),
          change_file_id: '9e0f3c52-5a0e-4c47-9a7e-0000000000fe',
          author: { name: 'Robin Vale', role: '' },
          suggested_at: at,
        },
      },
    });
    const inRow = 'aa000000-0000-4000-8000-000000000002';
    const outside = 'aa000000-0000-4000-8000-000000000003';
    await apply(project.file, [suggestion(inRow, 'department:wardrobe', 1), suggestion(outside, 'outside', 2)]);
    for (const id of [inRow, outside]) {
      const review = await reviewOf(id);
      expect(review.canApply).toBe(false);
      expect(words(review.flags, 'folder')).toEqual([TRASH_BELOW]);
    }
    // Once the PDF is restored, the script still keeps it outside: the general words for outside the scope.
    await apply(project.file, [{ kind: 'restore', id: OLD_PDF }]);
    expect((await reviewOf(outside)).flags).toEqual([{ kind: 'outside_scope', what: 'field', name: 'scope' }]);
    expect((await reviewOf(inRow)).flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
    expect((await records()).WF?.parentId).toBe('W');
  });
});

// The break-it review of D.7 part 2b: what the copy made itself (H1), a restore (M1), sharing changed since the copy (M2),
// a folder named where it went only as a path (M4), and a file the copy no longer gets (L3). Each through a signed file,
// untrusted and trusted.
for (const trusted of [false, true]) {
  const how = trusted ? 'trusted' : 'not trusted';

  /** Each of a file's suggestions in turn, applied by a person when not trusted: how many applied. */
  async function applyEach(made: SbdRecord[], upTo: number): Promise<void> {
    if (trusted) return;
    for (const s of made.slice(0, upTo)) expect((await applySuggestion(project.file, projectId, s.id)).applied, textOf(s.props.target_id)).toBe(true);
  }

  describe(`the review of D.7 part 2b (${how})`, () => {
    it('H1: makes a folder, files a held link in it, then refuses sharing the folder with everybody', async () => {
      const { made, applied } = await bring(
        [
          [create(NEW_N, 'folder', 'WF', { name: 'Looks' })],
          [await update('wlink', { folder_id: NEW_N }, { folder_id: 'WF' })],
          [{ kind: 'update', target: { id: NEW_N, type: 'folder', label: '', updated_at: at }, data: { props: { sharing: 'everybody' }, before: { sharing: null } } }],
        ],
        trusted,
      );
      if (trusted) expect(applied).toBe(2);
      await applyEach(made, 2);
      const review = await reviewOf(made[2]?.id ?? '');
      expect(review.canApply).toBe(false);
      expect(words(review.flags, 'folder')).toContain(WIDER);
      const now = await records();
      expect(now.wlink?.props.folder_id).toBe(NEW_N);
      expect(now[NEW_N]?.props.sharing).toBeUndefined();
    });

    it('H1: refuses widening a folder the copy made once the project filed its own document in it', async () => {
      const first = await bring([[create(NEW_N, 'folder', 'WF', { name: 'Looks' })]], trusted);
      await applyEach(first.made, 1);
      await apply(project.file, [{ kind: 'create', record: { id: 'office-doc', type: 'media', parentId: projectId, sortKey: 'zz', props: { kind: 'link', url: 'https://example.com/office', title: 'Office', folder_id: NEW_N } } }]);
      const before = await projectRecords();
      const second = await bring([[{ kind: 'update', target: { id: NEW_N, type: 'folder', label: '', updated_at: at }, data: { props: { sharing: 'everybody' }, before: { sharing: null } } }]], trusted);
      expect(second.applied).toBe(0);
      const review = await reviewOf(second.made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      expect(words(review.flags, 'folder')).toContain(WIDER);
      expect(await projectRecords()).toEqual(before);
    });

    it('H1: refuses widening a link the copy made once the project narrowed it', async () => {
      const first = await bring([[create(NEW_N_LINK, 'media', projectId, { kind: 'link', url: 'https://example.com/looks', title: 'Looks', folder_id: 'WF', sharing: 'everybody' })]], trusted);
      await applyEach(first.made, 1);
      expect((await records())[NEW_N_LINK]?.props.sharing).toBe('everybody');
      await apply(project.file, [{ kind: 'update', id: NEW_N_LINK, set: { sharing: 'department' } }]);
      const before = await projectRecords();
      const second = await bring([[{ kind: 'update', target: { id: NEW_N_LINK, type: 'media', label: '', updated_at: at }, data: { props: { sharing: 'everybody' }, before: { sharing: 'everybody' } } }]], trusted);
      expect(second.applied).toBe(0);
      expect((await reviewOf(second.made[0]?.id ?? '')).canApply).toBe(false);
      expect(await projectRecords()).toEqual(before);
    });

    it('M1: refuses a create that would bring a trashed PDF back as a link for everybody, and changes nothing', async () => {
      const before = await projectRecords();
      const { made, applied } = await bring([[create(OLD_PDF, 'media', projectId, { kind: 'link', url: 'https://example.com/x', title: 'Fittings', folder_id: 'WF', sharing: 'everybody' })]], trusted);
      expect(applied).toBe(0);
      expect((await reviewOf(made[0]?.id ?? '')).canApply).toBe(false);
      expect(await projectRecords()).toEqual(before);
      // Read under Wardrobe's row whatever the bring-in said: outside the scope, as the row offers no restore.
      const recs = await records();
      const row = DEPARTMENT_ROWS['department:wardrobe'];
      if (!row) throw new Error('No row.');
      const done = proposedChange(
        recs,
        projectId,
        { kind: 'create', targetId: null, targetType: 'media', targetUpdatedAt: null, createId: OLD_PDF, madeInCopy: false, data: { kind: 'create', type: 'media', parentId: projectId, afterId: null, props: new Map<string, JsonValue>([['kind', 'link'], ['url', 'https://example.com/x'], ['folder_id', 'WF'], ['sharing', 'everybody']]) } },
        row,
      );
      expect(done.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'media' });
      expect(done.writes).toEqual([]);
    });

    it('M2: holds back a parent’s trash once a Sensitive subfolder was re-shared since the copy was made', async () => {
      await apply(project.file, [{ kind: 'update', id: 'WPS', unset: ['sharing', 'sharing_departments'] }]);
      const before = await projectRecords();
      const { made, applied } = await bring([[await trash('WP')]], trusted);
      expect(applied).toBe(0);
      expect(made[0]?.props.scope).toBe('outside');
      const review = await reviewOf(made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      // Re-shared before it came in: only History shows it, so the words are outside the scope's.
      expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
      expect(await projectRecords()).toEqual(before);
    });

    it('says the folder trash’s words for one kept outside when the records show it: a file another department’s alone, filed in it since', async () => {
      // The Director's file moved by the project from Old into Spare after the copy was made: Spare's trash comes in
      // outside (moved since), and the records show why (Wardrobe's copy doesn't get that file).
      await apply(project.file, [{ kind: 'update', id: 'secret', set: { folder_id: 'WO' } }]);
      const { made, applied } = await bring([[await trash('WO')]], trusted);
      expect(applied).toBe(0);
      expect(made[0]?.props.scope).toBe('outside');
      // Round 2, L4: until the records show Wardrobe is one of this copy's departments, the words are outside the scope's.
      const first = await reviewOf(made[0]?.id ?? '');
      expect(first.canApply).toBe(false);
      expect(first.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
      expect(words(first.flags, 'folder')).not.toContain(UNSEEN);
      // A change of this copy that came in under Wardrobe's row: Spare is one of its departments' folders.
      await bring([[await update('wlink', { title: 'Swatch wall' }, { title: 'Swatches' })]]);
      const before = await projectRecords();
      const review = await reviewOf(made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      expect(words(review.flags, 'folder')).toContain(UNSEEN);
      expect(review.flags).not.toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
      expect((await applySuggestion(project.file, projectId, made[0]?.id ?? '')).applied).toBe(false);
      expect(await projectRecords()).toEqual(before);
    });

    it('refuses any change to a file on a holder chain the reading can’t tell, or to a folder above it (M5 limit)', async () => {
      // A hand-made odd chain: a link held by a gear item, filed in Fittings.
      await apply(project.file, [
        { kind: 'create', record: { id: 'kit', type: 'gear_item', parentId: projectId, sortKey: 'k', props: { name: 'Steamer', department: 'wardrobe', quantity: 1, source: 'owned' } } },
        { kind: 'create', record: { id: 'odd', type: 'media', parentId: 'kit', sortKey: 'o', props: { kind: 'link', url: 'https://example.com/odd', title: 'Odd', folder_id: 'WF' } } },
      ]);
      const before = await projectRecords();
      const { made, applied } = await bring(
        [[await update('WF', { name: 'Fittings 2' }, { name: 'Fittings' })], [await update('W', { sharing: 'sensitive', sharing_departments: ['wardrobe'] }, { sharing: null, sharing_departments: null })], [await trash('WF')]],
        trusted,
      );
      expect(applied).toBe(0);
      for (const s of made) expect((await reviewOf(s.id)).canApply, textOf(s.props.target_id)).toBe(false);
      expect((await reviewOf(made[0]?.id ?? '')).flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
      expect((await reviewOf(made[1]?.id ?? '')).flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
      expect(await projectRecords()).toEqual(before);
      // The file itself, read under Wardrobe's row: outside, as is sharing it from where it is.
      const recs = await records();
      const row = DEPARTMENT_ROWS['department:wardrobe'];
      const odd = recs.odd;
      if (!row || !odd) throw new Error('No row or file.');
      const done = proposedChange(recs, projectId, { kind: 'update', targetId: 'odd', targetType: 'media', targetUpdatedAt: odd.updatedAt, data: { kind: 'update', props: new Map([['title', 'Odder']]), before: new Map([['title', 'Odd']]) } }, row);
      expect(done.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'media' });
      expect(done.writes).toEqual([]);
      expect(sharesWider(recs, projectId, odd, odd)).toBe(true);
    });

    it('M4: refuses naming for everybody a folder that went to the others only as the path to an Everybody file', async () => {
      // Fittings' other file keeps My department as its own value, so only the folder's own reading changes: from the
      // path to the Everybody file, unnamed, to its name.
      await apply(project.file, [
        { kind: 'update', id: 'wlink', set: { sharing: 'everybody' } },
        { kind: 'update', id: 'wpdf', set: { sharing: 'department' } },
      ]);
      const recs = await records();
      const camera = subtreeReach(recs, projectId, recs.WF as SbdRecord).get('camera');
      expect(camera?.get('WF')).toBe('path');
      expect(subtreeReach(recs, projectId, { ...(recs.WF as SbdRecord), props: { ...recs.WF?.props, sharing: 'everybody' } }).get('camera')).toEqual(new Map([['wlink', 'file'], ['WF', 'named']]));
      const before = await projectRecords();
      const { made, applied } = await bring([[await update('WF', { sharing: 'everybody' }, { sharing: null })]], trusted);
      expect(applied).toBe(0);
      expect(words((await reviewOf(made[0]?.id ?? '')).flags, 'folder')).toContain(WIDER);
      expect(await projectRecords()).toEqual(before);
    });

    it('M4: refuses a root shared with everybody while every folder below it carries a value of its own', async () => {
      await apply(
        project.file,
        ['WF', 'WT', 'WO', 'WX', 'WP'].map((id): Change => ({ kind: 'update', id, set: { sharing: 'department' } })),
      );
      const before = await projectRecords();
      const { made, applied } = await bring([[await update('W', { sharing: 'everybody' }, { sharing: null })]], trusted);
      expect(applied).toBe(0);
      const review = await reviewOf(made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      expect(words(review.flags, 'folder')).toContain(WIDER);
      expect(await projectRecords()).toEqual(before);
    });

    it('L3: applies a change to a file only while Wardrobe’s copy still gets it', async () => {
      // The Director's file in Old: never in Wardrobe's copy.
      const before = await projectRecords();
      const first = await bring([[await update('secret', { title: 'Notes' }, { title: 'Director' })], [await trash('secret')]], trusted);
      expect(first.applied).toBe(0);
      for (const s of first.made) {
        const review = await reviewOf(s.id);
        expect(review.canApply).toBe(false);
        expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'media' });
      }
      expect(await projectRecords()).toEqual(before);
      // A file the copy got, made Sensitive for Direction by the project after the change came in: held back at Apply.
      if (!trusted) {
        const second = await bring([[await update('wlink', { title: 'Swatch wall' }, { title: 'Swatches' })]]);
        expect((await reviewOf(second.made[0]?.id ?? '')).canApply).toBe(true);
        await apply(project.file, [{ kind: 'update', id: 'wlink', set: { sharing: 'sensitive', sharing_departments: ['direction'] } }]);
        const review = await reviewOf(second.made[0]?.id ?? '');
        expect(review.canApply).toBe(false);
        expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'media' });
      }
    });
  });
}

describe('one review of a folder update', () => {
  it('works out no copy’s contents (M5)', async () => {
    const { made } = await bring([[await update('WF', { sharing: 'everybody' }, { sharing: null })]]);
    const recs = await records();
    const was = copyContentsMade();
    const review = reviewSuggestion(recs, projectId, made[0]?.id ?? '');
    expect(review?.canApply).toBe(false);
    expect(copyContentsMade()).toBe(was);
  });
});

// The second round of the review of D.7 part 2b: a folder's trash after the copy's own changes (M-a), the copy's own
// applied changes are no move (M-b), a folder the copy no longer gets (L1), a folder made under an id already in use (L2).
const NEW_SPARE_LINK = '0a1b0000-0000-4000-8000-0000000000f9';
const GHOST = '0a1b0000-0000-4000-8000-0000000000fa';

for (const trusted of [false, true]) {
  const how = trusted ? 'trusted' : 'not trusted';

  /** A file's changes applied in turn: by a person when not trusted, else by the bring-in itself. */
  async function settle(made: SbdRecord[], applied: number): Promise<void> {
    if (trusted) {
      expect(applied).toBe(made.length);
      return;
    }
    for (const s of made) {
      const review = await reviewOf(s.id);
      expect(review.canApply, `${textOf(s.props.target_id)}: ${words(review.flags, textOf(s.props.target_type)).join(' ')}`).toBe(true);
      expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(true);
    }
  }

  describe(`the review of D.7 part 2b, round 2 (${how})`, () => {
    for (const [what, first] of [
      ['retitles a link in Spare', async () => update('spare', { title: 'Spare racks' }, { title: 'Spare' })],
      ['renames a folder in Spare', async () => update('WOS', { name: 'Hangers 2' }, { name: 'Hangers' })],
      ['adds a link to Spare', () => Promise.resolve(create(NEW_SPARE_LINK, 'media', projectId, { kind: 'link', url: 'https://example.com/racks', title: 'Racks', folder_id: 'WO' }))],
    ] as const) {
      it(`M-a: ${what}, then trashes Spare: the copy's own change is one it has seen`, async () => {
        const { made, applied } = await bring([[await first()], [await trash('WO')]], trusted);
        expect(made).toHaveLength(2);
        if (trusted && what === 'renames a folder in Spare') {
          // D.5b's own rule: a trash of what holds something this file's applied changes wrote waits for a person, who
          // can then apply it.
          expect(applied).toBe(1);
          expect((await reviewOf(made[1]?.id ?? '')).canApply).toBe(true);
          expect((await applySuggestion(project.file, projectId, made[1]?.id ?? '')).applied).toBe(true);
        } else await settle(made, applied);
        expect((await records()).WO?.trashedAt).not.toBeNull();
      });
    }

    for (const [what, first, then] of [
      ['files wlink in Leads, then retitles it', async () => [[await update('wlink', { folder_id: 'WL' }, { folder_id: 'WF' })]], async () => update('wlink', { title: 'Lead swatches' }, { title: 'Swatches' })],
      ['narrows Fittings, then retitles a link in it', async () => [[await update('WF', { sharing: 'sensitive', sharing_departments: ['wardrobe'] }, { sharing: null, sharing_departments: null })]], async () => update('wlink', { title: 'Narrow swatches' }, { title: 'Swatches' })],
      [
        'makes a folder and re-shares it, then renames it',
        () => Promise.resolve([[create(NEW_N, 'folder', 'WF', { name: 'Looks' })], [{ kind: 'update', target: { id: NEW_N, type: 'folder', label: '', updated_at: at }, data: { props: { sharing: 'sensitive', sharing_departments: ['wardrobe'] }, before: { sharing: null, sharing_departments: null } } }]]),
        async () => update(NEW_N, { name: 'Looks 2' }, { name: 'Looks' }),
      ],
    ] as const) {
      it(`M-b: ${what}: the later change comes in under Wardrobe's row`, async () => {
        const one = await bring(await first(), trusted);
        await settle(one.made, one.applied);
        const two = await bring([[await then()]], trusted);
        expect(two.made[0]?.props.scope).toBe('department:wardrobe');
        await settle(two.made, two.applied);
      });
    }

    it('M-b: the project’s own edit, or another copy’s applied change, still counts as a move', async () => {
      // The project files wlink in Leads itself: the copy's retitle comes in outside.
      await apply(project.file, [{ kind: 'update', id: 'wlink', set: { folder_id: 'WL' } }]);
      const mine = await bring([[await update('wlink', { title: 'Lead swatches' }, { title: 'Swatches' })]], trusted);
      expect(mine.made[0]?.props.scope).toBe('outside');
      // The other Wardrobe copy files the PDF in Leads, applied here: this copy's change to it comes in outside.
      const theirs = await bring([[await update('wpdf', { folder_id: 'WL' }, { folder_id: 'WF' })]], trusted, { copy: OTHER, key: OTHER_KEY });
      if (!trusted) expect((await applySuggestion(project.file, projectId, theirs.made[0]?.id ?? '')).applied).toBe(true);
      expect((await records()).wpdf?.props.folder_id).toBe('WL');
      const after = await bring([[await update('wpdf', { source_name: 'Fittings 2.pdf' }, { source_name: 'Fittings.pdf' })]], trusted);
      expect(after.made[0]?.props.scope).toBe('outside');
      expect(after.applied).toBe(0);
    });

    it('L1: refuses a rename or a trash of a Wardrobe folder Sensitive for Direction alone', async () => {
      const before = await projectRecords();
      const { made, applied } = await bring([[await update('WPS', { name: 'Notes' }, { name: 'Director notes' })], [await trash('WPS')]], trusted);
      expect(applied).toBe(0);
      for (const s of made) {
        const review = await reviewOf(s.id);
        expect(review.canApply).toBe(false);
        expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
      }
      expect(await projectRecords()).toEqual(before);
    });

    it('L2: refuses a folder made under an id a live file already names as its folder', async () => {
      await apply(project.file, [{ kind: 'create', record: { id: 'stray', type: 'media', parentId: projectId, sortKey: 'zz', props: { kind: 'link', url: 'https://example.com/stray', title: 'Stray', folder_id: GHOST } } }]);
      const before = await projectRecords();
      const { made, applied } = await bring([[create(GHOST, 'folder', 'WF', { name: 'Taken' })]], trusted);
      expect(applied).toBe(0);
      const review = await reviewOf(made[0]?.id ?? '');
      expect(review.canApply).toBe(false);
      expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
      expect(await projectRecords()).toEqual(before);
    });
  });
}

describe('a folder made under an id a live folder names as its parent (round 2, L2)', () => {
  it('is refused, read from the records as a hand-edited file holds them', async () => {
    const recs = await records();
    const orphan: SbdRecord = { ...(recs.WX as SbdRecord), id: 'orphan', parentId: GHOST };
    const odd: Records = { ...recs, orphan };
    const row = DEPARTMENT_ROWS['department:wardrobe'];
    if (!row) throw new Error('No row.');
    const done = proposedChange(
      odd,
      projectId,
      { kind: 'create', targetId: null, targetType: 'folder', targetUpdatedAt: null, createId: GHOST, madeInCopy: true, data: { kind: 'create', type: 'folder', parentId: 'WF', afterId: null, props: new Map<string, JsonValue>([['name', 'Taken']]) } },
      row,
    );
    expect(done.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
    expect(done.writes).toEqual([]);
  });
});

// The third round of the review of D.7 part 2b: "last written by this copy" isn't "seen" (M-a), read from History; and
// the lows: the copy's own groups read since a time, Restore and apply's History read with the copy, a Trash id in use.
describe('a folder trash after the project wrote below it, then the copy’s own change wrote the same file (round 3, M-a)', () => {
  for (const [what, link, title, foreign] of [
    ['moves a link of Fittings into Spare', 'wlink', 'Swatches', (): Change[] => [{ kind: 'update', id: 'wlink', set: { folder_id: 'WO' } }]],
    ['edits the address of a link in Spare', 'spare', 'Spare', (): Change[] => [{ kind: 'update', id: 'spare', set: { url: 'https://example.com/other' } }]],
  ] as const) {
    it(`not trusted: the project ${what}, the copy's retitle of it is applied, and the trash is refused`, async () => {
      const { made } = await bring([[await update(link, { title: `${title} 2` }, { title })], [await trash('WO')]]);
      await apply(project.file, foreign());
      // The retitle, applied by a person: the link's last write is now this copy's own.
      expect((await applySuggestion(project.file, projectId, made[0]?.id ?? '')).applied).toBe(true);
      const shown = await reviewOf(made[1]?.id ?? '');
      expect(shown.canApply).toBe(false);
      expect(words(shown.flags, 'folder')).toContain(UNSEEN);
      expect((await applySuggestion(project.file, projectId, made[1]?.id ?? '')).applied).toBe(false);
      const now = await records();
      expect(now.WO?.trashedAt).toBeNull();
      expect(now[link]?.trashedAt).toBeNull();
    });
  }

  it('trusted: the trash waits, the project edits a link in Spare, the copy retitles it (applied), and the trash is refused', async () => {
    // Renaming Hangers keeps Spare's trash for a person (D.5b): what holds what this file wrote waits.
    const first = await bring([[await update('WOS', { name: 'Hangers 2' }, { name: 'Hangers' })], [await trash('WO')]], true);
    expect(first.applied).toBe(1);
    await apply(project.file, [{ kind: 'update', id: 'spare', set: { url: 'https://example.com/other' } }]);
    const second = await bring([[await update('spare', { title: 'Spare racks' }, { title: 'Spare' })]], true);
    expect(second.applied).toBe(1);
    const trashId = first.made[1]?.id ?? '';
    const shown = await reviewOf(trashId);
    expect(shown.canApply).toBe(false);
    expect(words(shown.flags, 'folder')).toContain(UNSEEN);
    expect((await applySuggestion(project.file, projectId, trashId)).applied).toBe(false);
    expect((await records()).WO?.trashedAt).toBeNull();
  });

  it('with no History given, reads anything written since as unseen: failing closed', async () => {
    const { made } = await bring([[await update('spare', { title: 'Spare racks' }, { title: 'Spare' })], [await trash('WO')]]);
    expect((await applySuggestion(project.file, projectId, made[0]?.id ?? '')).applied).toBe(true);
    const plain = reviewSuggestion(await records(), projectId, made[1]?.id ?? '');
    expect(plain?.canApply).toBe(false);
    expect((await reviewOf(made[1]?.id ?? '')).canApply).toBe(true);
  });
});

describe('the lows of round 3', () => {
  it('reads this copy’s own applied groups only after the time asked, and none of another copy’s', async () => {
    const { made } = await bring([[await update('wlink', { folder_id: 'WL' }, { folder_id: 'WF' })]]);
    const madeAt = new Date(Date.parse((await records())[made[0]?.id ?? '']?.createdAt ?? at) - 1).toISOString();
    expect((await ownApplyGroups(project.file, COPY, madeAt)).size).toBe(0);
    expect((await applySuggestion(project.file, projectId, made[0]?.id ?? '')).applied).toBe(true);
    const groups = await ownApplyGroups(project.file, COPY, madeAt);
    expect(groups.size).toBe(1);
    expect((await ownApplyGroups(project.file, OTHER, madeAt)).size).toBe(0);
    const [newest] = (await log(project.file)).slice(-1);
    expect((await ownApplyGroups(project.file, COPY, newest?.timestamp ?? at)).size).toBe(0);
    // The bring-in reads it so: the link the copy filed is no move; one the project filed is.
    const since = await heldSince(project.file, madeAt, [], COPY);
    expect(since.moved.has('wlink')).toBe(false);
  });

  it('reads Restore and apply’s History with the copy: its own applied change is no move there either', async () => {
    const { made } = await bring([[await update('wlink', { folder_id: 'WL' }, { folder_id: 'WF' })]]);
    expect((await applySuggestion(project.file, projectId, made[0]?.id ?? '')).applied).toBe(true);
    const own = await readHeld(project.file, COPY);
    expect(own.since.moved.has('wlink')).toBe(false);
    await apply(project.file, [{ kind: 'update', id: 'wlink', set: { folder_id: 'WF' } }]);
    const after = await readHeld(project.file, COPY);
    expect(after.since.moved.has('wlink')).toBe(true);
  });

  it('refuses a folder made under an id a file in the Trash names as its folder', async () => {
    await apply(project.file, [{ kind: 'create', record: { id: 'binned', type: 'media', parentId: projectId, sortKey: 'zz', props: { kind: 'link', url: 'https://example.com/binned', title: 'Binned', folder_id: GHOST } } }]);
    await apply(project.file, [{ kind: 'trash', id: 'binned' }]);
    const { made } = await bring([[create(GHOST, 'folder', 'WF', { name: 'Taken' })]]);
    const review = await reviewOf(made[0]?.id ?? '');
    expect(review.canApply).toBe(false);
    expect(review.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'folder' });
  });
});
