import { departmentFileOf, NO_DEPARTMENT_FLAGS, withoutContacts } from '../../src/core/model/assistantView';
import { isDepartment } from '../../src/core/model/department';
import { keptScriptFields, projectScript } from '../../src/core/model/keptScript';
import type { JsonValue, SbdRecord } from '../../src/core/model/record';
import { fileSharing } from '../../src/core/model/sharing';
import { keptScriptBody, type KeptFormat, type SceneAt } from '../../src/core/script/keptText';
import { isFdxText } from '../../src/core/script/parse';
import { guardText } from './guard';
import { ToolError, type ToolContext } from './tools';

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
// tool): a title page is never given. Round 4: where the body starts, and the scenes, are found on the stored text as
// the import reads it; the free-text rule and the guard then run on that body, as one text, before any part is cut.
// Offsets, the total, the size and the scenes are all of the text given: what the assistant reads is what they count.
// Nothing here compares anything the assistant sent with the project: `offset` and `limit` only cut the text, and the
// work done is the same whatever they are (the whole body is parsed and scrubbed every call).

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
  'No script is kept in this project. Storiiboard keeps the script a person imports (Import script…: Fountain, Final Draft, PDF, Word, plain text or Markdown), and this tool reads it.';
const NO_TEXT = "The project names a script, but its text isn't in the project file (or is larger than 5 MB), so there is nothing to read.";

/** The text with every contact the free-text rule finds, and every stored one the guard holds, taken out. */
function scrubbed(context: ToolContext, text: string): string {
  return guardText(context.data.records, withoutContacts(text));
}

/**
 * A body found on the stored text, scrubbed and guarded as one text, with its scenes' places counted in what is given.
 * When nothing was taken out the places stand. Else each is found again by a mark: a private-use character the text
 * doesn't hold, put at each place before the same scrub and taken out after. The marked result is used only when,
 * marks taken out, it is exactly the unmarked one and holds every mark; otherwise the places can't be told and are
 * null. A scene's number and heading go through the same rules.
 */
function scrubbedBody(context: ToolContext, body: { text: string; scenes: SceneAt[] }): { text: string; scenes: SceneAt[] } {
  const text = scrubbed(context, body.text);
  const named = (scene: SceneAt) => ({ number: scene.number === null ? null : scrubbed(context, scene.number), heading: scrubbed(context, scene.heading) });
  if (text === body.text) return { text, scenes: body.scenes.map((scene) => ({ ...named(scene), at: scene.at })) };
  const places = [...new Set(body.scenes.flatMap((scene) => (scene.at === null ? [] : [scene.at])))].sort((a, b) => a - b);
  const moved = placesAfterScrub(context, body.text, text, places);
  return { text, scenes: body.scenes.map((scene) => ({ ...named(scene), at: scene.at === null ? null : (moved?.get(scene.at) ?? null) })) };
}

/** Each place in `raw`, where it falls in `out` (raw scrubbed), found by marks; null when they can't be told. */
function placesAfterScrub(context: ToolContext, raw: string, out: string, places: readonly number[]): Map<number, number> | null {
  if (places.length === 0) return new Map();
  let code = 0xe000;
  while (code <= 0xf8ff && raw.includes(String.fromCharCode(code))) code += 1;
  if (code > 0xf8ff) return null;
  const mark = String.fromCharCode(code);
  let marked = '';
  let from = 0;
  for (const place of places) {
    marked += raw.slice(from, place) + mark;
    from = place;
  }
  const parts = scrubbed(context, marked + raw.slice(from)).split(mark);
  if (parts.length !== places.length + 1 || parts.join('') !== out) return null;
  const moved = new Map<number, number>();
  let at = 0;
  places.forEach((place, i) => {
    at += parts[i]?.length ?? 0;
    moved.set(place, at);
  });
  return moved;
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

/** read_script's refusal (D.7 part 2b): a Sensitive script, or one in a department's folder the assistant may not read. */
export const SCRIPT_NOT_OPEN = "The script isn't shared with this assistant.";

/**
 * Whether the kept script is closed to the assistant (D.7 part 2b, docs/SBD_FORMAT.md "The assistant (what D.7 needs)"):
 * Sensitive by its own value or inherited, held back by a Sensitive folder above it, or in the folder of a department
 * the project marks "may not read" (its folder's department, read by its raw parents as the assistant's view reads them).
 */
export function scriptClosed(context: ToolContext, record: SbdRecord): boolean {
  const { records, projectId } = context.data;
  const sharing = fileSharing(records, projectId, record);
  if (sharing.sharing.value === 'sensitive' || sharing.holds.length > 0) return true;
  const access = context.departments ?? NO_DEPARTMENT_FLAGS;
  const department = departmentFileOf(record, records, projectId);
  return department !== null && isDepartment(department) && access.hidden.has(department) && !access.exempt.has(department);
}

export function readScript(context: ToolContext, args: { offset?: number; limit?: number; include_trashed?: boolean }): Obj {
  const withTrashed = args.include_trashed === true;
  // The newest kept script over every record, never the scoped view (D.7 part 2b): one filed where the assistant can't
  // read drops out of the view, and an older or trashed one must never be answered in its place. It is refused instead.
  const record = projectScript(context.data.records, context.data.projectId, { includeTrashed: withTrashed });
  // One in the Trash is left out unless asked for, as every read leaves the Trash out: then there is none to read.
  if (!record) return { kept: false, note: NO_SCRIPT };
  if (scriptClosed(context, record)) throw new ToolError(SCRIPT_NOT_OPEN);
  const fields = keptScriptFields(record.props);
  const stored = fields ? (context.data.scriptTexts?.get(fields.file) ?? null) : null;
  if (!fields || stored === null) return { kept: false, note: NO_TEXT };
  const format: KeptFormat = fields.format ?? (isFdxText(stored) ? 'fdx' : 'fountain');
  // Round 4: the body and its scenes are found on the text as stored, exactly as the import reads it, since scrubbing
  // first could change where a title page ends (a line of a zero-width space, or a full-width boneyard, that the
  // normalising makes blank); only then is the body scrubbed and guarded, as one text.
  const { text, scenes } = scrubbedBody(context, keptScriptBody(stored, format));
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
