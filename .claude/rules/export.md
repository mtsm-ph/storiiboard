---
paths:
  - "src/features/export/**"
  - "src/core/storage/exportFiles*.ts"
  - "src-tauri/src/export.rs"
  - "src-tauri/src/export/**"
  - "e2e/export*.spec.ts"
  - "src/core/model/webPage*.ts"
  - "e2e/webPage*.spec.ts"
---
# Export

- Export (Phase 1): src/features/export is a registry; a format is one file plus one line. Per scene or whole
  project. Exports skip the Trash, and files go to disk through src/core/storage.
- Export as a web page (Kevin, Dec 12; src/features/export/webPage, src/core/model/webPage.ts) is a trust boundary: a
  project can come from someone else, and the page goes to anyone.
  - What goes is a list, never what is left after removing: `WEB_PAGE_PROPS` gives every prop of every record type the
    sections that read it, or none. A new prop needs its line there; a test fails without it. `webPageRecords` walks
    from the project down by the app's own readers and notes, for each record that goes, the sections that print it;
    the record carries only what those sections read. What another record names (a place, a room, a person, a lens, a
    picture) goes as the app's reader takes it: of that type and not itself in the Trash, wherever a file keeps it.
  - webPage/everyMix.test.ts compares what each section reads from the page's records with what it reads from the
    project's own, in every mix of sections and for every day: a reader that starts to need another prop fails there,
    and so does a prop that goes and no section reads. webPage/damaged.test.ts does the same on projects damaged at
    random (from seeds, so a failure repeats), with the phones and emails, and with hostile text.
  - Every section reads `webPageRecords(…)`, never the project's own records. The two exceptions are in `gatherWebPage`:
    making those records, and reading how a sheet stands against its issue.
  - Markup is made in markup.ts alone: every word a person typed goes in as text, each kind of line break in it made the
    same one, without the characters that only turn text round; links are http, https, tel and mailto. A list that grows
    with the project goes in as one child, never spread into arguments: a call can take only so many.
  - Every picture is drawn and encoded again, never a stored file's own bytes, which can hold a place or a name.
  - The gate (webPage/gate.test.ts) searches the page's raw bytes for a marker in everything that stays out. A new record
    type, meta row or kind of picture gets its marker there.
  - The window's list is worked out by the page's own parts (webPage/contents.ts): each text by itself, by the app's
    free-text rule (`holdsPhoneOrEmail`), read as the page shows it (`seenText`; one printed with its line breaks is on
    `KEEPS_LINES`). Tests hold it to the page both ways, the words drawn on a plan included: a text in which that rule
    finds a phone is named whenever the page shows it. It can name one the page doesn't show, never the other way round:
    it reads every text the page's records carry, and those no section prints are listed with their reasons
    (`NAMED_UNPRINTED` in webPage/everyMix.test.ts); a value out of its prop's shape in a hand-edited file is another.
    The hospital's and the emergency numbers are named as the exception when contacts are left out or none go, as the
    department copy's window names them.
  - The page holds no script and makes no request, by its own policy, first in its head. The export makes none either:
    the forecasts and the map tiles are the ones this computer already holds.
  - Rust writes `.html` only for this export, and only a page that is the app's own (`is_own_page` in
    src-tauri/src/export.rs): the head's exact lines, then no element that loads, refreshes or runs. A change to the head
    changes its constants too; a test holds the two together.
