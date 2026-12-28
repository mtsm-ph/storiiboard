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
  - "src-tauri/src/docx.rs"
  - "e2e/script*.spec.ts"
  - "e2e/breakdown.spec.ts"
  - "e2e/fixtures/screenplayPdf.ts"
---
# Script import

- Script import: Fountain, Final Draft (.fdx), PDF and (Kevin, Dec 12) Word (.docx, only in the desktop app), plain
  text (.txt) and Markdown (.md).
  - Parse scene headings by rule, not AI; create scene, location and character records.
  - The last three each become a text Fountain's own rules read, so there is one parser and the kept script is that
    text: src/core/script/docxText.ts (blank lines round a heading and before a cue, line by line; a line in capitals
    that names a shot or a jump in time is never a cue), markdownText.ts (Markdown's marks off, no library; Fountain's
    `/*` and `*/` stay), decodeText.ts (UTF-8, UTF-16 by its mark, else Windows-1252, and the screen says so). A Google
    Doc comes in as .docx: no link is read. All of it is linear on any input: no regular expression that can go back.
  - src-tauri/src/docx.rs reads a file that can come from anyone: only word/document.xml, in memory, with flate2 and
    quick-xml at Cargo.lock's versions, an allow-list of elements, every cap checked before the work it bounds. What it
    isn't sure of it refuses, with an `error.docx…` line. A change to it gets a break-it review. Its test files are made
    by the tests' own code, never saved from Word: a saved file carries its author's name.
  - AI breakdown (props, wardrobe, vehicles, stunts, VFX) arrives only as suggestions.
  - A revised script (7.11, Dec 7; src/features/script/revision.ts): importing into a project that keeps a script
    shows "N changed, N new, N dropped" first, then writes them as suggestions (`source: app`, `scope:
    script_revision`, never from a change file) in one op group with the new kept script; only what the script itself
    changed since the kept one, on scenes that are the script's (docs/SBD_FORMAT.md, 7.11; a revision's update claims
    its scene only while the scene keeps the number it saw, `data.at`, Dec 8). A dropped scene is a
    suggested trash; History restores the board as it was in one step.
