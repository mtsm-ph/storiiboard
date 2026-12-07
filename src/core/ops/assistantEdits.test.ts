import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contactDetailsAllowed, departmentFlagsOf } from '../model/assistantView';
import { assistantMayRead } from '../model/departmentSettings';
import type { Props, SbdRecord } from '../model/record';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { personAssistantAllDepartmentsChange } from '../../features/people/personEdits';
import { assistantContactDetailsChange, departmentAssistantChange } from './assistantEdits';
import { apply, getRecord, loadRecords, log, undo, type Change } from './ops';

// What the AI assistant may read (Kevin, Dec 6): the project's contact switch, a department's flag and a person's
// switch, each a project edit, one op group, in History, undone with one undo. Made-up project: "Harbor Lights".

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [{ kind: 'create', record: { id: 'robin', type: 'person', parentId: project.projectId, sortKey: 'a', props: { name: 'Robin Vale' } } }]);
});

afterEach(async () => {
  await project.close();
  folder.remove();
});

const recordsNow = async (): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
const propsOf = async (id: string): Promise<Props> => (await getRecord(project.file, id))?.props ?? {};

async function edit(build: (records: Record<string, SbdRecord>) => Change[]): Promise<Change[]> {
  const changes = build(await recordsNow());
  if (changes.length > 0) await apply(project.file, changes, { author: 'Robin Vale' });
  return changes;
}

describe('the project’s "Let the assistant read contact details"', () => {
  it('stores true when on and takes the prop off when off, each one op group, undone with one undo', async () => {
    const groups = (await log(project.file)).length;
    expect(contactDetailsAllowed(await recordsNow())).toBe(false);
    await edit((records) => assistantContactDetailsChange(records, project.projectId, true));
    expect((await propsOf(project.projectId)).assistant_contact_details).toBe(true);
    expect(contactDetailsAllowed(await recordsNow())).toBe(true);
    expect((await log(project.file)).length).toBe(groups + 1);
    // In History: the project before and after.
    const ops = await project.file.query(`SELECT before, after FROM ops WHERE record_id = '${project.projectId}' ORDER BY seq`);
    const last = ops.at(-1);
    expect((JSON.parse(String(last?.before)) as { props: Props }).props.assistant_contact_details).toBeUndefined();
    expect((JSON.parse(String(last?.after)) as { props: Props }).props.assistant_contact_details).toBe(true);
    // Already on: nothing.
    expect(await edit((records) => assistantContactDetailsChange(records, project.projectId, true))).toEqual([]);
    await edit((records) => assistantContactDetailsChange(records, project.projectId, false));
    expect(Object.hasOwn(await propsOf(project.projectId), 'assistant_contact_details')).toBe(false);
    await undo(project.file);
    expect((await propsOf(project.projectId)).assistant_contact_details).toBe(true);
    await undo(project.file);
    expect(Object.hasOwn(await propsOf(project.projectId), 'assistant_contact_details')).toBe(false);
    expect(contactDetailsAllowed(await recordsNow())).toBe(false);
  });

  it('changes nothing for a project id that isn’t the project', async () => {
    expect(assistantContactDetailsChange(await recordsNow(), 'robin', true)).toEqual([]);
  });
});

describe('a department’s "The assistant may read this department’s files"', () => {
  it('makes the department’s record the first time it is turned off, then sets and takes off the flag on it', async () => {
    expect(assistantMayRead(await recordsNow(), project.projectId, 'sound')).toBe(true);
    // On already: nothing, and no record made ahead.
    expect(await edit((records) => departmentAssistantChange(records, project.projectId, 'sound', true))).toEqual([]);
    const made = await edit((records) => departmentAssistantChange(records, project.projectId, 'sound', false, 'dept-sound'));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ kind: 'create', record: { id: 'dept-sound', type: 'department', parentId: project.projectId, props: { department: 'sound', assistant_may_read: false } } });
    expect(assistantMayRead(await recordsNow(), project.projectId, 'sound')).toBe(false);
    // Another department reads as before.
    expect(assistantMayRead(await recordsNow(), project.projectId, 'camera')).toBe(true);
    expect([...departmentFlagsOf(await recordsNow()).hidden]).toEqual(['sound']);
    expect(departmentFlagsOf(await recordsNow()).exempt.size).toBe(0);
    // On again: the prop is taken off, the record stays; off again: set on the same record, no second one.
    await edit((records) => departmentAssistantChange(records, project.projectId, 'sound', true));
    expect(await propsOf('dept-sound')).toEqual({ department: 'sound' });
    expect(departmentFlagsOf(await recordsNow()).hidden.size).toBe(0);
    await edit((records) => departmentAssistantChange(records, project.projectId, 'sound', false));
    expect(await propsOf('dept-sound')).toEqual({ department: 'sound', assistant_may_read: false });
    expect(Object.values(await recordsNow()).filter((r) => r.type === 'department')).toHaveLength(1);
    // Each undone with one undo.
    await undo(project.file);
    expect(assistantMayRead(await recordsNow(), project.projectId, 'sound')).toBe(true);
    await undo(project.file);
    expect(assistantMayRead(await recordsNow(), project.projectId, 'sound')).toBe(false);
    await undo(project.file);
    expect(await getRecord(project.file, 'dept-sound')).toBeNull();
  });
});

describe('a person’s "May let the assistant read every department"', () => {
  it('stores true when on, takes it off when off, one op each, undone with one undo', async () => {
    await edit((records) => personAssistantAllDepartmentsChange(records, 'robin', true));
    expect((await propsOf('robin')).assistant_all_departments).toBe(true);
    expect(await edit((records) => personAssistantAllDepartmentsChange(records, 'robin', true))).toEqual([]);
    await edit((records) => personAssistantAllDepartmentsChange(records, 'robin', false));
    expect(Object.hasOwn(await propsOf('robin'), 'assistant_all_departments')).toBe(false);
    await undo(project.file);
    expect((await propsOf('robin')).assistant_all_departments).toBe(true);
    // The server's flags never read it: who is asking can't be told from the file.
    expect(departmentFlagsOf(await recordsNow()).exempt.size).toBe(0);
  });
});
