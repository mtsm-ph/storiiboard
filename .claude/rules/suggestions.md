---
paths:
  - "src/features/suggestions/**"
  - "src/core/model/suggestion*.ts"
  - "src/core/ops/suggestions*.ts"
  - "src/core/ops/assistantEdits*.ts"
  - "src/core/ops/bringIn.test.ts"
  - "src/core/storage/changeFile*.ts"
  - "src-tauri/src/changes.rs"
  - "src/app/changeFiles*.ts"
  - "src/app/ChangeFilesHost.tsx"
  - "e2e/suggestions.spec.ts"
  - "e2e/changeFiles.spec.ts"
  - "e2e/bringInChanges.spec.ts"
  - "docs/PHASE7_DECISIONS.md"
---
# Suggestions and review

- Suggestions (7.0 to 7.2, built Nov 21): a `suggestion` record does one of four kinds (`trash`, `update`, `create`,
  `reorder`), only within the assistant's row of one scope table (src/core/model/suggestionScope.ts; departments add
  rows later); Apply runs the app's own edits (moved into src/core/ops), each Apply and Reject one op group. A change
  file is untrusted input (src/core/storage/changeFile.ts; src-tauri/src/changes.rs reads only what the dialog, a drop
  or the `<Project> Suggestions/` folder beside the project gives it, never following a link); bringing one in only
  adds pending suggestions. The Suggestions tile (src/features/suggestions) reviews them one by one, with Apply the
  rest for unflagged adds only; words are Apply and Reject, never "Approve" (Kevin, Nov 16).
- Review (Phase 7 desktop, Phase 9 web): web suggestions come back as a change file (.sbdchanges, in
  docs/SBD_FORMAT.md). Importing one opens the review screen; nothing applies without a person approving it, one by
  one. An approved deletion is a trash op, never a hard delete.

