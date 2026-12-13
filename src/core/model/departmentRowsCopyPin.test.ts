import { describe, expect, it } from 'vitest';
import { COPY_TYPES, copySendsProp, KEPT_EITHER_WAY } from './departmentCopy';
import { DEPARTMENTS } from './department';
import type { RecordType } from './record';
import { DEPARTMENT_ROWS, scopeType } from './suggestionScope';

// Kevin's rule (b), Dec 8 (docs/SBD_FORMAT.md, "Bringing one in (D.4d)"): every field a department's row lets a change
// from its copy set is a prop D.1's table (COPY_TYPES) sends with that department's own records, so a change from a copy
// never sets a prop the copy didn't hold. Field by field, for every department: a new field in a row fails here until
// D.1's table sends it to the department, and a prop D.1 stops sending fails here until the row drops it.

/** The departments whose rows hold availability only (D.3c, Kevin, Dec 8). */
const AVAILABILITY_ONLY: readonly string[] = ['cast', 'client'];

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
        for (const [field, scope] of Object.entries(entry.fields)) {
          const how = Object.hasOwn(rule.props, field) ? rule.props[field] : undefined;
          // D.3c: a field allowed only on the create of a record made in the copy (a stretch's note), which the copy held
          // because it made it, is the one exception: D.1 never sends it, and the row never takes it on anything else.
          if (scope.madeInCopyOnly) {
            expect(`${type}.${field}`, department).toBe('availability.note');
            expect(how, `${department} ${type}.${field}`).toBe('left_out');
            checked.push(`${type}.${field}`);
            continue;
          }
          // Sent whatever the copy's switches say: as stored, or (a frame's ticks) the department's own entry.
          expect(how !== undefined && KEPT_EITHER_WAY.has(how) && how !== 'script_text', `${department} ${type}.${field}: ${String(how)}`).toBe(true);
          checked.push(`${type}.${field}`);
        }
      }
    }
    // Every field of every row was looked at: the frame's ticks, the department's switch, its gear, its day lines, and
    // (D.3b) every prop a plan item holds, for the departments with a layer, and (D.3c) a stretch's dates, state and note.
    expect([...new Set(checked)].sort()).toEqual(
      [
        ...Object.keys(COPY_TYPES.plan_item.props).map((prop) => `plan_item.${prop}`),
        'availability.from',
        'availability.note',
        'availability.state',
        'availability.to',
        'department.assistant_may_read',
        // D.7 part 2b: the folders and files of its tree.
        'folder.name',
        'folder.sharing',
        'folder.sharing_departments',
        'media.folder_id',
        'media.kind',
        'media.sharing',
        'media.sharing_departments',
        'media.source_name',
        'media.title',
        'media.url',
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
      // Cast's and Client's rows hold availability only (D.3c, Kevin, Dec 8): no frame entry at all.
      if (AVAILABILITY_ONLY.includes(department)) expect(entry, department).toBeNull();
      else expect(Object.keys(entry?.fields ?? {}), department).toEqual(['department_status']);
    }
  });

  it('never reaches what a copy leaves out of its own gear: an item seen as view only is never the department’s own', () => {
    // Another department's gear goes without its day rate, owner and notes; the row reaches only its own gear, which keeps them.
    expect(COPY_TYPES.gear_item.viewOnlyProps).toEqual({ day_rate: 'left_out', notes: 'left_out', owner: 'left_out' });
    expect(COPY_TYPES.gear_item.props).toMatchObject({ day_rate: 'keep', notes: 'keep', owner: 'keep' });
    for (const department of DEPARTMENTS) {
      const gear = scopeType(DEPARTMENT_ROWS[`department:${department}`] ?? { id: '', label: 'suggestionScope.assistant', types: {} }, 'gear_item');
      // Cast's and Client's rows hold availability only (D.3c): no gear entry.
      if (AVAILABILITY_ONLY.includes(department)) expect(gear, department).toBeNull();
      else expect(gear?.owns, department).toBeDefined();
    }
  });

  it('sends, under every combination of the copy’s switches, every field of every department’s row (D.3b)', () => {
    let checked = 0;
    for (const leaveOutContacts of [false, true]) {
      for (const leaveOutText of [false, true]) {
        for (const row of Object.values(DEPARTMENT_ROWS)) {
          for (const [type, entry] of Object.entries(row.types)) {
            for (const [field, scope] of Object.entries(entry.fields)) {
              // D.3c: a field allowed only on the create of a record made in the copy is never sent (a stretch's note).
              expect(copySendsProp(type, field, { leaveOutContacts, leaveOutText }), `${row.id} ${type}.${field} contacts:${String(leaveOutContacts)} text:${String(leaveOutText)}`).toBe(
                scope.madeInCopyOnly !== true,
              );
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(4 * 100);
  });

  it('refuses, by the gate a change is held to, a field D.1 leaves out under a switch (D.3b)', () => {
    // None of these is in a row today: the gate is held to them all the same, should a row ever name one.
    const off = { leaveOutContacts: false, leaveOutText: false };
    const on = { leaveOutContacts: true, leaveOutText: true };
    expect(copySendsProp('shot', 'action', { ...off, leaveOutText: true })).toBe(false);
    expect(copySendsProp('shot', 'dialogue', { ...off, leaveOutText: true })).toBe(false);
    expect(copySendsProp('shot', 'action', off)).toBe(true);
    expect(copySendsProp('shot', 'custom', { ...off, leaveOutContacts: true })).toBe(false);
    expect(copySendsProp('location', 'custom', off)).toBe(true);
    expect(copySendsProp('media', 'gps_latitude', { ...off, leaveOutContacts: true })).toBe(false);
    expect(copySendsProp('media', 'taken_at', off)).toBe(true);
    // What depends on more than the switches, or never goes, is refused whatever they say: failing closed.
    for (const switches of [off, on]) {
      expect(copySendsProp('person', 'phone', switches)).toBe(false);
      expect(copySendsProp('location', 'contact_phone', switches)).toBe(false);
      expect(copySendsProp('shoot_day', 'notes', switches)).toBe(false);
      expect(copySendsProp('media', 'source_path', switches)).toBe(false);
      expect(copySendsProp('project', 'company', switches)).toBe(false);
      expect(copySendsProp('project', 'assistant_contact_details', switches)).toBe(false);
      expect(copySendsProp('suggestion', 'kind', switches)).toBe(false);
      expect(copySendsProp('gear_item', 'a_later_prop', switches)).toBe(false);
      expect(copySendsProp('__proto__', 'name', switches)).toBe(false);
      // Hospital details always go; a frame's ticks go as the copy's own departments' entries.
      expect(copySendsProp('location', 'hospital_phone', switches)).toBe(true);
      expect(copySendsProp('shot', 'department_status', switches)).toBe(true);
    }
  });
});
