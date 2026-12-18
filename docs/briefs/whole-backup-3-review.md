# Break-it review: the conversion PR (branch `feat/whole-backup-3`)

Not run yet (Dec 18): the session was stopped before the conversion was built. It is for the whole branch once
docs/briefs/whole-backup-3b-conversion.md is built; the main session writes the diff file it names first.

You are the reviewer: read-only. You read, and you report findings. You change nothing and run nothing; if you want a
test or a probe run, name it exactly and the main session runs it.

## What to read

1. The diff against `v2`, written for you: test-results/review-d3/diff.patch (everything on the branch but the docs).
   The checkout is on the branch, so every file you open is the branch's own.
2. The design: docs/SBD_FORMAT.md, section "Backups: the one complete copy (Kevin, Dec 13)" (about lines 3760 to 4040).
   The two bullets "A check that couldn't read is not a failed check" and "A failed check keeps the copy as it is" are
   new on this branch (the main session's text, Kevin's decision of Dec 18): review them as text too.
3. The two briefs the builders worked from: docs/briefs/whole-backup-3a-failed-kept.md and
   docs/briefs/whole-backup-3b-conversion.md, and docs/briefs/whole-backup-conversion.md.
4. .claude/rules/project-file.md.

## What it does

- D.3a: a whole backup copy whose check found damage is named as it is, unmarked, with no store step (a check that
  only couldn't read stays as built); five small items from an earlier review (a Drop guard for the whole attempt's
  claim; `give_file_own_id` opens without create; comments; the Settings line going at local midnight).
- D.3b: the earlier whole copy is turned into the store's form at a prune, through `store::convert`,
  `backup::replace_with` and the command `sbd_convert_backup`, with the gates the format section lists.

This guards people's backups. The rule it must never break: there is never a moment without a complete, checked copy
once one exists, and nothing that isn't the one remembered backup is ever replaced or deleted.

## Try to break it

For each, either show a concrete sequence that breaks it (files, calls, timing, a kill point, a second window, a
restart) or say you tried and how it holds.

1. Can a held lock, a refused replace, a vanished newer copy, a kill or a full disk at any point leave no
   complete-reading copy where one was? Walk every early return of `store::convert` and of `convert_backup`.
2. Between the fresh gate's last read and `replace_with`'s rename: what can another thread, another window on the same
   project, a sync client or an antivirus change, and what happens then?
3. Can `replace_with` replace anything but the source it was started for (a file swapped in under the same name, a
   link, another project's backup with the same stem in the folder, a name that differs only by case or by Unicode
   form)?
4. Can any path leave a `-journal` beside a partial, a `.partial` that is never cleaned up, or a converted copy with
   the mark still in it? Can the leftover cleanup (`remove_leftover_copies`) delete a partial a conversion is still
   writing, or a partial of a conversion ever be mistaken for a backup?
5. Can the conversion or any gate open a file while the project's lock is held? Can it make an edit wait?
6. Can a name dated in the future, a clock set back, an older version's complete backup, or a marked copy from another
   computer make the wrong copy the source, or take protection from the real complete copy?
7. Can a backup of unknown form be converted, replaced or deleted in the pass that couldn't read it?
8. Can the page make Rust convert anything but the one remembered copy, more than three times, or with `store_ok` off?
9. After a conversion, does the store's sweep keep every file the converted copy names, in every interleaving with a
   sweep, a delete and a new backup? Is the store's lock held where the format section says?
10. Is a converted copy's `file_id` kept, its mark gone, and does Open backup rebuild every stored file from it?
11. D.3a: after a failed check, can the copy still reach the store step by any path? Can a failed-check copy ever be
    named with the mark, be read as the complete copy, or be converted? Does the Drop guard end exactly its own claim
    (never a later attempt's), and can it panic or deadlock in `Drop` with a poisoned mutex?
12. The Settings line's timeout: can it leak a timer, fire after the tile closed, or loop?
13. Two projects in one backups folder: can either's conversion, run memory or guard touch the other's?

## Also

- Existing tests: any changed or removed assertion in an existing test is a finding unless brief A asked for it (it
  lists exactly which). List every changed assertion you find.
- Tests that claim more than they show: a test whose name says a gate holds but which would pass with the gate
  removed.
- The code against the format text: anything built differently from what the section says, in either direction.
- CLAUDE.md's rules where they apply: no HTML5 drag and drop, words through `t()`, made-up names in tests, no secrets,
  no personal data in logs.

## Your report

Findings, most severe first: high (data can be lost, or a guard can be beaten), medium (wrong behaviour without loss),
low (comments, names, a weaker test). For each: the file and line, the sequence that shows it, and what would fix it.
Then: what you tried that held. Then: any test or probe you want run, written out exactly. Say plainly if you found no
high and no medium.
