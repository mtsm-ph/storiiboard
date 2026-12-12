import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lineText, describeEdit } from '../../features/history/summary';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import { isCopyTrustGuardFailure } from '../storage/copiesSql';
import type { Statement } from '../storage/driver';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { readSignedChangeFile, writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { copiesOf } from '../storage/departmentCopy';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile, bringInCopyFile, copyBringInChanges, createIdsOf, heldSince, trustedBringIn } from './copyBringIn';
import { NO_SLATE_NUMBERS } from '../model/shotNumbers';
import { apply, loadRecords, log, opsOfGroups, setCopyTrust, undo } from './ops';

// A trusted copy's file brought in (D.5b; docs/SBD_FORMAT.md, "A trusted copy", On import): in the bring-in's one op
// group, each change new in the file that passes the strict rule (no flag at all) is applied, in the file's order,
// against the records as the earlier changes leave them; the rest stay pending, for a person. One ⌘Z takes the whole
// file back. Real signed files, as copyBringIn.test.ts writes them. Made-up names: Harbor Lights, Robin Vale, Mara Reed.

const bytes = (text: string) => new TextEncoder().encode(text);
const keyOf = (seed: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + seed) % 256)).toString('base64url');
const WARDROBE_KEY = keyOf(1);
const PAIR_KEY = keyOf(2);
const CREW_KEY = keyOf(4);
const WARDROBE_COPY = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const PAIR_COPY = '7a2d1e3f-9b5c-4d4e-8f30-2b1cad9e8f70';
const CREW_COPY = 'ad5f4162-ce8f-4071-b263-5e4fd0c1b2a3';
const F1 = '0f1a0000-0000-4000-8000-000000000001';
const COAT = '0c0a7000-0000-4000-8000-000000000002';
const BOOTS = '0b007500-0000-4000-8000-000000000003';
const SCARF = '05ca7f00-0000-4000-8000-000000000005';
const HAT = '0a700000-0000-4000-8000-000000000006';
const VEST = '0e570000-0000-4000-8000-000000000007';
const GLOVES = '091e0000-0000-4000-8000-000000000008';
const BELT = '0be10000-0000-4000-8000-000000000009';

let madeAt = '';
let folder: TestFolder;
let project: Project;
let projectId: string;

const entry = (copyId: string, key: string, departments: string[]) => ({ copy_id: copyId, departments, made_at: madeAt, made_by: null, key, revoked_at: null, made: true });

const group = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const fileId = (n: number) => `8d0f3c52-5a0e-4c47-9a7e-${String(n).padStart(12, '0')}`;
const at = '2026-12-09T08:00:00.000Z';

type Op = SignedBody['changes'][number]['ops'][number];
type Change = SignedBody['changes'][number];
const change = (n: number, ops: Op[]): Change => ({ group: group(n), at, author: 'Robin Vale', ops });

const rename = (id: string, name: string, was: string): Op => ({ kind: 'update', target: { id, type: 'gear_item', label: was, updated_at: at }, data: { props: { name }, before: { name: was } } });
const gearCreate = (id: string, name: string): Op => ({
  kind: 'create',
  target: { id, type: 'gear_item', label: name },
  data: { type: 'gear_item', parent_id: projectId, after_id: null, props: { name, department: 'wardrobe', quantity: 1, source: 'owned' } },
});
/** A trash, as the copy saw the record: at its time now. */
const trash = async (id: string, label: string): Promise<Op> => ({ kind: 'trash', target: { id, type: 'gear_item', label, updated_at: (await records())[id]?.updatedAt ?? at } });
const status = (props: Props, before: Props): Op => ({
  kind: 'update',
  target: { id: F1, type: 'shot', label: 'SC 01 · 1A', updated_at: at },
  data: { props: { department_status: props }, before: { department_status: before } },
});

async function signed(copyId: string, key: string, changes: Change[], n = 1): Promise<Uint8Array> {
  const body: SignedBody = { id: fileId(n), projectId, projectName: 'Harbor Lights', copyId, createdAt: '2026-12-09T09:00:00.000Z', sender: { name: 'Robin Vale' }, changes };
  return bytes(await writeSignedChangeFile(body, key));
}

const records = async (): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(project.file)).map((record) => [record.id, record]));
const suggestions = async (): Promise<SbdRecord[]> =>
  (await loadRecords(project.file)).filter((record) => record.type === 'suggestion').sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
const bring = (file: Uint8Array) => bringInAnyChangeFile(project.file, projectId, file, { author: 'Robin Vale' });

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
  const gear = (id: string, name: string, department: string | null, sortKey: string) =>
    make(id, 'gear_item', projectId, { name, ...(department === null ? {} : { department }), quantity: 1, source: 'owned' }, sortKey);
  await apply(project.file, [
    make('sc1', 'scene', projectId, { number: '1', name: 'DECK' }),
    make(F1, 'shot', 'sc1', { number: '1A', status: 'need', department_status: { wardrobe: { priority: true } } }),
    gear(COAT, 'Pea coat', 'wardrobe', 'b'),
    gear(BOOTS, 'Boots', 'wardrobe', 'c'),
    gear(HAT, 'Hat', 'wardrobe', 'd'),
    gear(VEST, 'Vest', 'wardrobe', 'e'),
    gear(GLOVES, 'Gloves', 'wardrobe', 'f'),
    gear(BELT, 'Belt', 'wardrobe', 'g'),
    gear('cam', 'Alexa Mini', 'camera', 'h'),
    gear('lens2', 'Prime 50', 'camera', 'i'),
    gear('stand', 'C-stand', 'grip-electric', 'j'),
    gear('lamp', 'Lamp', 'art', 'k'),
    make('day1', 'shoot_day', projectId, { date: '2026-12-10', gear_ids: ['cam', COAT] }),
  ]);
  const [setup] = (await log(project.file)).slice(-1);
  madeAt = new Date(Date.parse(setup?.timestamp ?? '')).toISOString();
  const copies = { format: 1, copies: [entry(WARDROBE_COPY, WARDROBE_KEY, ['wardrobe']), entry(PAIR_COPY, PAIR_KEY, ['wardrobe', 'art']), entry(CREW_COPY, CREW_KEY, ['grip-electric', 'camera'])] };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
});

afterEach(async () => {
  setLocale('en');
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('a trusted copy’s file brought in (D.5b)', () => {
  it('applies what passes the strict rule in the same group, leaves the rest pending, and one undo takes it all back', async () => {
    // Brought in while untrusted: pending, and left so by the trusted bring-in after it.
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [rename(COAT, 'Wool coat', 'Pea coat')])], 1));
    await setCopyTrust(project.file, WARDROBE_COPY, true);
    await apply(project.file, [{ kind: 'trash', id: VEST }]);
    const file = await signed(
      WARDROBE_COPY,
      WARDROBE_KEY,
      [
        change(1, [rename(COAT, 'Wool coat', 'Pea coat')]),
        change(2, [rename(BOOTS, 'Tall boots', 'Boots')]),
        change(3, [gearCreate(SCARF, 'Scarf')]),
        change(4, [rename(SCARF, 'Silk scarf', 'Scarf')]),
        change(5, [rename('cam', 'Alexa', 'Alexa Mini')]),
        change(6, [rename(VEST, 'Waistcoat', 'Vest')]),
        change(7, [rename(HAT, 'Cap', 'Beret')]),
        change(8, [rename(GLOVES, 'Gloves', 'Mittens')]),
        change(9, [await trash(BOOTS, 'Boots')]),
        change(10, [await trash(BELT, 'Belt')]),
      ],
      2,
    );
    const before = await records();
    const groups = (await log(project.file)).length;
    const done = await bring(file);
    expect(done).toMatchObject({ version: 2, ok: true, broughtIn: { added: 9, already: 1, applied: 4, appliedTrashes: ['gear_item'] } });
    expect((await log(project.file)).length).toBe(groups + 1);

    const made = await suggestions();
    const by = (n: number) => made.find((s) => s.props.copy_group === group(n));
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => by(n)?.props.status)).toEqual([
      'pending', // brought in before: untouched
      'approved',
      'approved',
      'approved', // create, then an update of what it made
      'pending', // outside the scope
      'pending', // its target in the Trash
      'pending', // changed since (the hat is not a beret)
      'pending', // no change, then changed since: never applied without a person
      'pending', // a trash of what this same file changed first
      'approved',
    ]);
    const boots = by(2);
    expect(boots?.props.decided_by).toBe('Robin Vale');
    expect(by(3)?.props.created_id).toBe(SCARF);
    // Decided at the bring-in's own time.
    const [newest] = (await log(project.file)).slice(-1);
    expect(boots?.props.decided_at).toBe(newest?.timestamp);
    expect(by(1)?.props.decided_by).toBeUndefined();

    const now = await records();
    expect(now[BOOTS]?.props.name).toBe('Tall boots');
    expect(now[BOOTS]?.trashedAt).toBeNull();
    expect(now[SCARF]?.props.name).toBe('Silk scarf');
    expect(now[BELT]?.trashedAt).not.toBeNull();
    expect(now[COAT]?.props.name).toBe('Pea coat');
    expect(now.cam?.props.name).toBe('Alexa Mini');
    expect(now[VEST]?.props.name).toBe('Vest');
    expect(now[HAT]?.props.name).toBe('Hat');

    // History's words, from the group's own ops; one op a suggestion, applied ones with their decision in it.
    const ops = await opsOfGroups(project.file, [newest?.id ?? '']);
    expect(ops.filter((op) => op.after?.type === 'suggestion').every((op) => op.kind === 'create')).toBe(true);
    expect(lineText(describeEdit(ops, new Set()))).toBe('Brought in 9 changes from the Wardrobe copy: 4 applied (1 to the Trash), 5 to review');
    setLocale('es');
    expect(lineText(describeEdit(ops, new Set()))).toBe('Se incorporaron 9 cambios de la copia de Vestuario: 4 aplicados (1 a la Papelera), 5 para revisar');

    // One undo: every record and every suggestion as before the bring-in, exactly.
    await undo(project.file);
    expect(await records()).toEqual(before);
  });

  it('leaves a trash pending when the copy’s clock runs ahead and this file changed the item first (review 1)', async () => {
    await setCopyTrust(project.file, WARDROBE_COPY, true);
    const ahead = new Date(Date.now() + 60 * 60_000).toISOString();
    const done = await bring(
      await signed(WARDROBE_COPY, WARDROBE_KEY, [
        change(2, [rename(BOOTS, 'Tall boots', 'Boots')]),
        change(3, [{ kind: 'trash', target: { id: BOOTS, type: 'gear_item', label: 'Tall boots', updated_at: ahead } }]),
      ]),
    );
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 2, applied: 1 } });
    expect((await suggestions()).map((s) => [s.props.kind, s.props.status])).toEqual([
      ['update', 'approved'],
      ['trash', 'pending'],
    ]);
    expect((await records())[BOOTS]?.trashedAt).toBeNull();
  });

  it('leaves a trash pending whose time is later than the bring-in, or made up far ahead (review 1)', async () => {
    // The project edits the hat after the copy was made; the file claims it saw it at the end of time.
    await apply(project.file, [{ kind: 'update', id: HAT, set: { name: 'Beret' } }]);
    await setCopyTrust(project.file, WARDROBE_COPY, true);
    const soon = new Date(Date.now() + 10 * 60_000).toISOString();
    const done = await bring(
      await signed(WARDROBE_COPY, WARDROBE_KEY, [
        change(2, [{ kind: 'trash', target: { id: HAT, type: 'gear_item', label: 'Hat', updated_at: '9999-12-31T23:59:59.999Z' } }]),
        change(3, [{ kind: 'trash', target: { id: GLOVES, type: 'gear_item', label: 'Gloves', updated_at: soon } }]),
      ]),
    );
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 2, applied: 0 } });
    expect((await suggestions()).map((s) => s.props.status)).toEqual(['pending', 'pending']);
    expect((await records())[HAT]?.trashedAt).toBeNull();
    expect((await records())[GLOVES]?.trashedAt).toBeNull();
  });

  it('works out the same changes written in place as with a new records object per change (review 4)', async () => {
    await setCopyTrust(project.file, WARDROBE_COPY, true);
    await apply(project.file, [{ kind: 'trash', id: VEST }]);
    const read = await readSignedChangeFile(
      await signed(WARDROBE_COPY, WARDROBE_KEY, [
        change(2, [rename(BOOTS, 'Tall boots', 'Boots')]),
        change(3, [gearCreate(SCARF, 'Scarf')]),
        change(4, [rename(SCARF, 'Silk scarf', 'Scarf')]),
        change(5, [rename('cam', 'Alexa', 'Alexa Mini')]),
        change(6, [rename(VEST, 'Waistcoat', 'Vest')]),
        change(7, [rename(HAT, 'Cap', 'Beret')]),
        change(9, [await trash(BOOTS, 'Boots')]),
        change(10, [await trash(BELT, 'Belt')]),
      ]),
      projectId,
      await copiesOf(project.file),
    );
    if (!read.ok) throw new Error('Not read.');
    const now = await records();
    const base = copyBringInChanges(now, projectId, read.file, ['wardrobe'], await heldSince(project.file, madeAt, createIdsOf(read.file)));
    const decision = { by: 'Robin Vale', slate: NO_SLATE_NUMBERS };
    const inPlace = trustedBringIn(now, projectId, base, decision);
    const fresh = trustedBringIn(now, projectId, base, decision, { incremental: false });
    expect(inPlace.applied).toBe(4);
    expect(inPlace).toEqual(fresh);
    // The records given are never written.
    expect(now).toEqual(await records());
  });

  it('applies a frame’s entries split between two of the copy’s departments, both', async () => {
    await setCopyTrust(project.file, PAIR_COPY, true);
    const done = await bring(await signed(PAIR_COPY, PAIR_KEY, [change(1, [status({ wardrobe: { done: true }, art: { working: true } }, { wardrobe: { done: false }, art: { working: false } })])]));
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 2, applied: 2 } });
    expect((await records())[F1]?.props.department_status).toEqual({ wardrobe: { priority: true, done: true }, art: { working: true } });
    expect((await suggestions()).map((s) => s.props.status)).toEqual(['approved', 'approved']);
  });

  it('applies Camera’s and Grip’s lines on a day’s gear list, both', async () => {
    await setCopyTrust(project.file, CREW_COPY, true);
    const day: Op = {
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
      data: { props: { gear_ids: ['cam', COAT, 'stand', 'lens2'] }, before: { gear_ids: ['cam', COAT] } },
    };
    const done = await bring(await signed(CREW_COPY, CREW_KEY, [change(1, [day])]));
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 2, applied: 2 } });
    expect([...((await records()).day1?.props.gear_ids as string[])].sort()).toEqual(['cam', COAT, 'lens2', 'stand'].sort());
  });

  it('brings a file in untrusted, nothing applied, when the copy isn’t trusted', async () => {
    const done = await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(2, [rename(BOOTS, 'Tall boots', 'Boots')])]));
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 1, applied: 0 } });
    expect((await suggestions()).map((s) => s.props.status)).toEqual(['pending']);
  });

  it('writes nothing when trust stops between the read and the write; brought in again, it is untrusted', async () => {
    await setCopyTrust(project.file, WARDROBE_COPY, true);
    const read = await readSignedChangeFile(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(2, [rename(BOOTS, 'Tall boots', 'Boots')])]), projectId, await copiesOf(project.file));
    if (!read.ok) throw new Error('Not read.');
    const file = project.file;
    const tx = file.tx.bind(file);
    let stopped = false;
    file.tx = async (statements: readonly Statement[]) => {
      // Stop trusting lands just before the bring-in's own transaction.
      if (!stopped && statements.some((s) => s.params?.some((p) => typeof p === 'string' && p.startsWith('trust-guard-')))) {
        stopped = true;
        await setCopyTrust(file, WARDROBE_COPY, false);
      }
      return tx(statements);
    };
    const groups = (await log(file)).length;
    const error = await bringInCopyFile(file, projectId, read.file, { author: 'Robin Vale' }).catch((e: unknown) => e);
    file.tx = tx;
    expect(error instanceof Error && isCopyTrustGuardFailure(error.message)).toBe(true);
    // Only Stop trusting's step was written.
    expect((await log(file)).length).toBe(groups + 1);
    expect(await suggestions()).toEqual([]);
    expect((await records())[BOOTS]?.props.name).toBe('Boots');
    const again = await bringInCopyFile(file, projectId, read.file, { author: 'Robin Vale' });
    expect(again).toMatchObject({ ok: true, broughtIn: { added: 1, applied: 0 } });
    expect((await records())[BOOTS]?.props.name).toBe('Boots');
  });
});
