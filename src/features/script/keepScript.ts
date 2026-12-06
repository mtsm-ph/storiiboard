import type { StoreApi } from 'zustand/vanilla';
import type { ProjectState } from '../../app/projectStore';
import { MAX_SCRIPT_BYTES, SCRIPT_MIME, type ScriptFormat } from '../../core/model/keptScript';
import { textFileStatement } from '../../core/media/store';
import type { Script } from '../../core/script/script';
import type { Statement } from '../../core/storage/driver';
import { importChanges, keptScriptChanges, planImport, type KeptScriptText } from './importScript';

// The imported script kept with its scenes (7.7, Phase 7 decision 8; docs/SBD_FORMAT.md "The kept script"): its UTF-8
// bytes and their SHA-256, stored in the same transaction as the import's one op group, whose record is made or
// replaced in place, so one undo takes the scenes and the script together. Over 5 MB the scenes still import, the
// script isn't kept, and the import says so.

export type PreparedScript = { kept: KeptScriptText; statement: Statement } | { tooBig: number };

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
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
}

/**
 * The import's one op group: its scenes, places and characters (importChanges), and the kept script with them. Planned
 * again from the records as they are when it lands, so an edit made meanwhile is never undone by it. An import that
 * makes no scene writes nothing, the script included.
 */
export async function writeImport(store: StoreApi<ProjectState>, projectId: string, pending: ScriptToImport, now = new Date()): Promise<ImportWritten> {
  const prepared = await prepareScript(pending.text, pending.format, pending.fileName, now);
  let made: string[] = [];
  const tooBig = 'tooBig' in prepared ? prepared.tooBig : null;
  const written = await store.getState().applyWith((records) => {
    const changes = importChanges(records, projectId, planImport(records, projectId, pending.script));
    made = changes.flatMap((c) => (c.kind === 'create' && c.record.type === 'scene' && c.record.id ? [c.record.id] : []));
    if ('tooBig' in prepared || made.length === 0) return { changes };
    return { changes: [...changes, ...keptScriptChanges(records, projectId, prepared.kept)], alsoWrite: [prepared.statement] };
  });
  return { written, made, tooBig };
}
