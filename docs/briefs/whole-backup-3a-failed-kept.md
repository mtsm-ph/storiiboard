# D.3a: a whole copy that fails its check is kept as it is, and five small items (first part of the conversion PR)

Built on Dec 18 and committed on the pushed branch `feat/whole-backup-3` (f3ebac5b), not reviewed and not merged. Its
builder's run: lint clean, 716 Rust tests and 7,308 unit tests passed. Kept here as the brief the reviewer is given.
The line numbers below are from before it was built. What its builder chose: the Drop guard is disarmed after
`remember_whole`, so it can never end a later attempt's claim; a panic inside `decide_claimed`, before the guard
exists, is not covered. The hook that ties the midnight timeout to React (`useNewDayWhile`) is run by no test: the
unit tests have no DOM, so the test drives the timer itself (`whenTheDayChanges`).

You are on branch `feat/whole-backup-3` (made from `v2`), in the repo folder. This is the first of two briefs for one
PR; the second (the conversion itself) comes after it, to another builder. You never commit, push, switch branch or
run any other git write: the main session does all of git. Line numbers are as the files stand on this branch now.

Read first: docs/SBD_FORMAT.md, section "Backups: the one complete copy (Kevin, Dec 13)", the bullets "A check that
couldn't read is not a failed check" and "A failed check keeps the copy as it is" (about lines 3917 to 3945). The main
session has already written those two bullets as they must be once this brief is built: build to that text, and don't
edit the document.

## 1. Kevin's answer 9: a failed check keeps the copy as it is

Today (src-tauri/src/backup.rs, `Partial::save_as`, lines 1048 to 1124): a whole copy whose check comes back
`Checked::Failed` or `Checked::Unread` has its mark removed and goes through `save_ordinary` (lines 1126 to 1181),
which takes the store step when the store may be used.

Kevin, Dec 18: only a check that found damage (`Checked::Failed`) keeps the copy as it is: its mark removed, then named
as it is, a backup in a complete backup's form, with no store step at all, so a store step that fails on the same
damage can't lose the copy. A copy that couldn't be read (`Checked::Unread`) stays exactly as built.

- In `save_as`, the `Failed` path must reach the rename without `put_files`, `take_form` or the store's lock. The
  `Partial`'s `store` field (lines 991 to 1003) is what makes `save_ordinary` take the store step: clearing it on the
  failed path is the smallest change. Everything else on that path stays: `failed()` is called as the check ends,
  the mark is removed on `open_partial`'s connection, `give_own_file_id` runs, the partial is synced, `rename_new`
  never replaces.
- Bring the doc comments in step with it: `save_as`'s (lines 1048 to 1057), `Saved::WholeFailed`'s and
  `Saved::WholeUnread`'s (lines 427 to 430).

Existing tests this changes, and only these (the reviewer gets this brief, so each change below is asked for):

- src-tauri/src/sbd.rs, `a_failed_check_is_remembered_before_the_store_step_runs` (lines 11225 to about 11280). With
  files to store, a failed-check copy is now named as it is, so the test is renamed
  `a_failed_check_with_files_to_store_is_named_as_it_is`, its doc comment says so, and it asserts: `back_up` returned
  `Ok(false)`; the backup named `today` reads `Form::Complete` and holds no mark (`marks(..) == 0`); every
  `media_files` row in it still holds its bytes (none emptied); nothing new was written to `files/` by it; the failed
  day is remembered (the two assertions it has); and the next backup that day is not whole and takes the store's form
  (the assertions it has from `count_checks` on stay as they are).
- Any other existing assertion, in sbd.rs or backup.rs, that says a failed-check whole copy took the store's form
  (`Form::Store` for the copy that failed, or stored files it put in `files/`): change exactly that assertion to what
  is true now, and list every one you changed in your report with its test's name. An assertion about a copy whose
  check couldn't read, about the next backup, or about anything else is not changed. If you are unsure whether an
  assertion falls under this, don't change it: stop and report it.

New tests (sbd.rs, beside those):

- `a_failed_check_is_remembered_when_the_backup_then_fails`: the damage as in the test above (the `BEFORE_CHECK` hook),
  and the backup made to fail after the check by a `BEFORE_RENAME` hook (for example a file put at the backup's own
  name, which `rename_new` refuses). Assert `back_up` returned an error (`assert!(made.is_err())`), the failed day is
  remembered, no backup is named `today` with the damaged copy's bytes, and no `.partial` or `-journal` is left once
  the `Partial` is dropped. This is item 1 of the five below.
- A store step that would fail can no longer lose a failed-check copy: with files to store and the store's lock held by
  another (as `a_failed_whole_copy_with_the_store_held_is_named_as_it_is`, line 11604, arranges it) the result is the
  same as with the lock free: named as it is, unmarked. If that existing test already shows exactly this, say so and
  add nothing.
- After a restart (a new `OpenFiles`), the kept copy still reads `Form::Complete`, unmarked, and is never the complete
  copy (`complete_listed` names the earlier one, or none).

## 2. The five small items from #376's last review

1. The assertion that `back_up` returned an error: done by the first new test above.
2. A Drop guard for the whole attempt's claim. In `back_up` (src-tauri/src/sbd.rs, lines 4416 to 4471), `decide_whole`
   claims the day (`WholeRun::attempting`, lines 3849 to 3873) and `remember_whole` ends the claim (lines 3928 to
   3951). A panic between the two (inside `save_as`, say) would leave the day claimed for the rest of the run, so no
   whole copy that day. Add a small guard made when the attempt is claimed, whose `Drop` ends the claim
   (`end_attempt`, lines 3908 to 3915); `remember_whole` still runs on the ordinary paths, and ending a claim twice is
   harmless. A test: a `BEFORE_CHECK` hook that panics, the panic caught with `std::panic::catch_unwind` (with
   `AssertUnwindSafe`), then a second `back_up` that day is a whole attempt again (`count_checks` sees one check). Mind
   the mutexes: a panic while one is held poisons it; the guard must not panic in `Drop`.
3. `give_file_own_id` (src-tauri/src/backup.rs, lines 445 to 453; the Mac clone path) opens with `Connection::open`,
   which creates a missing file. Open it without create, as `open_partial` does (lines 155 to 176), so a clone gone
   meanwhile fails instead of an empty file being named. A test: the path doesn't exist, the call is an error and no
   file exists afterwards.
4. Stale comments, brought in step with the code, no behaviour change: `Checked::Unread`'s (lines 178 to 187),
   `check_whole`'s (above line 225), and `needs_whole`'s doc (sbd.rs, lines 1793 to 1797): its last parameter,
   `failed_today`, is always passed `false` by `decide_claimed` (line 3901), because `decide_whole` checks the failed
   day itself before it claims the day. Say that; keep the parameter and its test.
5. The line in Settings across midnight. src/app/project/BackupsView.tsx, `failedToday` (lines 104 to 108) and its use
   (line 222): the line "Today's complete backup didn't pass its check…" shows while the failed day is today, read from
   the clock when the tile renders. A tile left open across midnight renders nothing new, so the line stays into the
   next day. Make it go at the next local midnight without any other event: while the line shows, one timeout to the
   next local midnight that makes the tile read the clock again (cleared when the tile closes or the line goes; if the
   clock still says the same day when it fires, it is set once more). Look first for a hook in src/ui or src/app that
   already does this, and use it if there is one. No interval, no polling. A test in
   src/app/project/backupComplete.test.tsx with Vitest's fake timers: the line shows at 23:59; after the clock passes
   midnight it is gone, with no other event; closing the tile leaves no timer running.

## Not to touch

- docs/ (the main session wrote the format text and keeps every other doc), CLAUDE.md, .claude/, .github/, any config.
- The conversion: no `store::convert`, no `replace_with`, no new command, nothing in src/core/storage. That is the next
  brief.
- `Checked::Unread`'s path, the check itself, the mark's format, the delete guard, the listing.
- No new dependency, nothing fetched. No Prettier (single quotes, lines up to about 120 columns, by hand); Rust is
  formatted by `cargo fmt` as `npm run lint` checks it.
- Made-up names only in tests and comments (Harbor Lights; never a real project, person or place).

## Checks to run, in this order

1. `npm run lint` (tsc, eslint, cargo fmt's check, clippy with warnings as errors).
2. `npm run test:rust > test-results/d3a-rust.log 2>&1`, then read its last lines: every test passes; report the count.
3. `npm run test:unit > test-results/d3a-unit.log 2>&1`, the whole unit suite, then read its last lines. If anything
   fails, run `npm run failed-tests` right after, before any rerun, and report every name. Never `npx vitest`.

Logs and anything you write for measuring go under test-results/, never in the repo's root.

## Your report

- What you changed, file by file, with line ranges.
- Every existing assertion you changed, with its test's name, and why it fell under item 1's rule.
- The new tests' names.
- The three checks' results with counts, and every failed test's full name, flaky ones included.
- Anything you were unsure of, and any command that was refused, with its exact words.
