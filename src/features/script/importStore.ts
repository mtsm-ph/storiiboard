import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { ScriptFormat } from '../../core/model/keptScript';
import type { Script } from '../../core/script/script';

// The script waiting in the import preview (1.17): read and parsed, nothing written yet. Import or Cancel clears it.

export interface PendingImport {
  fileName: string;
  script: Script;
  /** Its text as the project keeps it (7.7): the file's own, or a PDF's laid out. */
  text: string;
  format: ScriptFormat;
  /** Its text was read as Windows-1252 (a .txt or .md that isn't UTF-8): the window says so under its title. */
  windows1252: boolean;
  /** The project's file it was opened for: if another opens meanwhile, the preview closes rather than move to it. */
  projectId: string;
  path: string;
}

export const importStore = createStore<{ pending: PendingImport | null }>()(() => ({ pending: null }));

export const showImport = (pending: PendingImport): void => {
  importStore.setState({ pending });
};

export const closeImport = (): void => {
  importStore.setState({ pending: null });
};

export const usePendingImport = (): PendingImport | null => useStore(importStore, (s) => s.pending);
