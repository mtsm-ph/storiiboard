import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, RecordType, SbdRecord } from '../../core/model/record';
import type { LoggedOp } from '../../core/ops/ops';
import { describeEdit, lineText } from './summary';

// The assistant's switches in History (Kevin, Dec 6; round 3): the step that first makes a department's record names the
// department and the setting, never "1 change"; a switch taken off reads as its default, never as "—".

const at = '2026-12-07T10:00:00.000Z';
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
const create = (after: SbdRecord): LoggedOp => ({ id: 'o', seq: 1, groupId: 'g', groupKind: 'edit', recordId: after.id, kind: 'create', before: null, after, author: 'local', timestamp: at });
const tell = (ops: LoggedOp[]) => lineText(describeEdit(ops, new Set()));

const project = (props: Props) => record('p', 'project', { name: 'Harbor Lights', ...props }, null);
const sound = (props: Props) => record('d', 'department', { department: 'sound', ...props });
const robin = (props: Props) => record('robin', 'person', { name: 'Robin Vale', ...props });

afterEach(() => {
  setLocale('en');
});

describe('History for the assistant’s switches (round 3)', () => {
  it('names the department and the setting on the step that makes its record', () => {
    expect(tell([create(sound({ assistant_may_read: false }))])).toBe('Sound: assistant may read its files on → off');
    expect(tell([update(sound({ assistant_may_read: false }), sound({}))])).toBe('Sound: assistant may read its files off → on');
  });

  it('reads a switch taken off as its default, never as nothing', () => {
    expect(tell([update(project({}), project({ assistant_contact_details: true }))])).toBe('The project: assistant reads contact details off → on');
    expect(tell([update(project({ assistant_contact_details: true }), project({}))])).toBe('The project: assistant reads contact details on → off');
    expect(tell([update(robin({ assistant_all_departments: true }), robin({}))])).toBe('Robin Vale: may let the assistant read every department on → off');
  });

  it('says it in Spanish too', () => {
    setLocale('es');
    expect(tell([create(sound({ assistant_may_read: false }))])).toBe('Sonido: el asistente puede leer sus archivos activado → desactivado');
    expect(tell([update(project({ assistant_contact_details: true }), project({}))])).toBe('El proyecto: el asistente lee los datos de contacto activado → desactivado');
  });
});
