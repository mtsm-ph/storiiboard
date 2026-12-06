import { contactGuard, withoutContacts, withoutStoredContacts } from '../../src/core/model/assistantView';
import { keptScriptFields, projectScript } from '../../src/core/model/keptScript';
import type { JsonValue } from '../../src/core/model/record';
import { keptScriptScenes, type KeptFormat } from '../../src/core/script/keptText';
import { isFdxText } from '../../src/core/script/parse';
import { read, type ToolContext } from './tools';

// read_script (7.7, Phase 7 decisions 8 and 16; docs/MCP.md): the script the project keeps (docs/SBD_FORMAT.md "The
// kept script"), a part at a time, with each scene heading the import's own parser finds in it and where it starts.
//
// The whole text goes through the free-text rule and the guard's stored contacts first, and only then is a part cut
// from it, so a part's edge can never cut a phone number in two and let its halves through. Offsets, the total and the
// scenes are all of that scrubbed text: what the assistant reads is what they count. Nothing here compares anything the
// assistant sent with the project: `offset` and `limit` only cut the text, and the work done is the same whatever they
// are (the whole text is scrubbed and parsed every call).

type Obj = { [key: string]: JsonValue };

/** The most characters one call returns, and how many when the call doesn't say. */
export const MAX_SCRIPT_CHARS = 200_000;
export const DEFAULT_SCRIPT_CHARS = 100_000;

const NO_SCRIPT =
  'No script is kept in this project. Storiiboard keeps the script a person imports (Import script…: Fountain, Final Draft or PDF), and this tool reads it.';
const NO_TEXT = "The project names a script, but its text isn't in the project file (or is larger than 5 MB), so there is nothing to read.";

/** The text with every contact the free-text rule finds, and every stored one the guard holds, taken out. */
function scrubbed(context: ToolContext, text: string): string {
  return withoutStoredContacts(contactGuard(context.data.records), withoutContacts(text));
}

export function readScript(context: ToolContext, args: { offset?: number; limit?: number; include_trashed?: boolean }): Obj {
  const withTrashed = args.include_trashed === true;
  const r = read(context, withTrashed);
  const record = projectScript(r.scoped, r.projectId, { includeTrashed: withTrashed });
  // One in the Trash is left out unless asked for, as every read leaves the Trash out: then there is none to read.
  if (!record) return { kept: false, note: NO_SCRIPT };
  const fields = keptScriptFields(record.props);
  const stored = fields ? (context.data.scriptTexts?.get(fields.file) ?? null) : null;
  if (!fields || stored === null) return { kept: false, note: NO_TEXT };
  const text = scrubbed(context, stored);
  const format: KeptFormat = fields.format ?? (isFdxText(text) ? 'fdx' : 'fountain');
  const offset = Math.min(Math.max(0, Math.trunc(args.offset ?? 0)), text.length);
  const limit = Math.min(Math.max(1, Math.trunc(args.limit ?? DEFAULT_SCRIPT_CHARS)), MAX_SCRIPT_CHARS);
  let end = Math.min(text.length, offset + limit);
  // Never half of a character written as two code units (an emoji, a rare letter).
  if (end < text.length && end > offset && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end -= 1;
  return {
    kept: true,
    source_name: withoutContacts(fields.sourceName),
    format,
    imported_at: fields.importedAt || null,
    byte_size: fields.byteSize,
    total_chars: text.length,
    offset,
    limit,
    next_offset: end < text.length ? end : null,
    text: text.slice(offset, end),
    scenes: keptScriptScenes(text, format).map((scene) => ({ number: scene.number, heading: scene.heading, at: scene.at })),
    ...(record.trashedAt === null ? {} : { trashed: true, trashed_at: record.trashedAt }),
  };
}
