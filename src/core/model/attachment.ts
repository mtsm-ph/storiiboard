import { labels } from '../i18n';
import type { JsonValue, Props, SbdRecord } from './record';

// Attachments (3.11, docs/PHASE3_DECISIONS.md 11): PDFs and links on the project, a scene, a frame, a location or a
// person. Each is a `media` record under what it's attached to, as a frame's picture is. A PDF (a location contract, a
// release) is stored inside the .sbd, its bytes in `media_files` by SHA-256 as a picture's are, so it travels with the
// project, at most 50 MB each; Empty Trash and Clean up treat it as they treat a picture. A link stays a link.

// The kept script (7.7, keptScript.ts) is listed with them, a kind of its own: kept by the import, never added here.
// `file` (D.7, schema 17) is any other file kept in Assets: an attachment, never a location's photo or a picture
// (docs/SBD_FORMAT.md, Folders (D.7, part 1), A file's folder).
export const ATTACHMENT_KINDS = ['pdf', 'link', 'script', 'file'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

export const ATTACHMENT_KIND_LABEL: Readonly<Record<AttachmentKind, string>> = labels({
  pdf: 'attachment.kind.pdf',
  link: 'attachment.kind.link',
  script: 'attachment.kind.script',
  file: 'attachment.kind.file',
});

/** The largest PDF kept in a project. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

/** What an attachment can be on. */
export const ATTACHED_TO = ['project', 'scene', 'shot', 'location', 'person'] as const;
export type AttachedTo = (typeof ATTACHED_TO)[number];

export interface AttachmentFields {
  kind: AttachmentKind;
  /** A PDF's, a kept script's or a file's file name, or a link's title ('' for none). */
  name: string;
  /** A PDF's stored bytes, or a kept script's text, by SHA-256. */
  file: string;
  byteSize: number;
  /** A link's address. */
  url: string;
}

const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

/** An attachment's fields; null for a media record that isn't one (a picture, a video). */
export function attachmentFields(props: Props): AttachmentFields | null {
  if (props.kind !== 'pdf' && props.kind !== 'link' && props.kind !== 'script' && props.kind !== 'file') return null;
  const size = props.byte_size;
  return {
    kind: props.kind,
    name: text(props.kind === 'link' ? props.title : props.source_name),
    file: text(props.file),
    byteSize: typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : 0,
    url: text(props.url),
  };
}

export const isAttachment = (record: SbdRecord): boolean => record.type === 'media' && attachmentFields(record.props) !== null;

/** A web address a link can keep: http or https, as typed (with https:// put in front of a bare address). */
export function linkUrl(typed: string): string | null {
  const trimmed = typed.trim();
  if (trimmed === '') return null;
  // A web address as typed, or https:// in front of a bare one ("vimeo.com/1", "localhost:3000"); any other scheme,
  // written out, is refused.
  const scheme = /^https?:\/\//i.test(trimmed);
  // "https//x.com", "htps//x.com" or "https:/x.com" (a scheme mistyped) is a typo of an address, not an address:
  // refused rather than made into another ("https://https//x.com").
  const refused =
    /^[a-z][a-z0-9+.-]*:?\/\//i.test(trimmed) || /^(javascript|data|file|mailto|vbscript):/i.test(trimmed) || /^https?:(?!\/\/)/i.test(trimmed);
  const withScheme = scheme ? trimmed : refused ? null : `https://${trimmed}`;
  if (withScheme === null) return null;
  try {
    const url = new URL(withScheme);
    // A name and password in a link are refused, as Open refuses them (src-tauri/src/open.rs), and so is a link longer
    // than Open takes.
    if (url.username !== '' || url.password !== '' || url.href.length > 2048) return null;
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export interface Attachment {
  record: SbdRecord;
  fields: AttachmentFields;
  /** What it's on: the live record it's under. */
  on: SbdRecord;
}

/**
 * What a live attachment is on, as the Assets tile lists it: the project, or a live scene, frame, location or person of
 * it. Undefined for a media record that isn't an attachment, one in the Trash, or one under something in the Trash
 * (it is in the Trash with it).
 */
export function attachmentHolder(records: Readonly<Record<string, SbdRecord>>, projectId: string, record: SbdRecord): SbdRecord | undefined {
  if (record.type !== 'media' || record.trashedAt !== null || attachmentFields(record.props) === null) return undefined;
  const live = (id: string | null): SbdRecord | undefined => {
    const found = id && Object.hasOwn(records, id) ? records[id] : undefined;
    return found && found.trashedAt === null ? found : undefined;
  };
  const on = live(record.parentId);
  if (!on || !(ATTACHED_TO as readonly string[]).includes(on.type)) return undefined;
  if (on.id === projectId) return on;
  if (on.type === 'shot') {
    const scene = live(on.parentId);
    return scene?.type === 'scene' && scene.parentId === projectId ? on : undefined;
  }
  return on.parentId === projectId ? on : undefined;
}

/**
 * The project's live attachments, each with what it's on: under the project, or a live scene, frame, location or
 * person of it. One under something in the Trash is in the Trash with it, so it isn't listed.
 */
export function projectAttachments(records: Readonly<Record<string, SbdRecord>>, projectId: string): Attachment[] {
  return Object.values(records)
    .filter((r) => r.type === 'media' && r.trashedAt === null)
    .flatMap((record) => {
      const fields = attachmentFields(record.props);
      const on = attachmentHolder(records, projectId, record);
      if (!fields || !on) return [];
      return [{ record, fields, on }];
    })
    .sort((a, b) => byMade(a.record, b.record));
}

/**
 * Oldest first. Since 6.24 each step has a time of its own, and dropped PDFs are each a step of their own, so two
 * attachments rarely share a time. The tie-break is for older files and imported data, where they can: by sort key,
 * the order they were made in, then by id, so the list is the same every time, whatever order the records are in.
 */
function byMade(a: SbdRecord, b: SbdRecord): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** "1.2 GB", "2.4 MB", "830 KB": a size as the app writes it everywhere (a MB is 1,048,576 bytes; D.7 adds the GB). */
export function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  // Nothing at all reads as nothing ("of which files 0 KB"); anything else as at least 1 KB.
  return bytes <= 0 ? '0 KB' : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

/**
 * A `file` record with neither its bytes inside (`file`) nor a path to them (`source_path`) reads as missing (D.7,
 * docs/SBD_FORMAT.md, Files). Relink comes with files beside the project (part 3b).
 */
export function isMissingFile(props: Props): boolean {
  if (props.kind !== 'file') return false;
  const named = (value: JsonValue | undefined) => typeof value === 'string' && value !== '';
  return !named(props.file) && !named(props.source_path);
}

/**
 * The stored files the size line counts (D.7, The size line): each SHA-256 a file names (a PDF that isn't an issued call
 * sheet, a kept script, a `file`), once, with its size, the Trash's included, since they still take space. Pictures on
 * frames, locations and boards aren't files, and a link stores nothing.
 */
export function storedFileSizes(records: Readonly<Record<string, SbdRecord>>): ReadonlyMap<string, number> {
  const sizes = new Map<string, number>();
  for (const record of Object.values(records)) {
    if (record.type !== 'media') continue;
    const fields = attachmentFields(record.props);
    if (!fields || fields.kind === 'link' || !/^[0-9a-f]{64}$/.test(fields.file) || sizes.has(fields.file)) continue;
    const parent = record.parentId !== null && Object.hasOwn(records, record.parentId) ? records[record.parentId] : undefined;
    if (fields.kind === 'pdf' && parent?.type === 'callsheet') continue;
    sizes.set(fields.file, fields.byteSize);
  }
  return sizes;
}
