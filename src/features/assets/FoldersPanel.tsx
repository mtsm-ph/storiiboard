import { useMemo, useState } from 'react';
import { showInfo } from '../../app/notice';
import { projectStore, useProject } from '../../app/projectStore';
import { getLocale, t, tn } from '../../core/i18n';
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment, type Department } from '../../core/model/department';
import { fileFolderId, folderFileCount, folderName, folderPlaces, folderTitle, folderTree, isRootFolder } from '../../core/model/folder';
import type { SbdRecord } from '../../core/model/record';
import { canMoveFolder, fileToFolder, moveFolder, newFolder, newFolderRefusal, openDepartmentFolder, renameFolder, trashFolder } from '../../core/ops/folderEdits';
import { moveWords } from '../../core/ops/sharingEdits';
import { Button } from '../../ui/Button';
import { Select, TextField } from '../../ui/fields';
import { useCopyView } from '../department/copyOpen';
import { SharingControl, sharingKey } from './SharingControl';

// Folders in the Assets tile (docs/SBD_FORMAT.md, Folders (D.7, part 1)): the departments' folders, then the project's
// own, as one tree. A folder is made with a name inside the Assets root or another folder, renamed in place, moved with
// Move to and Move (a list, so it's reached by keyboard and needs no drag; the choice is made by the button, as a list's
// change fires on every arrow key in WebView2), and deleted to the Trash with everything it holds, one ⌘Z. A
// department's folder is made the first time it's opened here, in the project only: in a department's copy it comes
// from the project.

type Records = Readonly<Record<string, SbdRecord>>;
type Place = { id: string; label: string; depth: number };

/** Focus the Inside list once a row has gone (deleted), rather than the page. */
const focusInside = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-folder-inside]')?.focus());

export function FoldersPanel({ projectId }: { projectId: string }) {
  const records = useProject((s) => s.records);
  const project = useProject((s) => s.project);
  const inCopy = useCopyView((v) => v.state.kind === 'copy' && v.project !== null && v.project === project);
  const [name, setName] = useState('');
  const [inside, setInside] = useState<string>(projectId);
  const [department, setDepartment] = useState<Department>(DEPARTMENTS[0]);
  // Worked out once per records (folderPlaces keeps them), shared by every row.
  const places = folderPlaces(records, projectId);
  const target = places.some((c) => c.id === inside) ? inside : projectId;
  const tree = folderTree(records, projectId);

  const add = () => {
    const refused = newFolderRefusal(records, projectId, target, name);
    if (refused !== null) {
      showInfo(t(refused === 'name' ? 'folders.badName' : refused === 'depth' ? 'folders.tooDeep' : 'folders.cantMove'));
      return;
    }
    void projectStore
      .getState()
      .applyWith((now) => ({ changes: newFolder(now, projectId, target, name) }))
      .then((done) => {
        if (!done) return;
        setName('');
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-new-folder-name]')?.focus());
      });
  };

  return (
    <section aria-label={t('folders.title')} className="flex flex-col gap-3 border-b border-border p-3">
      <h2 className="sb-label border-b-[1.5px] border-text pb-1">{t('folders.title')}</h2>
      <form
        noValidate
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <div className="min-w-40 flex-1">
          <TextField
            label={t('folders.name')}
            data-new-folder-name=""
            value={name}
            autoComplete="off"
            maxLength={400}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        </div>
        <div className="w-56">
          <Select
            label={t('folders.inside')}
            data-folder-inside=""
            value={target}
            onChange={(event) => {
              setInside(event.currentTarget.value);
            }}
          >
            {places.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" disabled={name.trim() === ''}>
          {t('folders.add')}
        </Button>
      </form>
      {inCopy ? (
        <p data-folders-in-copy="" className="text-[13px]">
          {t('folders.inCopy')}
        </p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <Select
              label={t('folders.department')}
              data-department-folder=""
              value={department}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (isDepartment(value)) setDepartment(value);
              }}
            >
              {DEPARTMENTS.map((d) => (
                <option key={d} value={d}>
                  {DEPARTMENT_LABELS[d]}
                </option>
              ))}
            </Select>
          </div>
          <Button
            aria-label={t('folders.openDepartmentNamed', { name: DEPARTMENT_LABELS[department] })}
            onClick={() => {
              // Made the first time it's opened, in an edit of its own; open already, it's just shown.
              void projectStore
                .getState()
                .applyWith((now) => ({ changes: openDepartmentFolder(now, projectId, department, { inCopy }) }))
                .then(() => {
                  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-folder-department="${department}"]`)?.focus());
                });
            }}
          >
            {t('folders.openDepartment')}
          </Button>
        </div>
      )}
      {tree.length === 0 ? (
        <p className="text-[13px] text-text-muted">{t('folders.none')}</p>
      ) : (
        <ul className="flex flex-col">
          {tree.map(({ folder, depth }) => (
            <FolderRow
              key={folder.id}
              records={records}
              projectId={projectId}
              folder={folder}
              depth={depth}
              files={folderFileCount(records, projectId, folder.id)}
              places={places}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function FolderRow({
  records,
  projectId,
  folder,
  depth,
  files,
  places,
}: {
  records: Records;
  projectId: string;
  folder: SbdRecord;
  depth: number;
  files: number;
  places: readonly Place[];
}) {
  const title = folderTitle(projectId, folder);
  const root = isRootFolder(folder, projectId);
  const named = (shown: string) => t('assets.forItem', { shown, name: title });
  const here = folder.parentId ?? projectId;
  const [chosen, setChosen] = useState<string>(here);
  // Where it can go: never into itself or below, never past 32 deep (each answered from the records' one index). A
  // root stays where it is.
  const destinations = root ? [] : places.filter((p) => p.id === here || canMoveFolder(records, projectId, folder.id, p.id));
  const to = destinations.some((p) => p.id === chosen) ? chosen : here;
  const department = root && isDepartment(folder.props.department) ? folder.props.department : null;
  return (
    <li
      data-folder={folder.id}
      className="flex flex-wrap items-end gap-2 border-b border-border py-2 text-[13px]"
      // Indented by depth, capped so a deep tree still fits the tile.
      style={{ paddingLeft: `${String(Math.min(depth - 1, 8) * 16)}px` }}
    >
      <div className="min-w-40 flex-1">
        {root ? (
          <p tabIndex={-1} data-folder-department={department ?? ''} className="pb-2 font-bold">
            {title}
          </p>
        ) : (
          <TextField
            key={`name:${title}`}
            label={t('folders.name')}
            aria-label={named(t('folders.name'))}
            defaultValue={title}
            autoComplete="off"
            maxLength={400}
            onBlur={(event) => {
              const field = event.currentTarget;
              const typed = field.value;
              const next = folderName(typed);
              if (next === null || next === title) {
                field.value = title;
                if (next === null) showInfo(t('folders.badName'));
                return;
              }
              void projectStore.getState().applyWith((now) => ({ changes: renameFolder(now, projectId, folder.id, typed) }));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        )}
      </div>
      <span className="pb-2 font-mono text-[12px]">{tn('folders.fileCount', files)}</span>
      {!root && (
        <>
          <div className="w-48">
            <Select
              label={t('folders.moveTo')}
              aria-label={named(t('folders.moveTo'))}
              value={to}
              onChange={(event) => {
                setChosen(event.currentTarget.value);
              }}
            >
              {destinations.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
          <Button
            aria-label={named(t('folders.move'))}
            // Not disabled, which would drop focus once it has moved: a press with nothing chosen does nothing.
            aria-disabled={to === here || undefined}
            onClick={() => {
              if (to === here) return;
              void projectStore
                .getState()
                .applyWith((now) => ({ changes: moveFolder(now, projectId, folder.id, to) }))
                .then((done) => {
                  if (!done) showInfo(t('folders.cantMove'));
                });
            }}
          >
            {t('folders.move')}
          </Button>
          <MoveLine records={records} projectId={projectId} record={folder} to={to} here={here} />
        </>
      )}
      <Button
        variant="warning"
        aria-label={named(t('folders.delete'))}
        onClick={() => {
          void projectStore
            .getState()
            .applyWith((now) => ({ changes: trashFolder(now, projectId, folder.id) }))
            .then((done) => {
              if (!done) return;
              showInfo(t('folders.trashed', { name: title }), { step: true });
              focusInside();
            });
        }}
      >
        {t('folders.delete')}
      </Button>
      <SharingControl key={sharingKey(folder)} records={records} projectId={projectId} record={folder} name={title} />
    </li>
  );
}

/**
 * The Folder list on a file's row and its Move button: no folder, or any folder by its path. The button makes the one
 * edit of the file's `folder_id`, so arrowing through the list moves nothing.
 */
export function FileFolderSelect({ records, projectId, file, name }: { records: Records; projectId: string; file: SbdRecord; name: string }) {
  const current = fileFolderId(records, projectId, file) ?? projectId;
  const [chosen, setChosen] = useState<string>(current);
  const places = folderPlaces(records, projectId);
  if (places.length === 1 && current === projectId) return null;
  const to = places.some((c) => c.id === chosen) ? chosen : current;
  const named = (shown: string) => t('assets.forItem', { shown, name });
  return (
    <>
      <div className="w-48">
        <Select
          label={t('assets.folder')}
          aria-label={named(t('assets.folder'))}
          value={to}
          onChange={(event) => {
            setChosen(event.currentTarget.value);
          }}
        >
          {places.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id === projectId ? t('assets.noFolder') : c.label}
            </option>
          ))}
        </Select>
      </div>
      <Button
        aria-label={named(t('assets.moveToFolder'))}
        aria-disabled={to === current || undefined}
        onClick={() => {
          if (to === current) return;
          void projectStore.getState().applyWith((now) => ({ changes: fileToFolder(now, projectId, file.id, to === projectId ? null : to) }));
        }}
      >
        {t('assets.moveToFolder')}
      </Button>
      <MoveLine records={records} projectId={projectId} record={file} to={to} here={current} />
    </>
  );
}

/**
 * What a move will change, said before it is made (D.7 part 2b): whose the files will be, and who will get them when the
 * move shares them more widely. Read only once a place other than its own is chosen.
 */
function MoveLine({ records, projectId, record, to, here }: { records: Records; projectId: string; record: SbdRecord; to: string; here: string }) {
  // Worked out once per records, record and place (and language, since it is words), never on every render.
  const locale = getLocale();
  const { line } = useMemo(() => ({ locale, line: to === here ? null : moveWords(records, projectId, record, to) }), [records, projectId, record, to, here, locale]);
  if (line === null) return null;
  return (
    <p data-move-line="" aria-live="polite" className="w-full text-[13px]">
      {line}
    </p>
  );
}
