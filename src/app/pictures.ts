import { invoke } from '@tauri-apps/api/core';
import { t } from '../core/i18n';
import { listen } from '@tauri-apps/api/event';
import { isTauriApp } from './fileAccess';

// Pictures from the person's files, for frames (1.11). In the desktop app the page never names a file to read: Rust
// reads only what was dropped on the window or picked in its Open dialog (src-tauri/src/pictures.rs), and the path
// comes along, so the media record can keep it as a pointer. In the browser build (the end-to-end tests) files come
// from a file input, the page's own drop events and paste, without a path.

export interface PictureFile {
  /** As the person saw it: `IMG_4012.JPG`. */
  name: string;
  /** Where the file is on disk; desktop app only. */
  path?: string;
  /** The browser build's file itself (a video's stand-in reads it whole). */
  file?: File;
  read(): Promise<Blob>;
  /**
   * Assets (D.7): its size and first bytes, without reading the rest: by metadata through Rust in the desktop app, from
   * the File in the browser build. Absent: Assets reads it whole (a test's stand-in).
   */
  head?(): Promise<FileHead>;
  /**
   * Assets (D.7): its bytes within Assets' caps (a picture's own, or 50 MB), refused with ASSET_OVER_LIMIT before any
   * byte is read when the file is larger now.
   */
  readForAssets?(picture: boolean): Promise<Blob>;
}

/** A file's size and its first bytes (at most 512). */
export interface FileHead {
  size: number;
  head: Uint8Array;
}

/** Rust's refusal of a file over its cap in Assets (src-tauri/src/pictures.rs, ASSET_OVER_LIMIT), word for word. */
export const ASSET_OVER_LIMIT = 'That file is over the limit for Assets.';

const TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

/** The type a file's extension names, so bytes read through Rust reach the decoder labelled; '' when unknown. */
export function typeOf(name: string): string {
  return TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? '';
}

const PICTURE_TYPES = new Set(Object.values(TYPES));

/** Whether a MIME type is one of the picture types above (a browser's File says it; a path through Rust has none). */
export const isPictureType = (mime: string): boolean => PICTURE_TYPES.has(mime.toLowerCase());

// Sent by src-tauri/src/pictures.rs, with points already in CSS pixels: Tauri's own drag events mix device pixels
// (Windows) and points (Mac) under one label.
const DROPPED_EVENT = 'storiiboard://pictures-dropped';
const DRAGGED_EVENT = 'storiiboard://pictures-dragged';

/** A file the person dropped or picked in the desktop app, read through Rust when it's needed. */
export function fromPath(path: string): PictureFile {
  const name = path.split(/[/\\]/).pop() ?? path;
  return {
    name,
    path,
    read: async () => new Blob([await invoke<ArrayBuffer>('pictures_read', { path })], { type: typeOf(name) }),
    head: async () => {
      const found = await invoke<{ size: number; head: number[] }>('asset_file_head', { path });
      return { size: found.size, head: new Uint8Array(found.head) };
    },
    readForAssets: async (picture) => new Blob([await invoke<ArrayBuffer>('asset_file_read', { path, picture })]),
  };
}

/** A file from a file input, a drop in the browser build, or the clipboard. */
export function fromFile(file: File): PictureFile {
  return {
    name: file.name,
    file,
    read: () => Promise.resolve(file),
    // A File is read lazily: its size is known and only the slice is read.
    head: async () => ({ size: file.size, head: new Uint8Array(await file.slice(0, 512).arrayBuffer()) }),
    readForAssets: () => Promise.resolve(file),
  };
}

/** The Open dialog for pictures; empty when it's cancelled. */
export async function choosePictures(multiple: boolean): Promise<PictureFile[]> {
  if (isTauriApp) {
    // The native dialog's words, in the app's language.
    const title = multiple ? t('dialogs.choosePictures') : t('dialogs.choosePicture');
    return (await invoke<string[]>('pictures_choose', { multiple, title, kind: t('dialogs.picturesFilter') })).map(fromPath);
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,.heic,.heif';
    input.multiple = multiple;
    input.hidden = true;
    const done = (files: PictureFile[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => {
      done([...(input.files ?? [])].map(fromFile));
    });
    input.addEventListener('cancel', () => {
      done([]);
    });
    document.body.append(input);
    input.click();
  });
}

/**
 * PDFs to attach (3.11), from the Open dialog in the desktop app (read through Rust, as pictures are), or a file input
 * in the browser build. Empty when cancelled.
 */
export async function choosePdfs(): Promise<PictureFile[]> {
  if (isTauriApp) {
    const paths = await invoke<string[]>('pdf_choose', { title: t('dialogs.choosePdfs'), kind: t('dialogs.pdfFilter') });
    return paths.map(fromPath);
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf,.pdf';
    input.multiple = true;
    input.hidden = true;
    const done = (files: PictureFile[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => {
      done([...(input.files ?? [])].map(fromFile));
    });
    input.addEventListener('cancel', () => {
      done([]);
    });
    document.body.append(input);
    input.click();
  });
}

/**
 * Any files to keep in Assets (D.7, kind `file`), from the Open dialog with no filter in the desktop app (read through
 * Rust, as pictures are), or a file input in the browser build. Empty when cancelled.
 */
export async function chooseFiles(): Promise<PictureFile[]> {
  if (isTauriApp) {
    const paths = await invoke<string[]>('files_choose', { title: t('dialogs.chooseFiles') });
    return paths.map(fromPath);
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    const done = (files: PictureFile[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => {
      done([...(input.files ?? [])].map(fromFile));
    });
    input.addEventListener('cancel', () => {
      done([]);
    });
    document.body.append(input);
    input.click();
  });
}

/** A point in the page, in CSS pixels. */
export interface PagePoint {
  x: number;
  y: number;
}

/** A change file's name (7.1): a drop of one is brought in as suggestions (src/app/changeFiles.ts), never a picture. */
export const isChangeFile = (path: string): boolean => /\.sbdchanges$/i.test(path);

/**
 * Desktop app only: files dropped on the window, and where in the page they landed. Tauri catches file drops before
 * the page sees them, so in the app this replaces the page's own drop events. Change files are left out (7.1): a drop
 * of only those isn't a picture drop at all, so it reaches no picture handler.
 */
export function onWindowDrop(handler: (files: PictureFile[], at: PagePoint) => void): Promise<() => void> {
  return listen<{ paths: string[]; at: PagePoint }>(DROPPED_EVENT, ({ payload }) => {
    const pictures = payload.paths.filter((path) => !isChangeFile(path));
    if (pictures.length === 0 && payload.paths.length > 0) return;
    handler(pictures.map(fromPath), payload.at);
  });
}

/** Desktop app only: the change files (7.1) in a drop anywhere on the window, by the paths Rust was given. */
export function onChangeFilesDrop(handler: (paths: string[]) => void): Promise<() => void> {
  return listen<{ paths: string[]; at: PagePoint }>(DROPPED_EVENT, ({ payload }) => {
    const paths = payload.paths.filter(isChangeFile);
    if (paths.length > 0) handler(paths);
  });
}

/** Desktop app only: where a drag of files is over the page, or null once it has left or dropped. */
export function onWindowDrag(handler: (at: PagePoint | null) => void): Promise<() => void> {
  return listen<PagePoint | null>(DRAGGED_EVENT, ({ payload }) => {
    handler(payload);
  });
}
