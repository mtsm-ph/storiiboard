# Brief: D.5b, a trusted department copy (Dec 12)

The spec is docs/SBD_FORMAT.md, "### A trusted copy (D.5b)" (read it whole, and the D.4, D.4d, D.5a and D.6a
sections around it). Kevin's limits (Dec 12) are in it; where this brief and the spec differ, stop and report.
Read CLAUDE.md first (Safety, Code style, Edits and undo).

## Step 0: the probe, before any other code
A throwaway Vitest file, src/core/ops/trustProbe.test.ts: in a fresh project (as the ops tests make one), insert
through SQL an `edit` op group with one op of each shape, separately:
- (a) `record_id` = the project record's id, kind `copy_trust`, before/after `{"copy_id":"…","trusted":true}`;
- (b) `record_id` `copy-trust:<a uuid>`, kind `copy_trusted`, before and after NULL.
Call `undo`, `redo`, `restoreTo(file, null)`, `emptyTrash`, `bringBack`, `loadSteps` and `undoRedoLines` on each.
Expected: (a) throws, (b) throws nothing and changes no record. Report what happened. If (b) throws anywhere, stop
and report: the design depends on it. Then move (b)'s part into a kept test (test 3 below) and drop the file.

## The op (src/core/ops)
- Two op kinds, `copy_trusted` and `copy_untrusted`, on `record_id` `copy-trust:<copy_id>`, before and after null.
  Kinds have no CHECK (src/core/storage/migrations/001_initial.ts:40-53): no migration, no schema_version change.
- `groupStatements` (ops.ts:434-444) writes the meta change for a trust op itself, so every path (the step, undo,
  redo) writes it in the op's transaction: `json_set(... '$.trusted', json('true'))` or `json_remove` on the entry
  found as `revokeCopy` finds it (src/core/storage/departmentCopy.ts:416-426, `ENTRY_PATH`, `readable()`), only when
  the entry is listed, made and not revoked. The state an op leaves is its kind's, reversed in an undo group (undo and
  redo keep the op's kind: ops.ts:534, 561).
- Trust ops never reach `records`: `touchedBy` (ops.ts:517) and the store's merge (src/app/projectStore.ts:237) must
  skip them (they are null/null, so they should already; test it).
- `restoreTo` and `bringBack`: per the spec, they only take trust away (write `copy_untrusted` where the target state
  is untrusted and the copy is trusted now; never write `copy_trusted`).
- The first step (Trust / Stop trusting) is refused whole unless the entry is there as the window saw it: a guard
  statement that fails on `changes() <> 1`, as `reserveUpdate` does (departmentCopy.ts:522). Keep `REVOKE_ROOM`
  correct per unrevoked entry (departmentCopy.ts:111-114, 374, 517): `,"trusted":true` is about 15 characters.

## Reading trust
One reader (src/core/model, e.g. copyTrust.ts), used everywhere: trusted only when the entry says `"trusted": true`,
the copy's newest trust op (by `ops_by_record`) left it trusted, the entry is listed, made and not revoked, the file
is not a twin (`twinRefusal` / `rememberTwin`, departmentCopy.ts:94-101) and has no `copy` entry.

## Update copy… keeps working for a trusted copy
Add `trusted` to `KNOWN_ENTRY_FIELDS` (src/core/model/copyUpdate.ts:77-89) and its comment. This breaks one existing
assertion's example: src/core/storage/copyUpdate.test.ts lines 369-370 use `trusted: true` as "a field this version
doesn't know". You may change that example field to `later_field: true` and keep the assertion exactly as it is.
No other existing test or assertion may change; if one must, stop and report.

## The bring-in (src/app/changeFiles.ts, src/core/ops/copyBringIn.ts, src/core/model/suggestion.ts)
- When the copy reads as trusted, the bring-in's one op group also applies each change new in this file, in the
  file's order, against the records as the earlier changes of this file leave them: add the to-be-created suggestions
  to a working copy of the records, review each with the strict rule (decide.ts:90-91, `strict`: no flag at all; not
  `canApply`), fold each applied `Change[]` back in. Export one pure "apply changes to records" from ops.ts reusing
  `changed()` (ops.ts:171-199), so the dry run and the write share it. Pass the slate numbers `applyWith` gives the
  build (changeFiles.ts:146 ignores `slate` today).
- Applied changes' suggestions are created applied (status approved/applied as Apply leaves them, `decided_by` the
  person bringing it in, `created_id`, decided at the group's time): one op each. Changes already brought in are not
  touched.
- A trash of a record this same file changed first stays pending (pin it in a test).
- The transaction fails, writing nothing, unless the copy still reads as trusted as the build saw it (a guard
  statement beside `copyStillHolds`, departmentCopy.ts:575-594, changeFiles.ts:162); the file is then brought in again
  untrusted.
- History (`copyLine`, src/features/history/summary.ts:2021-2041) and the notice: "Brought in 12 changes from the
  Wardrobe copy: 9 applied, 3 to review", "(2 to the Trash)" after "applied" for applied trashes whose target type the
  Trash lists (src/features/trash/trash.ts:33; a stretch counts as applied only). English and Spanish (es.ts), through
  `t()`/`tn()`.

## The window and the review (src/features/export/CopiesList.tsx, DepartmentCopyDialog.tsx, src/features/suggestions)
- Trust this copy… / Stop trusting on a listed, made, unrevoked copy, only in a file with no `copy` entry (not in a
  copy: TopBar.tsx:123-132 doesn't gate the window today; gate the action). A confirm window with the spec's words
  (anyone who holds this copy, or an update or a backup of it, can change what that department may change, without a
  review; an update keeps the trust; changes already waiting aren't applied). The list shows "Trusted" on a trusted
  copy. The window re-reads after ⌘Z/⌘⇧Z of a trust step (it reads meta, not records).
- The review marks a revoked copy's pending changes "From a revoked copy".
- Words in en.ts and es.ts. Design rules (design/DESIGN.md, src/ui components, no radius, no shadow).

## Tests (Vitest beside the code; one Playwright spec)
1. Trust step: one group, one op; undo, redo, Restore to before and after, Bring back of its undo each set or clear
   the entry in the same transaction; a failing statement after the meta write leaves neither op nor meta.
2. Trust between project-record edits (trust, then rename the project); Restore to before both: title back, trust off.
3. Older-version pin: a raw (b) op run through `undo`, `redo`, `restoreTo`, `emptyTrash`, `bringBack`, `loadSteps`,
   `undoRedoLines`: nothing throws, no record changes.
4. Fails closed: entry trusted but newest op untrusted; revoked; a twin; a file with a `copy` entry: all untrusted.
5. Per copy: a new copy for the same department is untrusted; Update copy… of a trusted copy works and keeps trust.
6. Raw bytes: no `"trusted"` key, no `copy_trusted`/`copy_untrusted`, no `copy-trust:` in a copy, an update, a change
   file or Project data (reuse D.1's raw-bytes helpers); Full archive keeps them and round-trips exactly.
7. Trusted bring-in, one file: clean in-scope update, create, create-then-update of the same gear: applied; outside
   scope, target in the Trash, changed_since, no_change: pending; a frame entry split between two departments the
   copy holds: both applied; Camera plus Grip lines on a day's gear list: both applied; update-then-trash of the same
   record: the trash pending; one ⌘Z gives back the exact records and suggestions; the notice and History words;
   earlier pending suggestions from the copy untouched.
8. Trust stopped or revoked between the queue's read and the write: brought in untrusted, nothing applied.
9. Empty Trash with trust ops in the log; the History tile, the project's item history, Notifications and the top bar's
   Undo/Redo lines show the step.
10. In a copy: Trust not offered; Send my changes and Take update ignore a trust op found in a log.
11. Store: merging a trust group leaves the project record unchanged in memory.
12. e2e (e2e/copyTrust.spec.ts): make a copy, trust it, bring in a file with one clean change and one outside the
    scope: one applied, one to review; the notice; ⌘Z takes the whole file back; Stop trusting.

## Checks to run
`npm run test:unit -- <the files you touched and added>`, `node node_modules/typescript/bin/tsc --noEmit`,
`node node_modules/eslint/bin/eslint.js <your files>`, and (no npx) `node node_modules/@playwright/test/cli.js test
e2e/copyTrust.spec.ts --project=chromium` plus the specs of the features you touched (takeUpdate, copy bring-in,
suggestions, history, department copy). Not the whole suite. Logs and probes in test-results/.

## Do not touch
Settings files, .claude, .github, scripts/hooks, the schema version, mcp/ (the assistant reads none of this; check,
don't change). No new dependency. Don't commit, push or merge.

## Report
Files changed; the probe's result; each test added; every existing test line changed (only the one allowed); checks'
results; anything uncertain.
