import type { Department } from '../model/department';
import { departmentRecord } from '../model/departmentSettings';
import type { SbdRecord } from '../model/record';
import type { Change } from './ops';
import { keyAfterKeys } from './order';

// What the AI assistant may read (Kevin, Dec 6; docs/SBD_FORMAT.md): the project's "Let the assistant read contact
// details" and a department's "The assistant may read this department's files". Each is a project edit: one op group,
// in History, undone with ⌘Z. Each prop is stored only in its non-default state and taken off otherwise, so a project
// that never changed them reads exactly as before.

type Records = Readonly<Record<string, SbdRecord>>;

/** The project's contact switch on (`assistant_contact_details: true`) or off (taken off); nothing when already so. */
export function assistantContactDetailsChange(records: Records, projectId: string, on: boolean): Change[] {
  const project = records[projectId];
  if (project?.type !== 'project') return [];
  const current = project.props.assistant_contact_details === true;
  if (current === on) return [];
  return on ? [{ kind: 'update', id: projectId, set: { assistant_contact_details: true } }] : [{ kind: 'update', id: projectId, unset: ['assistant_contact_details'] }];
}

/**
 * A department's flag: off stores `assistant_may_read: false` on its record, made then if it has none (as a
 * department's board is made the first time it's opened); on takes the prop off and leaves the record. Nothing when
 * already so.
 */
export function departmentAssistantChange(
  records: Records,
  projectId: string,
  department: Department,
  mayRead: boolean,
  id: string = crypto.randomUUID(),
): Change[] {
  if (records[projectId]?.type !== 'project') return [];
  const record = departmentRecord(records, projectId, department);
  const current = record?.props.assistant_may_read !== false;
  if (current === mayRead) return [];
  if (record) return mayRead ? [{ kind: 'update', id: record.id, unset: ['assistant_may_read'] }] : [{ kind: 'update', id: record.id, set: { assistant_may_read: false } }];
  // Past an odd imported key, after the last readable one (6.23), in the Trash too, so a restored one never shares a key.
  const sortKey = keyAfterKeys(
    Object.values(records)
      .filter((r) => r.type === 'department' && r.parentId === projectId)
      .map((r) => r.sortKey),
  );
  return [{ kind: 'create', record: { id, type: 'department', parentId: projectId, sortKey, props: { department, assistant_may_read: false } } }];
}
