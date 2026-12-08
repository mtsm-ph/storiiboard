import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale, t, tn } from '../core/i18n';
import { apply, loadRecords, log } from '../core/ops/ops';
import type { SqlDriver } from '../core/storage/driver';
import { nodeDriver } from '../core/storage/nodeDriver';
import { fileStem } from '../core/storage/paths';
import { createProject } from '../core/storage/project';
import { makeTestFolder, type TestFolder } from '../core/storage/testFolder';
import { listVersions, nameVersion } from '../core/storage/versions';
import { openProjectFile } from './openFiles';
import { openVersionCopy, versionCopyNote } from './openVersion';
import { ProjectFields } from './project/ProjectHome';
import { clearNotice, noticeStore, showInfo } from './notice';
import { createProjectStore, projectStore } from './projectStore';
import { undoCommandFor } from './shell/undoShortcuts';

let folder: TestFolder;
beforeEach(() => {
  folder = makeTestFolder();
});
afterEach(async () => {
  await projectStore.getState().close();
  folder.remove();
});

const open = async (name = 'Bey County.sbd') =>
  createProject(folder.path(name), { driver: nodeDriver, backups: false });

describe('the project store', () => {
  it('mirrors the file after each edit, undo and redo', async () => {
    const store = createProjectStore();
    const project = await open();
    await store.getState().open(project);
    const title = () => store.getState().records[project.projectId]?.props.title;
    expect(title()).toBe('Bey County');
    expect(store.getState().canUndo).toBe(false);

    await store.getState().apply([{ kind: 'update', id: project.projectId, set: { title: 'Bey County: Pilot' } }]);
    expect(title()).toBe('Bey County: Pilot');
    expect(store.getState().canUndo).toBe(true);

    await store.getState().undo();
    expect(title()).toBe('Bey County');
    expect(store.getState().canRedo).toBe(true);
    await store.getState().redo();
    expect(title()).toBe('Bey County: Pilot');
    await store.getState().close();
  });

  it('switches from one open project to another without a moment with none, then closes the first', async () => {
    const store = createProjectStore();
    const first = await open('Bey County.sbd');
    const second = await open('Bey County Pilot.sbd');
    await store.getState().open(first);
    const closeFirst = first.close.bind(first);
    let firstClosed = 0;
    first.close = async () => {
      // Closed only once the second is the one on screen.
      expect(store.getState().project).toBe(second);
      firstClosed += 1;
      await closeFirst();
    };
    const seen: (string | null)[] = [];
    const stop = store.subscribe((s) => seen.push(s.project?.projectId ?? null));
    await store.getState().open(second);
    stop();
    expect(seen).not.toContain(null);
    expect(firstClosed).toBe(1);
    expect(store.getState().project?.projectId).toBe(second.projectId);
    expect(store.getState().records[first.projectId]).toBeUndefined();
    await store.getState().close();
  });

  it('drops an edit made in one project if a switch replaced it before the edit’s turn', async () => {
    const store = createProjectStore();
    const first = await open('Bey County.sbd');
    const second = await open('Bey County Pilot.sbd');
    await store.getState().open(first);
    const switching = store.getState().open(second);
    // Made while the first is still on screen, queued behind the switch.
    const edit = store.getState().apply([{ kind: 'update', id: first.projectId, set: { title: 'Bey County: Pilot' } }]);
    await Promise.all([switching, edit]);
    expect(store.getState().project).toBe(second);
    expect(store.getState().error).toBeNull();
    expect(store.getState().canUndo).toBe(false);
    await store.getState().close();
  });

  it('counts a project closed even when closing its file fails', async () => {
    const store = createProjectStore();
    const project = await open();
    await store.getState().open(project);
    const closeFile = project.close.bind(project);
    project.close = async () => {
      await closeFile();
      throw new Error('poisoned');
    };
    await expect(store.getState().close()).rejects.toThrow('poisoned');
    expect(store.getState().project).toBeNull();
  });

  it('keeps the open project when another can’t be read, and closes the one that failed', async () => {
    const store = createProjectStore();
    const first = await open('Bey County.sbd');
    const broken = await open('Broken.sbd');
    await store.getState().open(first);
    // Its file is gone from under it, as a failed read would leave it.
    await broken.file.close();
    let brokenClosed = 0;
    const closeBroken = broken.close.bind(broken);
    broken.close = async () => {
      brokenClosed += 1;
      await closeBroken().catch(() => undefined);
    };
    await expect(store.getState().open(broken)).rejects.toThrow();
    expect(brokenClosed).toBe(1);
    expect(store.getState().project).toBe(first);
    await store.getState().apply([{ kind: 'update', id: first.projectId, set: { title: 'Still open' } }]);
    expect(store.getState().records[first.projectId]?.props.title).toBe('Still open');
    await store.getState().close();
  });

  it('runs edits in the order they were made, even fired together', async () => {
    const store = createProjectStore();
    const project = await open();
    await store.getState().open(project);
    const edits = ['A', 'B', 'C'].map((notes) =>
      store.getState().apply([{ kind: 'update', id: project.projectId, set: { notes } }]),
    );
    await Promise.all(edits);
    expect(store.getState().records[project.projectId]?.props.notes).toBe('C');
    await store.getState().close();
  });

  it('reports a failed edit in words instead of throwing, and says so on screen wherever it was made', async () => {
    const store = createProjectStore();
    await store.getState().open(await open());
    await store.getState().apply([{ kind: 'update', id: 'missing', set: {} }]);
    expect(store.getState().error).toBe('That item no longer exists.');
    expect(noticeStore.getState()).toMatchObject({ message: 'That item no longer exists.', kind: 'warning' });
    clearNotice();
    await store.getState().close();
  });

  it('writes who each edit, undo and redo is by, read at the moment each is made (Kevin, Nov 5)', async () => {
    let name = 'Kevin Matos';
    const store = createProjectStore({ author: () => name });
    const project = await open();
    await store.getState().open(project);
    await store.getState().apply([{ kind: 'update', id: project.projectId, set: { title: 'Pilot' } }]);
    name = 'KM';
    await store.getState().undo();
    await store.getState().redo();
    const groups = await project.file.query('SELECT kind, author FROM op_groups ORDER BY seq');
    expect(groups.map((g) => [g.kind, g.author])).toEqual([
      ['edit', 'Kevin Matos'],
      ['undo', 'KM'],
      ['redo', 'KM'],
    ]);
    const ops = await project.file.query("SELECT DISTINCT author FROM ops WHERE group_id IN (SELECT id FROM op_groups WHERE author = 'Kevin Matos')");
    expect(ops.map((o) => o.author)).toEqual(['Kevin Matos']);
    await store.getState().close();
  });

  it('signs every kind of step: a worked-out edit, a delete, a History restore and Empty Trash', async () => {
    const store = createProjectStore({ author: () => 'Kevin Matos' });
    const project = await open();
    await store.getState().open(project);
    const scene = { id: 'sc1', type: 'scene' as const, parentId: project.projectId, sortKey: 'V', props: { number: '1' } };
    await store.getState().applyWith(() => ({ changes: [{ kind: 'create', record: scene }] }));
    const created = (await project.file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1'))[0]?.id;
    await store.getState().apply([{ kind: 'trash', id: 'sc1' }]);
    expect(store.getState().records.sc1?.trashedBy).toBe('Kevin Matos');
    expect(await store.getState().restoreTo(String(created))).toBe(true);
    await store.getState().apply([{ kind: 'trash', id: 'sc1' }]);
    await store.getState().emptyTrash();
    const groups = await project.file.query('SELECT kind, author FROM op_groups ORDER BY seq');
    expect(groups.map((g) => [g.kind, g.author])).toEqual([
      ['edit', 'Kevin Matos'],
      ['edit', 'Kevin Matos'],
      ['restore', 'Kevin Matos'],
      ['edit', 'Kevin Matos'],
      ['empty_trash', 'Kevin Matos'],
    ]);
    const unsigned = await project.file.query("SELECT count(*) AS n FROM ops WHERE author <> 'Kevin Matos'");
    expect(Number(unsigned[0]?.n)).toBe(0);
    await store.getState().close();
  });

  it('takes away a notice about a step when that step is undone or redone, and no other notice (1.28’s low)', async () => {
    const store = createProjectStore();
    const project = await open();
    await store.getState().open(project);
    // Nothing to undo: whatever notice is up stays.
    showInfo('Deleted SC 03 to the Trash.', { step: true });
    await store.getState().undo();
    expect(noticeStore.getState().message).toBe('Deleted SC 03 to the Trash.');
    // A notice that isn't about a step (a synced folder, an export) survives an undo.
    await store.getState().apply([{ kind: 'update', id: project.projectId, set: { title: 'Pilot' } }]);
    showInfo('This project is in a synced folder.');
    await store.getState().undo();
    expect(noticeStore.getState().message).toBe('This project is in a synced folder.');
    // One about the step goes with it, on undo and on redo.
    showInfo('Retitled.', { step: true });
    await store.getState().redo();
    expect(noticeStore.getState().message).toBeNull();
    showInfo('Retitled.', { step: true });
    await store.getState().undo();
    expect(noticeStore.getState().message).toBeNull();
    await store.getState().close();
  });

  it('says whether an edit worked out in the queue was written', async () => {
    const store = createProjectStore();
    const project = await open();
    await store.getState().open(project);
    expect(await store.getState().applyWith(() => ({ changes: [{ kind: 'update', id: project.projectId, set: { notes: 'Day 1' } }] }))).toBe(true);
    expect(await store.getState().applyWith(() => ({ changes: [{ kind: 'update', id: 'missing', set: {} }] }))).toBe(false);
    // Nothing to write is no failure.
    expect(await store.getState().applyWith(() => ({ changes: [] }))).toBe(true);
    await store.getState().close();
  });
});

describe('the project home', () => {
  it("shows the open project's title and notes in labelled fields", async () => {
    const store = createProjectStore();
    const project = await open();
    await store.getState().open(project);
    await store.getState().apply([{ kind: 'update', id: project.projectId, set: { notes: 'Shoot day 1: dock' } }]);
    const record = store.getState().records[project.projectId];
    if (!record) throw new Error('the project record should be loaded');
    const html = renderToString(<ProjectFields record={record} error={null} onChange={() => undefined} />);
    expect(html).toContain('value="Bey County"');
    expect(html).toContain('Shoot day 1: dock');
    expect(html).toMatch(/<label[^>]*for="[^"]+"[^>]*>Notes<\/label>/);
    await store.getState().close();
  });
});

describe('undo shortcuts', () => {
  const key = (key: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}, target: EventTarget | null = null) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target,
    ...mods,
  });

  it('are ⌘Z and ⇧⌘Z on a Mac', () => {
    expect(undoCommandFor(key('z', { metaKey: true }), true)).toBe('undo');
    expect(undoCommandFor(key('Z', { metaKey: true, shiftKey: true }), true)).toBe('redo');
    expect(undoCommandFor(key('z', { ctrlKey: true }), true)).toBeNull();
  });

  it('are Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z on Windows', () => {
    expect(undoCommandFor(key('z', { ctrlKey: true }), false)).toBe('undo');
    expect(undoCommandFor(key('y', { ctrlKey: true }), false)).toBe('redo');
    expect(undoCommandFor(key('Z', { ctrlKey: true, shiftKey: true }), false)).toBe('redo');
    expect(undoCommandFor(key('z', { metaKey: true }), false)).toBeNull();
  });

  it("leave a text field's own undo alone", () => {
    const input = { tagName: 'INPUT', type: 'text', isContentEditable: false } as unknown as EventTarget;
    expect(undoCommandFor(key('z', { metaKey: true }, input), true)).toBeNull();
  });

  it('do nothing from inside a modal dialog, unless its work is project edits (the sketch editor)', () => {
    // A control inside an open dialog: what closest('dialog[open]') finds for it.
    const inside = (dialog: { hasAttribute: (name: string) => boolean } | null) =>
      ({ tagName: 'INPUT', type: 'range', isContentEditable: false, closest: () => dialog }) as unknown as EventTarget;
    const watermark = { hasAttribute: () => false };
    const sketch = { hasAttribute: (name: string) => name === 'data-project-undo' };
    expect(undoCommandFor(key('z', { ctrlKey: true }, inside(watermark)), false)).toBeNull();
    expect(undoCommandFor(key('Z', { metaKey: true, shiftKey: true }, inside(watermark)), true)).toBeNull();
    expect(undoCommandFor(key('z', { ctrlKey: true }, inside(sketch)), false)).toBe('undo');
    expect(undoCommandFor(key('z', { ctrlKey: true }, inside(null)), false)).toBe('undo');
  });
});

it('shows a failed edit beside the project fields, read out by the notice rather than twice', async () => {
  const store = createProjectStore();
  const project = await open('Alert.sbd');
  await store.getState().open(project);
  const record = store.getState().records[project.projectId];
  if (!record) throw new Error('the project record should be loaded');
  const html = renderToString(<ProjectFields record={record} error="The disk is full." onChange={() => undefined} />);
  expect(html).toContain('>The disk is full.<');
  expect(html).not.toContain('role="alert"');
  await store.getState().close();
});

describe('opening a project with a frame showing a picture in the Trash (Kevin, Dec 7)', () => {
  // A frame on the board naming a picture in the Trash, as a Bring back before Dec 7 could leave it.
  const brokenProject = async () => {
    const project = await open('Mend.sbd');
    await apply(project.file, [
      { kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4' } } },
      { kind: 'create', record: { id: '4A', type: 'shot', parentId: 'sc4', sortKey: 'V', props: { number: '4A', media_id: 'pb' } } },
      { kind: 'create', record: { id: 'pb', type: 'media', parentId: '4A', sortKey: 'V', props: { kind: 'image' } } },
      { kind: 'create', record: { id: '4B', type: 'shot', parentId: 'sc4', sortKey: 'W', props: { number: '4B', media_id: 'pd' } } },
      { kind: 'create', record: { id: 'pd', type: 'media', parentId: '4B', sortKey: 'V', props: { kind: 'image' } } },
    ]);
    await apply(project.file, [{ kind: 'trash', id: 'pb' }, { kind: 'trash', id: 'pd' }]);
    return project;
  };

  it('brings the pictures out of the Trash in one step, says so once, and one undo puts it back', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await brokenProject();
    const steps = (await log(project.file)).length;
    await store.getState().open(project);
    const trashed = (id: string) => store.getState().records[id]?.trashedAt ?? null;
    expect(trashed('pb')).toBeNull();
    expect(trashed('pd')).toBeNull();
    const groups = await log(project.file);
    expect(groups.length).toBe(steps + 1);
    expect(groups.at(-1)?.kind).toBe('edit');
    expect(groups.at(-1)?.opCount).toBe(2);
    expect(noticeStore.getState().message).toBe('Brought 2 pictures out of the Trash: frames still show them.');
    setLocale('es');
    expect(tn('trash.mendedShown', 1)).toBe('Se sacó 1 imagen de la Papelera: un cuadro todavía la muestra.');
    setLocale('en');
    expect(store.getState().canUndo).toBe(true);

    await store.getState().undo();
    expect(trashed('pb')).not.toBeNull();
    expect(trashed('pd')).not.toBeNull();
    await store.getState().close();
  });

  it('writes nothing on a file opened anyway while another computer holds it; the next ordinary open mends it', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await brokenProject();
    const path = project.file.path;
    const steps = (await log(project.file)).length;
    await project.close();
    // Another computer's lock sits beside it, and the person chooses Open anyway.
    const held: SqlDriver = { ...nodeDriver, lockHolder: () => Promise.resolve({ computer: 'Studio iMac', openedAt: 0 }) };
    expect(await openProjectFile(path, { store, driver: held, askWhenLocked: () => Promise.resolve('anyway') })).toBe(true);
    const trashed = (id: string) => store.getState().records[id]?.trashedAt ?? null;
    expect(trashed('pb')).not.toBeNull();
    expect((await log(store.getState().project?.file ?? project.file)).length).toBe(steps);
    expect(noticeStore.getState().message).toBeNull();
    await store.getState().close();

    expect(await openProjectFile(path, { store, driver: nodeDriver })).toBe(true);
    expect(trashed('pb')).toBeNull();
    expect((await log(store.getState().project?.file ?? project.file)).length).toBe(steps + 1);
    await store.getState().close();
  });

  it('says so after Open version’s own words when the version’s copy opens in that state', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await brokenProject();
    await nameVersion(project.file, { name: 'Board sent to client', opGroupId: (await log(project.file)).at(-1)?.id ?? '' });
    // The original is mended as it opens; the copy, restored to the version's point, is in that state again.
    await store.getState().open(project);
    const [version] = await listVersions(project.file);
    if (!version) throw new Error('no version');
    const copy = await openVersionCopy(version, { store, driver: nodeDriver });
    expect(copy.opened).toBe(true);
    expect(store.getState().project?.file.path).toBe(copy.path);
    expect(store.getState().records.pb?.trashedAt).toBeNull();
    const opened = t('versions.opened', { version: version.name, name: fileStem(copy.path) });
    expect(versionCopyNote(version, copy)).toBe(`${opened} Brought 2 pictures out of the Trash: frames still show them.`);
    // Joined once: a later notice carries nothing from this open.
    expect(versionCopyNote(version, copy)).toBe(opened);
    await store.getState().close();
  });

  it('opens a file that can’t be written as it would have: no error, no notice, nothing written', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await brokenProject();
    const path = project.file.path;
    const steps = (await log(project.file)).length;
    await project.close();
    // A read-only file: every step written to it fails (what opening itself writes is let through, as this test is about
    // the mend alone).
    const readOnly: SqlDriver = {
      ...nodeDriver,
      open: async (at) => {
        const file = await nodeDriver.open(at);
        return {
          ...file,
          tx: (statements, options) =>
            statements.some((s) => s.sql.includes('INSERT INTO op_groups'))
              ? Promise.reject(new Error('attempt to write a readonly database'))
              : file.tx(statements, options),
        };
      },
    };
    expect(await openProjectFile(path, { store, driver: readOnly })).toBe(true);
    expect(store.getState().records.pb?.trashedAt).not.toBeNull();
    expect(store.getState().error).toBeNull();
    expect(store.getState().changedOnDisk).toBe(false);
    // Round 5: nor does the status bar say "Not saved" for a step the person never asked for.
    expect(store.getState().saveFailed).toBeNull();
    expect(noticeStore.getState().message).toBeNull();
    expect((await log(store.getState().project?.file ?? project.file)).length).toBe(steps);
    await store.getState().close();
  });

  it('Empty Trash whose purge fails leaves the store matching the file (the restore step lands with it or not at all)', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await open('Purge fails.sbd');
    await store.getState().open(project);
    await store.getState().apply([
      { kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4' } } },
      { kind: 'create', record: { id: '4A', type: 'shot', parentId: 'sc4', sortKey: 'V', props: { number: '4A', media_id: 'pb' } } },
      { kind: 'create', record: { id: 'pb', type: 'media', parentId: '4A', sortKey: 'V', props: { kind: 'image' } } },
      { kind: 'create', record: { id: '4B', type: 'shot', parentId: 'sc4', sortKey: 'W', props: { number: '4B' } } },
    ]);
    // 4A's picture in the Trash while 4A shows it, and 4B in the Trash for the purge.
    await store.getState().apply([{ kind: 'trash', id: 'pb' }, { kind: 'trash', id: '4B' }]);
    const steps = (await log(project.file)).length;
    const tx = project.file.tx.bind(project.file);
    Object.assign(project.file, {
      tx: (statements: Parameters<typeof tx>[0], options?: Parameters<typeof tx>[1]) =>
        statements.some((s) => s.sql.includes("'empty_trash'")) ? Promise.reject(new Error('The disk is full.')) : tx(statements, options),
    });
    expect(await store.getState().emptyTrash()).toBeNull();
    const onDisk = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    expect(store.getState().records).toEqual(onDisk);
    expect(onDisk.pb?.trashedAt).not.toBeNull();
    expect(onDisk['4B']).toBeDefined();
    expect((await log(project.file)).length).toBe(steps);
    Object.assign(project.file, { tx });
    await store.getState().close();
  });

  // The project's key image and company logo in the Trash while the project still names them (Kevin, Dec 7).
  const brokenPointers = async (name: string, named: boolean) => {
    const project = await open(name);
    await apply(project.file, [
      { kind: 'create', record: { id: 'pk', type: 'media', parentId: project.projectId, sortKey: 'V', props: { kind: 'image' } } },
      { kind: 'create', record: { id: 'pl', type: 'media', parentId: project.projectId, sortKey: 'W', props: { kind: 'image', role: 'company_logo' } } },
      ...(named
        ? [{ kind: 'update' as const, id: project.projectId, set: { theme: { image_id: 'pk' }, company: { profile_id: 'co1', name: 'Zima Blue Pictures', logo_id: 'pl' } } }]
        : []),
    ]);
    await apply(project.file, [{ kind: 'trash', id: 'pk' }, { kind: 'trash', id: 'pl' }]);
    return project;
  };

  it('brings the key image and the company logo out of the Trash, names each, and one undo puts them back', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await brokenPointers('Pointers.sbd', true);
    const steps = (await log(project.file)).length;
    await store.getState().open(project);
    const trashed = (id: string) => store.getState().records[id]?.trashedAt ?? null;
    expect(trashed('pk')).toBeNull();
    expect(trashed('pl')).toBeNull();
    const groups = await log(project.file);
    expect(groups.length).toBe(steps + 1);
    expect(groups.at(-1)?.opCount).toBe(2);
    expect(noticeStore.getState().message).toBe(
      'Brought the key image out of the Trash: the project still uses it. Brought the company logo out of the Trash: the project still uses it.',
    );
    setLocale('es');
    expect(t('trash.mendedKeyImage')).toBe('Se sacó la imagen clave de la Papelera: el proyecto todavía la usa.');
    expect(t('trash.mendedCompanyLogo')).toBe('Se sacó el logo de la empresa de la Papelera: el proyecto todavía lo usa.');
    setLocale('en');

    await store.getState().undo();
    expect(trashed('pk')).not.toBeNull();
    expect(trashed('pl')).not.toBeNull();
    await store.getState().close();
  });

  it('writes nothing on opening a project whose key image and logo in the Trash it no longer names', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await brokenPointers('Replaced.sbd', false);
    const steps = (await log(project.file)).length;
    await store.getState().open(project);
    expect((await log(project.file)).length).toBe(steps);
    expect(store.getState().records.pk?.trashedAt).not.toBeNull();
    expect(store.getState().records.pl?.trashedAt).not.toBeNull();
    expect(noticeStore.getState().message).toBeNull();
    await store.getState().close();
  });

  it('writes nothing on opening an ordinary project', async () => {
    clearNotice();
    const store = createProjectStore();
    const project = await open('Ordinary.sbd');
    await apply(project.file, [
      { kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4' } } },
      { kind: 'create', record: { id: '4A', type: 'shot', parentId: 'sc4', sortKey: 'V', props: { number: '4A', media_id: 'pb' } } },
      { kind: 'create', record: { id: 'pb', type: 'media', parentId: '4A', sortKey: 'V', props: { kind: 'image' } } },
      // A picture in the Trash no frame on the board shows stays there.
      { kind: 'create', record: { id: 'pc', type: 'media', parentId: '4A', sortKey: 'W', props: { kind: 'image' } } },
    ]);
    await apply(project.file, [{ kind: 'trash', id: 'pc' }]);
    const steps = (await log(project.file)).length;
    await store.getState().open(project);
    expect((await log(project.file)).length).toBe(steps);
    expect(store.getState().records.pc?.trashedAt).not.toBeNull();
    expect(noticeStore.getState().message).toBeNull();
    await store.getState().close();
  });
});
