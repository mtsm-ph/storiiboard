import { useEffect, useState } from 'react';
import { projectStore, useProject } from '../../app/projectStore';
import { t } from '../../core/i18n';
import { sizeLabel } from '../../core/model/attachment';
import { unchangedToken } from '../../core/model/recordIndex';
import { projectSizes, type ProjectSizes } from '../../core/storage/fileSizes';
import { besideLine, refusalLine, type AssetRefusal } from './assetFiles';

// The size line (D.7, docs/SBD_FORMAT.md, The size line), where files are added: the Assets tile's foot and the window
// that adds files. "This project: 412 MB, of which files 380 MB", and a line per file being added.

export function sizeLineText(sizes: ProjectSizes): string {
  return t('assets.files.sizeLine', { project: sizeLabel(sizes.project), files: sizeLabel(sizes.files) });
}

/** Where a file being added stands, for its line. */
export type FileLineState =
  | { kind: 'reading' }
  | { kind: 'refused'; why: AssetRefusal }
  /** A picture not yet prepared: its file's size, as an estimate. */
  | { kind: 'preparing'; size: number }
  | { kind: 'ready'; size: number; already: boolean }
  /** Kept beside the project (part 3b): adds nothing. */
  | { kind: 'beside' }
  | { kind: 'failed'; reason: string };

/** "Adds 12.4 MB", "Already in this project: adds nothing", "Adds about 2.1 MB", "Over 50 MB: kept beside the project…". */
export function fileLineText(state: FileLineState): string {
  switch (state.kind) {
    case 'reading':
      return t('assets.files.reading');
    case 'refused':
      return refusalLine(state.why);
    case 'preparing':
      return t('assets.files.addsAbout', { size: sizeLabel(state.size) });
    case 'ready':
      return state.already ? t('assets.files.already') : t('assets.files.adds', { size: sizeLabel(state.size) });
    case 'beside':
      return besideLine();
    case 'failed':
      return state.reason;
  }
}

/**
 * The open project's sizes; null while measuring or with no project. Measured again only when its media records change
 * (a token of them, unchangedToken, so an edit to a frame's action measures nothing), and after Empty Trash, Clean up
 * old pictures and Compact project, which change the file without a media record changing.
 */
export function useProjectSizes(): ProjectSizes | null {
  const project = useProject((s) => s.project);
  const media = useProject((s) => unchangedToken(s.records, 'assets.sizeLine', ['media']));
  const deletedForGood = useProject((s) => s.deletedForGood);
  const compacting = useProject((s) => s.compacting);
  const [sizes, setSizes] = useState<ProjectSizes | null>(null);
  useEffect(() => {
    if (!project || compacting) return;
    let live = true;
    projectSizes(project.file, projectStore.getState().records)
      .then((measured) => {
        if (live) setSizes(measured);
      })
      // A size that can't be measured just isn't shown: nothing depends on it.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [project, media, deletedForGood, compacting]);
  return project ? sizes : null;
}
