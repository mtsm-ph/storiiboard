import { isDepartment, type Department } from '../model/department';
import { COPY_KEY_BYTES, isCopyKey, type CopiesRead } from '../model/copyKeys';
import { isCopyId } from '../model/copyEntry';
import type { JsonValue } from '../model/record';
import { cleanText, SUGGESTION_BOUNDS } from '../model/suggestion';
import {
  CHANGE_FILE_FORMAT,
  MAX_DEPTH,
  MAX_KEY,
  MAX_SUGGESTION_BYTES,
  MAX_TEXT,
  nestsDeeper,
  openChangeFile,
  readChangeFile,
  type ChangeFileAt,
  type ChangeFileRead,
  type ChangeFileRefusal,
} from './changeFile';

// A department copy's changes, signed (D.4, departments decisions 4 and 8; docs/SBD_FORMAT.md, "Version 2: a department
// copy's changes"). A change file of version 2 carries a body as text and an HMAC-SHA256 over it under the copy's 32-byte
// key, which the copy holds (`copy_key`) and its complete project lists (`copies`). The reader checks, in the format's
// order, refusing the whole file at the first that fails: the opening checks every version shares (openChangeFile), the
// project, the copy in this project's list, not revoked, the signature (Web Crypto's verify, which compares in constant
// time), then the body, its ids the header's, no op group twice. Nothing is written: what passes is plain data for D.4d
// to bring in for review. Pure but for Web Crypto, which is async, so the open project's list is handed in (copiesOf).

/** The version a department copy's change file has. */
export const SIGNED_CHANGE_FILE_VERSION = 2;

/**
 * The version of a copy's file that carries a folder's move (docs/SBD_FORMAT.md, "Version 3: a copy's folder moves"):
 * version 2 and a `reorder` op. Written only when a file holds one, so every other file stays readable by a version 2
 * reader; an older reader refuses a version 3 file as made by a newer Storiiboard, which says what to do.
 */
export const MOVES_CHANGE_FILE_VERSION = 3;

/** The body's own format. */
export const CHANGE_BODY_FORMAT = 'storiiboard.changes.body';

/** What a body's text is signed after: the format's name and version, and a line feed (domain separation). */
export const macPrefix = (version: number): string => `${CHANGE_FILE_FORMAT}/${String(version)}\n`;

/** Version 2's prefix. */
export const MAC_PREFIX = macPrefix(SIGNED_CHANGE_FILE_VERSION);

/** What `created_by` says in a body a copy wrote. */
const CREATED_BY_COPY = 'copy';

/** A MAC as the file carries it: 64 lowercase hex characters. */
const MAC = /^[0-9a-f]{64}$/;

/** A lowercase UUID, as a file's id is. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type JsonObject = { [key: string]: JsonValue };

const isObject = (value: JsonValue | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** One op of a change: kept as the file says it (`target` and `data` as a suggestion's of the same kind); D.4d reads them. */
export interface SignedOp {
  kind: string;
  target: JsonObject;
  data: JsonValue | null;
}

/** One op group of the copy, as sent. */
export interface SignedChange {
  /** The copy's op group id. */
  group: string;
  at: string;
  author: string;
  ops: SignedOp[];
}

/** A department copy's change file, checked and verified. Nothing of it is stored yet. */
export interface SignedChangeFile {
  id: string;
  projectId: string;
  copyId: string;
  /** The copy's departments, from this project's own list of copies: never from the file. */
  departments: Department[];
  createdAt: string;
  sender: { name: string; personId: string | null };
  changes: SignedChange[];
  /**
   * The copy's op groups since it was made that are undone there now (D.4c): what the project took in of them is
   * withdrawn, for a person to review (D.4d). Never one of `changes`. Absent when the file has none.
   */
  undone?: string[];
  /**
   * The update the copy was on when it sent (D.6b): the project judges what the sender held from that update's time.
   * Absent for 0, the copy as first made, and in a file from before D.6b.
   */
  update?: number;
}

export type SignedChangeFileRead = { ok: true; file: SignedChangeFile } | { ok: false; refusal: ChangeFileRefusal };

const refuse = (refusal: ChangeFileRefusal): { ok: false; refusal: ChangeFileRefusal } => ({ ok: false, refusal });
const badField = (at: ChangeFileAt): { ok: false; refusal: ChangeFileRefusal } => refuse({ kind: 'bad_field', at });
const fileField = (field: Extract<ChangeFileAt, { in: 'file' }>['field']): ChangeFileAt => ({ in: 'file', field });
const inChange = (index: number): ChangeFileAt => ({ in: 'change', position: index + 1 });

/** Whether any string or key anywhere in `value` is past the general bounds. */
function overlong(value: JsonValue): boolean {
  if (typeof value === 'string') return value.length > MAX_TEXT;
  if (Array.isArray(value)) return value.some((inner) => overlong(inner));
  if (isObject(value)) return Object.entries(value).some(([key, inner]) => key.length > MAX_KEY || overlong(inner));
  return false;
}

/** A value's size as JSON in UTF-8, past `max`. */
const overSize = (value: JsonValue, max: number): boolean => {
  const text = JSON.stringify(value);
  return text.length * 3 > max && new TextEncoder().encode(text).byteLength > max;
};

const textWithin = (value: JsonValue | undefined, max: number): value is string => typeof value === 'string' && value.length <= max;

/** A key's 32 bytes from its base64url text; null for anything but a key in the form the app writes. */
function keyBytes(key: string): Uint8Array<ArrayBuffer> | null {
  if (!isCopyKey(key)) return null;
  const binary = atob(key.replaceAll('-', '+').replaceAll('_', '/') + '=');
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.length === COPY_KEY_BYTES ? bytes : null;
}

/**
 * Whether a text is whole UTF-16: no lone surrogate. A body that isn't has no UTF-8 bytes of its own (TextEncoder would
 * write U+FFFD for it, the same bytes as a real U+FFFD), so it is refused before it is checked. By hand, as
 * String.prototype.isWellFormed and regex lookbehind are missing from macOS 13's first Safari releases.
 */
export function wellFormed(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
}

/**
 * What is signed: the prefix of the file's own version and the body, as UTF-8. So a version 3 file whose header is
 * changed to say 2 fails the check, and a `reorder` can never be read as version 2's.
 */
function signedBytes(body: string, version: number): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(macPrefix(version) + body);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.length));
  bytes.set(encoded);
  return bytes;
}

const hmacKey = (key: Uint8Array<ArrayBuffer>, usage: 'sign' | 'verify'): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);

function hexBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** HMAC-SHA256 of `bytes` under a raw key, as lowercase hex: for tests' vectors and the writer. */
export async function hmacHex(key: Uint8Array<ArrayBuffer>, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(key, 'sign'), bytes));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Version 2's bounds (D.4b review, L3). At most 2,000 changes (op groups) and at most 2,000 ops in all; a change with no
 * op is refused. Each op at most 256 KB as JSON in UTF-8 (version 1's bound for one suggestion). The body may nest two
 * levels deeper than a version 1 file: a suggestion's `data` sits 4 levels down a version 1 file (the file, its list,
 * the suggestion, `data`), an op's 6 levels down a body (the body, `changes`, the change, `ops`, the op, `data`), so the
 * same room inside `data` is MAX_DEPTH + 2.
 */
export const MAX_CHANGES = 2000;
export const MAX_OPS = 2000;
export const MAX_OP_BYTES = MAX_SUGGESTION_BYTES;
export const MAX_BODY_DEPTH = MAX_DEPTH + 2;

/** The kinds of op a change may hold: version 2's, and version 3's, which adds a folder's move. */
const OP_KINDS: ReadonlySet<string> = new Set(['create', 'update', 'trash']);
const OP_KINDS_V3: ReadonlySet<string> = new Set([...OP_KINDS, 'reorder']);

/**
 * Whether a version 3 change's ops are in the shape the writer puts them (docs/SBD_FORMAT.md, Version 3, "Read"): a
 * `reorder` with `data` an object whose `after_id` is null (a copy never sends a place among siblings); at most one
 * `reorder` of a record, never beside a `trash` of it, and before any `update` of it. Each op's own shape is checked
 * already; `target.id` is compared only when it is text (any other is D.4d's to refuse).
 */
function movesInShape(ops: readonly SignedOp[]): boolean {
  const idOf = (op: SignedOp): string | null => (typeof op.target.id === 'string' ? op.target.id : null);
  const moved = new Set<string>();
  const trashed = new Set<string>();
  const updated = new Set<string>();
  for (const op of ops) {
    const id = idOf(op);
    if (op.kind === 'reorder') {
      if (!isObject(op.data) || !Object.hasOwn(op.data, 'after_id') || op.data.after_id !== null) return false;
      if (id === null) continue;
      if (moved.has(id) || trashed.has(id) || updated.has(id)) return false;
      moved.add(id);
    } else if (id !== null && op.kind === 'trash') {
      if (moved.has(id)) return false;
      trashed.add(id);
    } else if (id !== null && op.kind === 'update') updated.add(id);
  }
  return true;
}

/**
 * The outer object's own keys as the file spells them, in order: a key the file gives twice (JSON.parse keeps the last)
 * could make the header read one way and the signature another, so the reader refuses it. Walks the text once, strings
 * skipped; only keys at the outer object's own level are taken. The text has already parsed as JSON.
 */
function outerKeys(text: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 0x22) {
      const start = i;
      for (i += 1; i < text.length && text.charCodeAt(i) !== 0x22; i += 1) if (text.charCodeAt(i) === 0x5c) i += 1;
      if (depth !== 1) continue;
      let next = i + 1;
      while (next < text.length && /\s/.test(text.charAt(next))) next += 1;
      if (text.charAt(next) === ':') keys.push(JSON.parse(text.slice(start, i + 1)) as string);
    } else if (c === 0x7b || c === 0x5b) depth += 1;
    else if (c === 0x7d || c === 0x5d) depth -= 1;
  }
  return keys;
}

/** The listed copy's entry by its id, or null; never one of Object's own keys. */
function listedCopy(copies: CopiesRead, copyId: string): { [key: string]: unknown } | null {
  if (copies.kind !== 'list') return null;
  return copies.copies.find((entry) => entry.copy_id === copyId) ?? null;
}

/**
 * Reads a change file of version 2 for the project `projectId`, whose list of copies is `copies` (copiesOf): the verified
 * changes, or why the whole file is refused. Writes nothing.
 */
export async function readSignedChangeFile(bytes: Uint8Array, projectId: string, copies: CopiesRead): Promise<SignedChangeFileRead> {
  const opened = openChangeFile(bytes);
  if (!opened.ok) return opened;
  const { parsed, version } = opened;
  if (version > MOVES_CHANGE_FILE_VERSION) return refuse({ kind: 'newer_version' });
  if (version !== SIGNED_CHANGE_FILE_VERSION && version !== MOVES_CHANGE_FILE_VERSION) return badField(fileField('version'));
  const opKinds = version === MOVES_CHANGE_FILE_VERSION ? OP_KINDS_V3 : OP_KINDS;
  // A header key given twice, or a `__proto__` key, could read one way here and another elsewhere: refused as changed.
  const keys = outerKeys(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (new Set(keys).size !== keys.length || keys.includes('__proto__')) return refuse({ kind: 'tampered' });

  // The header: read only to say why a file is refused, and to find the key.
  if (!textWithin(parsed.project_id, SUGGESTION_BOUNDS.id)) return badField(fileField('project_id'));
  if (parsed.project_id !== projectId) return refuse({ kind: 'other_project', projectName: cleanText(parsed.project_name, SUGGESTION_BOUNDS.name) });
  const copyId = parsed.copy_id;
  if (typeof copyId !== 'string' || !isCopyId(copyId)) return badField(fileField('copy_id'));
  if (copies.kind === 'unreadable') return refuse({ kind: 'copies_unreadable' });
  const entry = listedCopy(copies, copyId);
  // A copy whose file was never made (its run failed or was cancelled: `made` false, or no `made` at all) is never used.
  if (entry === null || entry.made !== true) return refuse({ kind: 'other_copy' });
  // An entry this version can't use (its key or departments out of shape) is this project's own list damaged.
  const departments = Array.isArray(entry.departments) ? entry.departments.filter((d): d is Department => isDepartment(d)) : [];
  const key = typeof entry.key === 'string' ? keyBytes(entry.key) : null;
  if (key === null || departments.length === 0) return refuse({ kind: 'copies_unreadable' });
  if (entry.revoked_at !== null && entry.revoked_at !== undefined) {
    return refuse({ kind: 'revoked', departments, madeAt: typeof entry.made_at === 'string' ? entry.made_at : null });
  }

  // The signature, over the body's text as it decodes, compared by Web Crypto in constant time.
  const { mac, body } = parsed;
  if (typeof mac !== 'string' || !MAC.test(mac) || typeof body !== 'string' || !wellFormed(body)) return refuse({ kind: 'tampered' });
  if (!(await crypto.subtle.verify('HMAC', await hmacKey(key, 'verify'), hexBytes(mac), signedBytes(body, version)))) return refuse({ kind: 'tampered' });

  // The body, only now that it is the one signed, within version 2's bounds.
  if (nestsDeeper(body, MAX_BODY_DEPTH)) return refuse({ kind: 'too_deep' });
  let inner: JsonValue;
  try {
    inner = JSON.parse(body) as JsonValue;
  } catch {
    return badField(fileField('body'));
  }
  if (!isObject(inner) || inner.format !== CHANGE_BODY_FORMAT) return badField(fileField('body'));
  // Its ids must be the header's: a header changed after signing is refused as changed.
  if (inner.project_id !== parsed.project_id || inner.copy_id !== copyId) return refuse({ kind: 'tampered' });
  if (typeof inner.id !== 'string' || !UUID.test(inner.id)) return badField(fileField('id'));
  if (!textWithin(inner.created_at, SUGGESTION_BOUNDS.time)) return badField(fileField('created_at'));
  if (inner.created_by !== CREATED_BY_COPY) return badField(fileField('created_by'));
  const sender = inner.sender;
  if (!isObject(sender) || !textWithin(sender.name, SUGGESTION_BOUNDS.name)) return badField(fileField('sender'));
  if (!(sender.person_id === undefined || sender.person_id === null || textWithin(sender.person_id, SUGGESTION_BOUNDS.id))) return badField(fileField('sender'));
  const changes = inner.changes;
  if (!Array.isArray(changes)) return badField(fileField('changes'));
  // `undone` (D.4c): the copy's groups undone there now, each a group id as `changes` name them, each once, counted with
  // the changes. A file without it (none undone, or written before it) reads as none.
  const undoneRaw = inner.undone;
  if (undoneRaw !== undefined && !(Array.isArray(undoneRaw) && undoneRaw.every((id) => typeof id === 'string' && isCopyId(id)))) return badField(fileField('undone'));
  const undone = Array.isArray(undoneRaw) ? undoneRaw.filter((id): id is string => typeof id === 'string') : [];
  if (new Set(undone).size !== undone.length) return badField(fileField('undone'));
  // `update` (D.6b): a whole number above 0 when given; absent reads as 0. Whether the project made it is the bring-in's.
  const update = inner.update;
  if (update !== undefined && !(typeof update === 'number' && Number.isSafeInteger(update) && update > 0)) return badField(fileField('update'));
  if (changes.length + undone.length > MAX_CHANGES) return refuse({ kind: 'too_many', what: 'changes' });
  if (changes.reduce<number>((n, change) => n + (isObject(change) && Array.isArray(change.ops) ? change.ops.length : 1), 0) > MAX_OPS) {
    return refuse({ kind: 'too_many', what: 'ops' });
  }

  const groups = new Set<string>();
  const out: SignedChange[] = [];
  for (const [i, change] of changes.entries()) {
    if (!isObject(change)) return badField(inChange(i));
    if (overlong(change)) return refuse({ kind: 'too_long', at: inChange(i) });
    const { group, at, author, ops } = change;
    if (typeof group !== 'string' || !isCopyId(group)) return badField(inChange(i));
    if (groups.has(group)) return refuse({ kind: 'repeated_group', position: i + 1 });
    groups.add(group);
    if (!textWithin(at, SUGGESTION_BOUNDS.time) || !textWithin(author, SUGGESTION_BOUNDS.name) || !Array.isArray(ops) || ops.length === 0) return badField(inChange(i));
    const read: SignedOp[] = [];
    for (const [j, op] of ops.entries()) {
      if (overSize(op, MAX_OP_BYTES)) return refuse({ kind: 'op_too_large', position: i + 1, op: j + 1 });
      if (!isObject(op) || typeof op.kind !== 'string' || !opKinds.has(op.kind) || !isObject(op.target)) return badField(inChange(i));
      if (!(op.data === undefined || op.data === null || isObject(op.data))) return badField(inChange(i));
      // `target` and `data` are kept as sent: D.4d reads them as suggestions are read, each field checked by its scope
      // row's own shape and every shown text cleaned then, as version 1's are.
      read.push({ kind: op.kind, target: op.target, data: op.data ?? null });
    }
    // Version 3's moves, as the writer puts them; a version 2 file never gets here with one (its kinds refuse it).
    if (!movesInShape(read)) return badField(inChange(i));
    // Names are shown as text: cleaned as version 1 cleans them (format and bidi characters, zero-width ones, U+2028/9).
    out.push({ group, at, author: cleanText(author, SUGGESTION_BOUNDS.name), ops: read });
  }
  // A group both sent and undone is the file contradicting itself.
  if (undone.some((id) => groups.has(id))) return badField(fileField('undone'));
  return {
    ok: true,
    file: {
      id: inner.id,
      projectId,
      copyId,
      departments,
      createdAt: inner.created_at,
      sender: {
        name: cleanText(sender.name, SUGGESTION_BOUNDS.name),
        personId: typeof sender.person_id === 'string' && cleanText(sender.person_id, SUGGESTION_BOUNDS.id) !== '' ? cleanText(sender.person_id, SUGGESTION_BOUNDS.id) : null,
      },
      changes: out,
      // Only when the file names it: a file from before D.4c's `undone` reads exactly as it did.
      ...(Array.isArray(undoneRaw) ? { undone } : {}),
      ...(typeof update === 'number' ? { update } : {}),
    },
  };
}

/** A change file of either version, as read: version 1 by its own reader, unchanged; version 2 or 3 verified (`2`). */
export type AnyChangeFileRead = { version: 1; read: ChangeFileRead } | { version: 2; read: SignedChangeFileRead };

/**
 * Reads a change file of any version this app takes: version 1 exactly as readChangeFile reads it, version 2 and 3 by
 * readSignedChangeFile, a later one refused there as made by a newer Storiiboard. A file that fails the opening checks every
 * version shares is refused as version 1's reader refuses it.
 */
export async function readAnyChangeFile(bytes: Uint8Array, projectId: string, copies: () => Promise<CopiesRead>): Promise<AnyChangeFileRead> {
  const opened = openChangeFile(bytes);
  if (opened.ok && opened.version >= SIGNED_CHANGE_FILE_VERSION) return { version: 2, read: await readSignedChangeFile(bytes, projectId, await copies()) };
  return { version: 1, read: readChangeFile(bytes, projectId) };
}

/** What a copy signs: everything but the header, which the writer repeats from it. */
export interface SignedBody {
  id: string;
  projectId: string;
  projectName: string;
  copyId: string;
  createdAt: string;
  sender: { name: string; personId?: string };
  changes: readonly { group: string; at: string; author: string; ops: readonly { kind: string; target: JsonObject; data?: JsonValue }[] }[];
  /** The copy's groups since it was made that are undone there now (D.4c); a copy's send always gives it. */
  undone?: readonly string[];
  /** The update the copy is on (D.6b): absent for 0. */
  update?: number;
}

/** The version a body is written as: 3 when it holds a folder's move (a `reorder` op), else 2. */
export function bodyVersion(body: Pick<SignedBody, 'changes'>): number {
  return body.changes.some((change) => change.ops.some((op) => op.kind === 'reorder')) ? MOVES_CHANGE_FILE_VERSION : SIGNED_CHANGE_FILE_VERSION;
}

/**
 * Writes a change file of version 2, or 3 when it holds a folder's move (bodyVersion), signed under the copy's key (its
 * base64url text), exactly as the format says: the body as JSON text, its MAC over its version's prefix and that text. For D.4c's Send my changes… and the tests, which make real
 * files with it. Resolves to the file's text.
 */
export async function writeSignedChangeFile(body: SignedBody, key: string): Promise<string> {
  const bytes = keyBytes(key);
  if (bytes === null) throw new Error('That isn’t a copy’s key.');
  const text = signedBodyText(body);
  return signedFileText(body, text, await hmacHex(bytes, signedBytes(text, bodyVersion(body))));
}

/**
 * The body's text exactly as the writer signs it: the one serializer, so a sender's checks (src/core/storage/
 * sendChanges.ts) measure the very text that is signed. JSON.stringify writes a lone surrogate as an escape, so the text is
 * always whole UTF-16 and reads back as signed.
 */
export function signedBodyText(body: SignedBody): string {
  const sender: JsonObject = { name: body.sender.name, ...(body.sender.personId === undefined ? {} : { person_id: body.sender.personId }) };
  return JSON.stringify({
    format: CHANGE_BODY_FORMAT,
    id: body.id,
    project_id: body.projectId,
    copy_id: body.copyId,
    created_at: body.createdAt,
    created_by: CREATED_BY_COPY,
    sender,
    changes: body.changes.map((change) => ({
      group: change.group,
      at: change.at,
      author: change.author,
      ops: change.ops.map((op) => ({ kind: op.kind, target: op.target, ...(op.data === undefined ? {} : { data: op.data }) })),
    })),
    ...(body.undone === undefined ? {} : { undone: [...body.undone] }),
    ...(body.update === undefined ? {} : { update: body.update }),
  });
}

/** The whole file's text around a body's text and its MAC (64 lowercase hex): the header repeats the body's ids. */
export function signedFileText(body: Pick<SignedBody, 'projectId' | 'projectName' | 'copyId' | 'changes'>, text: string, mac: string): string {
  return JSON.stringify({
    format: CHANGE_FILE_FORMAT,
    version: bodyVersion(body),
    project_id: body.projectId,
    project_name: body.projectName,
    copy_id: body.copyId,
    body: text,
    mac,
  });
}
