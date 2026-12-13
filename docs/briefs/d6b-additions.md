# Brief: D.6b's three format additions (and a revoked copy's pending changes)

Kevin's answers (Dec 12) to the three questions D.6b left open on Dec 9. Each is a format addition he has approved,
inside the limits below. This brief has two stages; a stage ends when its checks pass, and the main session reviews
between them.

- Stage 1: docs/SBD_FORMAT.md only, no code. Then a design review.
- Stage 2: code and tests from the reviewed text (a second brief may amend this one).

Read first:
- CLAUDE.md: the .sbd, Departments by file, Security and privacy, Code style.
- docs/SBD_FORMAT.md: the D.4 sections (`copies`, `copy_key`, change files version 2), "Updates out: the project's
  side (D.6a)", "Taking an update: the copy's side (D.6b)", "A trusted copy (D.5b)", Backups, Named versions, "Project
  data as JSON (2.9)", Open backup and the file names table, and every mention of `file_id`.
- The code behind those: src/core/model/copyChanges.ts, src/core/ops/copyBringIn.ts, src/core/storage/copyUpdate.ts
  and its take-update side, src/core/storage/departmentCopy.ts, src/core/storage/signedChangeFile.ts,
  src/features/suggestions (restoreApply.ts, copiesListed.ts), src/features/export (CopiesList.tsx, the Department
  copy window), and wherever backups, named versions, Open backup, the Full archive / Project data export and import,
  and Save a copy write or read `meta.file_id` (grep for `file_id`).

## The three additions (Kevin's limits are binding, word for word where quoted)

### 1. `pending_groups`: an update carries the changes the project took in but hasn't decided

Today, after Take update, a change the project brought in from this copy but hasn't applied or rejected leaves the
copy until the project applies it. With this, the update carries those groups, so the copy keeps showing them.

- "only the groups that came from that same copy": the project's pending suggestions from this copy (its `copy_id`,
  source `copy`), never another copy's, the assistant's, a web reviewer's or a script revision's.
- "bounded like a change file": the same limits signed change files have (count of changes, size of each field and of
  the whole); past them, the update says how many it couldn't carry, and the copy says so too.
- "read as untrusted": the copy reads the field bounded and rebuilt clean, as `update_marks` and a change file are;
  anything it can't read is left out and counted, never trusted, never written into the records.
- Say exactly what the copy does with them: how they are shown (as waiting in the project, not as the copy's own
  unsent work), that they are never sent again (the project already holds them), and what happens when a later update
  no longer lists one (the project decided it).
- Say what D.1's left-out list means here: a pending group carries only what the copy's department may see; nothing
  the copy wasn't sent rides along inside a pending change's before or after values.

### 2. `file_id`: the project's identity, so a twin can't write a stale update

Each `copies` entry, and each update's `copy` entry, records the project's `meta.file_id`. Update copy… is written
only from a file whose `file_id` is the one the entry recorded.

- "random, with nothing of this computer, a path or a person in it": a v4 UUID, as today. Check how today's is made and
  say so.
- "never in an export, never read by the assistant": say which exports carry `meta` today (Project data, Full archive)
  and that `file_id` is left out of each (or given fresh on import, as today); and that the MCP server never reads it
  (mcp/ and src/core/model/assistantView.ts).
- SBD_FORMAT.md says what happens to `file_id` when the app makes:
  - a scheduled backup (an APFS clone on a Mac, SQLite's backup API elsewhere) and the backup before a migration;
  - a named version (Open version);
  - an archive (Full archive export) and its import;
  - Save a copy (find whether the app has one, and what it does today);
  and when a backup is restored over the project, if the app can do that (find out; if it can't, say what Open backup
  does instead). "a restored project can still update its copies, behind one confirmation": one question, asked once,
  in plain words, after which that file updates its copies again. Say what the confirmation guards against (an older
  count of updates: the copy refuses an update it already has, "already taken").
- "A file copied by hand keeps its id: say so": copied in Finder or Explorer, it can write updates as the project can.
  Say what that costs (two files writing updates of one copy) and why it is accepted.
- "Once it's in, the rule about folders named Backups goes": the paragraph in D.6b's section beginning "Until Kevin
  answers on a project's identity" is rewritten. Remove the "any folder named `Backups`" part. Keep or remove the
  remembered paths of opened twins on this computer, and say which with the reason; Kevin named only the Backups rule.
- An entry or update without the field (made before this): say how it reads, so an existing project keeps updating its
  copies with nothing asked, and how the field is added to an entry that lacks it.

### 3. A copy's suggestion records the update it was sent from

Today Restore and apply judges what the sender held from the copy's `made_at`, which is stricter than needed after an
update. With this, the suggestion records the update its file was sent from, and the judgement starts from that
update's time.

- "judged against the project's own list of updates, never the file's word": the number a body names is kept only when
  the project's entry lists that update (`updates`, `update_times`); the time used is always the project's
  `update_times[n-1]`, never a time from the file. A number the project doesn't list is refused as today.
- Name the suggestion field, and say how a suggestion without it reads (from `made_at`, as today).

### 4. A revoked copy's pending changes are marked (Kevin, Dec 12)

Pending suggestions from a copy that has since been revoked are marked "from a revoked copy" where they are reviewed.
They are not refused or removed: a person still decides. Say it in the D.6a section beside Revoke. No format change.

## Rules for every addition

- Additive: an older version keeps the new fields and never reads them; say so per field.
- An op is never made for these, unless the text says why one is needed.
- Words in the UI are named in the text in English; Spanish comes in stage 2.
- Never "locked"; "Apply" and "Reject", never "Approve".

## Stage 1: what to do

- Write the text into docs/SBD_FORMAT.md: a new section "### D.6b's additions (Dec 12)" after "Taking an update: the
  copy's side (D.6b)", plus the edits each addition needs in the sections it touches (the D.6a fields table, the D.6b
  identity paragraph, Backups, Named versions, the JSON export, D.4d's Restore and apply, the file names table).
- For each claim about how the code behaves today, check the code and cite the file in your report (not in the doc).
- Write no code and no tests in stage 1. Touch no other file.
- Your report: the text's outline, every place where the code disagreed with SBD_FORMAT.md today, every choice you made
  that this brief didn't decide (with your reason), and anything Kevin's limits seem to forbid that the design needs.

## What not to touch

- No commits, pushes or merges. No CI or .claude files. No new dependency.
- Probes and logs go in test-results/.

## Stage 1, decisions after the design review (main session, Dec 12)

- `project_file_id` is dropped: an update goes to another person, and Kevin's limit is "never in an export".
- Every twin the app makes (Open version, Open backup, Open a copy, Full archive import) gets a fresh `file_id` and
  null `file_id` in every entry lacking one, in the same step. Every scheduled, migration and replaced-version backup
  gets its own fresh `file_id`. A backup opened or put back by hand therefore asks the one question: this is how "a
  restored project can still update its copies, behind one confirmation" holds with the Backups-folder rule gone.
- A clone is made at `<backup>.partial`, given its id, then renamed: a crash never leaves a backup with the project's id.
- An imported Full archive whose nulls don't fit the `copies` bound is imported without its `copies` row (a twin holds
  no copies to update; the project keeps its own list).
- `pending_groups` lays only plain field updates whose `before` is present and still matches; everything else is
  listed as "waiting in the project", never written. `left_out` lists the copy's own group ids.
- The revoked mark is already built (D.5b); stage 2 builds nothing for it.

## Stage 2: the code

Build what docs/SBD_FORMAT.md's "D.6b's additions (Dec 12)" section and its edits say, exactly. First bring the text in
line with the decisions above where it differs (the clone at `.partial`, the archive without `copies`).

- Rust (src-tauri/src/sbd.rs `start_backup`, `keep_replaced`): each backup's fresh v4 `file_id`, from `ring`'s
  SystemRandom (already a dependency, 0.17.14; no new crate), written through the copy's connection before the rename;
  the clone path clones to `.partial`, writes, then renames as the backup-API path does. Rust tests for each path, and
  that the project's own `file_id` never changes.
- TypeScript: the twin ids and nulls (versions.ts freshFileId before restoreTo, openBackup.ts, openFiles.ts copyBeside,
  projectJson.ts import); the stamp of legacy entries only inside the listing's and the reservation's length checks
  (copiesSql.ts, departmentCopy.ts), never in Revoke or untrust; `twinRefusal` and the trust read by `file_id` (the
  remembered-paths list kept for legacy entries only); `inBackupsFolder` and its refusal removed; the one question and
  its words; `pending_groups` written by Update copy… and read by Take update (bounded as signed change files are,
  rebuilt clean); `copy_update` on a copy's suggestions, its time only from the project's `update_times`, and
  restoreApply.ts `readHeld` keyed by it; `KNOWN_ENTRY_FIELDS` gains `file_id`; exports leave `file_id` out; the
  assistant never reads it.
- Words in src/core/i18n/locales, English and Spanish.
- Existing tests that change with Kevin's rule (allowed, and only these): src/core/storage/takeUpdate.test.ts "M5:
  Update copy… refuses a project in a Backups folder…" and "N4: …" (the `inBackupsFolder` expectations), and
  src/core/ops/copyTrust.test.ts "reads a twin of the project (a file in a Backups folder) as untrusted". Each is
  rewritten to the new rule (a backup names another file: refused or untrusted until the question is answered), never
  deleted. Any other existing assertion that fails: stop and report.
- New tests: every twin path gets a fresh id and nulls before any write; a legacy entry is stamped on listing and
  reservation only, never by undo, redo, restore or Revoke, and never past the bound; a backup opened directly asks the
  question and reads untrusted; Yes stamps this file, takes trust off every copy and is bounded; two files can't write
  one update number in the Open a copy case; pending_groups carries only this copy's groups, never a left-out value
  (extend the raw-bytes gate to an update with pending groups), is bounded, rebuilt clean, and only matching plain
  updates are laid; `copy_update` with a number the project doesn't list fails closed; Project data and Full archive
  carry no `file_id`; the assistant never reads it. One end-to-end spec for the question (e2e/, chromium).
- Checks: `npm run lint`; `npm run test:unit -- <the files you touched and their neighbours>`; `cargo test
  --manifest-path src-tauri/Cargo.toml`; the mcp tests (`npm test` in mcp/); the e2e specs you add or touch with
  `--project=chromium`. Never the whole e2e suite.
- The main session updates docs/PLAN.md and HANDOFF.md.

## Stage 2, rulings on existing tests (main session, Dec 12)

Allowed in addition to the three above, exactly so: copyKeys.test.ts:110 and :335 expect the entry's `file_id`;
copyKeys.test.ts:387 and :403 expect the archive's entries with `file_id: null`, all else byte for byte;
copyTrustFiles.test.ts:145 expects `file_id: null` with `trusted` kept, and that the import reads untrusted (the archive
import no longer strips `trusted`: redundant once its entries name another file); 012_unreadable_key.test.ts:97 and
:125 compare all but meta `file_id` and assert the backup's own fresh v4 id; assistantView.test.ts:443 lists
`copy_update`. Open backup and Open a copy write through a hidden `.partial` and rename after their id; any twin whose
nulls don't fit is written without its `copies` row.
