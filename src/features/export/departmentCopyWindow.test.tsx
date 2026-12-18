import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStore } from '../../app/projectStore';
import { departmentRoot } from '../../core/model/folder';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { makeCopyRoots } from './copyRoots';
import { DepartmentCopyWindow } from './DepartmentCopyDialog';

// The Department copy… window's D.7 lines (part 2a, review L10), rendered with the project the store has open: "Leave
// out dialogue and action" starts on for a Sensitive script none of the copy's departments is listed for, and with "Leave
// out contact details" on the window names each file kept byte for byte. And the roots a copy needs, made through the
// store, each a step of its own that ⌘Z takes back.

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await projectStore.getState().open(project);
});

afterEach(async () => {
  await projectStore.getState().close();
  folder.remove();
});

const create = (id: string, type: 'folder' | 'media', parentId: string, props: Record<string, string | number | null | string[]>) => ({
  kind: 'create' as const,
  record: { id, type, parentId, sortKey: id, props },
});

/** The window as the store's project and records give it. */
const render = (departments: ('wardrobe' | 'direction')[], leaveOutContacts: boolean, leaveOutText: boolean | null = null) => {
  const { project: open, records } = projectStore.getState();
  return renderToString(
    <DepartmentCopyWindow project={open} records={records} initialDepartments={departments} initialLeaveOutContacts={leaveOutContacts} initialLeaveOutText={leaveOutText} />,
  );
};

const WHY_ON = 'On because the script is marked Sensitive and isn’t for these departments.';
const OFF_SENDS = 'The script is marked Sensitive. With this off, the frames’ dialogue and action go in this copy.';
/** Whether the switch is read with the Sensitive script's sentence. */
const scriptLineTied = (html: string) => /aria-describedby="department-copy-text department-copy-script"/.test(html) && html.includes('id="department-copy-script"');

/** Whether the "Leave out dialogue and action" switch renders on. */
const textSwitchOn = (html: string) => /aria-checked="true"[^>]*aria-labelledby="[^"]*"[^>]*aria-describedby="department-copy-text/.test(html);

describe('the Department copy… window (D.7 part 2a)', () => {
  it('starts "Leave out dialogue and action" on for a Sensitive script, and names the files kept byte for byte', async () => {
    const id = project.projectId;
    await projectStore.getState().apply([
      create('wroot', 'folder', id, { name: null, department: 'wardrobe' }),
      create('script', 'media', id, { kind: 'script', source_name: 'Harbor Lights.fountain', sharing: 'sensitive', sharing_departments: ['direction'] }),
      create('fit', 'media', id, { kind: 'pdf', source_name: 'Fittings.pdf', byte_size: 10, folder_id: 'wroot' }),
    ]);
    const wardrobe = render(['wardrobe'], true);
    expect(textSwitchOn(wardrobe)).toBe(true);
    expect(wardrobe).toContain('These files are kept as they came and may hold where and when they were made: Fittings.pdf.');
    // Off with the switch off, and the switch off for a copy the script is for.
    expect(render(['wardrobe'], false)).not.toContain('These files are kept as they came');
    expect(textSwitchOn(render(['direction'], false))).toBe(false);
  });

  it('says why the switch starts on for a Sensitive script, and what turning it off sends (Kevin, Dec 13, answer 8)', async () => {
    const id = project.projectId;
    await projectStore.getState().apply([
      create('script', 'media', id, { kind: 'script', source_name: 'Harbor Lights.fountain', sharing: 'sensitive', sharing_departments: ['direction'] }),
    ]);
    const on = render(['wardrobe'], false);
    expect(textSwitchOn(on)).toBe(true);
    expect(on).toContain(WHY_ON);
    expect(on).not.toContain(OFF_SENDS);
    expect(scriptLineTied(on)).toBe(true);
    // Turned off: today's sentence, still read with the switch.
    const off = render(['wardrobe'], false, false);
    expect(textSwitchOn(off)).toBe(false);
    expect(off).toContain(OFF_SENDS);
    expect(off).not.toContain(WHY_ON);
    expect(scriptLineTied(off)).toBe(true);
    // The script is for Direction: no sentence either way.
    for (const html of [render(['direction'], false), render(['direction'], false, true)]) {
      expect(html).not.toContain(WHY_ON);
      expect(html).not.toContain(OFF_SENDS);
      expect(html).not.toContain('department-copy-script');
    }
  });

  it('makes the roots a copy needs through the store, once, each a step ⌘Z takes back', async () => {
    const id = project.projectId;
    expect(await makeCopyRoots(id, ['wardrobe', 'camera'])).toEqual({ made: ['wardrobe', 'camera'], restored: [] });
    expect(departmentRoot(projectStore.getState().records, id, 'camera')).toBeDefined();
    expect(await makeCopyRoots(id, ['wardrobe', 'camera'])).toEqual({ made: [], restored: [] });
    await projectStore.getState().undo();
    expect(departmentRoot(projectStore.getState().records, id, 'camera')).toBeUndefined();
    expect(departmentRoot(projectStore.getState().records, id, 'wardrobe')).toBeDefined();
    // Camera's root to the Trash: the next copy brings it back, worded as restored.
    await makeCopyRoots(id, ['camera']);
    const root = departmentRoot(projectStore.getState().records, id, 'camera');
    await projectStore.getState().apply([{ kind: 'trash', id: root?.id ?? '' }]);
    expect(await makeCopyRoots(id, ['camera'])).toEqual({ made: [], restored: ['camera'] });
  });

  it('refuses to go on when a root can’t be made, saying which', async () => {
    const id = project.projectId;
    await projectStore.getState().close();
    await expect(makeCopyRoots(id, ['art'])).rejects.toThrow('The Assets folder of Art couldn’t be made, so no copy was written.');
  });
});
