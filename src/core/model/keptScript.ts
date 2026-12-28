import type { JsonValue, Props, SbdRecord } from './record';

// The kept script (7.7, Phase 7 decision 8; docs/SBD_FORMAT.md "The kept script"): the script a person imported, kept
// in the project as a `media` record of kind `script` under the project, its text in `media_files` by SHA-256 as a
// PDF's bytes are. Replaced in place by the next import, so History keeps the text it replaced. An assistant reads it
// through `read_script` (mcp/src/tools.ts); the Assets tile lists it with Save a copy.

// What each value says the text is (docs/SBD_FORMAT.md, "The kept script"): `fountain` a Fountain file's text (.fountain,
// .spmd, and a .txt imported before `txt` existed); `fdx` Final Draft's XML; `pdf` the text a PDF's layout gave; `txt` a
// plain text file as decoded; `docx` a Word document's paragraphs as lines; `md` a Markdown file with its marks taken
// off. Every one but `fdx` and `pdf` is read by Fountain's rules, as a value this version doesn't know is.
export const SCRIPT_FORMATS = ['fountain', 'fdx', 'pdf', 'txt', 'docx', 'md'] as const;
export type ScriptFormat = (typeof SCRIPT_FORMATS)[number];

/** The most text a project keeps, in UTF-8 bytes: a longer script imports its scenes and isn't kept. */
export const MAX_SCRIPT_BYTES = 5 * 1024 * 1024;

/** The type its text is stored under in `media_files`. */
export const SCRIPT_MIME = 'text/plain';

export interface KeptScriptFields {
  /** The text's SHA-256 (hex): its bytes in `media_files`. */
  file: string;
  /** The imported file's name, as picked. */
  sourceName: string;
  format: ScriptFormat | null;
  byteSize: number;
  /** When it was imported (ISO), '' when the record doesn't say. */
  importedAt: string;
}

const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

/** A kept script's fields; null for a media record that isn't one. */
export function keptScriptFields(props: Props): KeptScriptFields | null {
  if (props.kind !== 'script') return null;
  const size = props.byte_size;
  const format = props.format;
  return {
    file: text(props.file),
    sourceName: text(props.source_name),
    format: typeof format === 'string' && (SCRIPT_FORMATS as readonly string[]).includes(format) ? (format as ScriptFormat) : null,
    byteSize: typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : 0,
    importedAt: text(props.imported_at),
  };
}

export const isKeptScript = (record: SbdRecord): boolean => record.type === 'media' && record.props.kind === 'script';

/** Imported last first: `imported_at`, then the later sort key, then the later id. */
function newestFirst(a: SbdRecord, b: SbdRecord): number {
  const at = (r: SbdRecord) => text(r.props.imported_at);
  if (at(a) !== at(b)) return at(a) < at(b) ? 1 : -1;
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The project's kept script: the live one imported last (two can be live after a restore or a merge). With
 * `includeTrashed`, one in the Trash when no live one is there. Null when there's none.
 */
export function projectScript(records: Readonly<Record<string, SbdRecord>>, projectId: string, options: { includeTrashed?: boolean } = {}): SbdRecord | null {
  const all = Object.values(records).filter((r) => isKeptScript(r) && r.parentId === projectId);
  const live = all.filter((r) => r.trashedAt === null).sort(newestFirst);
  if (live[0]) return live[0];
  if (!options.includeTrashed) return null;
  return all.filter((r) => r.trashedAt !== null).sort(newestFirst)[0] ?? null;
}

/**
 * The name Save a copy suggests: a Fountain file keeps its own name (.fountain, .spmd or .txt), a Final Draft file its
 * .fdx (the text is its XML), a PDF's extracted text the PDF's name with .txt. A plain text file, a Word document and a
 * Markdown file (`txt`, `docx`, `md`) and a format this version doesn't know give .txt too: what is kept is plain text
 * read as Fountain, never the .docx's bytes or the Markdown as written. A name a file can't have on every
 * computer (a folder in it, a dot first, a device name, a character Windows refuses) is `script` with that extension.
 */
export function scriptCopyName(sourceName: string, format: ScriptFormat | null): string {
  const extension = /\.(fountain|spmd|txt)$/i.exec(sourceName)?.[1]?.toLowerCase();
  const own = format === 'fountain' && extension ? extension : format === 'fdx' ? 'fdx' : 'txt';
  const stem = sourceName.replace(/\.[^.]*$/, '').trim();
  const name = `${stem}.${own}`;
  return isPlainFileName(name) && stem !== '' ? name : `script.${own}`;
}

/** A file name with no folder, drive, dot first, device name or character Windows refuses. */
export const isPlainFileName = (name: string): boolean =>
  name.length > 0 &&
  !name.startsWith('.') &&
  // eslint-disable-next-line no-control-regex -- control characters are exactly what's refused here
  !/[/\\:*?"<>|\u0000-\u001f]/.test(name) &&
  !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(name);
