import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { COPIES_META_KEY, readCopies, type CopiesRead } from '../model/copyKeys';
import type { JsonValue } from '../model/record';
import { apply } from '../ops/ops';
import { refusalWords, readChangeFile, type ChangeFileRefusal } from './changeFile';
import { copiesOf } from './departmentCopy';
import type { ProjectFile } from './driver';
import { nodeDriver } from './nodeDriver';
import { createProject, type Project } from './project';
import {
  bodyVersion,
  hmacHex,
  MAC_PREFIX,
  macPrefix,
  readAnyChangeFile,
  readSignedChangeFile,
  signedBodyText,
  wellFormed,
  writeSignedChangeFile,
  type SignedBody,
} from './signedChangeFile';
import { makeTestFolder, type TestFolder } from './testFolder';

// The version 2 change file's gate (D.4b; docs/SBD_FORMAT.md, "Version 2: a department copy's changes"): HMAC-SHA256
// through Web Crypto against RFC 4231's own cases and Node's crypto, then every refusal in the format's order, each whole,
// and a project file whose every table reads the same after each one. Files are real: written by the writer D.4c uses.

const bytes = (text: string) => new TextEncoder().encode(text);

/** Made-up keys in the form the app writes: 32 bytes as base64url. */
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64url');
const SIBLING_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => 255 - i)).toString('base64url');
const COPY_ID = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const SIBLING_ID = '7a2d1e3f-9b5c-4d4e-8f30-2b1cad9e8f70';

const entry = (copyId: string, key: string, more: Record<string, unknown> = {}) => ({
  copy_id: copyId,
  departments: ['wardrobe'],
  made_at: '2026-12-08T10:00:00.000Z',
  made_by: null,
  key,
  revoked_at: null,
  made: true,
  ...more,
});

const listOf = (...entries: object[]): CopiesRead => readCopies(JSON.stringify({ format: 1, copies: entries }));

function body(projectId: string, more: Partial<SignedBody> = {}): SignedBody {
  return {
    id: '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11',
    projectId,
    projectName: 'Harbor Lights',
    copyId: COPY_ID,
    createdAt: '2026-12-09T09:00:00.000Z',
    sender: { name: 'Mara Vale', personId: 'mara' },
    changes: [
      {
        group: '11111111-1111-4111-8111-111111111111',
        at: '2026-12-09T08:00:00.000Z',
        author: 'Mara Vale',
        ops: [{ kind: 'update', target: { id: 's1', type: 'shot', label: 'SC 01 · 1A', updated_at: '2026-12-08T10:00:00.000Z' }, data: { props: { department_status: { wardrobe: { done: true } } }, before: {} } }],
      },
      {
        group: '22222222-2222-4222-8222-222222222222',
        at: '2026-12-09T08:05:00.000Z',
        author: 'Mara Vale',
        ops: [{ kind: 'trash', target: { id: 'coat', type: 'gear_item', label: 'Rain coat' } }],
      },
    ],
    ...more,
  };
}

/** A file's outer object, to change by hand. */
const outer = (text: string) => JSON.parse(text) as Record<string, unknown>;

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [{ kind: 'create', record: { id: 'coat', type: 'gear_item', parentId: project.projectId, sortKey: 'a', props: { name: 'Rain coat', department: 'wardrobe' } } }], {
    author: 'Kevin',
  });
  await project.file.tx([
    { sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify({ format: 1, copies: [entry(COPY_ID, KEY), entry(SIBLING_ID, SIBLING_KEY, { departments: ['art'] })] })] },
  ]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

/** Every row of every table, as one text: the same before and after a read means it wrote nothing. */
async function everything(file: ProjectFile): Promise<string> {
  const tables = (await file.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map((r) => String(r.name));
  const out: string[] = [];
  for (const table of tables) out.push(table, JSON.stringify(await file.query(`SELECT * FROM ${table} ORDER BY rowid`)));
  return out.join('\n');
}

/** Reads a file against the open project's own list of copies, and proves it wrote nothing. */
async function check(text: string | Uint8Array) {
  const before = await everything(project.file);
  const read = await readSignedChangeFile(typeof text === 'string' ? bytes(text) : text, project.projectId, await copiesOf(project.file));
  expect(await everything(project.file)).toBe(before);
  return read;
}

async function refusal(text: string | Uint8Array): Promise<ChangeFileRefusal> {
  const read = await check(text);
  if (read.ok) throw new Error('The file was read; a refusal was expected.');
  return read.refusal;
}

describe('HMAC-SHA256 through Web Crypto', () => {
  it('gives RFC 4231’s test cases 1 and 2', async () => {
    expect(await hmacHex(Uint8Array.from(Array(20).fill(0x0b)), bytes('Hi There'))).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
    expect(await hmacHex(bytes('Jefe'), bytes('what do ya want for nothing?'))).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  });

  it('gives a fixed vector worked out by Node’s crypto: the prefix, then the body', async () => {
    const key = Uint8Array.from(Buffer.from(KEY, 'base64url'));
    const text = '{"format":"storiiboard.changes.body","id":"8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11"}';
    // Worked out once with Node's createHmac and pinned.
    expect(await hmacHex(key, bytes(MAC_PREFIX + text))).toBe('7101b4170d9101e7f9ffa0316fc1b004d150e9af9eca7e8a19d599beeca2a1ce');
    expect(createHmac('sha256', key).update(MAC_PREFIX + text, 'utf8').digest('hex')).toBe('7101b4170d9101e7f9ffa0316fc1b004d150e9af9eca7e8a19d599beeca2a1ce');
  });

  it('signs a written file as Node’s crypto does, over the prefix and the body exactly as it decodes', async () => {
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    expect(MAC_PREFIX).toBe('storiiboard.changes/2\n');
    expect(file.mac).toBe(createHmac('sha256', Buffer.from(KEY, 'base64url')).update(MAC_PREFIX + String(file.body), 'utf8').digest('hex'));
    expect(Object.keys(file)).toEqual(['format', 'version', 'project_id', 'project_name', 'copy_id', 'body', 'mac']);
    expect(file).toMatchObject({ format: 'storiiboard.changes', version: 2, project_id: project.projectId, project_name: 'Harbor Lights', copy_id: COPY_ID });
  });
});

describe('a version 2 file that passes', () => {
  it('returns its changes as plain data, with the copy’s departments from this project’s own list', async () => {
    const read = await check(await writeSignedChangeFile(body(project.projectId), KEY));
    expect(read).toEqual({
      ok: true,
      file: {
        id: '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11',
        projectId: project.projectId,
        copyId: COPY_ID,
        departments: ['wardrobe'],
        createdAt: '2026-12-09T09:00:00.000Z',
        sender: { name: 'Mara Vale', personId: 'mara' },
        changes: [
          {
            group: '11111111-1111-4111-8111-111111111111',
            at: '2026-12-09T08:00:00.000Z',
            author: 'Mara Vale',
            ops: [{ kind: 'update', target: { id: 's1', type: 'shot', label: 'SC 01 · 1A', updated_at: '2026-12-08T10:00:00.000Z' }, data: { props: { department_status: { wardrobe: { done: true } } }, before: {} } }],
          },
          { group: '22222222-2222-4222-8222-222222222222', at: '2026-12-09T08:05:00.000Z', author: 'Mara Vale', ops: [{ kind: 'trash', target: { id: 'coat', type: 'gear_item', label: 'Rain coat' }, data: null }] },
        ],
      },
    });
  });

  it('takes the departments from the project’s list, never the file’s, and a sibling copy’s file under its own key', async () => {
    const read = await check(await writeSignedChangeFile(body(project.projectId, { copyId: SIBLING_ID }), SIBLING_KEY));
    expect(read.ok && read.file.departments).toEqual(['art']);
  });

  it('reads a body holding an escaped lone surrogate in a value: the body’s own text is whole', async () => {
    const changes = body(project.projectId).changes.map((c) => ({ ...c, author: 'Mara \ud800' }));
    const read = await check(await writeSignedChangeFile(body(project.projectId, { changes }), KEY));
    expect(read.ok).toBe(true);
  });
});

describe('the gate: each refused whole, in the format’s order, nothing written', () => {
  it('another project, named', async () => {
    const text = await writeSignedChangeFile(body('another-project'), KEY);
    expect(await refusal(text)).toEqual({ kind: 'other_project', projectName: 'Harbor Lights' });
    expect(refusalWords({ kind: 'other_project', projectName: 'Harbor Lights' })).toBe('This change file is for another project, Harbor Lights.');
  });

  it('a copy this project didn’t make, and one when the project lists no copies', async () => {
    const text = await writeSignedChangeFile(body(project.projectId, { copyId: '99999999-9999-4999-8999-999999999999' }), KEY);
    expect(await refusal(text)).toEqual({ kind: 'other_copy' });
    expect(await readSignedChangeFile(bytes(text), project.projectId, readCopies(undefined))).toEqual({ ok: false, refusal: { kind: 'other_copy' } });
    expect(refusalWords({ kind: 'other_copy' })).toBe('This change file is from a copy this project didn’t make, so nothing was brought in.');
  });

  it('a sibling copy’s id with this copy’s signature: refused as changed', async () => {
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    expect(await refusal(JSON.stringify({ ...file, copy_id: SIBLING_ID }))).toEqual({ kind: 'tampered' });
  });

  it('a revoked copy, said with its departments and when it was made, from the project’s list', async () => {
    const text = await writeSignedChangeFile(body(project.projectId), KEY);
    const revoked = listOf(entry(COPY_ID, KEY, { revoked_at: '2026-12-10T00:00:00.000Z' }));
    const read = await readSignedChangeFile(bytes(text), project.projectId, revoked);
    expect(read).toEqual({ ok: false, refusal: { kind: 'revoked', departments: ['wardrobe'], madeAt: '2026-12-08T10:00:00.000Z' } });
    if (read.ok) return;
    expect(refusalWords(read.refusal)).toMatch(/^This change file is from the Wardrobe copy made on .+2026, which was revoked\. Nothing was brought in\.$/);
    expect(refusalWords({ kind: 'revoked', departments: ['wardrobe', 'art'], madeAt: null })).toBe('This change file is from the Wardrobe and Art copy, which was revoked. Nothing was brought in.');
  });

  it('a body changed by one byte, and a body that isn’t a string', async () => {
    const text = await writeSignedChangeFile(body(project.projectId), KEY);
    const file = outer(text);
    expect(await refusal(JSON.stringify({ ...file, body: String(file.body).replace('Mara Vale', 'Mara Valf') }))).toEqual({ kind: 'tampered' });
    expect(await refusal(JSON.stringify({ ...file, body: JSON.parse(String(file.body)) as unknown }))).toEqual({ kind: 'tampered' });
    expect(refusalWords({ kind: 'tampered' })).toBe('This change file was changed after it was made, so nothing was brought in.');
  });

  it('a changed header: its project id, its copy id, or its mac', async () => {
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    // Another project's id in the header: said as another project's, which is all the header can say.
    expect((await refusal(JSON.stringify({ ...file, project_id: 'elsewhere' }))).kind).toBe('other_project');
    expect(await refusal(JSON.stringify({ ...file, copy_id: '99999999-9999-4999-8999-999999999999' }))).toEqual({ kind: 'other_copy' });
    const mac = String(file.mac);
    const flipped = `${mac.slice(0, -1)}${mac.endsWith('0') ? '1' : '0'}`;
    expect(await refusal(JSON.stringify({ ...file, mac: flipped }))).toEqual({ kind: 'tampered' });
  });

  it('a mac of the wrong form: upper case, short, long, not hex, missing', async () => {
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    const mac = String(file.mac);
    for (const bad of [mac.toUpperCase(), mac.slice(1), `${mac}0`, `${mac.slice(1)}g`, undefined, 42]) {
      expect(await refusal(JSON.stringify({ ...file, mac: bad })), String(bad)).toEqual({ kind: 'tampered' });
    }
  });

  it('a body whose own ids aren’t the header’s, though signed', async () => {
    // Signed with the copy's key, but its body names the sibling copy (or another project) while its header names this one.
    const forged = async (inner: Partial<SignedBody>, header: Record<string, unknown>) => ({ ...outer(await writeSignedChangeFile(body(project.projectId, inner), KEY)), ...header });
    expect(await refusal(JSON.stringify(await forged({ copyId: SIBLING_ID }, { copy_id: COPY_ID })))).toEqual({ kind: 'tampered' });
    expect(await refusal(JSON.stringify(await forged({ projectId: 'elsewhere' }, { project_id: project.projectId })))).toEqual({ kind: 'tampered' });
  });

  it('a lone surrogate in the body’s own text, which has no UTF-8 of its own', async () => {
    expect(wellFormed('a🎬b')).toBe(true);
    for (const bad of ['\ud800', 'a\udc00', '\ud800a', '\udfff\ud800']) expect(wellFormed(bad), JSON.stringify(bad)).toBe(false);
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    // The body signed with U+FFFD where the surrogate will be: TextEncoder writes a lone surrogate as U+FFFD, so without
    // the check this file would pass.
    const text = String(file.body).replace('Mara Vale', 'Mara �');
    const mac = createHmac('sha256', Buffer.from(KEY, 'base64url')).update(MAC_PREFIX + text, 'utf8').digest('hex');
    expect(await refusal(JSON.stringify({ ...file, body: text.replace('�', '\ud800'), mac }))).toEqual({ kind: 'tampered' });
    // The same file with the real U+FFFD passes: the check is the surrogate, nothing else.
    expect((await check(JSON.stringify({ ...file, body: text, mac }))).ok).toBe(true);
  });

  it('a later version: made by a newer Storiiboard', async () => {
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    expect(await refusal(JSON.stringify({ ...file, version: 4 }))).toEqual({ kind: 'newer_version' });
    expect(refusalWords({ kind: 'newer_version' })).toBe('This change file was made by a newer Storiiboard. Update Storiiboard to bring it in.');
  });

  it('an unreadable list of copies in the project, and an entry in it whose key isn’t one', async () => {
    const text = await writeSignedChangeFile(body(project.projectId), KEY);
    await project.file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: ['{"format":2}', COPIES_META_KEY] }]);
    expect(await refusal(text)).toEqual({ kind: 'copies_unreadable' });
    expect(await readSignedChangeFile(bytes(text), project.projectId, listOf(entry(COPY_ID, 'not a key')))).toEqual({ ok: false, refusal: { kind: 'copies_unreadable' } });
    expect(refusalWords({ kind: 'copies_unreadable' })).toBe('This project’s list of its copies can’t be read, so nothing was brought in.');
  });

  it('the same op group twice, named by its place', async () => {
    const [first] = body(project.projectId).changes;
    if (!first) throw new Error('No change.');
    const text = await writeSignedChangeFile(body(project.projectId, { changes: [first, { ...first, at: '2026-12-09T08:10:00.000Z' }] }), KEY);
    expect(await refusal(text)).toEqual({ kind: 'repeated_group', position: 2 });
    expect(refusalWords({ kind: 'repeated_group', position: 2 })).toBe('Change 2 in this file repeats a step already in it, so nothing was brought in.');
  });

  it('a signed body out of shape: its field named, a change by its place', async () => {
    const [first] = body(project.projectId).changes;
    if (!first) throw new Error('No change.');
    expect(await refusal(await writeSignedChangeFile(body(project.projectId, { id: 'NOT-A-UUID' }), KEY))).toEqual({ kind: 'bad_field', at: { in: 'file', field: 'id' } });
    const noGroup = await writeSignedChangeFile(body(project.projectId, { changes: [{ ...first, group: 'has a space' }] }), KEY);
    expect(await refusal(noGroup)).toEqual({ kind: 'bad_field', at: { in: 'change', position: 1 } });
    expect(refusalWords({ kind: 'bad_field', at: { in: 'change', position: 1 } })).toBe('This change file wasn’t brought in: in change 1, a field isn’t as the format says.');
  });

  it('says each refusal in Spanish too', () => {
    setLocale('es');
    try {
      expect(refusalWords({ kind: 'other_copy' })).toBe('Este archivo de cambios viene de una copia que no se hizo desde este proyecto, así que no se incorporó nada.');
      expect(refusalWords({ kind: 'tampered' })).toBe('Este archivo de cambios se modificó después de hacerse, así que no se incorporó nada.');
      expect(refusalWords({ kind: 'revoked', departments: ['wardrobe'], madeAt: null })).toBe('Este archivo de cambios viene de la copia de Vestuario, que fue revocada. No se incorporó nada.');
      expect(refusalWords({ kind: 'copies_unreadable' })).toBe('La lista de copias de este proyecto no se puede leer, así que no se incorporó nada.');
      expect(refusalWords({ kind: 'repeated_group', position: 2 })).toBe('El cambio 2 de este archivo repite un paso que ya está en él, así que no se incorporó nada.');
    } finally {
      setLocale('en');
    }
  });
});

describe('the D.4b review’s cases (L5)', () => {
  /** A copy listed as `entry` gives, in place of the one in the project. */
  const only = (more: Record<string, unknown>) => listOf(entry(COPY_ID, KEY, more));

  it('refuses a copy whose file was never made: made false, or no made at all', async () => {
    const text = await writeSignedChangeFile(body(project.projectId), KEY);
    expect(await readSignedChangeFile(bytes(text), project.projectId, only({ made: false }))).toEqual({ ok: false, refusal: { kind: 'other_copy' } });
    const noMade: Record<string, unknown> = entry(COPY_ID, KEY);
    delete noMade.made;
    expect(await readSignedChangeFile(bytes(text), project.projectId, listOf(noMade))).toEqual({ ok: false, refusal: { kind: 'other_copy' } });
  });

  it('never reads a body before its MAC: a too-deep or out-of-shape body with a wrong MAC is refused as changed', async () => {
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    const wrong = '0'.repeat(64);
    for (const text of ['['.repeat(100) + ']'.repeat(100), 'not json at all', '{"format":"something else"}']) {
      expect(await refusal(JSON.stringify({ ...file, body: text, mac: wrong })), text.slice(0, 20)).toEqual({ kind: 'tampered' });
    }
  });

  it('says a revoked copy is revoked though its MAC is wrong: revoked comes first', async () => {
    const file = outer(await writeSignedChangeFile(body(project.projectId), KEY));
    const read = await readSignedChangeFile(bytes(JSON.stringify({ ...file, mac: '0'.repeat(64) })), project.projectId, only({ revoked_at: '2026-12-10T00:00:00.000Z' }));
    expect(read.ok || read.refusal.kind).toBe('revoked');
  });

  it('refuses a header key given twice, and an own `__proto__` key holding a MAC', async () => {
    const text = await writeSignedChangeFile(body(project.projectId), KEY);
    const file = outer(text);
    const head = text.slice(0, -1);
    // A second body or mac after the signed ones: JSON.parse would keep the last.
    expect(await refusal(`${head},"body":${JSON.stringify(String(file.body).replace('Mara Vale', 'Mara Valf'))}}`)).toEqual({ kind: 'tampered' });
    expect(await refusal(`${head},"mac":${JSON.stringify(file.mac)}}`)).toEqual({ kind: 'tampered' });
    // The same key given twice even with the same value.
    expect(await refusal(`${head},"copy_id":${JSON.stringify(COPY_ID)}}`)).toEqual({ kind: 'tampered' });
    const { mac, ...rest } = file;
    expect(await refusal(`${JSON.stringify(rest).slice(0, -1)},"__proto__":{"mac":${JSON.stringify(mac)}}}`)).toEqual({ kind: 'tampered' });
    // A key named so inside the body's string is no key of the header: the signed file still passes.
    expect((await check(text)).ok).toBe(true);
  });

  it('refuses a version 1 file handed to the version 2 reader, at its version', async () => {
    const v1 = JSON.stringify({ format: 'storiiboard.changes', version: 1, id: '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11', project_id: project.projectId, suggestions: [] });
    expect(await refusal(v1)).toEqual({ kind: 'bad_field', at: { in: 'file', field: 'version' } });
  });

  it('refuses a kind of op other than create, update or trash, and a change with no op, at that change', async () => {
    const [first] = body(project.projectId).changes;
    if (!first) throw new Error('No change.');
    for (const kind of ['reorder', 'restore', 'purge', 'CREATE', '']) {
      const ops = [{ kind, target: { id: 's1', type: 'shot' } }];
      expect(await refusal(await writeSignedChangeFile(body(project.projectId, { changes: [first, { ...first, group: '33333333-3333-4333-8333-333333333333', ops }] }), KEY)), kind).toEqual({
        kind: 'bad_field',
        at: { in: 'change', position: 2 },
      });
    }
    expect(await refusal(await writeSignedChangeFile(body(project.projectId, { changes: [{ ...first, ops: [] }] }), KEY))).toEqual({ kind: 'bad_field', at: { in: 'change', position: 1 } });
  });

  describe('each bound once the MAC has passed', () => {
    const op = { kind: 'update', target: { id: 's1', type: 'shot' }, data: { props: { title: 'x' }, before: {} } };
    const change = (n: number, ops: object[] = [op]) => ({ group: `g-${String(n)}`, at: '2026-12-09T08:00:00.000Z', author: 'Mara Vale', ops }) as SignedBody['changes'][number];

    it('the depth: room inside an op’s data as a suggestion’s data has, and no more', async () => {
      // `levels` counts data itself: 13 is what version 1 allows a suggestion's data (it sits at depth 4 of 16), and what
      // version 2 allows an op's (at depth 6 of 18).
      const nest = (levels: number): JsonValue => (levels === 0 ? 'x' : { a: nest(levels - 1) });
      const at = (levels: number) => writeSignedChangeFile(body(project.projectId, { changes: [change(1, [{ ...op, data: { props: { title: nest(levels - 2) }, before: {} } }])] }), KEY);
      expect((await check(await at(13))).ok).toBe(true);
      expect(await refusal(await at(14))).toEqual({ kind: 'too_deep' });
      // And version 1 gives a suggestion's data exactly the same room.
      const v1 = (levels: number) =>
        bytes(JSON.stringify({ format: 'storiiboard.changes', version: 1, id: '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11', project_id: project.projectId, suggestions: [{ id: '9d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11', kind: 'update', data: { props: { title: nest(levels - 2) }, before: {} } }] }));
      expect(readChangeFile(v1(13), project.projectId).ok).toBe(true);
      expect(readChangeFile(v1(14), project.projectId)).toEqual({ ok: false, refusal: { kind: 'too_deep' } });
    });

    it('at most 2,000 changes, and at most 2,000 ops in all', async () => {
      const many = Array.from({ length: 2001 }, (_, i) => change(i));
      expect(await refusal(await writeSignedChangeFile(body(project.projectId, { changes: many }), KEY))).toEqual({ kind: 'too_many', what: 'changes' });
      expect((await check(await writeSignedChangeFile(body(project.projectId, { changes: many.slice(0, 2000) }), KEY))).ok).toBe(true);
      const ops = (n: number) => [change(1, Array.from({ length: 1000 }, () => op)), change(2, Array.from({ length: n }, () => op))];
      expect(await refusal(await writeSignedChangeFile(body(project.projectId, { changes: ops(1001) }), KEY))).toEqual({ kind: 'too_many', what: 'ops' });
      expect((await check(await writeSignedChangeFile(body(project.projectId, { changes: ops(1000) }), KEY))).ok).toBe(true);
    });

    it('a string past 10,000 characters, and a key past 100', async () => {
      const long = change(1, [{ ...op, data: { props: { action: 'x'.repeat(10_001) }, before: {} } }]);
      expect(await refusal(await writeSignedChangeFile(body(project.projectId, { changes: [long] }), KEY))).toEqual({ kind: 'too_long', at: { in: 'change', position: 1 } });
      const key = change(1, [{ ...op, data: { props: { ['k'.repeat(101)]: 1 }, before: {} } }]);
      expect(await refusal(await writeSignedChangeFile(body(project.projectId, { changes: [key] }), KEY))).toEqual({ kind: 'too_long', at: { in: 'change', position: 1 } });
    });

    it('an op past 256 KB, named by its change and its place; a change of several ops each under it passes', async () => {
      const big = (fields: number) => ({ ...op, data: { props: Object.fromEntries(Array.from({ length: fields }, (_, i) => [`f${String(i)}`, 'x'.repeat(10_000)])), before: {} } });
      expect(await refusal(await writeSignedChangeFile(body(project.projectId, { changes: [change(1, [op, big(27)])] }), KEY))).toEqual({ kind: 'op_too_large', position: 1, op: 2 });
      // Two ops of 250 KB: the change is past 256 KB, each op isn't.
      expect((await check(await writeSignedChangeFile(body(project.projectId, { changes: [change(1, [big(25), big(25)])] }), KEY))).ok).toBe(true);
      expect(refusalWords({ kind: 'op_too_large', position: 1, op: 2 })).toBe('This change file wasn’t brought in: in change 1, edit 2 is larger than 256 KB.');
      expect(refusalWords({ kind: 'too_many', what: 'changes' })).toBe('This change file holds more than 2,000 changes, so it wasn’t brought in.');
      expect(refusalWords({ kind: 'too_many', what: 'ops' })).toBe('This change file holds more than 2,000 edits in all, so it wasn’t brought in.');
    });
  });

  it('cleans the sender’s name and id and each change’s author as version 1 cleans names', async () => {
    const dirty = 'Mara​ Vale‮ ';
    const changes = body(project.projectId).changes.map((c) => ({ ...c, author: dirty }));
    const read = await check(await writeSignedChangeFile(body(project.projectId, { changes, sender: { name: dirty, personId: 'ma‍ra' } }), KEY));
    if (!read.ok) throw new Error('The file was refused.');
    expect(read.file.sender).toEqual({ name: 'Mara Vale', personId: 'mara' });
    expect(read.file.changes.map((c) => c.author)).toEqual(['Mara Vale', 'Mara Vale']);
  });
});

describe('version 1 goes the old way', () => {
  it('is read by its own reader, unchanged, and refuses version 2 as made by a newer Storiiboard', async () => {
    const v1 = JSON.stringify({ format: 'storiiboard.changes', version: 1, id: '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11', project_id: project.projectId, suggestions: [] });
    const any = await readAnyChangeFile(bytes(v1), project.projectId, () => Promise.reject(new Error('Version 1 never reads the list of copies.')));
    expect(any).toEqual({ version: 1, read: readChangeFile(bytes(v1), project.projectId) });
    expect(any.read.ok).toBe(true);
    const v2 = await writeSignedChangeFile(body(project.projectId), KEY);
    expect(readChangeFile(bytes(v2), project.projectId)).toEqual({ ok: false, refusal: { kind: 'newer_version' } });
    const both = await readAnyChangeFile(bytes(v2), project.projectId, () => copiesOf(project.file));
    expect(both.version === 2 && both.read.ok).toBe(true);
  });
});

describe('version 3: a copy’s folder moves (docs/SBD_FORMAT.md, “Version 3: a copy’s folder moves”)', () => {
  const FOLDER = '0a1b0000-0000-4000-8000-0000000000f1';
  const INTO = '0a1b0000-0000-4000-8000-0000000000f2';
  const move = (more: Record<string, JsonValue> = {}) => ({ kind: 'reorder', target: { id: FOLDER, type: 'folder', label: 'Fittings' }, data: { parent_id: INTO, after_id: null, ...more } });
  const rename = { kind: 'update', target: { id: FOLDER, type: 'folder', label: 'Fittings' }, data: { props: { name: 'Fittings day 1' }, before: { name: 'Fittings' } } };
  const trash = { kind: 'trash', target: { id: FOLDER, type: 'folder', label: 'Fittings' } };
  const withOps = (ops: SignedBody['changes'][number]['ops']) =>
    body(project.projectId, { changes: [{ group: '33333333-3333-4333-8333-333333333333', at: '2026-12-09T08:10:00.000Z', author: 'Mara Vale', ops }] });

  it('is written as version 3 only when it holds a reorder, signed under its own prefix, and reads back whole', async () => {
    expect(bodyVersion(body(project.projectId))).toBe(2);
    expect(outer(await writeSignedChangeFile(body(project.projectId), KEY)).version).toBe(2);
    const moved = withOps([move(), rename]);
    expect(bodyVersion(moved)).toBe(3);
    const file = outer(await writeSignedChangeFile(moved, KEY));
    expect(file).toMatchObject({ format: 'storiiboard.changes', version: 3 });
    expect(macPrefix(3)).toBe('storiiboard.changes/3\n');
    expect(file.mac).toBe(createHmac('sha256', Buffer.from(KEY, 'base64url')).update(`storiiboard.changes/3\n${String(file.body)}`, 'utf8').digest('hex'));
    const read = await check(JSON.stringify(file));
    if (!read.ok) throw new Error('The file was refused.');
    expect(read.file.changes).toEqual([
      {
        group: '33333333-3333-4333-8333-333333333333',
        at: '2026-12-09T08:10:00.000Z',
        author: 'Mara Vale',
        ops: [
          { kind: 'reorder', target: { id: FOLDER, type: 'folder', label: 'Fittings' }, data: { parent_id: INTO, after_id: null } },
          { ...rename, data: rename.data },
        ],
      },
    ]);
    // readAnyChangeFile takes it as the signed family's.
    const any = await readAnyChangeFile(bytes(JSON.stringify(file)), project.projectId, () => copiesOf(project.file));
    expect(any.version === 2 && any.read.ok).toBe(true);
    // A version 1 reader refuses it as made by a newer Storiiboard.
    expect(readChangeFile(bytes(JSON.stringify(file)), project.projectId)).toEqual({ ok: false, refusal: { kind: 'newer_version' } });
  });

  it('refuses a version 3 file whose header is changed to say 2: changed after it was made', async () => {
    const file = outer(await writeSignedChangeFile(withOps([move()]), KEY));
    expect(await refusal(JSON.stringify({ ...file, version: 2 }))).toEqual({ kind: 'tampered' });
  });

  it('refuses a version 2 file with a reorder, though signed as version 2', async () => {
    const text = signedBodyText(withOps([move()]));
    const mac = createHmac('sha256', Buffer.from(KEY, 'base64url')).update(MAC_PREFIX + text, 'utf8').digest('hex');
    const file = { ...outer(await writeSignedChangeFile(withOps([move()]), KEY)), version: 2, body: text, mac };
    expect(await refusal(JSON.stringify(file))).toEqual({ kind: 'bad_field', at: { in: 'change', position: 1 } });
  });

  it('refuses a later version than 3 as made by a newer Storiiboard', async () => {
    const file = outer(await writeSignedChangeFile(withOps([move()]), KEY));
    expect(await refusal(JSON.stringify({ ...file, version: 4 }))).toEqual({ kind: 'newer_version' });
  });

  it('refuses whole, at the change, a reorder out of shape', async () => {
    const outOfShape: [string, SignedBody['changes'][number]['ops']][] = [
      ['an after_id that isn’t null', [move({ after_id: 'other-folder' })]],
      ['no after_id at all', [{ kind: 'reorder', target: { id: FOLDER, type: 'folder' }, data: { parent_id: INTO } }]],
      ['no data', [{ kind: 'reorder', target: { id: FOLDER, type: 'folder' } }]],
      ['two reorders of one folder', [move(), move({ parent_id: 'elsewhere' })]],
      ['a reorder and a trash of one folder', [move(), trash]],
      ['a trash, then a reorder of one folder', [trash, move()]],
      ['an update, then a reorder of one folder', [rename, move()]],
    ];
    for (const [what, ops] of outOfShape) {
      expect(await refusal(await writeSignedChangeFile(withOps(ops), KEY)), what).toEqual({ kind: 'bad_field', at: { in: 'change', position: 1 } });
    }
  });

  it('reads a reorder of something not a folder, and two folders’ moves in one change: their scope is the bring-in’s', async () => {
    const frame = { kind: 'reorder', target: { id: 's1', type: 'shot' }, data: { parent_id: 'sc4', after_id: null } };
    const other = { kind: 'reorder', target: { id: INTO, type: 'folder' }, data: { parent_id: 'W', after_id: null } };
    expect((await check(await writeSignedChangeFile(withOps([frame, move(), other]), KEY))).ok).toBe(true);
  });

  it('keeps version 2’s bounds: at most 2,000 ops in all, and the depth inside an op’s data', async () => {
    const many = (n: number) =>
      body(project.projectId, {
        changes: Array.from({ length: n }, (_, i) => ({
          group: `g-${String(i)}`,
          at: '2026-12-09T08:00:00.000Z',
          author: 'Mara Vale',
          ops: [{ kind: 'reorder', target: { id: `f-${String(i)}`, type: 'folder' }, data: { parent_id: INTO, after_id: null } }],
        })),
      });
    expect(await refusal(await writeSignedChangeFile(many(2001), KEY))).toEqual({ kind: 'too_many', what: 'changes' });
    expect((await check(await writeSignedChangeFile(many(2000), KEY))).ok).toBe(true);
    const nest = (levels: number): JsonValue => (levels === 0 ? 'x' : { a: nest(levels - 1) });
    expect(await refusal(await writeSignedChangeFile(withOps([move({ extra: nest(13) })]), KEY))).toEqual({ kind: 'too_deep' });
  });
});
