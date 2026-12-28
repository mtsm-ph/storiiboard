---
paths:
  - "src/features/moodboards/**"
  - "src/features/export/deck*"
  - "src/ui/canvas/canvasPalette*.ts"
  - "src/ui/canvas/dotGrid*.ts"
  - "src/ui/canvas/cropping*.ts"
  - "src/app/boardGrid*.ts"
  - "src/core/model/palette*.ts"
  - "src/core/model/swatchesAse*.ts"
  - "src-tauri/src/fonts.rs"
  - "src-tauri/src/pictures.rs"
  - "src-tauri/src/originals.rs"
  - "src/core/media/crop*.ts"
  - "e2e/moodboard.spec.ts"
  - "e2e/deck*.spec.ts"
  - "e2e/board*.spec.ts"
  - "e2e/liveCards.spec.ts"
  - "e2e/connectors.spec.ts"
  - "e2e/textShapes.spec.ts"
  - "e2e/swatches.spec.ts"
  - "docs/PHASE5_DECISIONS.md"
---
# Moodboards and decks

- Moodboards and decks (Phase 5; docs/PHASE5_DECISIONS.md, Kevin, Nov 10): one canvas core, shared with Phase 6's
  plans. Many boards; each item is a `board_item` record under its `board`, every change an op. A department's board
  is created the first time it's opened, never ahead. Boards link to scenes, characters and locations.
  - A deck is a board with ordered page frames: 16:9, 9:16 and 4:5 (social), A4 and Letter (a treatment).
  - Pictures are stored as frames' are: at most 2560 px, with a pointer to the original for full-quality export;
    never the original embedded. The canvas draws small previews when zoomed out, the full picture only up close.
  - Board content never follows the app's theme (5.1a): a missing colour is ink, and the canvas is paper. Dark is a
    view, never part of the board (Kevin, Nov 16, 6.5.1): a toggle on each canvas (one for plans, one for boards and
    decks), remembered on this computer. In Dark the background is dark and anything with no colour of its own draws
    light (on a fill, whichever ink reads better on it); chosen colours, pictures, an icon's fills and department
    colours don't change. Nothing of it is stored in the project, and every PDF, PNG and print stays on paper: the
    drawing takes a palette (src/ui/canvas/canvasPalette.ts), and export paths always pass the paper one.
  - A dot grid behind a board (6.5.7a): a view on this computer, as Dark is, never stored, printed or exported;
    its spacing follows the zoom (20 × 5^k board units) and is shown; snap to it is an option. A sticky takes any
    colour (the six swatches or a hex); its words are ink or paper, whichever reads better on it.
  - A board's picture can be cropped (6.5.7b): Ctrl (Cmd on a Mac) + a handle; the crop is fractions on the
    item, the stored picture and the original are never touched, and an export embeds only the kept part, so what
    was cropped away is not in the file. A picture can carry a border (on or off, a colour, a width).
  - A picture can carry a credit (Kevin, Dec 12): one line of plain text, typed in the properties strip, drawn small
    at its lower right wherever the picture is drawn (the board, Present, a deck's PDF and PNG), on at most a third of
    its height (`creditBox` in drawing.tsx); docs/SBD_FORMAT.md first for any change to it.
  - Find on Unsplash (Kevin, Dec 12): the browser opens unsplash.com's search with the words a person types there.
    Nothing from the project goes in the address, the app makes no request, and nothing of Unsplash's look is shown.
    No picture search inside the app, and no assistant tool for one.
  - Shot and scene cards are live, never copies. Video is a card with a still that opens the Player.
  - Fonts: the bundled ones plus this computer's (font-kit). A missing font shows its fallback and says which; a PDF
    never embeds a font whose `fsType` bits forbid it: the fallback is used and the export says so.
    The bundled families print at every weight from the static files their publishers ship (OFL; Kevin, Nov 11;
    src/features/export/fonts, each listed with its source and SHA-256); one is generated with fonttools only if a
    weight isn't published.
