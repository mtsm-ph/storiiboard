import { isTauriApp } from '../../app/fileAccess';
import { showInfo, showNotice } from '../../app/notice';
import { chooseFiles } from '../../app/pictures';
import { projectStore } from '../../app/projectStore';
import { revealBeside } from '../../app/opener';
import { localizeError, t } from '../../core/i18n';
import { fileMime, isRedrawnPicture, MIME_HEAD } from '../../core/media/fileMime';
import { resolveSourcePath } from '../../core/media/video';
import { MAX_PDF_BYTES, sizeLabel } from '../../core/model/attachment';
import { besidePath, besideState, isBesideFile, relinkBesideChange, type BesideState } from '../../core/model/besideFile';
import type { SbdRecord } from '../../core/model/record';
import { rememberBeside, saveBesideCopy } from '../../core/storage/besideFiles';
import { savedCopyWords } from './savedCopy';
import { Button } from '../../ui/Button';
import { platformOf, showOriginalKey } from '../moodboards/showOriginal';
import { checkBeside, forgetShown, useBesideShown, useBesideStatus } from './besideStatus';
import { canAddKind, fileCopyName } from './fileCopyName';

// A file kept beside the project in Assets (D.7 part 3b): its size and Save a copy while it is found; "Not found: name
// (size)" with Relink… once it is gone; "Not checked:" with Relink… for a path Rust won't reach (the record names one
// elsewhere, never handed over on this computer); and in a department's copy, "Not in this copy" for one not ticked to
// go. Never Open: open.rs opens only links and files the app wrote. Show in Finder / Show in Explorer beside Save a copy
// (Kevin, Dec 13) only when Rust says so (open.rs, `beside_shown`): a file inside the project's own folder, by a relative
// path, with no link on the way, there now. One anywhere else is never shown, even one this computer reaches; the page
// names only the record's id, and a browser build shows none.

const reason = (error: unknown) => localizeError(error instanceof Error ? error.message : String(error));

/** Whether a file can be what a beside record points at: as Add keeps one beside, over 50 MB and no picture redrawn. */
export const besideRelinkable = (size: number, mime: string): boolean => size > MAX_PDF_BYTES && !isRedrawnPicture(mime);

/** Relink…: asks for the file, and points the record at it in one op (its path, name and size), so ⌘Z puts it back. */
export async function relinkBeside(recordId: string): Promise<void> {
  const { project, records } = projectStore.getState();
  const record = records[recordId];
  if (!project || !record || record.trashedAt !== null || !isBesideFile(record.props)) return;
  try {
    const [file] = await chooseFiles();
    if (!file) return;
    // Only the desktop app keeps a path; a browser build's file can't be pointed at.
    if (!file.path) {
      showInfo(t('assets.files.relinkDesktopOnly'));
      return;
    }
    const found = file.head ? await file.head() : { size: (await file.read()).size, head: new Uint8Array() };
    const mime = fileMime(found.head.subarray(0, MIME_HEAD), file.name);
    if (!canAddKind(file.name, mime, false)) {
      showInfo(t('assets.files.kindRefused'));
      return;
    }
    // Held as Add holds a file beside the project, so the record stays one: over 50 MB, and never a picture Assets
    // redraws and stores inside.
    if (!besideRelinkable(found.size, mime)) {
      showInfo(t('assets.files.relinkTooSmall'));
      return;
    }
    if (projectStore.getState().project !== project) return;
    const source = { name: file.name, path: file.path, size: found.size };
    const done = await projectStore.getState().applyWith((now) =>
      now[recordId]?.trashedAt === null && projectStore.getState().project === project ? { changes: [relinkBesideChange(recordId, source, project.file.path)] } : { changes: [] },
    );
    if (done) {
      await rememberBeside(file.path, project.file.nativeHandle, isTauriApp);
      showInfo(t('assets.files.relinked', { name: file.name }), { step: true });
    }
    await checkBeside();
  } catch (error) {
    showNotice(reason(error));
  }
}

/** Save a copy… of a found beside file: through Rust, from where it is reached to the file the Save dialog chose. */
async function saveCopy(record: SbdRecord, name: string): Promise<void> {
  const project = projectStore.getState().project;
  if (!project) return;
  const mime = typeof record.props.mime === 'string' ? record.props.mime : '';
  const saveAs = fileCopyName(name, mime);
  if (saveAs === null) {
    showInfo(t('assets.files.cantSave', { name }));
    return;
  }
  try {
    const saved = await saveBesideCopy(resolveSourcePath(besidePath(record.props), project.file.path), project.file.nativeHandle, saveAs);
    if (saved !== null) showInfo(savedCopyWords(saved.name, saved.notMarked));
  } catch (error) {
    showNotice(reason(error));
  }
}

/** The row's parts for a beside file, by its state: what the tile shows between its name and its folder. */
/** The board picture's words for the reveal, by the computer the app runs on. */
const revealKey = () => showOriginalKey(platformOf(typeof navigator === 'undefined' ? '' : navigator.userAgent));

/** Show in Finder / Show in Explorer: the reveal, and on a failure the button goes and focus stays in the row. */
export function revealFromRow(button: HTMLElement, recordId: string): void {
  const row = button.closest('li');
  revealBeside(recordId).catch((error: unknown) => {
    // The button goes with a failed reveal: focus moves to the row's Save a copy first, not to the top of the page.
    row?.querySelector<HTMLElement>('[data-file-save-copy]')?.focus();
    showNotice(reason(error));
    forgetShown(recordId);
  });
}

export function BesideFileParts({
  record,
  name,
  state,
  named,
  shown = false,
}: {
  record: SbdRecord;
  name: string;
  state: BesideState;
  named: (shown: string) => string;
  /** Whether Rust said the file can be shown in its folder (`beside_shown`); never asked of a browser build. */
  shown?: boolean;
}) {
  const size = typeof record.props.byte_size === 'number' ? record.props.byte_size : 0;
  const relink = (
    <Button
      aria-label={named(t('assets.files.relink'))}
      data-file-relink=""
      onClick={() => {
        void relinkBeside(record.id);
      }}
    >
      {t('assets.files.relink')}
    </Button>
  );
  switch (state) {
    case 'notInCopy':
      return (
        <span data-file-not-in-copy="" className="sb-label pb-2">
          {t('assets.files.notInCopy')}
        </span>
      );
    case 'notChecked':
      return (
        <>
          <span data-file-not-checked="" className="sb-label pb-2 text-warning dark:text-text">
            {t('assets.files.notChecked')}
          </span>
          {relink}
        </>
      );
    case 'notFound':
      return (
        <>
          <span data-file-not-found="" className="sb-label pb-2 text-warning dark:text-text">
            {t('assets.files.notFound', { name, size: sizeLabel(size) })}
          </span>
          {relink}
        </>
      );
    case 'checking':
      return <span className="pb-2 font-mono text-[12px]">{sizeLabel(size)}</span>;
    case 'found':
      return (
        <>
          <span className="pb-2 font-mono text-[12px]">{sizeLabel(size)}</span>
          {/* In the desktop app only: the browser build reaches no file beside a project. */}
          {isTauriApp && (
            <Button
              aria-label={named(t('assets.saveCopy'))}
              data-file-save-copy=""
              onClick={() => {
                void saveCopy(record, name);
              }}
            >
              {t('assets.saveCopy')}
            </Button>
          )}
          {/* Only Rust says yes, and only in the desktop app: a browser build is always told no. */}
          {shown && (
            <Button
              aria-label={named(t(revealKey()))}
              data-file-reveal=""
              onClick={(event) => {
                revealFromRow(event.currentTarget, record.id);
              }}
            >
              {t(revealKey())}
            </Button>
          )}
        </>
      );
  }
}

/** The parts as the tile shows them, with what Rust says of the file now. */
export function BesideFileStatus({ record, name, inCopy, named }: { record: SbdRecord; name: string; inCopy: boolean; named: (shown: string) => string }) {
  const status = useBesideStatus(record.id);
  const shown = useBesideShown(record.id);
  return <BesideFileParts record={record} name={name} state={besideState(record.props, status, inCopy)} named={named} shown={shown} />;
}
