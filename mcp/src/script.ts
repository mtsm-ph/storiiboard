import { contactGuard, withoutContacts, withoutStoredContacts } from '../../src/core/model/assistantView';
import { keptScriptFields, projectScript } from '../../src/core/model/keptScript';
import type { JsonValue } from '../../src/core/model/record';
import { keptScriptBody, type KeptFormat } from '../../src/core/script/keptText';
import { isFdxText } from '../../src/core/script/parse';
import { read, type ToolContext } from './tools';

// read_script (7.7, Phase 7 decisions 8 and 16; docs/MCP.md): the script the project keeps (docs/SBD_FORMAT.md "The
// kept script"), a part at a time, with each scene heading the import's own parser finds in it and where it starts.
//
// The whole text goes through the free-text rule and then the server's last guard (the stored contacts, exactly as
// guard.ts checks a `text` string) first, and only then is a part cut from it, so a part's edge can never cut a phone
// number in two and let its halves through, nor make a stored address match or miss (round 2): the redaction is decided
// on the whole text, and each part is exactly a slice of the whole answer. The server doesn't guard `text` again for
// this tool (SCRIPT_GUARDED_WHOLE), since doing so on a part is what could depend on where the cut falls.
//
// What is given starts at the first scene heading (keptScriptBody, round 2: decision 14, no street address in any read
// tool): a title page is never given. Offsets, the total, the size and the scenes are all of that text: what the
// assistant reads is what they count. Nothing here compares anything the assistant sent with the project: `offset` and
// `limit` only cut the text, and the work done is the same whatever they are (the whole text is scrubbed and parsed
// every call).

type Obj = { [key: string]: JsonValue };

/** The most characters one call returns, and how many when the call doesn't say. */
export const MAX_SCRIPT_CHARS = 200_000;
export const DEFAULT_SCRIPT_CHARS = 100_000;

/**
 * The answer's keys whose strings have had the server's last guard on the whole text already: guarding a part again
 * could redact differently by where it was cut, so the server leaves them as they are (server.ts).
 */
export const SCRIPT_GUARDED_WHOLE: readonly string[] = ['text'];

const NO_SCRIPT =
  'No script is kept in this project. Storiiboard keeps the script a person imports (Import script…: Fountain, Final Draft or PDF), and this tool reads it.';
const NO_TEXT = "The project names a script, but its text isn't in the project file (or is larger than 5 MB), so there is nothing to read.";

/** The text with every contact the free-text rule finds, and every stored one the guard holds, taken out. */
function scrubbed(context: ToolContext, text: string): string {
  return withoutStoredContacts(contactGuard(context.data.records), withoutContacts(text));
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** Whether `at` falls between the two halves of a character written as two code units (an emoji, a rare letter). */
const insidePair = (text: string, at: number) => at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at));

/**
 * The part from `offset` to `offset + limit`, on code points: a start inside a pair moves back to the pair, an end
 * inside one moves back before it, or past it when that would give nothing, so the next part always starts later.
 */
export function cutText(text: string, askedOffset: number, limit: number): { offset: number; end: number } {
  let offset = Math.min(Math.max(0, Math.trunc(askedOffset)), text.length);
  if (insidePair(text, offset)) offset -= 1;
  let end = Math.min(text.length, offset + limit);
  if (insidePair(text, end)) end = end - 1 > offset ? end - 1 : end + 1;
  return { offset, end };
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
  const whole = scrubbed(context, stored);
  const format: KeptFormat = fields.format ?? (isFdxText(whole) ? 'fdx' : 'fountain');
  const { text, scenes } = keptScriptBody(whole, format);
  const limit = Math.min(Math.max(1, Math.trunc(args.limit ?? DEFAULT_SCRIPT_CHARS)), MAX_SCRIPT_CHARS);
  const { offset, end } = cutText(text, args.offset ?? 0, limit);
  return {
    kept: true,
    source_name: withoutContacts(fields.sourceName),
    format,
    imported_at: fields.importedAt || null,
    byte_size: new TextEncoder().encode(text).length,
    total_chars: text.length,
    offset,
    limit,
    next_offset: end < text.length ? end : null,
    text: text.slice(offset, end),
    scenes: scenes.map((scene) => ({ number: scene.number, heading: scene.heading, at: scene.at })),
    ...(record.trashedAt === null ? {} : { trashed: true, trashed_at: record.trashedAt }),
  };
}
