// A department's copy's key and the project's list of its copies (D.4, departments decision 8; docs/SBD_FORMAT.md, "A
// copy's key and the project's copies"). A random 32-byte key is made when a copy is written, kept in the copy (`copy_key`)
// and in the complete project (`copies`, one entry per copy); D.4's change files carry an HMAC under it. Both are `meta`
// rows, never records, so the key never reaches History, the op log, undo, a restore, the assistant or a view. Pure: the
// storage side (src/core/storage/departmentCopy.ts) reads and writes the rows.

/** The copy's own key, in the copy. */
export const COPY_KEY_META_KEY = 'copy_key';

/** Every copy made from this project, with its key, in the complete project. */
export const COPIES_META_KEY = 'copies';

/**
 * The meta rows Export → Project data leaves out: it makes a new project with the same id, and that twin must never take
 * in the copies' change files. Full archive keeps them (it is the .sbd as JSON, with the trust of the file itself).
 */
export const SECRET_META_KEYS: ReadonlySet<string> = new Set([COPY_KEY_META_KEY, COPIES_META_KEY]);

/** The key's size in bytes. */
export const COPY_KEY_BYTES = 32;

/** 32 bytes as base64url without padding: 43 characters. */
export const COPY_KEY_LENGTH = 43;

/** The `copies` entry's format this version writes and reads; a higher one is never written over. */
export const COPIES_FORMAT = 1;

/**
 * The longest `copies` row read at all, as stored text: an entry is about 300 characters, so this holds thousands. A row
 * past it reads as one this version can't read, and a copy whose entry would take the row past it isn't made.
 */
export const MAX_COPIES_LENGTH = 1024 * 1024;

/** A key as written: 43 base64url characters whose last one carries no bits past the 256th (one spelling per key). */
const KEY = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/** Whether a value is a key in the form this version writes. */
export const isCopyKey = (value: unknown): value is string => typeof value === 'string' && KEY.test(value);

/** Bytes as base64url without padding. */
function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** A new copy's key: 32 bytes from the system's secure random source, as base64url without padding. */
export function makeCopyKey(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(COPY_KEY_BYTES)));
}

/** One copy as the complete project lists it. */
export interface CopyListed {
  copy_id: string;
  departments: string[];
  made_at: string;
  made_by: string | null;
  key: string;
  /** Null until the copy is revoked (D.6). */
  revoked_at: string | null;
  /** False when listed, true once the copy's file is made: a run that failed or was cancelled leaves it false. */
  made: boolean;
  /**
   * "Leave out contact details" and "Leave out dialogue and action" as chosen (D.3b): a change from the copy is held to
   * them. Absent in a copy listed before D.3b, which reads as on (copySwitchesOf).
   */
  leave_out_contacts?: boolean;
  leave_out_text?: boolean;
  /**
   * The `meta.file_id` of the file that may update the copy (D.6b's additions): written when it is listed. Null where a
   * twin the app made marked an entry that had none; absent in an entry listed before these additions.
   */
  file_id?: string | null;
}

/**
 * A listed copy's switches as the project recorded them (D.3b): each off only where stored as `false`; absent (a copy
 * listed before D.3b) or anything else reads as on, the most a change from it is held to.
 */
export function copySwitchesOf(entry: Readonly<Record<string, unknown>>): { leaveOutContacts: boolean; leaveOutText: boolean } {
  return { leaveOutContacts: entry.leave_out_contacts !== false, leaveOutText: entry.leave_out_text !== false };
}

type JsonObject = { [key: string]: unknown };

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The project's `copies` row as read: none; a list this version can append to (the row's object as stored, every entry
 * an object, kept as it is so a later version's fields survive); or one it can't read (not text, too long, not JSON, a
 * format other than 1, entries that aren't a list of objects), which is never written over. The write itself is one SQL
 * statement with the same rule (src/core/storage/departmentCopy.ts, listCopy); this reader says why one was refused.
 */
export type CopiesRead = { kind: 'none' } | { kind: 'list'; row: JsonObject; copies: readonly JsonObject[] } | { kind: 'unreadable' };

/** Reads the stored `copies` value (undefined or null when the project has no row). Never throws. */
export function readCopies(stored: unknown): CopiesRead {
  if (stored === undefined || stored === null) return { kind: 'none' };
  if (typeof stored !== 'string' || stored.length > MAX_COPIES_LENGTH) return { kind: 'unreadable' };
  let row: unknown;
  try {
    row = JSON.parse(stored) as unknown;
  } catch {
    return { kind: 'unreadable' };
  }
  if (!isObject(row) || row.format !== COPIES_FORMAT) return { kind: 'unreadable' };
  const { copies } = row;
  if (!Array.isArray(copies) || !copies.every(isObject)) return { kind: 'unreadable' };
  return { kind: 'list', row, copies };
}
