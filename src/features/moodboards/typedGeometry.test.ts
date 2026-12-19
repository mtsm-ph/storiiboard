import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectStore } from '../../app/projectStore';
import { setLocale } from '../../core/i18n';
import { log } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { openDepartmentBoard } from './boards';
import { createItems, itemFields, typedGeometry, type TypedGeometry } from './items';
import { moveChanges } from './sections';
import { parseSize, sizeRefusal } from './SizeFields';

// Width, height and rotation typed in the board's properties strip (S5.1): written as a finished resize or turn is, the
// item's middle kept, one op group per field, and each undoes.

let folder: TestFolder;
let project: Project;
let store = createProjectStore();
beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  store = createProjectStore();
  await store.getState().open(project);
});
afterEach(async () => {
  await store.getState().close();
  folder.remove();
});

const records = () => store.getState().records;
const groups = async () => (await log(project.file)).length;
const box = (id: string) => {
  const f = itemFields(records()[id]?.props ?? {});
  return f ? { x: f.x, y: f.y, width: f.width, height: f.height, rotation: f.rotation } : null;
};

async function camera() {
  const opened = openDepartmentBoard(records(), project.projectId, 'camera');
  await store.getState().apply(opened.changes);
  return opened.id;
}

async function rect(boardId: string): Promise<string> {
  const made = createItems(records(), boardId, [{ kind: 'rect', x: -100, y: -60, width: 200, height: 120, rotation: 0 }]);
  await store.getState().apply(made.changes);
  return made.ids[0] ?? '';
}

/** As the strip writes it (boardActions' changeTypedGeometry), into the test's own store. */
async function typed(id: string, patch: TypedGeometry): Promise<boolean> {
  const change = typedGeometry(records(), id, patch);
  if (!change) return false;
  await store.getState().apply(moveChanges(records(), [change]));
  return true;
}

describe('a typed size or rotation (S5.1)', () => {
  it('writes the width and then the rotation as one op group each, the middle kept, and each undoes', async () => {
    const id = await rect(await camera());
    const before = await groups();
    expect(await typed(id, { width: 300 })).toBe(true);
    expect(box(id)).toEqual({ x: -150, y: -60, width: 300, height: 120, rotation: 0 });
    expect(await groups()).toBe(before + 1);
    expect(await typed(id, { rotation: 90 })).toBe(true);
    expect(box(id)).toEqual({ x: -150, y: -60, width: 300, height: 120, rotation: 90 });
    expect(await groups()).toBe(before + 2);

    await store.getState().undo();
    expect(box(id)).toMatchObject({ width: 300, rotation: 0 });
    await store.getState().undo();
    expect(box(id)).toEqual({ x: -100, y: -60, width: 200, height: 120, rotation: 0 });
  });

  it('keeps a picture’s shape: a typed width brings its height along, and a typed height its width', async () => {
    const boardId = await camera();
    const id = crypto.randomUUID();
    await store.getState().apply([{ kind: 'create', record: { id, type: 'board_item', parentId: boardId, sortKey: 'a0', props: { kind: 'picture', x: 0, y: 0, width: 400, height: 300, rotation: 0 } } }]);
    expect(await typed(id, { width: 200 })).toBe(true);
    expect(box(id)).toEqual({ x: 100, y: 75, width: 200, height: 150, rotation: 0 });
    expect(await typed(id, { height: 300 })).toBe(true);
    expect(box(id)).toEqual({ x: 0, y: 0, width: 400, height: 300, rotation: 0 });
    // A rectangle doesn't: its height stays.
    const plain = await rect(boardId);
    expect(await typed(plain, { width: 50 })).toBe(true);
    expect(box(plain)).toMatchObject({ width: 50, height: 120 });
  });

  it('refuses a size under the least an item can be, and writes nothing', async () => {
    const id = await rect(await camera());
    const before = await groups();
    expect(typedGeometry(records(), id, { width: 7 })).toBeNull();
    expect(typedGeometry(records(), id, { height: 0 })).toBeNull();
    expect(typedGeometry(records(), id, { width: Number.NaN })).toBeNull();
    expect(typedGeometry(records(), 'not-an-item', { width: 300 })).toBeNull();
    expect(await groups()).toBe(before);
    expect(box(id)).toMatchObject({ width: 200, height: 120 });
  });

  it('names the side a kept shape would bring under 8, in en and es, and writes nothing', async () => {
    const boardId = await camera();
    const id = crypto.randomUUID();
    await store.getState().apply([{ kind: 'create', record: { id, type: 'board_item', parentId: boardId, sortKey: 'a0', props: { kind: 'picture', x: 0, y: 0, width: 400, height: 100, rotation: 0 } } }]);
    const fields = itemFields(records()[id]?.props ?? {});
    if (!fields) throw new Error('no picture');
    const before = await groups();
    // 20 wide makes it 5 high; 10 high makes it 40 wide, which is fine.
    expect(typedGeometry(records(), id, { width: 20 })).toBeNull();
    expect(sizeRefusal(fields, { width: 20 })).toBe('That makes the height under 8. Type a larger width.');
    expect(sizeRefusal(fields, { height: 10 })).toBeNull();
    const tall = { ...fields, width: 100, height: 400 };
    expect(sizeRefusal(tall, { height: 20 })).toBe('That makes the width under 8. Type a larger height.');
    // A size that is itself under 8 is "not a size", and a rectangle keeps no shape.
    expect(sizeRefusal(fields, { width: 7 })).toBeNull();
    expect(sizeRefusal({ ...fields, kind: 'rect' }, { width: 20 })).toBeNull();
    setLocale('es');
    expect(sizeRefusal(fields, { width: 20 })).toBe('Eso deja el alto por debajo de 8. Escribe un ancho mayor.');
    expect(sizeRefusal(tall, { height: 20 })).toBe('Eso deja el ancho por debajo de 8. Escribe un alto mayor.');
    expect(await groups()).toBe(before);
    expect(box(id)).toMatchObject({ width: 400, height: 100 });
  });

  it('writes nothing when the value is the one already there', async () => {
    const id = await rect(await camera());
    const change = typedGeometry(records(), id, { width: 200, rotation: 0 });
    expect(change).not.toBeNull();
    expect(moveChanges(records(), change ? [change] : [])).toEqual([]);
  });

  it('turns a rotation into 0 up to 360, and leaves a section upright', async () => {
    const boardId = await camera();
    const id = await rect(boardId);
    expect(typedGeometry(records(), id, { rotation: -90 })?.rotation).toBe(270);
    const section = createItems(records(), boardId, [{ kind: 'section', x: 0, y: 0, width: 400, height: 300, rotation: 0, name: 'Key light' }]);
    await store.getState().apply(section.changes);
    const sectionId = section.ids[0] ?? '';
    const change = typedGeometry(records(), sectionId, { rotation: 45 });
    expect(moveChanges(records(), change ? [change] : [])).toEqual([]);
  });

  it('reads a size typed as a plain number, a decimal comma taken as a point', () => {
    expect(parseSize('300')).toBe(300);
    expect(parseSize(' 12,5 ')).toBe(12.5);
    expect(parseSize('.5')).toBe(0.5);
    for (const odd of ['', 'wide', '-20', '3e2', '300px', '1,000.5']) expect(parseSize(odd)).toBeNull();
  });
});
