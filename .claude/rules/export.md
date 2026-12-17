---
paths:
  - "src/features/export/**"
  - "src/core/storage/exportFiles*.ts"
  - "src-tauri/src/export.rs"
  - "src-tauri/src/export/**"
  - "e2e/export*.spec.ts"
---
# Export

- Export (Phase 1): src/features/export is a registry; a format is one file plus one line. Per scene or whole
  project. Exports skip the Trash, and files go to disk through src/core/storage.
