import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { frameNoteChange } from '../ops/departmentStatusEdits';
import type { Change } from '../ops/ops';
import { assistantView, TAKEN_OUT } from './assistantView';
import { copyChanges, type LogGroup, type LogOp } from './copyChanges';
import { typedContacts, typedPlaceName, typedPlaces, type CopyChoice } from './departmentCopy';
import { cleanNote, departmentStatuses, NOTE_MAX, statusText, storedStatuses, withNote, withState } from './departmentStatus';
import type { Props, SbdRecord } from './record';
import { approvalBasis, approvalState, sceneApprovals, withMySceneApproval } from './sceneApprovals';
import { NO_SLATE_NUMBERS } from './shotNumbers';
import { proposedChange, reviewFlagWords, type Proposal, type SuggestionFlag } from './suggestion';
import { departmentRow } from './suggestionScope';

// A department's own note on a frame (D.3d, Kevin Dec 8; docs/SBD_FORMAT.md "What a department may change"): `note` in
// its entry of `department_status`, read and written by the model, allowed in that department's row alone, sent by its
// copy, named by the copy's window, scrubbed for the assistant, and counted in that department's approval. Made-up names
// only: Harbor Lights, Robin Vale.

afterEach(() => {
  setLocale('en');
});

const at = '2026-12-08T10:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: at,
  updatedAt: at,
});
const recordsOf = (...list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));

/** One update written over the records, as ops.ts applies it. */
function applied(records: Record<string, SbdRecord>, changes: readonly Change[]): Record<string, SbdRecord> {
  const out = { ...records };
  for (const change of changes) {
    if (change.kind !== 'update') throw new Error(`unexpected ${change.kind}`);
    const now = out[change.id];
    if (!now) throw new Error(`no ${change.id}`);
    const unset = new Set(change.unset ?? []);
    const props: Props = Object.fromEntries(Object.entries({ ...now.props, ...change.set }).filter(([key]) => !unset.has(key)));
    out[change.id] = { ...now, props };
  }
  return out;
}

const PHONE = '+1 555 0142 123';

const harbor = (status: Props['department_status'] = { wardrobe: { priority: true } }) =>
  recordsOf(
    record('p', 'project', null, { title: 'Harbor Lights' }),
    record('sc1', 'scene', 'p', { number: '1', name: 'DECK' }),
    record('f1', 'shot', 'sc1', { number: '1A', department_status: status ?? {} }),
  );

describe('the note in the status model', () => {
  it('reads a note, and writes one trimmed, beside the ticks and whatever a newer version keeps', () => {
    const statuses = departmentStatuses({ department_status: { wardrobe: { working: true, note: 'Hem the coat', later: 1 } } });
    expect(statuses.wardrobe?.note).toBe('Hem the coat');
    const next = withNote(statuses, 'wardrobe', '  Rain coat over the dress  ');
    expect(next && storedStatuses(next)).toEqual({ wardrobe: { later: 1, working: true, note: 'Rain coat over the dress' } });
    // A note alone keeps the entry.
    const alone = withNote({}, 'art', 'Old map on the wall');
    expect(alone && storedStatuses(alone)).toEqual({ art: { note: 'Old map on the wall' } });
  });

  it('takes the note off for empty text, and changes nothing when it already reads so', () => {
    const statuses = departmentStatuses({ department_status: { wardrobe: { done: true, note: 'Hem' } } });
    const off = withNote(statuses, 'wardrobe', '   ');
    expect(off && storedStatuses(off)).toEqual({ wardrobe: { done: true } });
    expect(withNote(statuses, 'wardrobe', ' Hem ')).toBeNull();
    expect(withNote({}, 'wardrobe', '')).toBeNull();
  });

  it('cuts a note to 2,000 characters, never between the halves of a surrogate pair', () => {
    expect(NOTE_MAX).toBe(2000);
    expect(cleanNote('a'.repeat(2500))).toHaveLength(2000);
    // An emoji across the bound is left out whole.
    const across = `${'a'.repeat(1999)}🎬b`;
    expect(cleanNote(across)).toBe('a'.repeat(1999));
    // A paste cut by the field's maxLength, ending on a lone high surrogate, loses it.
    expect(cleanNote(`${'a'.repeat(1999)}\ud83c`)).toBe('a'.repeat(1999));
    expect(cleanNote(`${'a'.repeat(1998)}🎬`)).toBe(`${'a'.repeat(1998)}🎬`);
    // Cut, then trimmed: no space left at the end.
    expect(cleanNote(`${'a'.repeat(1999)} bbb`)).toBe('a'.repeat(1999));
  });

  it('shows a note it can’t read as none, keeps it as stored through a tick, and replaces it only with typed text', () => {
    for (const odd of [42, { text: 'x' }, 'b'.repeat(2001), null, true]) {
      const props: Props = { department_status: { wardrobe: { working: true, note: odd } } };
      const statuses = departmentStatuses(props);
      expect(statuses.wardrobe?.note).toBe('');
      expect(storedStatuses(withState(statuses, 'wardrobe', 'done', true))).toEqual({ wardrobe: { working: true, note: odd, done: true } });
      // Emptying a field that shows none never touches it.
      expect(withNote(statuses, 'wardrobe', '')).toBeNull();
      const typed = withNote(statuses, 'wardrobe', 'Hem');
      expect(typed && storedStatuses(typed)).toEqual({ wardrobe: { working: true, note: 'Hem' } });
    }
    // An entry holding only an odd note is still an entry.
    expect(Object.keys(departmentStatuses({ department_status: { wardrobe: { note: 7 } } }))).toEqual(['wardrobe']);
  });

  it('says the note in History’s words, cut short in a list', () => {
    expect(statusText({ working: true, note: 'Hem the coat' })).toBe('Working on it, note “Hem the coat”');
    expect(statusText({ note: `${'a'.repeat(50)}\nb` }, true)).toBe(`note “${'a'.repeat(39)}…”`);
    expect(statusText({ note: 9 })).toBe('—');
    setLocale('es');
    expect(statusText({ note: 'Dobladillo' })).toBe('nota “Dobladillo”');
  });
});

describe('the note as the Inspector edits it', () => {
  it('writes one update on a live frame, and nothing when it reads so already', () => {
    const records = harbor();
    const changes = frameNoteChange(records, 'f1', 'wardrobe', '  Rain coat  ');
    expect(changes).toEqual([{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { priority: true, note: 'Rain coat' } } }, unset: ['departments'] }]);
    const after = applied(records, changes);
    expect(frameNoteChange(after, 'f1', 'wardrobe', 'Rain coat')).toEqual([]);
    expect(frameNoteChange(records, 'gone', 'wardrobe', 'x')).toEqual([]);
    expect(frameNoteChange(records, 'sc1', 'wardrobe', 'x')).toEqual([]);
  });
});

const WARDROBE = departmentRow('wardrobe');
const update = (props: Props, before: Props = {}): Proposal => ({
  kind: 'update',
  targetId: 'f1',
  targetType: 'shot',
  targetUpdatedAt: at,
  data: { kind: 'update', props: new Map(Object.entries(props)), before: new Map(Object.entries(before)) },
});
const isNoEdit = (flag: SuggestionFlag): boolean => flag.kind === 'cant_apply' && flag.why === 'no_edit';
const flagsOf = (proposal: Proposal, records = harbor()) => proposedChange(records, 'p', proposal, WARDROBE, NO_SLATE_NUMBERS, 'flags').flags.filter((f) => !isNoEdit(f));
const invalid = (problem: string) => [{ kind: 'invalid', field: 'department_status', problem }];

describe('the note in a department’s row', () => {
  it('applies its own note through the Inspector’s edit, beside its ticks, every other entry kept', () => {
    const records = harbor({ wardrobe: { priority: true }, camera: { done: true, note: 'B body' } });
    const done = proposedChange(records, 'p', update({ department_status: { wardrobe: { working: true, note: ' Rain coat ' } } }), WARDROBE, NO_SLATE_NUMBERS);
    expect(done.flags).toEqual([]);
    const after = applied(records, done.writes);
    expect(after.f1?.props.department_status).toEqual({ wardrobe: { priority: true, working: true, note: 'Rain coat' }, camera: { done: true, note: 'B body' } });
    // Null takes it off.
    const off = proposedChange(after, 'p', update({ department_status: { wardrobe: { note: null } } }), WARDROBE, NO_SLATE_NUMBERS);
    expect(applied(after, off.writes).f1?.props.department_status).toEqual({ wardrobe: { priority: true, working: true }, camera: { done: true, note: 'B body' } });
  });

  it('refuses another department’s note, a note past the bound or not text, and never writes over one it can’t read', () => {
    expect(flagsOf(update({ department_status: { camera: { note: 'Use A' } } }))).toContainEqual(invalid('not_own')[0]);
    expect(flagsOf(update({ department_status: { wardrobe: { note: 'a'.repeat(2001) } } }))).toEqual(invalid('too_long'));
    expect(flagsOf(update({ department_status: { wardrobe: { note: 'a'.repeat(2000) } } }))).toEqual([]);
    // Bounded as it would be stored: trimmed first (review L9).
    expect(flagsOf(update({ department_status: { wardrobe: { note: `  ${'a'.repeat(2000)}
 ` } } }))).toEqual([]);
    expect(flagsOf(update({ department_status: { wardrobe: { note: ` ${'a'.repeat(2001)} ` } } }))).toEqual(invalid('too_long'));
    expect(flagsOf(update({ department_status: { wardrobe: { note: 5 } } }))).toEqual(invalid('type'));
    const odd = harbor({ wardrobe: { note: 42 } });
    expect(flagsOf(update({ department_status: { wardrobe: { note: 'Hem' } } }), odd)).toEqual(invalid('unreadable'));
    // A tick alone leaves the odd note as it is, and is taken.
    expect(flagsOf(update({ department_status: { wardrobe: { done: true } } }), odd)).toEqual([]);
  });

  it('says another department’s entry in words of its own, en and es (review L4)', () => {
    const flag: SuggestionFlag = { kind: 'invalid', field: 'department_status', problem: 'not_own' };
    expect(reviewFlagWords(flag, 'shot')).toBe('Can’t be applied: it changes another department’s entry.');
    setLocale('es');
    expect(reviewFlagWords(flag, 'shot')).toBe('No se puede aplicar: cambia la entrada de otro departamento.');
  });

  it('reads changed since by the note as the Inspector shows it', () => {
    const records = harbor({ wardrobe: { note: 'Hem' } });
    const flags = flagsOf(update({ department_status: { wardrobe: { note: 'Rain coat' } } }, { department_status: { wardrobe: { note: null } } }), records);
    expect(flags).toEqual([
      {
        kind: 'changed_since',
        fields: [{ field: 'department_status', then: { wardrobe: { note: null } }, suggested: { wardrobe: { note: 'Rain coat' } }, now: { wardrobe: { note: 'Hem' } } }],
      },
    ]);
  });
});

describe('the note a copy sends', () => {
  const group = (id: string, seq: number, kind: string): LogGroup => ({ id, seq, kind, targetGroupId: null, author: 'Robin Vale', timestamp: `2026-12-09T08:00:0${String(seq)}.000Z` });
  const frame = (status: Props['department_status']) => record('f1', 'shot', 'sc1', { number: '1A', department_status: status ?? {} });
  const send = (from: Props['department_status'], to: Props['department_status']) => {
    const before = frame(from);
    const after = frame(to);
    const ops: LogOp[] = [{ groupId: 'a', seq: 1, recordId: 'f1', before, after }];
    return copyChanges({ ...harbor(), f1: after }, { groups: [group('made', 1, 'copy_made'), group('a', 2, 'edit')], ops }, { departments: ['wardrobe'] });
  };

  it('sends its own note with what it was, and keeps another department’s in the copy', () => {
    const sent = send({ wardrobe: { priority: true } }, { wardrobe: { priority: true, note: 'Rain coat' } });
    expect(sent.kept).toBe(0);
    expect(sent.changes[0]?.ops[0]?.data).toEqual({ props: { department_status: { wardrobe: { note: 'Rain coat' } } }, before: { department_status: { wardrobe: { note: null } } } });
    const off = send({ wardrobe: { note: 'Rain coat', working: true } }, { wardrobe: { working: true } });
    expect(off.changes[0]?.ops[0]?.data).toEqual({ props: { department_status: { wardrobe: { note: null } } }, before: { department_status: { wardrobe: { note: 'Rain coat' } } } });
    const other = send({ camera: { note: 'A' } }, { camera: { note: 'B' } });
    expect(other).toMatchObject({ changes: [], kept: 1 });
  });

  it('never sends a note from a department whose row holds no frames: a Cast copy’s is counted as kept (review L2)', () => {
    const cast = (from: Props['department_status'], to: Props['department_status']) => {
      const ops: LogOp[] = [{ groupId: 'a', seq: 1, recordId: 'f1', before: frame(from), after: frame(to) }];
      return copyChanges({ ...harbor(), f1: frame(to) }, { groups: [group('made', 1, 'copy_made'), group('a', 2, 'edit')], ops }, { departments: ['cast'] });
    };
    expect(cast({}, { cast: { note: 'Robin arrives at 6' } })).toMatchObject({ changes: [], kept: 1 });
    expect(cast({}, { cast: { working: true } })).toMatchObject({ changes: [], kept: 1 });
  });

  it('never sends a note it can’t read, and counts it as kept when it changed', () => {
    expect(send({ wardrobe: { note: 42 } }, { wardrobe: { note: 'Hem' } })).toMatchObject({ changes: [], kept: 1 });
    expect(send({ wardrobe: { note: 42 } }, { wardrobe: { note: 42, done: true } }).changes[0]?.ops[0]?.data).toEqual({
      props: { department_status: { wardrobe: { done: true } } },
      before: { department_status: { wardrobe: { done: false } } },
    });
  });
});

describe('the copy window’s list of typed contacts', () => {
  const CHOICE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: true, leaveOutText: false };

  it('names a note holding a phone number by the frame and the department, never the value', () => {
    const records = harbor({ wardrobe: { working: true, note: `Fitter ${PHONE}` }, camera: { note: `Rental ${PHONE}` } });
    const found = typedContacts(records, 'p', CHOICE);
    expect(found).toEqual([{ type: 'shot', id: 'f1', prop: 'department_status', name: 'Frame 1A', department: 'wardrobe' }]);
    expect(typedPlaces(found).map(typedPlaceName)).toEqual(['Frame 1A, Wardrobe note']);
    expect(JSON.stringify(found)).not.toContain('0142');
    setLocale('es');
    expect(typedPlaceName(found[0] ?? { type: 'shot', id: '', prop: '', name: '' })).toBe('Frame 1A, Nota de Vestuario');
  });

  it('names the frame alone for a hit outside an entry’s note (review L6)', () => {
    const records = harbor({ wardrobe: { working: true, later: `Fitter ${PHONE}` } });
    const found = typedContacts(records, 'p', CHOICE);
    expect(found).toEqual([{ type: 'shot', id: 'f1', prop: 'department_status', name: 'Frame 1A' }]);
    expect(typedPlaces(found).map(typedPlaceName)).toEqual(['Frame 1A']);
    // Both: the note by its department, the rest by the frame.
    const both = typedContacts(harbor({ wardrobe: { note: `Fitter ${PHONE}`, later: 'robin.vale@example.com' } }), 'p', CHOICE);
    expect(typedPlaces(both).map(typedPlaceName)).toEqual(['Frame 1A, Wardrobe note', 'Frame 1A']);
  });

  it('names two departments’ notes on one frame apart', () => {
    const records = harbor({ wardrobe: { note: `Fitter ${PHONE}` }, hmu: { note: 'robin.vale@example.com' } });
    const found = typedContacts(records, 'p', { ...CHOICE, departments: ['wardrobe', 'hmu'] });
    expect(typedPlaces(found).map(typedPlaceName).sort()).toEqual(['Frame 1A, HMU note', 'Frame 1A, Wardrobe note'].sort());
    expect(typedContacts(harbor({ wardrobe: { note: 'Hem the coat' } }), 'p', CHOICE)).toEqual([]);
  });
});

describe('the note the assistant reads', () => {
  it('is typed text: a phone number or an email taken out, the ticks as stored, with the contact switch off or on', () => {
    for (const on of [false, true]) {
      const records = harbor({ wardrobe: { working: true, note: `Fitter Robin ${PHONE} or robin.vale@example.com` }, camera: { done: true } });
      const project = records.p;
      if (!project) throw new Error('no project');
      records.p = { ...project, props: { ...project.props, assistant_contact_details: on } };
      const given = assistantView(records).given.f1?.props.department_status;
      expect(given).toEqual({ wardrobe: { working: true, note: `Fitter Robin ${TAKEN_OUT} or ${TAKEN_OUT}` }, camera: { done: true } });
    }
    // A plain note goes as typed.
    expect(assistantView(harbor({ wardrobe: { note: 'Hem the coat' } })).given.f1?.props.department_status).toEqual({ wardrobe: { note: 'Hem the coat' } });
    // A status out of shape is read whole as text.
    expect(assistantView(harbor({ wardrobe: `Fitter ${PHONE}` })).given.f1?.props.department_status).toEqual({ wardrobe: `Fitter ${TAKEN_OUT}` });
  });
});

describe('the note and the scene’s approvals', () => {
  it('turns that department’s approval changed when typed after it, never another’s', () => {
    let records = harbor({ wardrobe: { working: true }, camera: { done: true } });
    const approver = { name: 'Robin Vale', roles: ['dp' as const], at };
    for (const department of ['wardrobe', 'camera']) {
      const scene = records.sc1;
      if (!scene) throw new Error('no scene');
      const approvals = withMySceneApproval(scene.props, department, approver, approvalBasis(records, 'sc1', department)) ?? {};
      records = { ...records, sc1: { ...scene, props: { ...scene.props, department_approvals: approvals } } };
    }
    const state = (department: string) => approvalState(sceneApprovals(records.sc1?.props ?? {})[department] ?? [], approvalBasis(records, 'sc1', department));
    expect([state('wardrobe'), state('camera')]).toEqual(['approved', 'approved']);
    records = applied(records, frameNoteChange(records, 'f1', 'wardrobe', 'Rain coat over the dress'));
    expect([state('wardrobe'), state('camera')]).toEqual(['changed', 'approved']);
    // Taken off again, it reads as it was approved.
    records = applied(records, frameNoteChange(records, 'f1', 'wardrobe', ''));
    expect(state('wardrobe')).toBe('approved');
  });
});
