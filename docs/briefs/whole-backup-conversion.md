# The one complete backup copy, last step: the conversion (decisions and build notes)

Written Dec 18 from the build plan kept on Kevin's PC, for the session that builds this step. The design is public:
docs/SBD_FORMAT.md, "Backups: the one complete copy (Kevin, Dec 13)", whose bullet "To build: the conversion and its
gates" lists every gate, and .claude/rules/project-file.md has the summary. This file adds what the plan held beyond
that: the changes file by file, the tests, the break-it questions, Kevin's answer 9 and the five small items carried
from #376. It is not a complete brief: the main session writes that, with line ranges, after reading the code as it is.

## Where it stands

- Merged on Dec 18: #373 (the format section), #374 (the mark's row dropped everywhere it must never be), #375 (the
  complete copy known and never removed), #376 (the day's whole copy written, checked as read back and marked).
- Not built, as a search of `v2` on Dec 18 showed: `store::convert`, `backup::replace_with`, the command
  `sbd_convert_backup`, the run's `to_convert` memory and the driver's `convertBackup`. Until they are, an earlier whole
  copy stays complete, marked and unconverted, and ages out like any backup.
- No schema change and no migration. The only new format text is the line for answer 9 below; the section's "To build"
  lines become what is built once this is merged (Kevin, Dec 8: never ahead of the merge).

## Kevin's limits for the whole item (Dec 13)

- The complete copy holds its own bytes: nothing in `files/` is needed to open it.
- It is written and checked (it opens, and its stored files match their hashes) before the earlier whole one is turned
  into the store's form or pruned. Never a moment without one.
- The cap never prunes it while it is the only whole one, and Settings → Backups shows which backup is complete.
- A test deletes the store folder and opens the whole copy.
- docs/SBD_FORMAT.md first.

## Kevin's answer 9 (Dec 18): a copy that fails its check is kept as it is

Today a whole copy whose check fails has its mark deleted and then takes the store step where the store may be used
(`Saved::WholeFailed`). Kevin: it is named as it is instead, unmarked, with no store step, so a store step that fails
on the same damage never loses the copy. One line in the format section says so, in this PR. The PC session's reading,
to confirm in the brief: this is for a check that found damage (`Checked::Failed`); a check that only couldn't read
(`Checked::Unread`) stays as built.

## The changes, file by file (from the plan; check each against the code first)

Rust

- src-tauri/src/backup.rs: `pub fn replace_with(partial, named, size, modified)`, the one rename that replaces a
  backup: it refuses a target that is missing, or whose size or modified time changed (checked just before), and never
  recreates one. Every connection that writes a partial runs with `journal_mode OFF` and `synchronous OFF` while it is
  written; the conversion's copy is one more.
- src-tauri/src/store.rs: `pub fn convert(backup, newer, files, lock_wait, refill) -> Converted`, in this order:
  `has_files_to_store` on a read-only look first (`Nothing`); the fresh gate (`newer` reads as complete and is marked
  under its own name, and is newer by `backup_order`; else `Superseded`, and the source is dropped from `to_convert`);
  on macOS `own_bytes(path) < len` is `Shared`; `StoreLock::take` (`Held`); the source read-only, SQLite's backup API
  into the partial's path (journal off); the mark deleted; `put_files`, `take_form`, `sync_folder`, sync; every named
  file present with its size (else `Missing`, the partial deleted); the source closed; `lock.ensure`; the fresh gate
  again; `replace_with` (`Refused`); `check_named` (a failed check keeps the backup: `CheckFailed`). A test hook at
  each step.
- src-tauri/src/sbd.rs: the run's memory in `OpenFiles` gains `to_convert: project path → (name, tries ≤ 3)` and
  `convert_failed` per backup path; after a marked save, `to_convert` is the complete copy before it.
  `sbd_convert_backup(handle)` converts only `to_convert`, every gate in Rust, whatever the page asks. It is added to
  lib.rs and to the list in src/app/tauriContract.test.ts.

TypeScript

- src/core/storage/driver.ts: `ProjectFile.convertBackup?()`. The Tauri driver calls the command; the node and memory
  drivers have none.
- src/core/storage/backups.ts: a prune calls `convertBackup?.()` after its deletes and before the sweep, and swallows
  its errors.

## Tests to add (from the plan)

Rust

- Convert, killed after `put_files`, after `take_form` and before `replace_with`: the earlier copy is still complete
  and marked, and opens. Killed after `replace_with`: store form, unmarked, and Open backup restores every file.
- Convert: the lock held, nothing happens; the target changed or gone, refused and never recreated; a named file
  missing, stopped.
- Convert: the newer copy deleted or unmarked before a retry, and between the copy and the rename: nothing converted,
  the source dropped from `to_convert`, still complete and marked.
- Convert refuses: nothing to store; a Mac clone (`own_bytes < len`, through a hook on other systems); `store_ok` off;
  anything but `to_convert`; a fourth try; a store-form backup; another project's name.
- No `-journal` beside any partial after a conversion (hooks at each step).
- Two projects in one folder: neither's conversion touches the other's. A sweep started meanwhile waits; afterwards
  every file the converted copy names is kept.
- A backup whose form can't be read (a hook) is never converted in that pass.
- Answer 9: a whole copy whose check fails is named as it is, unmarked, with no store step, and is still unmarked
  after a restart; a store step made to fail (a hook) can no longer lose it.

TypeScript

- Prune: `convertBackup` is called after the deletes and before the sweep; an error from it stops nothing.
- tauriContract: `sbd_convert_backup`.
- End to end: none. docs/ALPHA_TEST.md gains a line once it is built.

## Carried from #376's last review (lows; first thing in this PR)

1. In the Rust test `a_failed_check_is_remembered_before_the_store_step_runs`, assert that `back_up` returned an error
   (`assert!(made.is_err())`) and run it: green proves the fix; red means the test needs a store step that really
   fails. Answer 9 changes what this test can show (after a failed check no store step runs), so the brief says what
   the test becomes: a builder never changes an existing assertion unasked.
2. A Drop guard, so the whole-attempt claim can't leak on a panic.
3. `give_file_own_id` (the Mac clone path) opens without create, as `open_partial` does.
4. Stale comments: `Checked::Unread`, `check_whole`, and the unused last parameter of `needs_whole`.
5. The Settings line on a Backups tile left open across midnight.

## Break-it questions for the reviewer

- Can a held lock, a refused replace, a vanished newer copy or a kill leave no complete-reading copy where one was?
- Can any path leave a `-journal` beside a partial, or name a converted copy with the mark still in it?
- Can the conversion or its gates open a file while the project's lock is held?
- Can a name dated in the future, or an older version's complete backup, take protection from the marked one, or make
  the wrong copy the source?
- Can a backup of unknown form be converted or deleted in the pass that couldn't read it?
- Can the page make Rust convert anything but the one remembered copy?

## Merging

It changes Rust: its own checks green on a commit that holds `v2`'s head, and a checkpoint whose tree is `v2` plus this
PR alone, with both installers built and both launch checks passed. The gates were reviewed as a design in the format
section; answer 9's line is new and gets its read before code.

## Kevin's readings that stand (Dec 18)

The mark stays. "Daily" is the first backup of each calendar day the project changes. A project with a damaged stored
file (or LUT) gets no new complete copy and keeps the older one. A Mac that normally clones never gets a whole copy. A
backup the app can't read is never pruned by it (left so for the alpha). Backup names are compared by the table: no
`icu_normalizer`.
