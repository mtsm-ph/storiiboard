import type { StoreApi } from 'zustand/vanilla';
import type { ProjectState } from '../../app/projectStore';
import { MAX_SCRIPT_BYTES, projectScript, SCRIPT_MIME, type ScriptFormat } from '../../core/model/keptScript';
import { textFileStatement } from '../../core/media/store';
import type { Script } from '../../core/script/script';
import type { Statement } from '../../core/storage/driver';
import { importChanges, keptScriptChanges, planImport, type KeptScriptText } from './importScript';

// The imported script kept with its scenes (7.7, Phase 7 decision 8; docs/SBD_FORMAT.md "The kept script"): its UTF-8
// bytes and their SHA-256, stored in the same transaction as the import's one op group, whose record is made or
// replaced in place, so one undo takes the scenes and the script together. Over 5 MB the scenes still import, the
// script isn't kept (an earlier one stays), and the import says so.

export type PreparedScript = { kept: KeptScriptText; statement: Statement } | { tooBig: number };

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The SHA-256 a text would be kept under, or null when it's over 5 MB and wouldn't be kept: what the import dialog
 * compares with the live script's to know whether an import with no new scene still keeps a revised text.
 */
export async function keptTextHash(text: string): Promise<string | null> {
  const bytes = new TextEncoder().encode(text);
  return bytes.length > MAX_SCRIPT_BYTES ? null : sha256Hex(bytes);
}

export async function prepareScript(text: string, format: ScriptFormat, sourceName: string, now: Date): Promise<PreparedScript> {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_SCRIPT_BYTES) return { tooBig: bytes.length };
  const sha256 = await sha256Hex(bytes);
  return {
    kept: { sha256, byteSize: bytes.length, sourceName, format, importedAt: now.toISOString() },
    statement: textFileStatement(sha256, bytes, SCRIPT_MIME, now),
  };
}

/** A script to import, read and parsed: what the preview holds. */
export interface ScriptToImport {
  fileName: string;
  script: Script;
  text: string;
  format: ScriptFormat;
}

export interface ImportWritten {
  /** Whether the op group was written. */
  written: boolean;
  /** The scenes it made, in board order. */
  made: string[];
  /** The text's size when it was too large to keep, else null. */
  tooBig: number | null;
  /** Whether the op group made or replaced the kept script. */
  scriptKept: boolean;
  /** Whether the project had a live kept script before this import (one over 5 MB leaves it as it is). */
  hadScript: boolean;
}

/**
 * The import's one op group: its scenes, places and characters (importChanges), and the kept script with them. Planned
 * again from the records as they are when it lands, so an edit made meanwhile is never undone by it. An import that
 * makes no scene still keeps a revised text (the same headings, other words) as the latest revision, alone in its op
 * group; the same text again, with no new scene, writes nothing.
 */
export async function writeImport(store: StoreApi<ProjectState>, projectId: string, pending: ScriptToImport, now = new Date()): Promise<ImportWritten> {
  const prepared = await prepareScript(pending.text, pending.format, pending.fileName, now);
  let made: string[] = [];
  let scriptKept = false;
  let hadScript = false;
  const tooBig = 'tooBig' in prepared ? prepared.tooBig : null;
  const written = await store.getState().applyWith((records) => {
    const changes = importChanges(records, projectId, planImport(records, projectId, pending.script));
    made = changes.flatMap((c) => (c.kind === 'create' && c.record.type === 'scene' && c.record.id ? [c.record.id] : []));
    hadScript = projectScript(records, projectId) !== null;
    if ('tooBig' in prepared) return { changes };
    const script = keptScriptChanges(records, projectId, prepared.kept);
    scriptKept = script.length > 0;
    // The text is stored (INSERT OR IGNORE) whenever the group writes anything and the text fits (round 3): the same
    // text again with new scenes puts back its bytes if they had gone missing from the file, and changes nothing else.
    const all = [...changes, ...script];
    return all.length > 0 ? { changes: all, alsoWrite: [prepared.statement] } : { changes };
  });
  return { written, made, tooBig, scriptKept: written && scriptKept, hadScript };
}
