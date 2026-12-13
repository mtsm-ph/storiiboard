import { relativeToProject } from '../media/store';
import type { Change } from '../ops/ops';
import { MAX_PDF_BYTES } from './attachment';
import type { JsonValue, Props, SbdRecord } from './record';

// Files kept beside the project (D.7 part 3b; docs/SBD_FORMAT.md, Files kept beside the project): a file over 50 MB in
// Assets is a `file` record with no `file`, its `source_path` pointing at it where it is, as a video's does (relative to
// the .sbd's folder when inside it, always with `/`; absolute otherwise). It is never read whole, copied in or moved.
// Rust alone reaches it, by the video's rule (src-tauri/src/video.rs, Access; beside.rs).

type Records = Readonly<Record<string, SbdRecord>>;

const isHash = (value: JsonValue | undefined): boolean => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const named = (value: JsonValue | undefined): value is string => typeof value === 'string' && value !== '';

/** A record's size in bytes, or 0. */
const byteSize = (props: Props): number => (typeof props.byte_size === 'number' && Number.isFinite(props.byte_size) && props.byte_size > 0 ? props.byte_size : 0);

/**
 * Whether a media record's props are a file kept beside the project: kind `file`, no stored bytes, and a path to it or
 * a size over the limit inside (a copy's file not ticked to go keeps its name and size, and no path).
 */
export function isBesideFile(props: Props): boolean {
  return props.kind === 'file' && !isHash(props.file) && (named(props.source_path) || byteSize(props) > MAX_PDF_BYTES);
}

/** A beside file's path as its record keeps it, or '' for none. */
export const besidePath = (props: Props): string => (isBesideFile(props) && named(props.source_path) ? props.source_path : '');

/** Where a beside file is, as a record keeps it: relative to the project's folder when inside it (always `/`), else as it is. */
export function besideSourcePath(path: string, projectPath: string): string {
  return projectPath ? relativeToProject(path, projectPath) : path;
}

/** A file handed over to keep beside the project, or to relink one to. */
export interface BesideSource {
  name: string;
  /** Where it is on this computer: always present, since only the desktop app keeps a file beside the project. */
  path: string;
  size: number;
}

/** A new beside file's props: its name, where it is, its size and type; never a `file`. */
export function besideFileProps(source: BesideSource & { mime: string }, projectPath: string, folderId: string | null): Props {
  return {
    kind: 'file',
    source_name: source.name,
    source_path: besideSourcePath(source.path, projectPath),
    byte_size: source.size,
    mime: source.mime,
    ...(folderId === null ? {} : { folder_id: folderId }),
  };
}

/** Relink (D.7 part 3b): `source_path`, `source_name` and `byte_size` from the new file, in one op, so ⌘Z puts the old back. */
export function relinkBesideChange(id: string, source: BesideSource, projectPath: string): Change {
  return { kind: 'update', id, set: { source_path: besideSourcePath(source.path, projectPath), source_name: source.name, byte_size: source.size } };
}

/** Where a beside file stands for its row: found, not found (gone), not checked (a path Rust won't reach), or unknown yet. */
export type BesideState = 'found' | 'notFound' | 'notChecked' | 'checking' | 'notInCopy';

/**
 * The row's state from what Rust said (`status`: null for a path it won't reach, undefined while unknown). In a
 * department's copy, a beside file that wasn't ticked to go has no path: "Not in this copy".
 */
export function besideState(props: Props, status: { exists: boolean } | null | undefined, inCopy: boolean): BesideState {
  if (!named(props.source_path)) return inCopy ? 'notInCopy' : 'notFound';
  if (status === undefined) return 'checking';
  if (status === null) return 'notChecked';
  return status.exists ? 'found' : 'notFound';
}

/** The folder beside a copy its ticked files go in, and the path a record there keeps: `<Copy name> Files/<name>`. */
export const copyFilePath = (folder: string, name: string): string => `${folder}/${name}`;

/** The beside files a copy's records hold, by id, with each one's name and size, in the copy's order. */
export function copyBesideFiles(copied: readonly SbdRecord[], project: Records): { id: string; name: string; size: number; path: string }[] {
  return copied.flatMap((record) => {
    const original = project[record.id];
    if (record.type !== 'media' || !original || !isBesideFile(original.props)) return [];
    const path = besidePath(original.props);
    if (path === '') return [];
    return [{ id: record.id, name: typeof original.props.source_name === 'string' ? original.props.source_name : '', size: byteSize(original.props), path }];
  });
}

/**
 * Take update… (D.7 part 3b): an update carries a beside file's record and never the file, so its record has no path.
 * The copy's own `source_path` (its `<Copy name> Files/<name>`) is kept on a beside record whose `source_name` and
 * `byte_size` are unchanged: the same file. One changed in the project is another file, and goes without a path.
 */
export function keepCopyBesidePaths(copy: Records, update: Records): Records {
  let out: Record<string, SbdRecord> | null = null;
  for (const [id, record] of Object.entries(update)) {
    const mine = copy[id];
    if (!mine || record.type !== 'media' || !isBesideFile(record.props) || named(record.props.source_path)) continue;
    if (!isBesideFile(mine.props) || !named(mine.props.source_path)) continue;
    if (mine.props.source_name !== record.props.source_name || mine.props.byte_size !== record.props.byte_size) continue;
    out ??= { ...update };
    out[id] = { ...record, props: { ...record.props, source_path: mine.props.source_path } };
  }
  return out ?? update;
}

