---
paths:
  - "src-tauri/src/sbd.rs"
  - "src-tauri/src/backup.rs"
  - "src-tauri/src/lock.rs"
  - "src-tauri/src/synced.rs"
  - "src-tauri/src/opened.rs"
  - "src-tauri/sql/**"
  - "src/core/storage/driver.ts"
  - "src/core/storage/backups*.ts"
  - "src/core/storage/openBackup*.ts"
  - "src/core/storage/lock*.ts"
  - "src/core/storage/fileIdentity*.ts"
  - "src/core/storage/tauriDriver*.ts"
  - "src/app/project/Backup*.tsx"
  - "src/app/project/backUpNow*.ts"
  - "src/app/project/backup*.tsx"
  - "src/app/projects/synced*.ts"
  - "src/app/projects/backupStoreNote*.ts"
  - "src/app/projects/changedNotice*.ts"
  - "src/app/projects/reopenChanged*.ts"
  - "src/app/switchBackup.test.ts"
  - "src/app/sameFileOpen.test.ts"
  - "e2e/projects.spec.ts"
  - "docs/SBD_FORMAT.md"
  - "src-tauri/src/store.rs"
  - "src/core/storage/projectJson*.ts"
  - "src/core/storage/compact.ts"
---
# The project file

- Backups: every 5 minutes, only if the project changed, write a copy named `<Project> YYYY-MM-DD HH-mm.sbd`
  (<Project> is its file name).
  - Where: in `Backups/` next to the .sbd. For a project in a synced folder (iCloud Drive, Dropbox, Google Drive,
    OneDrive), in a local folder on this computer instead, so copies don't upload every 5 minutes or sync into
    conflicts. Settings → Backups has Show backups, and a setting to keep synced projects' backups next to the project.
  - How: on a Mac, an APFS clone of the .sbd, taken between saves so it's consistent; it shares unchanged data with
    the project, so it takes almost no space. Where a clone isn't possible (Windows, exFAT, another volume), a full
    copy with SQLite's step-by-step backup API, so no edit waits more than about 100 ms. Never a raw file copy.
  - Keep the last 12 copies plus one per day for 14 days, and delete older ones. Both numbers are in Settings.
    Backups share a 5 GB cap per project, each counted by the space it alone takes (all of a full copy, next to
    nothing for a fresh clone): over it, delete the oldest first, but always keep the 3 newest.
    Pruning touches only this project's own backups.
  - The complete copy (Kevin, Dec 13; #373 to #376; docs/SBD_FORMAT.md, "Backups: the one complete copy"): where
    scheduled backups use the `files/` store, the first full-copy backup of each day is written whole, checked as read
    back and marked with the `backup_checked` row in its own `meta`; the newest marked backup is never pruned, capped or
    deleted, and Settings → Backups labels it Complete. Nothing opens a backup while the project's lock is held; a
    listing without the page's clock opens no backup; a backup that can't be read is left alone. Not built yet: the
    conversion of the earlier whole copy into the store's form.
  - "Open backup" opens a copy as a separate project; it never overwrites the original without asking.
  - Per-edit saving stays as it is; backups are an extra safety net.
- Synced folders (Phase 1): the .sbd works in iCloud Drive, Dropbox, Google Drive or OneDrive, but must be open on one
  computer at a time.
  - Detect synced folders; say so once at New and at Open. New project starts in a local folder when Documents is synced.
  - A lock file next to the .sbd says which computer has it open, so a second computer can warn before opening it.
  - Before every write, check that the file on disk is still the one open. If a sync replaced it, stop writing and
    reopen the new version; never write to a file that's no longer there.
- .sbdpack = zip of the .sbd plus all linked media ("Collect project").
- .sbdchanges = a change file of suggestions from the web review copy (see Review below).
