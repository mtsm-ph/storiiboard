import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, RecordType, SbdRecord } from '../../core/model/record';
import type { LoggedOp } from '../../core/ops/ops';
import { describeEdit, lineText } from './summary';

// Sharing in History (D.7 part 2a): a file's or a folder's sharing and its departments, in words, never their stored ids.

const at = '2026-12-12T10:00:00.000Z';
const record = (id: string, type: RecordType, props: Props, parentId: string | null = 'p'): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: 'a',
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: at,
  updatedAt: at,
});
const update = (before: SbdRecord, after: SbdRecord): LoggedOp => ({ id: 'o', seq: 1, groupId: 'g', groupKind: 'edit', recordId: after.id, kind: 'update', before, after, author: 'local', timestamp: at });
const tell = (ops: LoggedOp[]) => lineText(describeEdit(ops, new Set()));
const leads = (props: Props) => record('f', 'folder', { name: 'Leads', ...props });

afterEach(() => {
  setLocale('en');
});

describe('History for sharing (D.7 part 2a)', () => {
  it('names the value and the departments in words', () => {
    // Two fields at once: each named.
    expect(tell([update(leads({}), leads({ sharing: 'sensitive', sharing_departments: ['direction'] }))])).toBe('Leads: sharing, sensitive for');
    expect(tell([update(leads({ sharing: 'everybody' }), leads({ sharing: 'department' }))])).toBe('Leads: sharing Everybody → My department');
    const departments = tell([update(leads({ sharing: 'sensitive', sharing_departments: ['direction'] }), leads({ sharing: 'sensitive', sharing_departments: ['direction', 'cast'] }))]);
    expect(departments).toBe('Leads: sensitive for Direction → Direction, Cast');
  });

  it('says it in Spanish too', () => {
    setLocale('es');
    expect(tell([update(leads({ sharing: 'everybody' }), leads({ sharing: 'sensitive' }))])).toBe('Leads: compartir Todos → Confidencial');
    expect(tell([update(leads({ sharing: 'sensitive', sharing_departments: [] }), leads({ sharing: 'sensitive', sharing_departments: ['direction'] }))])).toBe(
      'Leads: confidencial para — → Dirección',
    );
  });
});
