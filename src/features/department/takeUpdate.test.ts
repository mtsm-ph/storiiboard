import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { JsonValue, Props, SbdRecord } from '../../core/model/record';
import type { UpdateMark } from '../../core/model/updateMarks';
import { apply, log, type OpGroup } from '../../core/ops/ops';
import { writeCopyUpdate, writeDepartmentCopy } from '../../core/storage/departmentCopy';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, openProject, type Project } from '../../core/storage/project';
import { isTwin, rememberTwin, TWINS_KEY } from '../../core/storage/settings';
import { takeUpdate } from '../../core/storage/takeUpdate';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { clearNotice, noticeStore } from '../../app/notice';
import { createProjectStore } from '../../app/projectStore';
import { CopiesList } from '../export/CopiesList';
import { putBackStep } from '../history/putBack';
import { loadSteps } from '../history/steps';
import { nameThisPoint } from '../history/versionWrites';
import { listVersions } from '../../core/storage/versions';
import { describeGroup } from '../history/summary';
import { refusalWords, takenWords, theirsChange } from './takeUpdate';

// Taking an update, as a person meets it (D.6b): the words a take and its refusals say, an update not yet taken opened by
// itself (read-only, saying so), History's "Took update N" with no Restore or Put back before it, Take the director's as
// an edit, and Update copy… off in a twin of the project. Made-up project and people only: Harbor Lights, Robin Vale.

const at = () => new Date('2026-12-09T10:00:00.000Z');

let folder: TestFolder;
let project: Project;
let copyId: string;

const create = (id: string, type: SbdRecord['type'], parentId: string, props: Props = {}) => ({ kind: 'create' as const, record: { id, type, parentId, sortKey: id, props } });

beforeEach(async () => {
  setLocale('en');
  clearNotice();
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [
    create('sc1', 'scene', project.projectId, { number: '1' }),
    create('f1', 'shot', 'sc1', { number: '1A' }),
    create('robin', 'person', project.projectId, { name: 'Robin Vale', departments: ['wardrobe'] }),
  ]);
  const written = await writeDepartmentCopy(nodeDriver, folder.path('Copy.sbd'), project.file, {
    choice: { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false },
    madeBy: 'robin',
    author: 'Robin Vale',
    now: at,
  });
  copyId = written.meta.copy_id;
  await writeCopyUpdate(nodeDriver, folder.path('Update 1.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at });
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('an update not yet taken, opened by itself', () => {
  it('opens read-only, saying so, and writes nothing', async () => {
    const store = createProjectStore();
    const update = await openProject(folder.path('Update 1.sbd'), { driver: nodeDriver, backups: false, now: at });
    await store.getState().open(update);
    try {
      expect(store.getState().readOnly).toEqual({ update: 1 });
      const steps = (await log(update.file)).length;
      await store.getState().apply([{ kind: 'update', id: 'f1', set: { title: 'Wide' } }]);
      expect((await log(update.file)).length).toBe(steps);
      expect(store.getState().records.f1?.props.title).toBeUndefined();
      expect(noticeStore.getState().message).toBe('This is update 1 of your copy: open your copy and take it with Take update….');
      expect(await store.getState().rewrite(() => Promise.resolve({ value: 1, wrote: true }))).toBeNull();
    } finally {
      await store.getState().close();
    }
  });

  it('opens the copy that took it as an ordinary copy', async () => {
    const store = createProjectStore();
    const copy = await openProject(folder.path('Copy.sbd'), { driver: nodeDriver, backups: false, now: at });
    const update = await nodeDriver.open(folder.path('Update 1.sbd'));
    await store.getState().open(copy);
    try {
      const done = await store.getState().rewrite(async (open) => {
        const taken = await takeUpdate(open.file, update, { author: 'Robin Vale' });
        return { value: taken, wrote: taken.ok };
      });
      expect(done?.value).toMatchObject({ ok: true });
      expect(store.getState().readOnly).toBeNull();
      expect(store.getState().canRedo).toBe(false);
    } finally {
      await update.close();
      await store.getState().close();
    }
  });
});

describe('the words', () => {
  it('say what a take did, and why one was refused', () => {
    expect(takenWords({ update: 2, replayed: 3, needLook: 1, directorChanged: 2, taken: true })).toBe(
      'Took update 2. 3 changes of yours were replayed on top. 1 change needs a look: After the update… lists it. The director also changed 2 fields you changed: yours are kept, and After the update… shows theirs. Changes the project took in but hasn’t applied yet leave this copy until it applies them.',
    );
    expect(takenWords({ update: 1, replayed: 0, needLook: 0, directorChanged: 0, taken: false })).toBe('Took update 1.');
    expect(refusalWords('already')).toBe('This copy has taken that update already, or a newer one. Nothing was changed.');
    setLocale('es');
    expect(refusalWords('wrong_key')).toBe('Esa actualización no se hizo para esta copia: su clave no coincide. No se cambió nada.');
  });
});

describe('History', () => {
  it('says “Took update N” for the latest, and offers no Restore before it', async () => {
    const copy = await openProject(folder.path('Copy.sbd'), { driver: nodeDriver, backups: false, now: at });
    try {
      await apply(copy.file, [{ kind: 'update', id: 'f1', set: { title: 'Wide' } }], { author: 'Robin Vale' });
      const update = await nodeDriver.open(folder.path('Update 1.sbd'));
      await takeUpdate(copy.file, update, { author: 'Robin Vale' });
      await update.close();
      const steps = await loadSteps(copy.file, 100);
      const taken = steps.steps.find((s) => s.group.kind === 'update_taken');
      expect(taken?.line).toEqual(['Took update 1']);
      expect(steps.startSeq).toBe(taken?.group.seq);
      expect(steps.barredThrough).toBeGreaterThan(0);
      const group: OpGroup = { id: 'g', seq: 1, kind: 'update_taken', targetGroupId: null, restoreTo: null, author: 'Robin Vale', timestamp: '', opCount: 0 };
      expect(describeGroup(group, [], new Map(), new Set())).toEqual(['Took an update']);
    } finally {
      await copy.close();
    }
  });
});

describe('Take the director’s', () => {
  it('puts the update’s value back as an edit: a prop, or a frame’s own sub-field', () => {
    const records = { f1: { id: 'f1', type: 'shot', parentId: 'sc1', sortKey: 'a', props: { action: 'Mine', department_status: { wardrobe: { note: 'Wet', working: true } } }, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' } as SbdRecord };
    const mark = (field: string, part: string | null, theirs?: JsonValue): UpdateMark => ({ record_id: 'f1', field, part, ...(theirs === undefined ? {} : { theirs }), group: 'g1' });
    expect(theirsChange(records, mark('action', null, 'Theirs'))).toEqual({ kind: 'update', id: 'f1', set: { action: 'Theirs' } });
    // Absent stays absent, null stays null (L6).
    expect(theirsChange(records, mark('action', null))).toEqual({ kind: 'update', id: 'f1', unset: ['action'] });
    expect(theirsChange(records, mark('action', null, null))).toEqual({ kind: 'update', id: 'f1', set: { action: null } });
    expect(theirsChange(records, mark('department_status', 'wardrobe.note', 'Dry'))).toEqual({
      kind: 'update',
      id: 'f1',
      set: { department_status: { wardrobe: { note: 'Dry', working: true } } },
    });
    expect(theirsChange(records, mark('department_status', 'wardrobe.note'))).toEqual({ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { working: true } } } });
  });
});

describe('Update copy… in a twin of the project', () => {
  it('is remembered by path on this computer, and turned off with words', () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
    expect(isTwin('C:/Users/robin/Films/Harbor Lights (from backup).sbd', storage)).toBe(false);
    rememberTwin('C:/Users/robin/Films/Harbor Lights (from backup).sbd', storage);
    expect(isTwin('C:/Users/robin/Films/Harbor Lights (from backup).sbd', storage)).toBe(true);
    expect(isTwin('C:/Users/robin/Films/Harbor Lights.sbd', storage)).toBe(false);
    expect(kept.has(TWINS_KEY)).toBe(true);

    const row = { copyId, departments: ['wardrobe' as const], madeAt: at().toISOString(), madeBy: null, made: true, revokedAt: null, revoked: false, updates: 1, leaveOutContacts: false, leaveOutText: false };
    const html = renderToString(
      createElement(CopiesList, { rows: [row], records: {}, projectId: 'p', disabled: false, updateOff: 'Update copy… is off here.', onUpdate: () => undefined, onRevoke: () => undefined }),
    );
    expect(html).toContain('Update copy… is off here.');
    expect(html).toMatch(/aria-disabled="true"[^>]*>Update copy…/);
  });
});

describe('break-it findings (D.6b review)', () => {
  it('H3: an update not yet taken opens without a byte written, and names no version', async () => {
    const path = folder.path('Update 1.sbd');
    const before = readFileSync(path);
    const store = createProjectStore();
    const update = await openProject(path, { driver: nodeDriver, backups: false, now: at });
    await store.getState().open(update);
    try {
      const [made] = await update.file.query("SELECT id FROM op_groups WHERE kind = 'copy_made'");
      expect(await nameThisPoint(store, 'Before the rain', String(made?.id))).toBe(false);
      expect(await listVersions(update.file)).toHaveLength(0);
    } finally {
      await store.getState().close();
    }
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('L3: a rewrite that wrote nothing (a take refused in words) leaves the Saved sign as it was', async () => {
    const store = createProjectStore();
    const copy = await openProject(folder.path('Copy.sbd'), { driver: nodeDriver, backups: false, now: at });
    await store.getState().open(copy);
    try {
      store.setState({ savedAt: '2026-12-09T09:00:00.000Z' });
      const take = async () => {
        const update = await nodeDriver.open(folder.path('Update 1.sbd'));
        try {
          return await store.getState().rewrite(async (open) => {
            const taken = await takeUpdate(open.file, update, { author: 'Robin Vale' });
            return { value: taken, wrote: taken.ok };
          });
        } finally {
          await update.close();
        }
      };
      expect((await take())?.value).toMatchObject({ ok: true });
      const saved = store.getState().savedAt;
      expect(saved).not.toBe('2026-12-09T09:00:00.000Z');
      store.setState({ savedAt: '2026-12-09T09:30:00.000Z' });
      expect((await take())?.value).toEqual({ ok: false, refusal: 'already' });
      expect(store.getState().savedAt).toBe('2026-12-09T09:30:00.000Z');
      expect(store.getState().saveFailed).toBeNull();
    } finally {
      await store.getState().close();
    }
  });

  it('L4: Put back refuses, in the edit itself, an old value from a write before the latest update; L5: such a version isn’t opened', async () => {
    const store = createProjectStore();
    const copy = await openProject(folder.path('Copy.sbd'), { driver: nodeDriver, backups: false, now: at });
    await store.getState().open(copy);
    try {
      await store.getState().apply([{ kind: 'update', id: 'f1', set: { title: 'Wide' } }]);
      const [edit] = await copy.file.query("SELECT o.seq AS seq, g.id AS id FROM ops o JOIN op_groups g ON g.id = o.group_id WHERE g.kind = 'edit' ORDER BY o.seq DESC LIMIT 1");
      await nameThisPoint(store, 'Before the update', String(edit?.id));
      const update = await nodeDriver.open(folder.path('Update 1.sbd'));
      await store.getState().rewrite(async (open) => {
        const taken = await takeUpdate(open.file, update, { author: 'Robin Vale' });
        return { value: taken, wrote: taken.ok };
      });
      await update.close();
      const step = await putBackStep(store.getState().applyWith, 'f1', { prop: 'title', before: undefined, after: 'Wide' }, { file: copy.file, seq: Number(edit?.seq) });
      expect(step).toEqual({ done: true, changed: false, problem: 'History can’t go back before this copy took its update.' });
      expect(store.getState().records.f1?.props.title).toBe('Wide');
      const steps = await loadSteps(copy.file, 100);
      expect(steps.versions).toHaveLength(1);
      expect([...steps.barredVersions]).toEqual([steps.versions[0]?.id]);
    } finally {
      await store.getState().close();
    }
  });
});
