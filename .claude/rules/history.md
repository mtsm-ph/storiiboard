---
paths:
  - "src/features/history/**"
  - "src/features/trash/**"
  - "src/features/notifications/**"
  - "src/core/ops/ops*.ts"
  - "src/core/ops/stepTime*.ts"
  - "src/core/ops/purge*.ts"
  - "src/core/storage/versions*.ts"
  - "src/core/storage/notifications.ts"
  - "src/core/storage/seen.ts"
  - "src/app/openVersion.ts"
  - "src/app/openingVersion*.ts"
  - "src/app/shell/undo*.ts"
  - "e2e/history.spec.ts"
  - "e2e/dayHistory.spec.ts"
  - "e2e/trash.spec.ts"
  - "e2e/emptyTrash.spec.ts"
  - "e2e/notifications.spec.ts"
  - "e2e/undo*.spec.ts"
  - "src/app/deleteForGood*.ts"
  - "src/app/forGood*.ts"
---
# History and Trash

- Going back in time, one model ("snapshot" is not a term here):
  - History is the op log, inside the .sbd, kept for the life of the project. Undo, the History panel and
    notifications read it. Nothing is ever deleted from it; only Empty Trash removes trashed records' data.
  - Named versions are named points in History, inside the .sbd, kept until deleted. Open version copies the project,
    restores the copy to that point and opens it as a separate project.
  - Backups are copies outside the .sbd (see above), for a lost or damaged file: APFS clones on a Mac, full copies
    elsewhere. A clone shares the project's unchanged blocks on disk, so it covers a damaged or wrongly edited file,
    not a failing drive.
- Trash (Phase 1): trashed frames, shots, scenes, notes and media, filtered by scene and type; restore with one
  click; "Empty Trash" asks to confirm, then deletes for good.
- History (Phase 1, project menu): every step, undos and redos included, and every change to an item (field, before
  and after, who, when). Restore the project from any point, or an old value; either is a new op group. Name a version
  from here.
- Notifications (Phase 3): the History feed plus suggestions and comments: what changed, who, when, with a link to
  the item. Read and unread state per user, stored in the .sbd; marking an item read is not an op. Built in 3.10: the
  reader is This is me, else `local`; steps you made count as read; the status bar's count opens the tile.
  - Unread count; filters for all, unread and the current scene; Mark all read. Filtered to one item, it is that
    item's history.
- Clean up old pictures deletes pictures only (merged Dec 17): a stored row is a picture by its own stored type (JPEG
  or PNG), never a record's word. A PDF's, an issued sheet's, a script's and a kept file's bytes stay; only Empty
  Trash frees them, when it deletes their record.
- History's clock (`stepTime`, src/core/ops/ops.ts) also starts from each department copy's `revoked_at`, capped a year
  past the newer of this computer's clock and the newest step, since Revoke takes its time from it (#372).
