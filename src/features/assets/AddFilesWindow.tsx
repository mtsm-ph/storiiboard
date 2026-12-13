import { useEffect, useState } from 'react';
import { showInfo } from '../../app/notice';
import { NoticeBar } from '../../app/NoticeBar';
import type { PictureFile } from '../../app/pictures';
import { projectStore, useProject } from '../../app/projectStore';
import { localizeError, t, tn } from '../../core/i18n';
import { folderPlaces } from '../../core/model/folder';
import { heldFiles } from '../../core/storage/fileSizes';
import { rememberBeside } from '../../core/storage/besideFiles';
import { isTauriApp } from '../../app/fileAccess';
import { Button } from '../../ui/Button';
import { Select } from '../../ui/fields';
import { InAppWindow } from '../../ui/InAppWindow';
import { addFilesEdit, addRefusal, besideAssetFile, onlyInto, prepareAssetFile, probeAssetFile, storedSize, type AddedAssetFile } from './assetFiles';
import { fileLineText, sizeLineText, useProjectSizes, type FileLineState } from './sizeLine';

// The window that adds files to Assets (D.7 parts 3a and 3b): each file chosen or dropped with what it adds to the project
// (a file over 50 MB stays beside the project and adds nothing), the
// size line, the folder they go in, and Add. Files are read and prepared one at a time as the window opens (a picture is
// redrawn, so it reads "Adds about…" until it is), and all of them land in one edit when Add is pressed.

interface Entry {
  name: string;
  prepared?: AddedAssetFile;
  line: FileLineState;
}

const reason = (error: unknown) => localizeError(error instanceof Error ? error.message : String(error));

export function AddFilesWindow({
  files,
  projectId,
  parentId,
  parentLabel,
  onClose,
}: {
  files: readonly PictureFile[];
  projectId: string;
  parentId: string;
  parentLabel: string;
  onClose: () => void;
}) {
  // The project the window opened in (D.7 review, L7): it writes into that one only, and closes when another opens.
  const [openedIn] = useState(() => projectStore.getState().project);
  const project = useProject((s) => s.project);
  const records = useProject((s) => s.records);
  const sizes = useProjectSizes();
  const [entries, setEntries] = useState<Entry[]>(() => files.map((file) => ({ name: file.name, line: { kind: 'reading' } })));
  const [folder, setFolder] = useState<string>(projectId);
  const [adding, setAdding] = useState(false);
  const places = folderPlaces(records, projectId);
  const into = places.some((p) => p.id === folder) ? folder : projectId;

  useEffect(() => {
    if (project !== openedIn) onClose();
  }, [project, openedIn, onClose]);

  // Looked at, read and prepared one at a time, in the order they came, each line set as it's known. A file refused by
  // its size or its kind is never read; the bytes read go once it is prepared; one Add reads at most 200 MB in all.
  useEffect(() => {
    if (!openedIn) return;
    // An object, so each await sees the window closing (a plain `let` reads as always true to the type checker).
    const run = { live: true };
    const set = (index: number, entry: Partial<Entry>) => {
      if (!run.live) return;
      setEntries((now) => now.map((e, i) => (i === index ? { ...e, ...entry } : e)));
    };
    void (async () => {
      const seen = new Set<string>();
      let total = 0;
      for (const [index, file] of files.entries()) {
        if (!run.live) return;
        try {
          const probed = await probeAssetFile(file);
          const refused = addRefusal(probed, total);
          if (refused) {
            set(index, { line: { kind: 'refused', why: refused } });
            continue;
          }
          const beside = besideAssetFile(probed);
          if (beside) {
            // Kept beside the project (part 3b): never read, so it takes none of the Add's bytes and adds nothing.
            set(index, { prepared: beside, line: { kind: 'beside' } });
            continue;
          }
          total += probed.size;
          set(index, { line: probed.picture ? { kind: 'preparing', size: probed.size } : { kind: 'reading' } });
          const prepared = await prepareAssetFile(probed);
          const already = seen.has(prepared.sha256) || (await heldFiles(openedIn.file, [prepared.sha256])).has(prepared.sha256);
          seen.add(prepared.sha256);
          set(index, { prepared, line: { kind: 'ready', size: storedSize(prepared), already } });
        } catch (error) {
          set(index, { line: { kind: 'failed', reason: reason(error) } });
        }
      }
    })();
    return () => {
      run.live = false;
    };
  }, [files, openedIn]);

  const busy = entries.some((e) => e.line.kind === 'reading' || e.line.kind === 'preparing');
  const ready = entries.flatMap((e) => (e.prepared ? [e.prepared] : []));
  const keptAsIs = entries.some((e) => e.prepared?.kind === 'inside');

  const add = () => {
    if (busy || adding || !openedIn || projectStore.getState().project !== openedIn) return;
    if (ready.length === 0) {
      showInfo(t('assets.files.noneToAdd'));
      return;
    }
    setAdding(true);
    const folderId = into === projectId ? null : into;
    void projectStore
      .getState()
      // Worked out when its turn comes: into the project it was opened in only, never one opened meanwhile.
      .applyWith((now) =>
        onlyInto(openedIn, projectStore.getState().project, () => addFilesEdit(now, projectId, parentId, folderId, ready, openedIn.file.path, new Date())),
      )
      .then(async (done) => {
        if (!done || projectStore.getState().project !== openedIn) return;
        // Each file now kept beside the project is remembered on this computer, so it is reached after a restart; a
        // cancelled Add remembers nothing (part 3b).
        for (const file of ready) if (file.kind === 'beside') await rememberBeside(file.path, openedIn.file.nativeHandle, isTauriApp);
        showInfo(tn('assets.files.added', ready.length), { step: true });
        onClose();
      })
      .finally(() => {
        setAdding(false);
      });
  };

  return (
    <InAppWindow title={t('assets.files.title')} onClose={onClose} width={560} projectUndo>
      {/* What it can't do (nothing to add, an edit refused) is said here, where it can be read. */}
      <NoticeBar />
      <form
        data-add-files=""
        className="flex flex-col gap-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <p className="text-[13px]">{t('assets.files.on', { name: parentLabel })}</p>
        <ul className="flex flex-col border-t border-border">
          {entries.map((entry, index) => (
            <li key={index} data-add-file={entry.name} className="flex flex-wrap items-baseline gap-2 border-b border-border py-2 text-[13px]">
              <span data-user-text="" className="min-w-40 flex-1 truncate font-bold" title={entry.name}>
                {entry.name}
              </span>
              <span data-file-line="" className="font-mono text-[12px]">
                {fileLineText(entry.line)}
              </span>
            </li>
          ))}
        </ul>
        {keptAsIs && <p className="text-[13px]">{t('assets.files.keptExactly')}</p>}
        <p data-size-line="" aria-live="polite" className="font-mono text-[12px]">
          {sizes ? sizeLineText(sizes) : t('storage.measuring')}
        </p>
        <div className="w-64">
          <Select
            label={t('assets.folder')}
            data-add-files-folder=""
            value={into}
            onChange={(event) => {
              setFolder(event.currentTarget.value);
            }}
          >
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === projectId ? t('assets.noFolder') : p.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button type="button" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          {/* aria-disabled while files are read, so focus stays on it; a press then does nothing. */}
          <Button type="submit" variant="primary" data-add-files-confirm="" aria-disabled={busy || adding || undefined}>
            {t('assets.files.add')}
          </Button>
        </div>
      </form>
    </InAppWindow>
  );
}
