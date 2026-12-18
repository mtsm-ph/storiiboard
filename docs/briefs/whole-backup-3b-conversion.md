# D.3b: the conversion of the earlier whole copy into the store's form (second part of the conversion PR)

## Where its builder stopped (Dec 18, when Kevin stopped the session)

Unfinished, on the pushed branch `feat/whole-backup-3`, in one commit marked UNFINISHED (1b7de528). Only this exists:

- src-tauri/src/backup.rs: `remove_mark` made `pub(crate)`; `pub const NOT_REPLACED` and `pub fn replace_with(partial,
  named, size, modified)` after `link_then_remove`. It looks at the target without following a link and refuses one
  that is missing, not a plain file, or of another size or modified time, and a partial that is gone; then
  `fs::rename`. Its comment says a change in the one system call between the look and the rename is not caught.
- Never compiled, formatted or tested. Clippy will refuse `replace_with` and `NOT_REPLACED` as dead code until
  `store::convert` calls them. Run `cargo fmt` before `npm run lint`.
- One unit test is red on that commit: `src/core/i18n/i18n.test.ts › errors raised below the UI › cover every message
  the Rust commands send`. `NOT_REPLACED`'s words have no entry. This brief says "no words for people", and the page
  swallows a conversion's error, so the next brief must say which it is: the message joins that test's list of
  internal ones (a change to an existing test, so the brief has to ask for it), or it gets a key in en and es.

Not started: `store::convert` and `Converted`, the step hooks, the run's memory, `OpenFiles::convert_backup`, the
command and its line in lib.rs, the driver's call, `prune`'s call, and every test (`replace_with`'s included).

What the builder had found or planned, for the next brief to settle:

- rusqlite has no `backup` feature here: the copy goes through `rusqlite::ffi` (`sqlite3_backup_init`, `_step`,
  `_finish`), as `Copying` does in backup.rs.
- src/app/tauriContract.test.ts reads lib.rs and the page's calls itself and keeps no list, so it likely needs nothing.
- Three endings beyond the eight below: the source is gone, already in the store's form or no longer marked (dropped
  from memory); the source's form can't be read just now (a try); any other error on the way (a try).
- "Nothing is set when there was none" read as: naming a new marked copy with no complete copy before it clears any
  older remembered backup; and nothing is set when a backup newer than the one found reads as unknown.
- The leftover cleanup: a thread that touches the partial about once a minute and stops before the rename.

The brief as its builder had it follows. Its line numbers are from before D.3a.

You are on branch `feat/whole-backup-3`, in the repo folder. The first part (D.3a: a failed-check copy kept as it is,
and five small items) is already committed on this branch; you build on it. You never commit, push, switch branch or
run any other git write: the main session does all of git. Line numbers below are from before D.3a, so they may have
moved by a few lines: go by the names.

## Read first, in this order

1. docs/SBD_FORMAT.md, section "Backups: the one complete copy (Kevin, Dec 13)": the bullets "The order, so there is
   never a moment without one", "To build: the conversion and its gates" (every gate you build is listed there, about
   lines 3946 to 3993), "The lock", "Rust's delete guard" and "Two projects in one folder". That text is the design; it
   was reviewed before any code. Build to it. Don't edit the document: the main session brings it to "built" after the
   merge.
2. docs/briefs/whole-backup-conversion.md: "The changes, file by file", "Tests to add" and "Break-it questions". Its
   answer 9 and its five carried items are D.3a's, already done.
3. .claude/rules/project-file.md (the backups' rules).

## What exists (read these before you write)

- src-tauri/src/backup.rs: `Partial::save_as` and `save_ordinary` (about lines 1048 to 1181) show the store step's
  order for a new backup: `give_own_file_id`, `store::prepare_folder`, `StoreLock::take`, `put_files`, `take_form`,
  `sync_folder`, `lock.ensure`, sync, `rename_new`, `check_named`. `open_partial` (155 to 176) opens a partial for
  writing with no journal and never creates. `remove_mark` (143). `touch` (208). `partial_path` (804). `rename_new`
  (1235, 1254) never replaces. `own_bytes` (717). `read_form` and `Form` (458 to 560). `marked` (583). The test hooks
  `BEFORE_CHECK` and `BEFORE_RENAME` (192 to 200, 1216 to 1222).
- src-tauri/src/store.rs: `StoreLock` (172 to 310, `take`, `ensure`), `has_files_to_store` (557), `can_take_form`
  (552), `put_files` (587), `take_form` (649), `sync_folder` (569), `check_named` (669), `Refill` (411), `named_by`
  (913), `sweep` (999).
- src-tauri/src/sbd.rs: `backup_order`, `dated_after`, `complete_copy` (1754 to 1791); `WholeRun`, this run's memory
  by backups folder and project stem (1818 to 1838); `guard_delete` (1846 to 1880); `list_backups` (1884);
  `remove_leftover_copies` (1538 to about 1585), which deletes a `.partial` left untouched for 10 minutes;
  `OpenFiles::cached_form` and `backup_form` (3681 to 3735), `OpenFiles::list_backups` (3735 to 3790),
  `delete_backup` (3795 to 3834), `whole_run`, `decide_whole`, `remember_failed`, `remember_whole` (3836 to 3951);
  `back_up` (4416 to 4471); the commands `sbd_backups`, `sbd_sweep_backup_store`, `sbd_backup_store_status`,
  `sbd_delete_backup` (4500 to 4621); `stored_bytes` (1521), `backups_dir` (1685), `stem` (1699), `store_ok` (604).
- src-tauri/src/lib.rs: the command list (about lines 85 to 95).
- src/core/storage/driver.ts: `ProjectFile` (589 to 650; `sweepBackupStore?` at 643 is the pattern for an optional
  call); src/core/storage/tauriDriver.ts (74 to 81); src/core/storage/backups.ts, `prune` (about 401 to 436).
- src/app/tauriContract.test.ts checks every call the page makes against the commands in lib.rs.

## What to build

Rust

1. `backup::replace_with(partial, named, size, modified)`: the one rename that replaces a backup. It refuses when the
   target is missing, or when its size or modified time is not what was read as the conversion started (looked at
   just before the rename, without following a link), and it never creates the target. Nothing else in the app may
   call it.
2. `store::convert(...) -> Converted`, one call that does the whole conversion of one backup file, off the project's
   lock, in the order the format section and the brief in docs/briefs give. `Converted` names every way it can end:
   done; nothing to store; superseded (the fresh gate); shared (a Mac clone); the lock held; a named file missing;
   the replace refused; the check after the rename failed. The parameters are yours to shape (the plan had `backup,
   newer, files, lock_wait, refill`); it must be testable without a project open.
   - The source is opened read-only; its connection is closed before `replace_with`.
   - The copy is made with SQLite's backup API into `partial_path(<the backup>)`, on a connection with
     `journal_mode OFF` and `synchronous OFF`. On that connection: the mark's row deleted (`remove_mark`), the copy's
     own `file_id` kept as it is, then `put_files`, `take_form`, `sync_folder`, then the partial synced.
   - The store's lock is held from before the first file goes into `files/` until after the check that follows the
     rename (`lock.ensure` where `save_ordinary` has it).
   - Before the rename: every file the converted copy names is in `files/` with its size, without a refill; one that
     isn't ends it as missing, the partial deleted.
   - The fresh gate, read from the files themselves and never from the cached forms, before anything is copied and
     again just before `replace_with`: the newer copy still reads as complete and is marked under its own name
     (`backup::read_form` gives `Form::Marked`), and is newer than the source by `backup_order`.
   - After the rename: `check_named` with the project's `refill`. A failure there never deletes the backup: it stays
     in the store's form and is remembered (below).
   - On every early end the partial is deleted and no `-journal` file is left beside it. The leftover cleanup deletes a
     `.partial` untouched for 10 minutes: a long conversion must not lose its partial to it, so touch the partial as
     `save_as` does before its long steps (best effort), and say in your report how long a step can leave it untouched.
   - Test hooks at each step (as `BEFORE_CHECK` and `BEFORE_RENAME` are made), so a test can stop or damage things
     between any two steps.
3. The run's memory (`WholeRun`): which backup is to be converted, with its tries (at most 3), and which backups'
   conversions ended with a failed check after the rename (never tried again in this run). It is set as a marked copy
   is named: the backup that was the project's complete copy until then, found from the files (every other backup of
   this project in the folder, its form cached or read off every lock, `complete_copy` with the new name's own stamp
   as now, and only when that answer is one for deciding, its `true`). Nothing is set when there was none.
   - Held and refused count as a try and are tried again at a later call, at most 3 in all, then left.
   - Nothing to store, shared and superseded drop it at once: it stays complete and marked, an ordinary backup.
   - Missing counts as a try.
4. `OpenFiles::convert_backup(handle)` and the command `sbd_convert_backup(handle)`, on `on_files`' thread as the
   sweep's command is. It reads under the project's lock only the backups folder, the stem and `store_ok`, lets go,
   and then: nothing unless `store_ok`; nothing unless this run remembers a backup to convert for this project; the
   newer copy is the marked copy this run last named (`last_named`); then `store::convert`. Whatever the page passes,
   it converts only that one remembered file: the command takes no file name. After a conversion the cached form of
   that path is dropped. It returns whether a backup was converted.
5. lib.rs: the command in the list.

TypeScript

6. src/core/storage/driver.ts: `convertBackup?(): Promise<boolean>` on `ProjectFile`, beside `sweepBackupStore?`, with
   a one-line comment. src/core/storage/tauriDriver.ts: it calls `sbd_convert_backup`. The node and memory drivers get
   nothing.
7. src/core/storage/backups.ts, `prune`: after the deletes and before `sweepBackupStore`, `await
   file.convertBackup?.()` inside a try that swallows any error (a conversion that fails never fails a backup or its
   pruning, and never shows a notice). Nothing else in `prune` changes.

## Tests to add

Every test in docs/briefs/whole-backup-conversion.md's "Tests to add" that is about the conversion (all but its
"Answer 9" line), in Rust beside the existing whole-copy tests (sbd.rs's tests from about line 10870, store.rs's and
backup.rs's own), and in TypeScript beside the existing prune tests. Besides those:

- `replace_with`: a target gone, a target of another size, a target with another modified time, a target that is a
  link: each refused, the partial left for its caller to delete, nothing created.
- After a conversion: the file under the backup's name reads `Form::Store` (sbd.rs's `form` helper), holds no mark,
  keeps the `file_id` it had, and Open backup's rebuild (`store::rebuild`) gives back every stored file byte for
  byte; the newer copy is still `Form::Marked` and is what the listing calls complete.
- The whole path through `back_up` twice on two days with a hook-free run: day one's copy is whole and marked; day
  two's is whole and marked, and `convert_backup` then turns day one's into the store's form; a third call converts
  nothing.
- A conversion asked for with nothing remembered, with `store_ok` off, and for a project whose remembered backup
  belongs to another stem in the same folder: nothing is opened or written (count opens with a hook).
- Held three times: after the third, a fourth call does nothing and the backup is still complete and marked.
- The leftover cleanup never deletes a partial a conversion is still writing (a hook holds the conversion mid-way
  while a backup's `remove_leftover_copies` runs).
- src/app/tauriContract.test.ts: whatever it needs for the new command.

Never weaken, skip or delete an existing test or assertion. If one fails because of this work, stop and report it.

## Not to touch

- docs/, CLAUDE.md, .claude/, .github/, any config, package.json, Cargo.toml and the lock files. No new dependency,
  nothing fetched.
- The mark's format, the check (`check_whole`), which backup is written whole (`needs_whole`, `decide_whole`), the
  delete guard's rules, the listing's forms, the keep rules and the cap, the sweep.
- No words for people: no new i18n key, no notice, no Settings line.
- No Prettier (single quotes, lines up to about 120 columns, by hand). Made-up names only (Harbor Lights).

## Checks to run, in this order

1. `npm run lint`
2. `npm run test:rust > test-results/d3b-rust.log 2>&1`, then its last lines: every test passes; report the count.
3. `npm run test:unit > test-results/d3b-unit.log 2>&1`, the whole unit suite, then its last lines. If anything
   fails, run `npm run failed-tests` right after, before any rerun, and report every name. Never `npx vitest`.

Logs and probes go under test-results/, never in the repo's root.

## Your report

- What you built, file by file, with line ranges, and the shape you gave `convert` and `Converted`.
- For each gate of the format section's bullet, the test that holds it.
- Anything in the format section you could not build as written, or found unclear: say exactly what, and what you did.
- How long a conversion's step can leave its partial untouched, and what keeps the cleanup away.
- The three checks' results with counts, and every failed test's full name, flaky ones included.
- Any command that was refused, with its exact words.
