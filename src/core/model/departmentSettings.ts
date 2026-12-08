import type { Department } from './department';
import type { SbdRecord } from './record';

// A department's own settings (Kevin, Dec 6; docs/SBD_FORMAT.md, "Department records"): a `department` record under the
// project, made the first time one of its settings changes, never ahead. Today it holds one: whether the assistant may
// read the department's files and folders (`assistant_may_read`, stored only as `false`).

type Records = Readonly<Record<string, SbdRecord>>;

const bySortKey = (a: SbdRecord, b: SbdRecord) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Each department's deciding record: its live `department` record under the project, the first by sort key. The one
 * rule both the department's screen and the assistant's flags read (round 3), so two records for one department never
 * read one way here and another there. `projectId` null reads records under any parent (a test's loose records).
 */
export function departmentRecords(records: Records, projectId: string | null): ReadonlyMap<string, SbdRecord> {
  const found = Object.values(records)
    .filter((r) => r.type === 'department' && (projectId === null || r.parentId === projectId) && r.trashedAt === null && typeof r.props.department === 'string')
    .sort(bySortKey);
  const first = new Map<string, SbdRecord>();
  for (const record of found) {
    const department = record.props.department as string;
    if (!first.has(department)) first.set(department, record);
  }
  return first;
}

/** The department's live record under the project, the first by sort key, or null when none has been made. */
export function departmentRecord(records: Records, projectId: string, department: Department): SbdRecord | null {
  return departmentRecords(records, projectId).get(department) ?? null;
}

/** Whether the assistant may read this department's files and folders: yes unless its record says `false`. */
export function assistantMayRead(records: Records, projectId: string, department: Department): boolean {
  return departmentRecord(records, projectId, department)?.props.assistant_may_read !== false;
}
