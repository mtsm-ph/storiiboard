import type { Department } from './department';
import type { SbdRecord } from './record';

// A department's own settings (Kevin, Dec 6; docs/SBD_FORMAT.md, "Department records"): a `department` record under the
// project, made the first time one of its settings changes, never ahead. Today it holds one: whether the assistant may
// read the department's files and folders (`assistant_may_read`, stored only as `false`).

type Records = Readonly<Record<string, SbdRecord>>;

const bySortKey = (a: SbdRecord, b: SbdRecord) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The department's live record under the project, the first by sort key, or null when none has been made. */
export function departmentRecord(records: Records, projectId: string, department: Department): SbdRecord | null {
  const found = Object.values(records)
    .filter((r) => r.type === 'department' && r.parentId === projectId && r.trashedAt === null && r.props.department === department)
    .sort(bySortKey);
  return found[0] ?? null;
}

/** Whether the assistant may read this department's files and folders: yes unless its record says `false`. */
export function assistantMayRead(records: Records, projectId: string, department: Department): boolean {
  return departmentRecord(records, projectId, department)?.props.assistant_may_read !== false;
}
