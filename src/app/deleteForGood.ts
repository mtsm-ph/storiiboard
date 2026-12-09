import type { StoreApi } from 'zustand';
import { picturesShownInTrash, trashedRoots, type PicturePointer } from '../core/ops/ops';
import { connectorsAttachedToAny } from '../features/moodboards/connectorFields';
import { emptyTrashMessage, oldCompanyLogos, rowsGone, trashItems } from '../features/trash/trash';
import { copyStore } from '../features/department/copyOpen';
import { forGood, type ForGood } from './forGood';
import type { ProjectState } from './projectStore';
import { tn } from '../core/i18n';

// The two deletes for good (1.21), as the Trash tile and Settings → Storage run them: what the confirm counts is taken
// from the project as it is at the click, and only that goes, only in that project. Kept out of the tiles so the tests
// drive them with a confirm that lets edits land, or another project open, before it's answered.

/** Asks the person, given the confirm's text; true only for the action itself. */
export type Ask = (text: string) => Promise<boolean>;

/** Whether the project open is a department's copy (D.2): its Empty Trash erases changes it could still send (D.4c). */
const inCopy = (project: unknown): boolean => {
  const view = copyStore.getState();
  return view.state.kind === 'copy' && view.project === project;
};

/** Empty Trash after a confirm. `hidden` counts the Trash tile's rows its filters hide, which go too. */
export function emptyTrashConfirmed(
  store: StoreApi<ProjectState>,
  running: { current: boolean },
  ask: Ask,
  hidden = 0,
): Promise<ForGood<{ items: number; freed: number; broughtOut?: number; broughtOutBy?: PicturePointer[] } | null>> {
  const { project, records, slateUnknown } = store.getState();
  if (!project) return Promise.resolve({ ran: false, why: 'cancelled' });
  const rows = trashItems(records, project.projectId);
  // A picture a frame still shows isn't listed or counted (it comes out of the Trash instead), so it isn't confirmed
  // either: should its frame go to the Trash while the confirm is up, the picture stays with it (round 4).
  const shown = new Set(picturesShownInTrash(Object.values(records)));
  const confirmed = new Set(trashedRoots(Object.values(records)).filter((id) => !shown.has(id)));
  return forGood(
    running,
    () => ask(emptyTrashMessage(records, rows.length, hidden, slateUnknown, oldCompanyLogos(records, project.projectId), inCopy(project))),
    () => store.getState().project === project,
    async () => {
      const done = await store.getState().emptyTrash(confirmed, (all, purged) =>
        // A board's connectors joined to an item that is deleted go with it, live ones too, or they would hang from nothing.
        // Worked out inside the edit's turn, so an item restored while the confirm was up keeps its connectors.
        connectorsAttachedToAny(all, purged).map((r) => r.id),
      );
      // Rows as the Trash listed them (a frame's sketch and picture go with it, unlisted).
      // `broughtOut`: pictures a frame still shows, brought out of the Trash first (never listed in it, never deleted);
      // there only when there are some; `broughtOutBy`, each one's pointer, only when one is the key image or the logo.
      return done
        ? {
            items: rowsGone(store.getState().records, rows),
            freed: done.freed,
            ...(done.broughtOut > 0 ? { broughtOut: done.broughtOut } : {}),
            ...(done.broughtOutBy ? { broughtOutBy: done.broughtOutBy } : {}),
          }
        : null;
    },
  );
}

/** Clean up old pictures after a confirm: only `counted`, the pictures the tile showed as only History's. */
export function cleanUpConfirmed(
  store: StoreApi<ProjectState>,
  running: { current: boolean },
  counted: ReadonlySet<string>,
  ask: Ask,
): Promise<ForGood<{ removed: number; freed: number } | null>> {
  const { project } = store.getState();
  if (!project || counted.size === 0) return Promise.resolve({ ran: false, why: 'cancelled' });
  const n = counted.size;
  return forGood(
    running,
    () =>
      ask(
        tn('storage.cleanUpConfirm', n),
      ),
    () => store.getState().project === project,
    () => store.getState().cleanUpPictures(counted),
  );
}
