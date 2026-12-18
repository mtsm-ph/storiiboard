---
paths:
  - "src/core/model/departmentCopy*.ts"
  - "src/core/model/copy*.ts"
  - "src/core/model/sharing*.ts"
  - "src/core/model/departmentScope.test.ts"
  - "src/core/model/departmentRowsCopyPin.test.ts"
  - "src/core/model/departmentNote*.ts"
  - "src/core/model/suggestionScope*.ts"
  - "src/core/model/besideFile.ts"
  - "src/core/model/folder.ts"
  - "src/core/ops/copy*.ts"
  - "src/core/ops/sharingEdits*.ts"
  - "src/core/ops/departmentNote*.ts"
  - "src/core/ops/folderEdits*.ts"
  - "src/core/storage/departmentCopy*.ts"
  - "src/core/storage/cop*.ts"
  - "src/core/storage/signedChangeFile*.ts"
  - "src/core/storage/send*.ts"
  - "src/core/storage/pendingGroups*.ts"
  - "src/core/model/takeUpdate*.ts"
  - "src/core/model/updateMarks.ts"
  - "src/core/storage/beside*.ts"
  - "src/core/storage/takeUpdate*.ts"
  - "src/features/department/**"
  - "src/features/export/DepartmentCopyDialog.tsx"
  - "src/features/export/departmentCopy*"
  - "src/features/export/Copies*.tsx"
  - "src/features/export/copy*"
  - "src/app/copy*ChangeFiles.test.ts"
  - "src-tauri/src/beside.rs"
  - "e2e/copy*.spec.ts"
  - "e2e/departmentCopy.spec.ts"
  - "e2e/sendChanges.spec.ts"
  - "e2e/takeUpdate.spec.ts"
  - "e2e/sharing.spec.ts"
  - "e2e/folders.spec.ts"
  - "e2e/besideFiles.spec.ts"
  - "src-tauri/src/store.rs"
  - "src-tauri/src/sbd.rs"
  - "mcp/src/tools.ts"
  - "src/core/model/assistant*.ts"
  - "src/core/storage/projectJson*.ts"
  - "src/core/storage/updateState.ts"
---
# Departments by file

## Departments by file (built so far)
- The decisions: Nov 16 (all 17 answered); the build plan D.1 to D.8 is in private/ until each is built.
- D.1 (Dec 8): a department's copy is a NEW .sbd built from the chosen records (src/core/model/departmentCopy.ts: one
  table classifies every prop of every record type; src/core/storage/departmentCopy.ts writes it through Import
  project data's writer), never the project with rows deleted. Always left out: History (the copy starts at "Copy
  made"), the Trash, lookups, read and Seen marks, versions, the kept script, Assets' files, suggestions, availability,
  other departments' boards, notes and ticks, originals' paths. Contacts by the call sheets' print rule, or none with a
  switch; "Leave out dialogue and action". Gear with no department goes view only, as another department's (no rate,
  owner or notes); "Let the assistant read contact details" never travels; the window names each text that goes as typed
  holding a phone or an email (the shared filter, by its record's name, never the value), the hospital's numbers and
  issued sheets, and says "No phone numbers or emails" only when none go (Kevin, Dec 8). The gate: a test reads the
  copy's raw bytes (UTF-8, UTF-16LE, after VACUUM INTO) and finds no marker of anything left out. The window says "left
  out" and "refused when changes come back", never "locked". The `copy` meta entry: docs/SBD_FORMAT.md.
- D.3a (Dec 8): a row per department in the one scope table (`DEPARTMENT_ROWS`, src/core/model/suggestionScope.ts):
  a frame's own Working on it and Done, its `department` record's assistant switch, its own gear (camera bodies and
  lenses in the camera row only), its own lines on a day's gear list; never the project or people. The assistant's and
  the script revision's rows are pinned field by field (suggestionScopePin.test.ts).
- D.4a to D.4c (Dec 8): each copy has a key (`copy_key`; the project lists its copies in `copies`, meta rows, never an
  op; Project data drops both); a copy's change file is version 2, signed with HMAC-SHA256, read by
  src/core/storage/signedChangeFile.ts (refused whole at the first failing check, writing nothing); "Send my changes…"
  in a copy (src/core/model/copyChanges.ts) sends its steps in effect since Copy made, kept to its rows, with what stays
  counted in words. D.4d (Dec 9): Import changes… or a drop brings a copy's file in as pending suggestions (`source`
  `copy`, `scope` `department:<id>` or `outside`), held to the project's own `copies` entry and to what the copy held
  since it was made (`heldSince`, src/core/ops/copyBringIn.ts); a step's time is always after every listed copy's
  `made_at`.
- D.3b and D.3c (Dec 9): a copy's two switches recorded in its entry and the project's list, a change held to the
  project's record of them; the plan layer row (a department's own layers in a setup's plan, never the room or
  blocking); a copy's own people's availability, dates only, a stretch made in the copy coming back whole
  (`madeInCopyOnly`), cast and client rows availability only.
- D.3d and D.5a (Dec 9): a department's own `note` on a frame (in the Inspector under one "Department notes" fold); a
  copy's file reviewed as one group ("Changes to review", then "Changes applied" or "Changes rejected"), with Restore
  and apply for a target in the Trash.
- D.6a (merged Dec 12): the project's list of its copies, Revoke, Update copy… and the sent-through marker.
- D.5b (merged Dec 12): Trust this copy… (`trusted` on the copy's entry in `copies`, only in the complete project, off
  by default, never travelling in a copy, an update or a change file): a trusted copy's clean changes apply on import
  in the same group (docs/SBD_FORMAT.md, "A trusted copy (D.5b)").
- D.6b's additions (merged Dec 12): an update carries the copy's undecided changes (`pending_groups`); each file has
  its own `meta.file_id`, so a twin (a backup, Open version, Open a copy, an imported archive) updates a copy only
  after one question; a suggestion records the update it came from (`copy_update`). Backups are told apart by their
  own id, never by a folder named Backups.
- D.7 part 1 (merged Dec 13): folders in Assets, schema 17 (the `folder` record, `media.folder_id`); a department's
  root made by the project the first time its folder opens, never in a copy; a `file` media kind read as a file
  everywhere, never a photo or a picture.
- D.7 part 2a (merged Dec 13): sharing (My department, Everybody, Sensitive for chosen departments, own or inherited)
  decides what a department's copy and its updates carry (src/core/model/sharing.ts, `copyContents`): a Sensitive
  folder holds back everything below it; a folder that goes only as a path goes unnamed; `source_path` never goes;
  stored bytes only by the props that name a stored file. The assistant never reads sharing.
- D.7 parts 2b to 4 (merged Dec 13): a department's rows for its own folders and files in the one scope table (2b);
  files inside the project, at most 50 MB, stored bytes as a PDF's (3a); a file over 50 MB kept beside the project, a
  `file` record with only its path, reached through Rust by the video's rule, and copied whole beside a department's
  copy only when ticked (3b, src-tauri/src/beside.rs); a full-copy backup keeps each stored file once in
  `Backups/files/<sha-256>` under a lock with its own token, swept only when no readable backup names it (4,
  docs/SBD_FORMAT.md). "One complete copy" is built but for its conversion step (project-file.md).
- D.8 (merged Dec 13): `list_shots` gives each shot its departments' notes through the shared filter; a department the
  assistant may not read keeps its notes out of every answer (docs/MCP.md).
- D.5b's redo words (merged Dec 17): a redo or bring back that applies a trusted copy's bring-in again says so when the
  copy is revoked or no longer trusted, in its History step, on the Redo button and in its notice
  (src/features/history/trustEnded.ts: read from what the step itself applied, never stored). Stop trusting is an
  edit, so it clears Redo; after it only Bring back applies the step again.
- Dec 18 (merged on dec18-b): Revoke's `revoked_at` comes from History's clock (`historyTime`, src/core/ops/ops.ts), and
  the clock reads every revoke when a project opens (#372); Send my changes says in one counted sentence that new files
  added in the copy don't travel, and names them (#369); the Department copy window says why "Leave out dialogue and
  action" is on when a Sensitive script isn't for the picked department (#370).
