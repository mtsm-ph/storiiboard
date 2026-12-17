---
paths:
  - "src/features/script/**"
  - "src/core/script/**"
  - "src/core/model/keptScript.ts"
  - "src/core/model/scriptRevision*.ts"
  - "src/core/model/breakdown*.ts"
  - "src/core/ops/revisionEdits.ts"
  - "src/core/ops/breakdownEdits*.ts"
  - "src/app/scripts.ts"
  - "e2e/script*.spec.ts"
  - "e2e/breakdown.spec.ts"
  - "e2e/fixtures/screenplayPdf.ts"
---
# Script import

- Script import: Fountain, Final Draft (.fdx) and PDF.
  - Parse scene headings by rule, not AI; create scene, location and character records.
  - AI breakdown (props, wardrobe, vehicles, stunts, VFX) arrives only as suggestions.
  - A revised script (7.11, Dec 7; src/features/script/revision.ts): importing into a project that keeps a script
    shows "N changed, N new, N dropped" first, then writes them as suggestions (`source: app`, `scope:
    script_revision`, never from a change file) in one op group with the new kept script; only what the script itself
    changed since the kept one, on scenes that are the script's (docs/SBD_FORMAT.md, 7.11; a revision's update claims
    its scene only while the scene keeps the number it saw, `data.at`, Dec 8). A dropped scene is a
    suggested trash; History restores the board as it was in one step.
