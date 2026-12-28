import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import type { CopyChoice } from '../model/departmentCopy';
import type { Props, SbdRecord } from '../model/record';
import { folderHistoryAsk, reviewSuggestion } from '../model/suggestion';
import { folderHistorySince } from '../ops/copyHistory';
import { bringInAnyChangeFile } from '../ops/copyBringIn';
import { fileToFolder, moveFolder, newFolder, openDepartmentFolder, renameFolder, trashFolder } from '../ops/folderEdits';
import { apply, loadRecords, setCopyTrust, undo, type Change } from '../ops/ops';
import { applySuggestion } from '../ops/suggestions';
import { readCopyMeta, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile } from './driver';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { copyChangeFile } from './sendChanges';
import { makeTestFolder, type TestFolder } from './testFolder';

// The signed round trip with folders and files (D.7 part 2b): in a Wardrobe copy of Harbor Lights, a folder made in
// Wardrobe's folder and renamed, a link made and filed in it, an existing folder renamed; Send my changes… writes the
// signed file (copyChanges), and the project brings it in (copyBringIn), each change then applied by a person, or in
// the bring-in for a trusted copy. A file stored in the copy stays there and is named; a folder's move goes as a version 3
// file's `reorder`. Made-up names: Harbor Lights, Mara Vale.

const at = () => new Date('2026-12-12T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const SKETCHES = '0a1b0000-0000-4000-8000-0000000000e1';
const MOOD = '0a1b0000-0000-4000-8000-0000000000e2';
const REEL = '0a1b0000-0000-4000-8000-0000000000e3';
const INNER = '0a1b0000-0000-4000-8000-0000000000e4';
const NAMELESS = '0a1b0000-0000-4000-8000-0000000000e5';
const MOVED_OUT = '0a1b0000-0000-4000-8000-0000000000e6';

let folder: TestFolder;
let project: Project;
let projectId: string;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const records = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
  // Wardrobe's folder, made in the project before the copy (as the Department copy… window makes it), and Fittings in it.
  await apply(project.file, openDepartmentFolder(records, projectId, 'wardrobe', { id: 'W' }), { now: at });
  const create = (id: string, type: SbdRecord['type'], props: Props, parentId: string): Change => ({ kind: 'create', record: { id, type, parentId, sortKey: id, props } });
  await apply(
    project.file,
    [
      create('WF', 'folder', { name: 'Fittings' }, 'W'),
      create('WO', 'folder', { name: 'Spare' }, 'W'),
      create('wlink', 'media', { kind: 'link', url: 'https://example.com/swatches', title: 'Swatches', folder_id: 'WF' }, projectId),
    ],
    { now: at },
  );
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const recordsOf = async (file: ProjectFile) => Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));
/** A prop read as text, for a message. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The copy's work: a folder made, renamed; a link made, then filed in it; Fittings renamed; a file stored; a move. */
async function workInCopy(path: string): Promise<{ text: string; storedFiles: readonly string[]; kept: number }> {
  const copy = await openProject(path, { driver: nodeDriver, backups: false });
  try {
    const edit = async (make: (records: Record<string, SbdRecord>) => Change[]) => {
      const changes = make(await recordsOf(copy.file));
      expect(changes.length).toBeGreaterThan(0);
      await apply(copy.file, changes);
    };
    await edit((r) => newFolder(r, projectId, 'W', 'Sketches', SKETCHES));
    await edit((r) => renameFolder(r, projectId, SKETCHES, 'Sketches day 2'));
    await edit(() => [{ kind: 'create', record: { id: MOOD, type: 'media', parentId: projectId, sortKey: 'm', props: { kind: 'link', url: 'https://example.com/mood', title: 'Mood' } } }]);
    await edit((r) => fileToFolder(r, projectId, MOOD, SKETCHES));
    await edit((r) => renameFolder(r, projectId, 'WF', 'Fittings day 1'));
    // A file kept beside the copy, filed in Wardrobe's folder: it can't come back, so it stays and is named.
    await edit(() => [{ kind: 'create', record: { id: REEL, type: 'media', parentId: projectId, sortKey: 'r', props: { kind: 'file', source_name: 'Fittings reel.mov', byte_size: 2_000_000_000, source_path: 'Fittings reel.mov' } } }]);
    await edit((r) => fileToFolder(r, projectId, REEL, SKETCHES));
    // One with no name, listed as "a file"; and one filed, then taken out of Wardrobe's folders: not listed (L2).
    await edit(() => [{ kind: 'create', record: { id: NAMELESS, type: 'media', parentId: projectId, sortKey: 's', props: { kind: 'file', source_name: '', byte_size: 2_000_000_000, source_path: 'x.mov' } } }]);
    await edit((r) => fileToFolder(r, projectId, NAMELESS, SKETCHES));
    await edit(() => [{ kind: 'create', record: { id: MOVED_OUT, type: 'media', parentId: projectId, sortKey: 't', props: { kind: 'file', source_name: 'Old reel.mov', byte_size: 2_000_000_000, source_path: 'Old reel.mov' } } }]);
    await edit((r) => fileToFolder(r, projectId, MOVED_OUT, SKETCHES));
    await edit((r) => fileToFolder(r, projectId, MOVED_OUT, null));
    // A folder made and moved: the make goes, the move stays in the copy.
    await edit((r) => newFolder(r, projectId, 'W', 'Inner', INNER));
    await edit((r) => moveFolder(r, projectId, INNER, SKETCHES));
    const entry = await readCopyMeta(copy.file);
    if (entry === null) throw new Error('Not a copy.');
    const sent = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
    if (sent.kind !== 'ready') throw new Error(`Not ready: ${sent.kind}`);
    return { text: sent.text, storedFiles: sent.storedFiles ?? [], kept: sent.kept };
  } finally {
    await copy.close();
  }
}

for (const trusted of [false, true]) {
  describe(`a Wardrobe copy’s folders and files, sent and brought in (${trusted ? 'trusted' : 'not trusted'})`, () => {
    it('brings its folder and link back, named and filed, and keeps its stored file and sends its move', async () => {
      const path = folder.path('Wardrobe copy.sbd');
      const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
      if (trusted) await setCopyTrust(project.file, meta.copy_id, true);
      const { text, storedFiles, kept } = await workInCopy(path);
      // Each stored file in Wardrobe's folders listed once by its name ('' for none), and not counted again (L2).
      expect(storedFiles).toEqual(['Fittings reel.mov', '']);
      // What stays in the copy otherwise: the three steps of the file taken out of Wardrobe's folders (the move is sent).
      expect(kept).toBe(3);
      expect((JSON.parse(text) as { version: unknown }).version).toBe(3);
      expect(text).not.toContain('Fittings reel.mov');

      const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(text), { author: 'Kevin' });
      if (!done.ok || done.version !== 2) throw new Error('Not brought in.');
      const made = (await loadRecords(project.file)).filter((r) => r.type === 'suggestion').sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
      for (const s of made) expect(s.props.scope, textOf(s.props.target_id)).toBe('department:wardrobe');
      // Trusted, the move of INNER stays pending: this same file made INNER first (as a trash would).
      if (trusted) expect(done.broughtIn.applied).toBe(made.length - 1);
      else {
        for (const s of made) {
          // A folder's move is read with History since it came in, as Apply reads it (folderHistorySince).
          const ask = folderHistoryAsk(await recordsOf(project.file), s.id);
          const history = ask === null ? undefined : await folderHistorySince(project.file, ask.copyId, ask.since);
          const review = reviewSuggestion(await recordsOf(project.file), projectId, s.id, undefined, 'full', history);
          expect(review?.canApply, textOf(s.props.target_id)).toBe(true);
          expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(true);
        }
      }
      const now = await recordsOf(project.file);
      expect(now[SKETCHES]).toMatchObject({ type: 'folder', parentId: 'W', props: { name: 'Sketches day 2' } });
      expect(now[MOOD]).toMatchObject({ type: 'media', props: { kind: 'link', url: 'https://example.com/mood', title: 'Mood', folder_id: SKETCHES } });
      expect(now.WF?.props.name).toBe('Fittings day 1');
      expect(now[REEL]).toBeUndefined();
      // Made in the project, and moved into Sketches by its sent move: applied by a person; trusted, pending still.
      expect(now[INNER]).toMatchObject({ type: 'folder', parentId: trusted ? 'W' : SKETCHES, props: { name: 'Inner' } });
      const move = made.find((s) => s.props.kind === 'reorder');
      expect(now[move?.id ?? '']?.props).toMatchObject({ target_id: INNER, scope: 'department:wardrobe', status: trusted ? 'pending' : 'approved' });
    });
  });
}

// Send, undo, send (D.7 review, M3): a folder's rename and a folder's trash taken back in the copy after a send come back
// withdrawn in the project, applied or pending.
for (const trusted of [false, true]) {
  describe(`a folder’s step undone in the copy after it was sent (${trusted ? 'trusted' : 'not trusted'})`, () => {
    for (const [what, make] of [
      ['a rename', (r: Record<string, SbdRecord>) => renameFolder(r, projectId, 'WF', 'Fittings day 1')],
      ['a trash', (r: Record<string, SbdRecord>) => trashFolder(r, projectId, 'WO')],
    ] as const) {
      it(`withdraws ${what}`, async () => {
        const path = folder.path('Wardrobe copy.sbd');
        const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
        if (trusted) await setCopyTrust(project.file, meta.copy_id, true);
        const copy = await openProject(path, { driver: nodeDriver, backups: false });
        const send = async (): Promise<string> => {
          const entry = await readCopyMeta(copy.file);
          if (entry === null) throw new Error('Not a copy.');
          const sent = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
          if (sent.kind !== 'ready') throw new Error(`Not ready: ${sent.kind}`);
          return sent.text;
        };
        try {
          await apply(copy.file, make(await recordsOf(copy.file)));
          const first = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(await send()), { author: 'Kevin' });
          expect(first.ok).toBe(true);
          const [made] = (await loadRecords(project.file)).filter((r) => r.type === 'suggestion');
          expect(made?.props.scope).toBe('department:wardrobe');
          expect(made?.props.status).toBe(trusted ? 'approved' : 'pending');
          await undo(copy.file);
          const second = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(await send()), { author: 'Kevin' });
          expect(second.ok).toBe(true);
          const now = (await recordsOf(project.file))[made?.id ?? ''];
          expect(typeof now?.props.withdrawn_at).toBe('string');
        } finally {
          await copy.close();
        }
      });
    }
  });
}
