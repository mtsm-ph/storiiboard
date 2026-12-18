---
paths:
  - "src/features/gear/**"
  - "src/features/assets/**"
  - "src/core/model/gear*.ts"
  - "src/core/model/attachment*.ts"
  - "src/core/ops/gearEdits.ts"
  - "src/core/checks/gearOnDay*.ts"
  - "e2e/gear.spec.ts"
  - "e2e/assets.spec.ts"
  - "e2e/assetFiles.spec.ts"
  - "e2e/catalogue.spec.ts"
---
# Gear and Assets

- Gear (3.9a): the Gear tile in Production is the project's catalogue (`gear_item`: name, department, quantity, owned
  or rented and from whom, day rate in the project's `currency`). A shoot day's gear list and a frame's gear pick from
  it (`gear_ids`, 3.9b); the first check in src/core/checks finds a frame needing gear its day's list lacks.
- Assets (3.11): the Assets tile keeps PDFs (inside the .sbd, at most 50 MB, bytes in `media_files`) and links on
  the project, a scene, a frame, a location or a person, as `media` records of kind `pdf` or `link`. Open (3.12: a
  PDF as a read-only copy in the PDF reader, a link in the browser), Save a copy, Copy link.
- Save a copy marks every file it writes as a download (src-tauri/src/mark.rs: Mark-of-the-Web, the Mac's quarantine flag),
  beside files copied with a department's copy too; the app's own exports, .sbd files and change files never. The mark
  warns only where the system or program reads it (Word and Excel's Protected View on Windows, apps and programs on a
  Mac): never promise a warning for every file.
- The kinds Assets keeps and Save a copy gives back gained rtf, eps and xml (Kevin, Dec 13 and 18; the mark is the
  protection, so rtf and eps bytes are never checked). An `.xml` is kept and given back only when it isn't a web
  page, an SVG, MathML or an Office XML document by its bytes: one rule, src-tauri/src/xml_kind.rs (the wall: Save a
  copy, beside files copied with a department's copy) and src/features/assets/xmlKind.ts (Add refuses one), tested
  against one list, src-tauri/testdata/xml-kind-cases.json.
