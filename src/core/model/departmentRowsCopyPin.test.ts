import { describe, expect, it } from 'vitest';
import { COPY_TYPES, KEPT_EITHER_WAY } from './departmentCopy';
import { DEPARTMENTS } from './department';
import type { RecordType } from './record';
import { DEPARTMENT_ROWS, scopeType } from './suggestionScope';

// Kevin's rule (b), Dec 8 (docs/SBD_FORMAT.md, "Bringing one in (D.4d)"): every field a department's row lets a change
// from its copy set is a prop D.1's table (COPY_TYPES) sends with that department's own records, so a change from a copy
// never sets a prop the copy didn't hold. Field by field, for every department: a new field in a row fails here until
// D.1's table sends it to the department, and a prop D.1 stops sending fails here until the row drops it.

describe('a department’s row holds only what its copy holds', () => {
  it('names, for every department, only props its own records carry into its copy', () => {
    const checked: string[] = [];
    for (const department of DEPARTMENTS) {
      const row = DEPARTMENT_ROWS[`department:${department}`];
      expect(row, department).toBeDefined();
      if (!row) continue;
      for (const [type, entry] of Object.entries(row.types)) {
        const rule = COPY_TYPES[type as RecordType];
        expect(rule, `${department} ${type}`).toBeDefined();
        // A department's own records go as its own (their `props`, never `viewOnlyProps`); a shared record goes to every copy.
        expect(['shared', 'department'], `${department} ${type}`).toContain(rule.class);
        if (rule.class === 'department') expect(rule.departmentBy, `${department} ${type}`).toBe('prop');
        for (const field of Object.keys(entry.fields)) {
          const how = Object.hasOwn(rule.props, field) ? rule.props[field] : undefined;
          // Sent whatever the copy's switches say: as stored, or (a frame's ticks) the department's own entry.
          expect(how !== undefined && KEPT_EITHER_WAY.has(how) && how !== 'script_text', `${department} ${type}.${field}: ${String(how)}`).toBe(true);
          checked.push(`${type}.${field}`);
        }
      }
    }
    // Every field of every row was looked at: the frame's ticks, the department's switch, its gear, its day lines.
    expect([...new Set(checked)].sort()).toEqual(
      [
        'department.assistant_may_read',
        'department.department',
        'gear_item.camera_letter',
        'gear_item.day_rate',
        'gear_item.department',
        'gear_item.focal_equivalent',
        'gear_item.focal_max_mm',
        'gear_item.focal_min_mm',
        'gear_item.kind',
        'gear_item.name',
        'gear_item.notes',
        'gear_item.owner',
        'gear_item.quantity',
        'gear_item.sensor_height_mm',
        'gear_item.sensor_mode',
        'gear_item.sensor_width_mm',
        'gear_item.source',
        'gear_item.squeeze',
        'gear_item.watts',
        'shoot_day.gear_ids',
        'shot.department_status',
      ].sort(),
    );
  });

  it('keeps the frame’s ticks to the department’s own entry, which its copy holds', () => {
    expect(COPY_TYPES.shot.props.department_status).toBe('by_department');
    for (const department of DEPARTMENTS) {
      const entry = scopeType(DEPARTMENT_ROWS[`department:${department}`] ?? { id: '', label: 'suggestionScope.assistant', types: {} }, 'shot');
      expect(Object.keys(entry?.fields ?? {}), department).toEqual(['department_status']);
    }
  });

  it('never reaches what a copy leaves out of its own gear: an item seen as view only is never the department’s own', () => {
    // Another department's gear goes without its day rate, owner and notes; the row reaches only its own gear, which keeps them.
    expect(COPY_TYPES.gear_item.viewOnlyProps).toEqual({ day_rate: 'left_out', notes: 'left_out', owner: 'left_out' });
    expect(COPY_TYPES.gear_item.props).toMatchObject({ day_rate: 'keep', notes: 'keep', owner: 'keep' });
    for (const department of DEPARTMENTS) {
      const gear = scopeType(DEPARTMENT_ROWS[`department:${department}`] ?? { id: '', label: 'suggestionScope.assistant', types: {} }, 'gear_item');
      expect(gear?.owns, department).toBeDefined();
    }
  });
});
