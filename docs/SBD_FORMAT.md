# The .sbd file format

**Status:** schema v17 (D.7: folders, sharing and stored files; part 4, the backup store); sections marked planned aren't built yet. Every
schema change is recorded here, and the schema changes only with Kevin's approval (CLAUDE.md).

## The file

- One project is one .sbd file, which is one SQLite 3 database.
- Journal mode is `DELETE` with `synchronous = FULL`, not WAL. WAL keeps -wal and -shm files next to the project, and
  Dropbox or email can split them from it; the rollback journal keeps a project to one file at rest.
- `fullfsync = ON` as well: on a Mac, plain fsync leaves a commit in the drive's cache, so a power cut could still lose
  it. `foreign_keys = ON`.
- The desktop app opens files through Rust (src-tauri/src/sbd.rs); tests and the MCP server use Node's built-in SQLite
  with the same settings (src/core/storage/nodeDriver.ts).
- Video stays outside the file as a linked path or cloud link, plus a cached thumbnail. Media paths are stored relative
  to the .sbd when possible, absolute otherwise.

## Conventions

- Every table has `id` (UUID v4, text), `created_at` and `updated_at`.
- Timestamps are ISO 8601 text in UTC, for example `2026-11-02T14:05:00.000Z`.
- JSON columns are text that holds a JSON value.
- Colours are `#RRGGBB` text.

## Schema v2 (milestone 0.4, History made append-only after 0.5)

Schema v1 (0.4) had meta, records and ops. v2 adds op_groups and drops `ops.state`, so the log is only ever appended
to (see Change log). Every table is `STRICT`, so SQLite enforces the column types. JSON columns are checked with `json_valid`. Kinds
and states aren't checked by SQLite: changing a CHECK means rebuilding the table, and later phases add op kinds.

### meta

| Column | Type | Notes |
|---|---|---|
| key | text, unique | |
| value | text | |

Keys: `schema_version` (2); `app_version`, the app that last opened the file; and `file_id` (from 1.4), a UUID written
the first time a file opens, which keys a synced project's local backup folder and, from D.6b's additions, tells the
project's own file from its twins when it updates its copies (see D.6b's additions). It is a random v4 UUID
with nothing of this computer, a path or a person in it; from those additions every backup and every twin the app
makes gets its own, and no export carries it. v1 files written by 0.5 also had
`undo_cursor`; schema 2 removes it, since the undo position now lives in op_groups. A department's copy (D.1) has
`copy` too (see A department's copy). From D.7 part 4: a full-copy backup in the store's form has no `meta` table;
its rows are in `backup_meta`, with `backup_store` (Backups: the store (D.7, part 4)).

### records

| Column | Type | Notes |
|---|---|---|
| type | text | One of the record types in CLAUDE.md, such as `scene`, `shot` or `media` (the code's list: `RECORD_TYPES`, src/core/model/record.ts). Schema 17 (D.7, part 1): `folder` (Folders, D.7 part 1) |
| parent_id | text, null for the project | The parent record. A foreign key checked at commit, so one op group can create a parent and its children in any order |
| sort_key | text | Fractional key that orders siblings, so a reorder rewrites one row instead of the parent |
| props | JSON | The record's properties, custom ones included. Changing `type` keeps every prop |
| trashed_at | text, null while live | When the record went to the Trash (see Trash) |
| trashed_by | text, null while live | Who sent it there: the op's author (see `ops.author`) |

Indexes: `records_by_parent (parent_id, sort_key)` for ordered children, and `records_by_type (type)`.

Every file has exactly one record of type `project`, with no parent; every other record hangs below it. It's written
with the file (or when a file without one is opened), not as an op, so undo can never remove it. Its props start as
`title` (the file's name) and `notes`.

`sort_key` is a base-62 string compared byte by byte, never ending in `0`, so a key always fits between any two
(src/core/ops/order.ts).

### ops

| Column | Type | Notes |
|---|---|---|
| seq | integer, unique | Order of the log, which UUIDs can't give. It follows the order of the groups: every op in a group has a higher seq than every op in earlier groups |
| group_id | text | The op group it belongs to (op_groups.id) |
| record_id | text | |
| kind | text | `create`, `update` (props patch), `move` (parent and sort key), `retype` (keeps every prop), `trash`, `restore` (from the Trash), `revert` (set back by a restore group), or `purge` (deleted for good by Empty Trash, 1.21; `before` and `after` null). An undo or redo group's ops keep the kind of the op they reverse or replay |
| before, after | JSON | The whole record either side of the op, as its row with `props` as an object: `id`, `type`, `parent_id`, `sort_key`, `props`, `trashed_at`, `trashed_by`, `created_at`, `updated_at`. Null where there's no record on that side (before a create) |
| author | text | Who made it, as their profile on that computer named them: their name, or their initials if they chose that or gave no name (Settings → Profile). `local` means no name (a person named exactly "local" reads the same): every edit before names were kept (Nov 5), and any made with an empty profile. Free text, never an id: two people can share a name, and a renamed person's older edits keep the old one |
| timestamp | text | When the edit happened: its op group's time. Since 6.24 that is strictly later than every earlier group's in the file, so it can be later than the wall clock (a clock that went back, or a file from a computer whose clock was ahead). A file upgraded from v1 may hold backfilled groups sharing a time |

Indexes: `ops_by_group (group_id)` for undo, and `ops_by_record (record_id, seq)` for an item's history.

### op_groups (schema 2)

One row per op group: one user action, or one undo, redo, restore or bring_back.

| Column | Type | Notes |
|---|---|---|
| seq | integer, unique | Order of the groups |
| kind | text | `edit`, `undo`, `redo`, `restore`, `empty_trash` (1.21), `bring_back` (item 7, Nov 20), and `copy_made` (D.1: a department's copy's first step, with no ops, on neither stack). To build: `copy_root` (a department's root folder the project makes for a copy or an update; Sharing, D.7 part 2a). The column has no CHECK, so a later kind needs no migration (below: a kind a version doesn't know) |
| target_group_id | text, null | For `undo` and `redo`: the group undone or redone. For `bring_back`: the newest `undo` of the run it takes back, or the `restore` |
| restore_to | text, null | For `restore`: the group whose end state the project went back to; null for the project as created |
| stack_below | text, null | On `edit`, `restore` and `bring_back`: the group ⌘Z takes once this one is undone. On `undo`: the group ⌘⇧Z takes once the undone group is redone. Null on `redo` |
| undo_top, redo_top | text, null | The next group ⌘Z and ⌘⇧Z would take, as of the end of this group. Null when that stack is empty |
| author | text | Who made it, as their profile on that computer named them: their name, or their initials if they chose that or gave no name (Settings → Profile). `local` means no name (a person named exactly "local" reads the same): every edit before names were kept (Nov 5), and any made with an empty profile. Free text, never an id: two people can share a name, and a renamed person's older edits keep the old one |
| timestamp | text | When it happened. Since 6.24 strictly later than every earlier group's in the file, so two steps never share a time, and it can be later than the wall clock (a clock that went back, or a file from a computer whose clock was ahead). A file upgraded from v1 may hold backfilled groups sharing a time |

Index: `op_groups_by_target (target_group_id, seq)`, for redo. `target_group_id`, `restore_to`, `stack_below`,
`undo_top` and `redo_top` all point at op_groups rows; an edit's, restore's or bring_back's `undo_top` is the row itself.
`stack_below`, `undo_top` and `redo_top` are worked out from the log as each group is written: they thread the undo and
redo stacks through it, so ⌘Z reads two rows instead of replaying every group.

### How undo, redo and restore use the log

The log is append-only: no op or op_groups row is ever changed or deleted, except by Empty Trash (below).

- One user action is one `edit` group. Its record writes, op rows and group row commit in one transaction. That
  transaction is the autosave.
- Undo is a new `undo` group for the newest group's `undo_top`. Its ops write each record's `before` back (deleting
  records the group created), so each one swaps the undone op's before and after.
- Redo is a new `redo` group for the newest group's `redo_top`. Its ops write `after` again, so they copy the redone
  group's ops.
- A new edit or restore empties the redo stack (`redo_top` null), as in every editor. The undone groups stay in the
  log, and a restore can still bring them back.
- Restore to point P (any group, or the project as created) is a new `restore` group. For each record touched after
  P, the `before` of its first op after P is its state at P, since every record write goes through the log. Records
  that already match are left out, and a restore with nothing to change writes no group. Undo reverses a restore like
  any edit.
- The project record is written with the file, not as an op, so neither undo nor a restore to the start can remove it.
- Bring back what was undone (item 7, Kevin, Nov 18 and 20) is a new `bring_back` group. It takes back one run: an
  `undo` and the `undo` groups immediately before it, with no other group between them (⌘Z pressed five times is
  one run), or one `restore`, a run of its own. `target_group_id` is the run's newest undo, or the restore; a run a
  `bring_back` already points at can't be brought back again. Its ops are ordinary ones (`update`, `create`,
  `trash`, `restore`, `move`, `retype`, and `revert` for a restore's records), written as any edit's: for each
  record the run touched, its state before the run, field by field (each prop, its place, its type, its Trash state),
  except a field a later group changed since the run, which keeps that later value. A record the run took away comes
  back only under a parent that's there (made or moved under one in the Trash, it isn't); one the run brought in goes
  only if nothing is under it now and nothing names it (a frame's location or picture, as a restore keeps them). A
  shot's or scene's number another live one holds, or one a slate holds for another shot in a locked scene, isn't
  written, nor a scene's lock round such a frame (1.26), nor a picture whose bytes Clean up old pictures deleted
  since: each stays as it is now, and the result names it. An undo that settled before the run (below) isn't part of
  what comes back. On the stacks it
  is an edit: `stack_below` is the undo top before it, `undo_top` itself, `redo_top` null, so ⌘Z undoes it like
  any edit (its ops swapped) and it empties ⌘⇧Z's stack. When every field already reads as it would, no group is
  written.
- History shows it as "Brought back: " and the step the run's newest undo undid, or, for a restore, the step that was
  current just before it. What History draws around it is worked out from the log and never stored: the newest run of
  undos, or the newest restore, is outlined until it settles (Ctrl+S, three further groups, a project switch or a
  reopen; kept in memory) or a `redo` follows it, and the group just before each `restore` (the previous one by
  `seq`, which needn't be one less) carries "Before restoring" for good,
  a `bring_back` of that restore included.
- A kind a version doesn't know (a later version's): undo and redo read only ops and the stack pointers, so they work
  on any kind, and History words it "a step". Neither door checks a group's kind: the JSON import (the page) writes
  `op_groups` rows as they are, and a file opened through Rust (sbd.rs) or the node driver is read as it is; History
  is the only reader that words kinds. A Full archive export writes `op_groups` rows as they are, so a `bring_back`
  round-trips exactly; Project data leaves History out, as for every other kind.

The ops and op_groups tables are the project's History. It's kept for the life of the project: undo, the History panel, named versions
and notifications all read it. Media that any op refers to is kept too, so undo and named versions can bring an old
image back, until the person deletes it: Empty Trash removes trashed records' data from it, and Clean up old pictures
deletes the bytes of pictures only History uses (1.21: no record shows them, live or in the Trash, and no step on the
undo stack had them), never one a named version shows (1.23); the steps stay, and a frame they name such a picture on
reads "Picture missing". Deleted rows are overwritten with zeros (`secure_delete`, on every connection from 1.21 on), so what's deleted
is gone from the file itself, though the file doesn't shrink: SQLite reuses the space for new pictures. Space freed
before 1.21 wasn't zeroed, so a file edited with an earlier build can still hold older versions of some text in its
free space.

## Schema v3: pictures (1.10)

Pictures are stored in the file as bytes, addressed by their SHA-256, so a picture used in three frames is stored once
and a stored picture never changes. A `media` record points at the bytes, and a frame points at its media record
(1.11). The bytes sit in their own tables, apart from the records, so the History, which keeps whole records before
and after each edit, never copies a picture.

`media_files`: one row per stored picture.

| Column | Type | Notes |
|---|---|---|
| sha256 | text, unique | Hex SHA-256 of `bytes`: the picture's address |
| mime | text | `image/jpeg`, or `image/png` for a picture with see-through pixels |
| width, height | integer | Pixels, upright |
| byte_size | integer | Length of `bytes`, so totals don't read the pictures |
| color_space | text | `display-p3` or `srgb`: the profile embedded in `bytes` |
| bytes | blob | The stored picture: at most 2560px on the long edge, EXIF orientation applied; for pictures stored from 6.27b on, only the picture's own data and its colour profile (below; pictures an older build stored, and those brought in by Import project data, may carry more) |

`thumbnails`: the smaller copies the board draws.

| Column | Type | Notes |
|---|---|---|
| sha256 | text | The picture's address (media_files.sha256) |
| long_edge | integer | 640. Unique with `sha256`, so other sizes can be added without a schema change |
| mime, width, height | | As in media_files |
| bytes | blob | |

- `bytes` is the last column in both tables. SQLite reaches a column after a blob only by reading the blob's overflow
  pages, so a picture's size or type would otherwise cost reading the whole picture.
- Colour: pictures are stored with the Display P3 profile. P3 photos, which every recent iPhone takes, keep their full
  colour; sRGB pictures lose nothing, since sRGB fits inside P3; other profiles, such as Adobe RGB, are converted. An
  engine that can't draw in P3 stores sRGB, and `color_space` says which.
- A picture's bytes are written in the same transaction as the op that first uses them, so a crash never leaves a
  record pointing at nothing. Only the person deleting them on purpose can (below).
- Bytes stay when the record using them is undone, trashed or given another picture, so undo, a History restore or a
  named version can bring an old picture back. They're deleted only by Empty Trash (bytes nothing left in the file
  refers to) and Clean up old pictures (bytes only History refers to, and no named version shows; never a kept
  script's text, 7.7), both after a confirm (1.21). A frame or step that then names a deleted picture shows
  "Picture missing".
- The original file isn't copied in. The media record keeps its path as a pointer, so a later full-resolution export
  can use it if it's still there.

What a stored picture carries (6.27b, Kevin Nov 18): only what a reader needs to show it, plus its colour profile.
Every picture the page encodes (what is stored, the picture and its thumbnail, and what leaves in a PDF, a PNG, a plan,
a swatch strip, a call sheet's map or logo) goes through one encoder, `canvasBlob` (src/core/media/canvas.ts), which
keeps blocks by this list and drops every other one, so whatever a webview's encoder adds goes too (WebKit writes an
Exif block with the picture's size and an empty Photoshop/IPTC record into every JPEG). The SHA-256 is taken after it.

- JPEG keeps: SOI; APP0 JFIF without a thumbnail (segment length 16), once; APP2 ICC_PROFILE (all its chunks, in
  order); APP14 Adobe (it changes how colour decodes) at its fixed size (segment length 14), once; DQT, DHT, DRI, every
  SOFn, each SOS with its entropy-coded data (restart markers inside it); EOI. Every other marker segment goes (APP1
  Exif and XMP, APP13, any other APPn, COM, DAC; a JFIF of another length, which carries a thumbnail; an Adobe of
  another length; a second JFIF or Adobe), as do fill bytes between segments and anything after EOI (Kevin, Nov 19).
- PNG keeps: IHDR, PLTE, tRNS, IDAT, IEND, and the colour chunks iCCP, sRGB, cICP, gAMA, cHRM, each copied whole with
  its CRC as it was. Every other chunk goes (tEXt, zTXt, iTXt, eXIf, tIME, pHYs, an animation's chunks and any unknown
  one), as does anything after IEND.
- The list holds for the whole file: between a JPEG's scans too (only its tables, frames, scans, restarts and the
  kept APPn), and nothing after JPEG EOI or PNG IEND: the clean cuts every byte after the end marker, and the door
  refuses a picture with any.
- The colour profile, the one kept block the page doesn't write itself, holds at most 64 KiB (65,536 bytes) as
  stored, one rule for the page and the door: a JPEG's ICC_PROFILE chunks together (their data after each chunk's
  14-byte header), a PNG's iCCP chunk data as it sits in the file. A profile is never unpacked to be measured. Above
  it the clean refuses (the picture couldn't be saved: it holds more than a picture and its colour profile) and the
  door refuses.
- Bytes the clean can't read through (not a JPEG or PNG, a block running past the end, no SOS or IDAT) are never
  stored or exported as they came: nothing is, and the person is told the picture couldn't be saved because it
  couldn't be read as a picture; a profile over the bound, that it holds more than a picture and its colour profile.
- The door (src-tauri/src/sbd.rs, its own code with the same list in src-tauri/src/picture_door.rs): a transaction whose
  statement names `media_files` or `thumbnails` and carries a blob, bound or written as an `x'…'` literal, that is a
  JPEG (`FF D8 FF`) or a PNG (its 8-byte signature), whatever the row's `mime` says, holding anything outside the list,
  or whose blocks can't be read through to EOI or IEND, is refused whole, nothing written. The door asks only what the
  bytes carry, not whether they make a whole picture. Other bytes, a PDF attachment or an issued call sheet, are kept
  as they are. A statement that names either table must be a `DELETE FROM`, a `CREATE TABLE` or `CREATE [UNIQUE]
  INDEX` (a migration's, never made from a SELECT or with AS), or the plain INSERT the door reads: `INSERT [OR IGNORE] INTO
  media_files|thumbnails [(columns)] VALUES (…)[, (…)]`, each value a parameter, a number, a string, an `x'…'` blob or
  NULL. Any other (UPDATE, REPLACE, INSERT OR REPLACE, WITH …, INSERT … SELECT, an upsert) is refused whole, since
  what it writes can't be read off it. The end-to-end tests' driver (memoryDriver.ts) refuses the same way.
- Pictures an older build stored stay as they are, since their SHA-256 is their name: they open as before, and Import
  project data (JSON) writes them back as they came through its own command, `sbd_import_tx_raw`, which has no
  keep-list door. Pictures brought in by Import project data are stored as they came (their hash is their name),
  each checked against its hash (6.27b round 3, Kevin Nov 18): a stored file, picture, PDF attachment or issued call
  sheet, whose bytes don't match its `sha256` is left out with its thumbnails, never stored under any name, and the
  rest of the project imports; the records that use it stay as they are and show it missing, as a removed picture or
  PDF does, and the import says how many were left out of how many, and where they were used. LUTs too (Kevin, Nov 18
  night 4): a `luts` row whose `cube` text doesn't match its `sha256` (SHA-256 of the text's UTF-8 bytes) is left out
  in the same pass, never stored under any name; a video that named it keeps its `lut` id, its Inspector says the LUT
  isn't in the project, it plays ungraded (its playback copy is the one with no LUT, never one made with that LUT; a
  still or a saved clip from it is refused, as they say which LUT they used), and the import counts it in a sentence
  of its own ("1 of 3 LUTs was damaged and left out.") with the frames that play that video among the places. A row
  the import can't read (no hash, a `cube` that isn't text) is left as it is, and the import refuses the file. Every
  door, the import's and the ordinary one (sbd.rs and the end-to-end tests' driver), refuses a `luts` write whose
  `cube` doesn't match its `sha256`, whole: a `luts` statement is a `DELETE FROM`, `INSERT [OR IGNORE] INTO luts
  (columns) VALUES (?, …)` naming `sha256` and `cube` with one `?` per column, or, at the ordinary door only, a
  migration's `CREATE TABLE` or `CREATE [UNIQUE] INDEX`; the import's door refuses a `CREATE`, and either door any
  other statement. Old pictures, an older project's JFIF thumbnail included, come in through the import's door, which
  checks hashes, not blocks. A thumbnail's bytes come in as they are; its `sha256` must name a picture row, which is
  checked. The import's door in sbd.rs
  (`sbd_import_tx_raw`) still refuses the whole transaction should a mismatched row ever reach it. The import's door
  takes only `DELETE FROM` and the plain INSERT (a `media_files` row with one `?` per column); any other statement that
  names either table refuses the import whole.

`media` record props, for a picture:

| Prop | Value | Notes |
|---|---|---|
| kind | `image` | `video` from schema 8 (below) |
| file | text | media_files.sha256 |
| mime, width, height, color_space | | As in media_files, so a view can lay out a frame without reading that table |
| source_name | text | The file's name, when the picture came from a file: `IMG_4012.JPG` |
| source_path | text | Where the original was: relative to the .sbd's folder when inside it (`refs/IMG_4012.JPG`, always with `/`), absolute otherwise. A pointer only; missing for a pasted picture |

Schema 3 also adds three record types: `note` (a note card on the board, 1.12), `character` (from script import, 1.17)
and `stroke` (one sketch stroke under its shot, 1.13). They need no table, but they come with the schema number: an
older app refuses a file at schema 3 ("Update Storiiboard"), so it never meets a record type it doesn't know.

## Schema v4: named versions (1.23)

A named version is a named point in History, not a copy (src/core/storage/versions.ts). Open version copies the
project, gives the copy a `file_id` of its own, restores the copy to that point (a `restore` group in the copy), and
opens it as a separate project, as Open backup does. The original is never changed. Its own `file_id` makes the copy a
twin of the project for its department copies: it updates them only after one question (D.6b's additions).

`versions`

| Column | Type | Notes |
|---|---|---|
| id, created_at, updated_at | | As every table |
| name | text | "Board sent to client"; up to 80 characters |
| note | text, null | |
| op_group_id | text | The last op group included (op_groups.id). Index `versions_by_group` |
| created_by | text | Who named it, as `ops.author` says who made an edit |

Versions are kept until someone deletes one (after a confirm). Naming, renaming and deleting a version aren't edits to
the project, so they're not in History and undo leaves them alone. Empty Trash leaves versions, though a version
opened later lacks what it deleted. Clean up old pictures keeps every picture a version's step shows (read as a
restore to it reads it: for each record changed since, the `before` of its first op after the step), until the version
is deleted.

How Open version makes its copy (src/app/openVersion.ts), so the original is never touched and a copy that fails
partway never looks finished:

1. A consistent copy of the open project is written through its own connection with VACUUM INTO, after the same
   on-disk check as a write, to a hidden draft beside it: `.<Project> (<version>) <8 hex digits>.sbd`.
2. The draft is opened on a connection of its own, given its `file_id` and restored to the version's step, then
   closed.
3. It's renamed to `<Project> (<version>).sbd` (`(<version> 2)` when that's taken; nothing is overwritten), and opened.
   A failure before the rename deletes the draft. Only drafts the app made this session can be renamed or deleted this
   way (src-tauri/src/sbd.rs).

The version's name in the file name loses what a file name can't hold (`/ \ : * ? " < > |`), and is shortened so the
file name, its journal and its lock file stay within 255 bytes, and on Windows the path and its journal's within
SQLite's 259 characters. The names of the backups the copy will need fit too, as they're written (`.partial` until
complete): a scheduled backup in `Backups/` beside it, and the copy made before a schema upgrade (room is left for a
two-digit schema), without which the upgrade refuses to run. A synced project's backups go to a folder on this
computer; their names fit, but that folder's path isn't checked.

## Schema v5: slate numbers (1.26)

A locked scene remembers every shot number it has given out (Kevin, Nov 4), so a number that has been on a slate is
never given out again, even after Empty Trash deletes the frame that had it (src/core/storage/slateNumbers.ts; the
rules in src/features/storyboard/board.ts).

`slate_numbers`

| Column | Type | Notes |
|---|---|---|
| id, created_at, updated_at | | As every table |
| scene_id | text | The scene that gave the number out. No reference to records: a scene Empty Trash deletes keeps its rows |
| number | text | The shot number as on the slate: `4C`. Unique with scene_id |
| shot_id | text | The shot it was slated with. No reference either: the shot may be gone for good |

- Only numbers given out while the scene is locked are kept. An unlocked scene's letters follow the board and close up,
  so boarding never leaves gaps. Locking a scene records the numbers its frames have then, and every number a frame
  gets there afterwards. Only live frames are recorded: a frame trashed while the scene was locked was recorded while
  it was live. One in the Trash that wasn't slated gives its letter up as the scene is locked (the Trash lists it as
  an unnumbered frame) and takes the next free one when it's restored, so boarding unlocked leaves no gaps.
- Every op group writes its rows in its own transaction, after its records: a frame added to a locked scene, a scene
  as it's locked, and anything undo, redo or a History restore writes. Nothing ever deletes or changes a row: not undo,
  not a restore, not Empty Trash. They're kept apart from the records for that reason: History stores whole records,
  so a list in a scene's props would go back with any undo of an older change to the scene.
- A locked scene's next free letter comes after the highest it has used (its frames, live or in the Trash, and its
  rows here), and skips every number a live frame on the board holds and every row, so 4C, made in a scene since
  renumbered 9 or deleted for good, is never made again in a locked scene 4. Frames in other scenes' Trash don't
  count: one slated has its row, and one never slated is numbered afresh when it's restored.
- Locking is when numbers go onto slates, so then no number may be on two:
  - a frame slated in this scene before (locked, unlocked and edited, locked again) takes back the number it had;
  - any other live frame keeps its number unless another shot was slated with it or a live frame elsewhere holds it
    (a new scene 4 boarded unlocked after the old one was deleted reads 4A, 4B again, which are on footage);
  - if any live frame needs a new letter, every live frame not slated before takes one, in board order after the
    scene's highest, so the board still reads in order; a frame in the Trash that clashes loses its number and takes
    one when it's restored. A lock that keeps every number writes only the lock. Undo takes the lock back with its new
    numbers.
  - A lock that re-letters frames says which, once it's saved: "Locked SC 04. To keep slate numbers unique, 4C is now
    4E." (Kevin, Nov 4, 1.28).
  - A frame in the Trash that gave its letter up takes the next free one when restored (approved, Nov 4).
- A frame restored from the Trash into a locked scene keeps its number only while no live frame holds it and no other
  shot was slated with it; otherwise it takes the next free letter. A frame moved back into a locked scene it was
  slated in takes back the number it had there, while it's free. A locked scene restored under a new number (its own was taken
  meanwhile) numbers its frames afresh in board order, skipping the same numbers, and stays locked.
- The migration replays the log, an op group at a time, to find every number a live shot had at the end of a group
  while its scene was locked, whether that shot is live now, in the Trash or only in History (made and then undone),
  with the shot it was slated with: where a v4 locked scene gave one number to two shots, the one of those holding it
  now, else the first. Frames a v4 lock left in the Trash with an unlocked board's number aren't counted, and neither
  is a frame that took a number only while the scene was unlocked.
  Frames an Empty Trash deleted before schema 5 can't be found, since it cleared their steps, and neither can which
  scene they were in or whether it was locked (a locked scene deleted whole leaves no lock behind). So after any
  Empty Trash before schema 5, `meta` gets `slate_numbers_unknown` = `true`, and the Empty Trash confirm says, while
  any scene is locked, that a locked scene could give one of those numbers out again.
- They're part of the file, so backups and Open version copies carry them. The JSON export (Phase 2) must carry them
  too.

## Schema v6: department status (polish 6)

Approved by Kevin, Nov 5. A shot kept `departments`, the departments it needed as on/off tags. Every department is
involved in every shot, so a shot now keeps how far each one has got with it: `department_status` (Storyboard props,
below; src/core/model/departmentStatus.ts). No table changes.

- The migration turns each department that was on into Priority (`{ "camera": { "priority": true } }`), each id once,
  text ids only, and takes `departments` off. Only shots: no other record ever had it. migrate() backs the file up
  first, as before every migration.
- The edit log is append-only and keeps the old lists. A point restored from before v6 (Restore to here, Open
  version) has `departments` again, and the app reads it as Priority; the next status edit on that shot takes the
  list off.
- Seen (automatic, when someone from a department opens a shot) is schema 7, below, and isn't an op.

## Schema v7: Seen (polish 6b)

Part of the department status Kevin approved Nov 5. Opening a frame marks it seen by the departments the person's
role on the project stands for (src/core/model/departmentStatus.ts, ROLE_DEPARTMENTS; src/core/storage/seen.ts).

`shot_seen`

| Column | Type | Notes |
|---|---|---|
| id, created_at, updated_at | | As every table |
| shot_id | text | The frame. No reference to records, like `slate_numbers` |
| department | text | A department id |
| seen_at | text | The first time; a later opening writes nothing |

- Unique on (`shot_id`, `department`).
- Seen is automatic, like a notification read: not an op, so undo, redo and Restore to here never touch it and
  History doesn't list it. A frame in the Trash keeps its rows; Empty Trash deletes them with the frame.
- One row per department, not per person, until the web brings people (Phase 9: Seen per team member).
- It's part of the file, so backups and Open version copies carry it.
- A first opening writes to the file, so a session of only looking can count as a change for the 5-minute backups
  (and a synced folder uploads it). It's bounded: once per frame and department, ever.

## Schema v16: scout photos' props, and build mode's (6.27)

Props only (Kevin Nov 16), ONE schema version for 6.27 (scout photos) and for the 6.6 build-mode milestones that
follow, with no table change and nothing rewritten (migration 016_scout_photos.ts: no statements). A file from before
opens with every row as it was; it is backed up first, as for every upgrade. The number is there so an older Storiiboard
refuses a file that may hold them rather than open it and drop them. No approval or issued call sheet reads any of them.

- A location's photo (a `media` record of kind `image` under its `location`: Location props, 3.3b), each optional,
  written once, in the same op as the photo's import, from what the photo file's EXIF said. One reader
  (src/core/model/scoutPhoto.ts, `photoTakenOf`): a value it can't read is the same as none.
  - `taken_at`: text, `YYYY-MM-DDTHH:mm:ss`, the wall-clock time the photo was taken as its camera wrote it
    (`DateTimeOriginal`, else `DateTime`), with no zone. Anything else, or a date or time that isn't one, reads as none.
  - `taken_offset`: text, `+02:00` or `-05:30` (up to 14 hours either way), the camera's offset from UTC at that time,
    only when the file said (`OffsetTimeOriginal`, or `OffsetTime` beside `DateTime`). Read only beside a `taken_at`.
  - `gps_latitude`, `gps_longitude`: numbers, degrees (−90 to 90, −180 to 180, WGS 84), where it was taken, every
    decimal the file gave kept (shown to 5: "41.88261, -87.62263"). Both or neither: one alone, or one out of range,
    reads as no place. 0, 0 (what a camera with no fix writes) is no place either: it is never written, and reads as
    none if a file holds it. A `taken_at` before 1970 reads as none too (a clock never set).
  - The EXIF is read on this computer (in the desktop app by Rust, src-tauri/src/exif.rs, from the bytes being
    imported: a JPEG's or a TIFF's today; its block is checked before it is parsed; a HEIC answers `heic` and a
    PNG or WebP `none`, so none of the four props is stored for them for now) and is never sent anywhere, logged
    or written back to any file. The stored picture (`media_files`,
    `thumbnails`) is drawn again from the photo's pixels, as every picture is, and cleaned (6.27b, "What a stored
    picture carries" above), so its bytes carry the picture's own data and its colour profile, nothing else: these
    four props are all that is kept of the EXIF.
  - A photo's place and time say where and when a shoot was scouted: History names these fields and never shows the two
    coordinates (as a location's own), and they count as contact details for what an assistant may read (Phase 7,
    decision 14).
  - Exports: the JSON export (Project data and Full archive) is the project itself, lossless by rule, so it DOES carry
    these four props on the photo's record, as it carries a location's address and coordinates; it is not an export for
    others. The CSV exports carry none of them. No PDF, PNG, deck or plan shows a location's photo today.
- `location`: `light_photo_id`, text, the id of the one photo of this location (a `media` record under it) that is its
  light reference, set by "Use this photo's place and time" on a photo that has a `taken_at` and taken off by Clear, each
  one op. Choosing another photo replaces it. Read through `lightReferenceOf`: an id that names nothing, another
  location's photo, a PDF or a link reads as none; a photo in the Trash, or one whose `taken_at` can't be read, is said
  as such and can't be drawn for. The same action puts the photo's place, where it has one, on the location exactly as
  pasted coordinates do (Schema v15: `latitude`, `longitude`, `map_moved`, `map_name` as the coordinates' text), in the
  same op, so one undo takes back both. The op itself looks nothing up and requests nothing; once the location has a
  place, its map fetches the tiles in view as it does for any pin (Location props, 4.9).
- `plan_item` of `kind` `sun`: `at_photo`, `true` when the sun path shows the sun at its location's light reference
  photo's time ("Show the sun at the photo's time"); stored only as `true` (off takes the prop off; anything else reads
  as off), one op. The reading (sunSources.ts, Schema v15's, what `get_plan` will return) gains one more source of the
  date and one of the place, each `photo`. Where the setup's frames give a location whose light reference is a live
  photo with a `taken_at`, and `at_photo` is `true`, the sun is drawn wholly from the photo, with or without a shoot day
  (it is the person's explicit choice, over the shoot day's date or the sun path's own):
  - the date and time of day are the photo's, and the reading carries `photoAt`, the sun at the instant it was taken;
  - the place is the photo's GPS (place source `photo`), else its location's (`location`), never another frame's;
  - the zone: the location's (typed `time_zone`, else looked up at its place) for the location's place, and for a GPS
    exactly equal to the location's own pin; for any other GPS, looked up offline at that point, keyed by the photo's id;
  - the instant is the photo's own when it has a `taken_offset`, said in that zone; else its `taken_at` read as that
    zone's wall clock. No zone yet: the photo's date is said as its camera wrote it, and nothing is drawn;
  - while the date is the photo's, the reading names no other days or places of the setup.
  With `at_photo` off, no light reference, a photo in the Trash, an unreadable time, or neither a GPS nor a place on
  its location, the reading is exactly Schema v15's.

Added to this version by later 6.6 milestones:

- (none yet)

## Schema v15: 6.5 canvas polish's props (6.5.5)

Props and one record type only (Kevin Nov 16: "New props go in one schema version"): one schema version for every new
prop the 6.5 canvas polish milestones write, with no table change and nothing rewritten (migration 015_canvas_polish.ts:
no statements). A file from before opens with every row as it was; it is backed up first, as for every upgrade. The
number is there so an older Storiiboard refuses a file that may hold them rather than open it and drop them. No approval
or issued call sheet reads any of them.

- `plan_item` of `kind` `sun` (6.5.5, quick sun), each optional, typed or pasted in the sun path's settings, each set or
  taken off in one op:
  - `own_latitude`, `own_longitude`: numbers, degrees (−90 to 90, −180 to 180), the sun path's own place, every decimal
    pasted kept (shown "41.8826, -87.6226"). Both or neither: one alone, or one out of range, reads as no own place.
  - `own_date`: text, YYYY-MM-DD, its own date; anything else reads as none.
  - The reading (src/core/model/sunSources.ts, the one reader for the plan, the Selection tile, the compass and the
    exports, and what the MCP's `get_plan` will return): the place is the frames' location's when one has a place on the
    map, else its own; the date is the frames' shoot day's when one has a date, else its own; the zone is the location's
    `time_zone` where the place is the location's (else the one looked up from its place), and for its own place the one
    looked up from its coordinates, offline (tzf-rs on the desktop; the browser build's stand-in is this computer's
    zone). Each says where it came from. The setup's own rule (Schema v14's `sun`) is kept as it is: when it finds a day
    and a place together, those are drawn; only when it finds neither together do the setup's day and place count one at
    a time, then the own values. A sun path with no own values reads exactly as before. Copies keep them as every prop.
- `settings_preset` (record type, for 6.5.8): a named set of canvas settings under the project, props `name` (text) and
  `settings` (an object). A record's `type` is plain text with no CHECK (Schema v2's records), so the type needs only its
  line in RECORD_TYPES (src/core/model/record.ts), added in 6.5.5 with no UI; it goes out and back through the JSON
  export as any record. Its fields are described below, under Settings presets (6.5.8).
- Not a new prop: a location's place set by pasted coordinates (6.5.5, the Locations tile's Coordinates field) writes the
  props a moved pin writes (Location props: `latitude`, `longitude`, `map_moved`), plus `map_name` as the coordinates
  ("41.8826, -87.6226") for a location with no place yet (a place on the map always has a name; one already placed keeps
  its own). The address stays as typed; nothing is looked up.

Added to this version by later 6.5 milestones:

- Heights for the 3D set (6.5.6), each optional, in metres (a number above 0; absent, or anything else, reads as not
  set), typed in the Selection tile as a length in either unit and stored in metres, each set or taken off (an emptied
  field) in one op. They draw nothing on the plan and print nothing: they are data that the MCP's `get_plan` and Phase
  10's 3D set read, through src/core/model/planHeights.ts (`roomHeights`, `openingHeights`, `planHeights`).
  - `plan` of `kind` `room`: `ceiling_height_m`, floor to ceiling. Refused when not above 0, or under a window's sill
    or top or a door's `height_m` anywhere the room is that opening's room (its own walls, and walls a scene set there
    keeps in its blocking or in one setup's own plan).
  - `plan_item` of `kind` `window`: `sill_height_m`, floor to the bottom of the glass, and `top_height_m`, floor to its
    top. Refused when not above 0, a top not above the sill, or either above the ceiling of the window's room (its
    wall's room, or for a wall in one setup's only plan, the scene's room) while one is set.
  - A window's height (round 2): with both `sill_height_m` and `top_height_m` set and the top above the sill, it IS
    top − sill, for every reader: the Selection tile's Height (shown, not typed), the label on the plan and the legend,
    `get_plan` and the 3D set (`openingHeights`). Its `height_m` (Schema v14) stays in the file untouched and is read
    again once the sill or the top is cleared. The 3D set reads the sill and the top where both are set; else
    `height_m`.
  - A door's height is its `height_m` (Schema v14, 6.2b), the prop doors already carry, labelled on the plan and listed
    in the legend when set (decision 11): no second prop was made. Typed above its room's ceiling, it is refused.
  - The checks are on edits. The file can still hold a value past them (an undo, History's Put back, an import): readers
    read it as stored, and the Selection tile shows it with the line saying what's wrong.
- Not a new prop: sun through the windows (6.5.6, src/core/model/windowSun.ts) is worked out, never stored. For each
  window in a view, which side of its wall is outside (a ray from its middle along each of the wall's normals, counting
  the other walls shown that it crosses, each taken whole: a side crossing none is outside; both crossing walls, the
  one side with an even count is outside, both odd is an inside wall, both even can't be told), the way it
  faces as a compass bearing through the room's north, and from the view's sun path's reading (sunSources.ts) the
  stretches of that date, minute by minute, when the sun is up and within 90° of its outward direction, rounded to 5
  minutes in the place's zone (`WindowSunOf`, what `get_plan` will return). Buildings and trees outside aren't known.
- Not a new prop, a new form of one: a sticky note's `color` (`board_item` of `kind` `sticky`, 5.1a) may be any
  `#RRGGBB` from 6.5.7a, not only one of its six swatches, and the sticky is drawn in it; its words, which have no colour
  of their own, in ink or paper, whichever has the higher contrast on it. A build before 6.5.7a reads a colour outside
  the six as the first swatch (yellow) and draws it so; nothing breaks. A copy that build makes of it (Paste, Duplicate)
  is written with that first swatch, not the custom colour; the original keeps its stored colour until its colour is
  changed in that build. The board's dot grid and its snap (6.5.7a) are this computer's view
  (`storiiboard.boardGrid`), never in the file.
- A board picture's crop and border (6.5.7b), optional props on a `board_item` of `kind` `picture` (read through
  src/features/moodboards/items.ts: `cropOf`, `itemFields`). The stored picture, its previews and the recorded original
  are never changed; a build before 6.5.7b ignores these props and draws the whole picture stretched to the box.
  - `crop`: the kept part, as fractions of the picture, `{ "x", "y", "width", "height" }`, each a number, x and y from 0,
    width and height at least 0.01 (1% of the picture), x + width and y + height at most 1 (six decimals written).
    Absent means the whole picture, and the whole picture is written as no `crop`. Anything else (a missing number, a
    part past the picture's edge, less than 1% either way) reads as uncropped. The item's own `x`, `y`, `width` and
    `height` are the kept part's box: the kept part alone is drawn in it, at the size the whole picture has on the board
    (width / crop.width by height / crop.height), and a deck's PDF embeds that part alone. A
    crop (Ctrl, or ⌘ on a Mac, + a handle; the four crop fields) writes the box and `crop` in one update; Reset crop
    writes the uncropped picture's box (the part that showed stays where it was) and unsets `crop`. A resize keeps
    `crop` as it is.
  - `border`: `true` draws a border; anything else, or absent, none.
  - `border_color`: `#RRGGBB`; absent (or anything else) is the board's ink, which the Dark view draws light. The
    colour control's Default takes it off.
  - `border_width`: board units, 1 to 40 (a number outside is held to the nearer end; absent or not a number, 2). The
    border is drawn on the box's edge, inside it (at most half the box's short side), so the item's size never changes.
  - Copies (Paste, Duplicate, a duplicated page) keep all four. No action replaces a board picture's file with another,
    so nothing here is dropped by one.
- A board picture's credit (Kevin, Dec 12), an optional prop on a `board_item` of `kind` `picture` (read through
  src/features/moodboards/items.ts, `cleanCredit`): `credit`, the words a person types or pastes to say whose picture it
  is ("Photo by Robin Vale on Unsplash"). Plain text on one line, at most 200 characters (code points): line ends, tabs
  and other control characters are written as spaces, runs of spaces as one, none at the ends. Absent means none, and an
  emptied credit is taken off the record. It reads by the same rules (a longer one is cut at 200; anything but a string is
  none), is never read as a link or as markup, and is drawn small inside the picture's box, at its lower right, on the
  board, in Present and in a deck's PDF and PNG. A crop, a border and a resize leave it as it is. Copies (Paste,
  Duplicate, a duplicated page) keep it, and a department's copy carries it as any typed text (the copy's window names
  one that holds a phone number or an email). A build before it keeps the prop and doesn't show it.
- Settings presets (6.5.8): `settings_preset` records, each directly under the project (`parent_id` the project's id),
  in the order made (`sort_key`). Made from Settings (the header's Save preset…, the Presets tab), never by anything
  else; created, renamed, replaced and deleted through ops, so each is a step in History and ⌘Z takes it back. Applying
  one changes only the settings of the computer it is applied on, never the file, except that the settings from before
  are first kept as a preset named "Before [name]" (one already called that is replaced; naming below), in an op group
  of its own. The one list of what a preset holds is `PRESET_FIELDS` in
  src/core/model/settingsPreset.ts.
  - `name`: text, cleaned as a profile's name is (`cleanProfileText`: trimmed, no control or direction-override
    characters), at most 60 characters. Names are unique within the project as a person reads them (case aside):
    saving under a name a preset has asks "Replace [name]?" and updates that record.
  - `settings`: an object holding only these fields, each in the form its own reader (src/core/storage/settings.ts)
    accepts, written in this order:
    - `theme`: `project`, `system`, `light` or `dark`; `themeChosen`: true or false (applying a theme always chooses it).
    - `canvasViews`: `{ "plan", "board" }`, each `paper` or `dark` (6.5.1; `canvasViewsOf`).
    - `boardGrid`: `{ "boardGrid", "boardGridSnap" }`, each true or false (6.5.7a; `boardGridOf`).
    - `customWorkspaces`: the person's own workspaces (3.6d), at most 50, each `{ "id", "name", "layout", "order",
      "saved" }`: an id `custom-` and a UUID, a cleaned name, its tiles' numbering, and what the person sees, as the
      shell's layout JSON: `layout` is the workspace's CURRENT layout in this computer's layout store (else the one it
      was made from), and `saved` (optional, cleaned by the same rules and bounds) its saved layout where that differs
      from the current one, so an arrangement never saved with Save layout travels too and still shows as unsaved.
      Applying puts both back (current, and saved where given, else saved = current; that workspace's layout undo
      cleared), only for the workspaces whose current or saved layout differs from the computer's: an unchanged one
      keeps its layouts and its layout undo. It adds the ones the computer lacks and removes the ones the preset lacks,
      with their layouts (they are in the "Before" preset). A workspace kept keeps the layout it was made from on that
      computer, for Reset to default. Built-in and department workspaces' layouts are never in a preset and never
      touched by one.
    - `departmentWorkspaces`: department ids, in the call sheet's order.
    - `planLayers`: null while the layers follow the person's department, else each layer row's
      `{ "show": "shown" | "dimmed" | "hidden", "locked": true | false }` (6.8). Only the rows this version knows are
      written into a preset, and only those are read from one; a row a newer version keeps in a computer's own
      settings stays there as stored.
    - `pdfScenePalettes`: true or false.
  - Never in one: language, week start, every unit, paper, the directions app, backups, trackpad mode, the profile,
    who the person is or their role in a project, company profiles, keys, Online services and this computer's
    bookkeeping (`NEVER_IN_PRESET`). A preset holds no name, initials, role, person id, path or company detail.
  - Read as untrusted input (it comes from other people with the project), bounded and cleaned before anything is
    shown or written (`presetSettingsOf`, `cleanLayout`):
    - A preset can be up to 512 KB: the whole `settings` value over 512 KB as JSON, or not writable as JSON at all, is
      unreadable; the Apply window says
      "This preset is too large to read" and nothing applies.
    - A layout is rebuilt, never passed through: only each node's known keys (a stack's `kind`, `id`, `tiles`,
      `active`; a split's `kind`, `id`, `direction`, `children`, `sizes`; the layout's `root` and `maximized`), at
      most 16 deep, 64 stacks and 200 tiles in all, each tile once, only tiles this version knows, `maximized` null or
      a stack's id in it, each array's length checked before it is walked.
    - A field this version doesn't know is skipped and named. A field ANY part of which it can't read is left exactly
      as it is on the computer and named under "Left as they are", never defaulted or emptied: `theme` outside its
      four values; `canvasViews` with a view other than `paper` or `dark`, a key missing or one more; `boardGrid` with
      a value that isn't true or false, or another key; `customWorkspaces` if any one workspace can't be read or laid
      out (a newer version's tile, say), so applying never deletes someone's workspaces for it;
      `departmentWorkspaces` with a department this version doesn't have; `planLayers` with a known row that isn't a
      whole `{ show, locked }`; `themeChosen` or `pdfScenePalettes` that isn't true or false. Missing fields change
      nothing.
  - The "Before" preset's name: the Before words with the preset's name, cut so the whole fits 60 characters. Where
    cutting makes two presets' Befores the same, they share it in the order made ("… 2", "… 3", still 60 at most), and
    a number is added where it would be the preset's own name, so applying never overwrites the preset applied or
    another preset's Before. Fixed when made, in the app's language then.
  - Deleting one is a trash op (`trashed_at`, `trashed_by`): undo or History brings it back. A preset is never content:
    the Trash tile doesn't list it, Empty Trash neither counts nor deletes it (it isn't among the kinds people delete to
    the Trash), and no view, count, check, CSV or export but the lossless project JSON reads it. So a trashed preset
    stays in the file (a few kilobytes at most), where undo and History can still bring it back.

## Schema v14: Phase 6's props (6.1)

Props only (docs/PHASE6_DECISIONS.md 16, approved by Kevin Nov 13): one schema version for everything Phase 6 writes,
with no table change, no new record type (`setup`, `plan` and `plan_item` exist) and nothing rewritten. A file from
before opens with every row as it was; it is backed up first, as for every upgrade. The number is there so an older
Storiiboard refuses a file that may hold plans rather than open it and lose them. No approval or issued call sheet
changes with it: neither the scene approvals' fingerprints nor the call sheet's recipes read any prop below yet. 3.6b's
approval rule hashes every prop of a scene and its frames, so it leaves out a frame's `lens_id` and `setup_id` and a
scene's `room_id` by name: setting one alone keeps a sign-off given under that rule current. A frame's `lens_mm`
still counts under every rule.

Units, always, whatever the screen shows: lengths in metres, angles in degrees, focal lengths and sensor sizes in mm.
Each prop says the milestone that starts writing it; after 6.1 only those marked 6.0 and 6.1 are written. A missing or
unreadable value reads as not set, as every prop does.

- `setup` (6.0): `name`, text, '' for none (see Setups).
- `shot`:
  - `lens_id` (6.1): the `gear_item` lens picked for the frame. `lens_mm` stays the focal length used, and must sit in
    the lens's range: a prime sets it, a zoom keeps it when inside the range, else takes the nearer end. An id naming a
    lens in the Trash, an item that isn't a lens, or nothing reads as no lens picked, squeeze 1; the frame keeps the id,
    so a restore brings it back. Nothing else reads it in 6.1: exports, the shot list, checks and approvals still read
    only `lens_mm`.
- `gear_item` (each still counts as gear in day lists, checks and totals):
  - `kind` (6.1): `camera_body` or `lens`; absent (or anything else) for all other gear, so every older item is gear.
    Changing it keeps every other prop.
  - A body's `sensor_width_mm` and `sensor_height_mm` (6.1): the recording mode's sensor area, mm, above 0 and up to
    100; `sensor_mode` (6.1): the mode's name as text ("4.3K LF 16:9"; the phones entry stores
    "Focal lengths as full-frame equivalents" and shows it in the app's language); `camera_letter` (6.1): "A" to "Z",
    unique among the project's live bodies, the first body by letter being the project's default body;
    `focal_equivalent` (6.1): true when the body's focal lengths are full-frame equivalents (the phones entry, 36 × 24
    mm). Picking from the table of camera modes (src/core/model/sensorModes.ts) fills the name, width and height, which
    stay editable.
  - A lens's `focal_min_mm` and `focal_max_mm` (6.1): mm, above 0 and up to 2000, min ≤ max, equal for a prime (only one
    of them reads as a prime of that length); `squeeze` (6.1): 1 to 2.5, 1 when absent.
  - A light's `watts` (6.5): a number, the light's power, above 0 up to 100 000, on any item (set in the Gear tile's
    Watts field, to a tenth; emptied, it is taken off). A light on a plan with no `watts` of its own reads it live.
- `scene`: `room_id` (6.2): the `plan` of kind `room` the scene is set in. One reader (`sceneRoomId` in
  src/core/model/plan.ts): an id naming a room in the Trash, a plan that isn't a room, or nothing reads as no room; the
  scene keeps the id, so a restore brings the room back to it. Trashing a scene leaves its room alone (other scenes
  may be set in it).
- `plan` (6.2): `kind`: `room` (under the project), `blocking` (under its scene) or `setup` (under its setup); `name`,
  text; `location_id`: a room's `location`. Each is made the first time something needs it, never ahead. 6.2a writes
  rooms only: "Start the room" makes one named after the scene's location (else the scene's name, else its slate label)
  with that `location_id`, and sets the scene's `room_id`, in one step. A setup's plan shows, back to front, the room's
  items, then the scene's blocking's, then the setup's own; a scene with no setup shows its room and blocking.
  6.2b: a room is shared. "New room" makes one as above (whether or not the scene had a room); "Use a room already
  drawn" sets the scene's `room_id` to a live room, in one step, leaving the room it had as it was. "Make a separate
  copy" (only for a room another live scene uses) writes, in one step, a new room with every prop of the old one but
  `name` ("<name> (SC 04)", never in the screen's language: an earlier copy's " (SC 02)" is replaced, not added to,
  and an unnamed room's copy stays unnamed), a copy of every live item in it (new ids, every prop kept, `copied_from`
  added; a door's or window's `wall_id` points to the copied wall), and the scene's `room_id` set to the copy; every
  item the scene had put in the room's walls at its own level (its blocking, any setup's only, setups in the Trash
  too; items in the Trash too, and items of a kind a later version writes that carry a `wall_id`) gets the copied
  walls' ids as its `wall_id` in the same step. "Delete room" (only for a room no other live scene uses) trashes the
  room and its live items in one step; the scene keeps its `room_id`, which reads as no room. Restoring the room brings
  back its items trashed with it and, for each wall, every item trashed with that wall whatever plan it sits in. A room
  no live scene uses can be deleted from the chooser the same way. "Use another room…", "New room" for a scene that had
  one, and "Delete room" also trash, in the same step, the live items the scene had put in its old room's walls at its
  own level (no view would show them, yet they would still hold those walls in every other scene); those in the Trash
  already stay as they are, and other scenes' own items are never touched; undo brings them back.
  "Start from another setup" copies a setup's live items into another setup's plan (made then, if it has none) in one
  step, `copied_from` added to each, only while that setup has no items of its own; nothing links the two afterwards.
  "This setup only" moves (a `move` op) an item from the room or the scene's blocking into the setup's plan (made then,
  if needed), and back to the level its kind belongs to (the scene's room as it is then, for walls, doors, windows and
  set pieces; the blocking, made then if needed, for marks and paths); a wall takes the doors and windows that sit in
  the same plan as it. A door or window in a wall that is the setup's only stays with that wall. A wall other places'
  own doors or windows sit in (another scene's, this scene's blocking or another of its setups) is not made one setup's
  only (6.2b second review): it would take them out of every other view.
- `plan_item`: an item's level is the plan it sits in.
  - Geometry reuses `board_item`'s names (see Boards), in metres instead of world units: `x` and `y` (the top left
    corner before rotation), `width` and `height`, `rotation` (degrees clockwise round the centre, 0 up to 360); z order
    is the sibling order of `sort_key`, as on a board; a path or connector's ends are `from` and `to`, as a
    `connector`'s. `board_item` has no lock of its own, so a locked item (an underlay) is `locked`: true (6.8 and 6.9),
    the one geometry name that is new.
  - A `wall` (6.2a) is one straight segment stored as a rotated box: `width` its length (above 0; under 1 cm reads as
    1 cm), `height` its thickness (0.1 m when missing or not above 0), `rotation` its direction from its start to its
    end; its start and end are its middle line's ends. `height_m`: its real height, kept, not drawn; absent when not
    set. `name`: text, absent for none. A wall has no `points`. A run drawn point to point is one wall a segment, all
    in one step.
  - A `door` or `window` (6.2b) has no `x`, `y`, `width`, `height` or `rotation`: its place is worked out from its
    wall each time, so it moves, turns and stretches with it. `wall_id`: the `wall` it sits in (an opening whose wall
    is missing, in the Trash or not shown in a view isn't shown there). `along_m`: metres from the wall's start (its
    middle line's start) to the opening's middle, 0 or more (missing or negative: not read, kept unseen). `width_m`:
    metres (missing or not above 0 reads as 0.9 for a door, 1.2 for a window). A door's `hinge` (6.2b): `start` or
    `end`, the end of the opening, nearer the wall's start or its end, that its leaf turns on (anything else reads as
    `start`); `swing` (6.2b): `left` or `right`, the side of the wall it opens to, seen going from the wall's start to
    its end (anything else reads as `left`). Written with `hinge: "start"` and `swing: "left"`; a window has neither.
    `height_m` and `name` as a wall's. An opening is kept inside its wall (half its width from each end) and clear of
    the wall's other openings that share a view with it (those in the wall's plan and in the plans the view shows); a
    wall is never made shorter, from either end and in any view, than every live opening in it needs, whatever plan it
    sits in (6.2b second review). An opening that arrives past its wall's end otherwise (an import, a History
    put-back) is read inside the wall (no wider than it, half its width from each end), never rewritten and never
    dropped; a name, hinge, swing or height edit leaves its `along_m` and `width_m` as stored. A wall resized from its
    start keeps its openings where they are in the room: each one's `along_m` changes by as much as the start moved
    along the wall's new direction, in the same step, never below 0. Dragged onto another wall, an opening is fitted at
    its stored `width_m`. It sits in its wall's plan when put in; dragged onto another wall, a setup's own opening stays in
    that setup's plan, and one at the room's level dragged onto a wall that is one setup's only moves into that setup's
    plan with it. Trashing a wall trashes its openings in the same step, and restoring the wall brings those back.
  - `copied_from` (6.2b review): the item this one was copied from when a setup or a room was copied; never read except
    by History. A paste or a Duplicate never writes it. An item copied from a setup's own plan is pasted into the setup
    shown (its plan made in the same step if it has none), never into the room; with no setup shown it is left out.
  - An `icon` (6.3) is one of the library's plan icons placed on a plan. `icon`: the icon's id, its kit folder and file
    name without `.svg` (`set-art/sofa`, `grip/c-stand`); text, not empty. Its box as a wall's: `x` and `y` its top
    left corner before rotation, `width` across and `height` its depth (both above 0; under 1 cm reads as 1 cm),
    `rotation` round its middle; written at the library's default size for the icon (src/features/birdseye/plan/
    iconSizes.ts: a sofa 2.0 × 0.9 m) and changed freely afterwards. A footprint's default is its real width by depth;
    a symbol's (6.6 review: the cameras but the dolly track, slider and jib; every light; the C-stand, combo stand,
    sandbag and apple box; every cast and sound icon; first aid, hazard, snap point, north and the sun path) is its
    longer side, the other in its drawing's own proportions, to the centimetre (a C-stand 0.90 × 0.71 m), so it is never
    drawn stretched. Items already in a file keep the size they were placed at. `height_m` (its real height, kept, not drawn) and
    `name` as a wall's; a zone draws its `name` inside its outline and a note as its text. Its level (decision 2) comes
    from its icon's group, the part of the id before the `/`: a `set-art` icon (a set piece) is placed in the scene's
    room, so every scene and setup set in the room shows it; a `cast` one in the scene's blocking; any other in the
    setup's own plan, made in the same step when the setup has none. Its layer (6.8) is that group too, worked out,
    never stored. "This setup only" moves a set piece into the setup's plan and back to the room. An `icon` whose id
    this version's library doesn't have is shown as a plain outline with a "?" and kept exactly as it is; one with no
    `icon`, place or size isn't read and is kept unseen. A set piece is an `icon`, never a kind of its own.
  - `kind` (6.2 and 6.3): `wall`, `door`, `window`, `icon`, `camera`, `light`, `flag`, `diffusion`, `mark`, `path`,
    `north`, `sun`, `underlay` or `measure`. An item whose `kind` this version doesn't know is kept and not shown.
  - Reach and size (6.3 review): a wall's, icon's, camera's, light's, flag's or diffusion frame's (6.5), north's,
    sun path's (6.6) or mark's (6.7) `x` and `y`
    are read only within 10 000 m (10 km) of the plan's origin either way, and its `width` and `height` (a wall's
    length and thickness) only up to 1 000 m (1 km); a door's or window's `along_m` only up to 10 000 m and its
    `width_m` up to 1 000 m (src/core/model/plan.ts, `PLAN_REACH` and `PLAN_MAX_SIZE`). Past them (an import's 1e308)
    the item isn't read and is kept unseen, as one with no size is, so the canvas never works in endless units. The
    app never writes past them (third review round): a typed field, a nudge, a drag or resize, a paste, a run of walls
    or a placement that would leave a wall, door, window, icon, camera, light, flag, diffusion frame, north, sun path,
    mark, underlay or measure (6.9) past them is
    refused whole and writes nothing (one check, `unreadableAfter` in src/core/ops/planEdits.ts); a
    typed field says it isn't a length.
  - `points` (6.2 and 6.3): a path's points (never a wall's), each `{ "x", "y" }` in metres. `height_m` (6.2 and 6.3):
    metres. `name` (6.2 and 6.3): text. `wall_id`, `along_m` and
    `width_m` (6.2b): a door or window in its wall, its distance along it and its width, metres; `hinge` and `swing`
    (6.2b): a door's (above).
  - A `camera` (6.4) is a camera placed on a setup's own plan (never the room's or the blocking's). `icon`: the camera
    icon it was placed as (`camera/camera`, `camera/sticks`, `camera/dolly-track`, `camera/slider`,
    `camera/jib-crane`, `camera/gimbal`, `camera/handheld`, `camera/steadicam`, `camera/drone`; missing reads as
    `camera/camera`; `camera/field-of-view` is the cone's picture, never placed). Its box as an icon's, at the library's
    size for its icon (a camera 0.35 × 0.4 m, a dolly track 1.0 × 3.0 m); `rotation` is where it points, 0 up the plan
    (−y), clockwise. `height_m` and `name` as an icon's. `body_id`: the `gear_item` body it is; absent, or naming no live
    body of the project, reads as the project's default body, live. `shot_ids`: the frames shot from it, ids of `shot`
    records; only live frames of its own setup (as `setup_id` reads) count, and a frame counts only for the first live
    camera of the setup, in plan order, that lists it; any other id is kept and read as not linked. Linking a frame to
    a camera takes it out of every other camera of the setup that lists it, in the same step; the list is absent when
    empty. `shown_shot_id`: the linked frame whose lens the cone draws; absent or not linked, the first linked frame in
    board order; taken off when that frame is unlinked. `lens_mm` (above 0) and `lens_id` (a `gear_item` lens): a lens
    typed or picked on the camera, only meaningful while it has no linked frame; kept once a frame is linked, so the
    lens check can compare them. `on_side`: `true` when turned for vertical shooting (absent otherwise), which turns the
    de-squeezed area: its width and height swap. `gear_id` is not written (6.4 uses `body_id`). Its field of view is
    worked out, never stored: the shown frame's `lens_mm` and its picked lens's `squeeze` (else the camera's own typed
    lens), the body's mode area de-squeezed along its width (width × squeeze, by height), then turned when `on_side`,
    the project's `aspect_ratio` fitted inside it, 2 × atan(width / (2 × focal length)). The squeeze comes before the
    turn because a lens squeezes along the sensor's recording width, which turns with the camera. A shown frame's
    `height` (3.18's choice) is shown in place of the camera's `height_m`, read live, never copied. Nothing about a
    camera changes a frame's props, so approvals and issued call sheets are untouched. A copy of a camera ("Start from
    another setup", "Make a separate copy", paste, duplicate) never carries `shot_ids` or `shown_shot_id`. The lens
    check (src/core/checks/planLens.ts): a live camera with a typed `lens_mm` and a linked frame whose `lens_mm`
    differs; "Use the frame's lens" takes `lens_mm` and `lens_id` off the camera in one step.
  - A light's `beam_deg` (6.5: degrees) and `watts` (6.5).
  - A `light` (6.5) is a light placed on a setup's own plan. `icon`: the light it was placed as (`lighting/fresnel`,
    `led-panel`, `tube`, `cob-softbox`, `hmi-par`, `china-ball`, `practical`, `spacelight`, `rgb-gel`,
    `window-light`; missing reads as `lighting/fresnel`; `lighting/beam-cone` is the beam's picture, never placed). Its
    box as an icon's, at the library's size for its icon (a fresnel 0.31 × 0.4 m, a tube 1.2 × 0.18 m); `rotation` turns
    its icon, clockwise from upright, and the beam follows the icon's own facing (6.5 review): it leaves the side the
    icon's drawing shines from, so its direction is `rotation` plus the icon's facing (src/core/model/planLight.ts
    `BEAM_FACING`: fresnel, led-panel, tube and cob-softbox 0°, up the plan at rotation 0; hmi-par and rgb-gel 90°, to
    the right; window-light 180°, down; china-ball, practical and spacelight shine all round). Nothing is stored for
    the facing. `height_m` and `name` as an icon's. `beam_deg`: its beam
    angle, above 0 up to 360, 360 meaning all round; absent (or out of range) reads as its icon's own (fresnel 40,
    led-panel 100, tube 120, cob-softbox 90, hmi-par 30, rgb-gel 60, window-light 90; china-ball, practical and
    spacelight 360), never written at placement. `watts`: typed on the light, above 0 up to 100 000; absent, the
    light's wattage is its gear item's `watts`, read live, never copied; neither: unknown. The beam is drawn 4 m long
    (a constant), never stored.
  - A `flag` (6.5: `grip/flag`, `grip/floppy`, `grip/neg-fill`; missing `icon` reads as `grip/flag`) or `diffusion`
    (`grip/diffusion-4x4`, `grip/bounce`, `grip/overhead-8x8`; missing reads as `grip/diffusion-4x4`) is a frame on a
    setup's own plan, its box as an icon's. Seen from above a standing frame is a line: `width` the frame's width,
    `height` (its depth) 0.05 m; the overhead lies flat, `width` by `height` its two sides. The Size choice writes the
    names crews use in metres (2×3: 0.91 wide standing, 0.91 × 0.61 flat; 4×4 1.22, 6×6 1.83, 8×8 2.44, 12×12 3.66,
    20×20 6.10 m) about its middle, one step; a typed width stays as typed. `height_m` and `name` as an icon's.
  - `gear_id` (6.5): on a `light`, `flag` or `diffusion`, the `gear_item` it is (any of the project's). Absent, or
    naming a gear item in the Trash or nothing, reads as none; the id stays, so a restore brings the link back. The
    gear check (src/core/checks/gearOnDay.ts) reads it: such an item on a setup's own plan, in a setup with a "Need to
    shoot" frame in a live shoot day, needs its gear item on that day's `gear_ids`, as a frame's `gear_ids` do; the
    finding has no frame and names the setup. The check reads a setup's own plan only: a light, flag or frame with a
    `gear_id` in a room's plan (possible only by an import; the app places them in a setup's) counts in the legend but
    not in the check. Copies (a setup started from another, a paste, a duplicate, a separate copy) keep `gear_id`,
    `watts` and `beam_deg`.
  - `stop_at_walls` (6.18): on a `camera` or a `light`, whether its cone or beam ends at the room's walls. Written
    only as `false` (a wild wall, flown out for the shot: the cone or beam is drawn whole, as before 6.18); turning it
    back on takes the prop off. Absent, or any value but `false`, reads as on, so a file from before 6.18 opens
    unchanged and its cones and beams are cut. No schema version change and no migration (decision 16: props only).
    A camera's later positions (6.7) follow their camera's. Copies (a setup started from another, a paste, a
    duplicate, a separate copy) keep it. What blocks is worked out, never stored (src/core/model/planSightlines.ts):
    each wall of the room shown as its solid (its length by its thickness), split where a door or window makes a gap
    for its whole width; nothing else blocks (set pieces, flags, diffusion, marks, cameras, lights, the underlay).
  - Drawing order (6.5): walls, then doors and windows, then icons, then flags and diffusion, then lights, then
    cameras, whatever the front-to-back order: the plan items' order (`sort_key`) decides only within a kind, so a
    light, a flag or a camera always draws above the set pieces. North (6.6) draws with the icons, after them; marks
    (6.7) after north, under the flags, lights and cameras; sun paths last, above the cameras. Underlays (6.9) first,
    under everything; measures (6.9) above the cameras, under the sun paths.
  - A flag's or diffusion frame's label (6.5 review), everywhere it is named (the legend, History, the Trash, the
    Selection tile, aloud), is its kind and size, never the icon it was placed as: "Diffusion · 8×8", "Flag · 2×3",
    or the typed width in the unit shown when it matches no size ("Bounce · 1.50 m"). Words only: nothing is stored.
  - Heights (decision 11, 6.5 review): a wall's, door's or window's `height_m`, when set, is drawn as a label (a
    wall's at its middle) and listed first in the legend, under "Room", one line per height with a count.
  - The sun item's `time` (6.6): its time of day, "HH:mm". A room's north is its `north` item's `rotation`, not a prop
    of the plan.
  - A `north` (6.6) is the room's north, in the room's plan (never a scene's or a setup's: "This setup only" leaves it
    where it is), so every scene and setup set in the room shares it. `icon` `production/north` (missing reads so),
    its box as an icon's (placed 0.28 × 0.6 m, its arrow's proportions). Its `rotation` IS the room's north, clockwise as every rotation: 0
    means north is up the plan (−y), 90 that it points right; its place only says where its arrow is drawn. One per
    room: the app never writes a second (placing one where the room has one selects it; a paste leaves a second out);
    a file with more reads the first live one in plan order (`sort_key`), and says of the others, selected, that they
    aren't used. A room with none has no north. A room's separate copy copies it. It goes to the Trash as any item,
    and comes back only into a room with no live north (6.6 review): the Trash refuses it while the room has one, so a
    restore never makes a second north nor turns the room's; undo walks back a north placed since first. "This setup
    only" off moves a north out of a setup's plan (only an import puts one there) only into a room with none, and only
    one. Its layer (6.8) is the set's (art), with the room's walls, though the Library lists its icon with
    production's.
  - A `sun` (6.6) is a sun path, in a setup's own plan. `icon` `lighting/sun-path` (missing reads so), its box as an
    icon's (placed 0.8 × 0.8 m); its position is the middle of its drawing, and its `rotation` is never used (written
    0; the handles never turn it). `time`: written "12:00" when placed; missing or not a 24-hour "HH:mm" reads as
    12:00. What it draws is read live, never stored (src/core/model/planSun.ts, sunPath.ts): the setup's frames, of
    those with a live shoot day that has a `date` and a location (the frame's `location_id`, else its scene's) with a
    place on the map, the one with the earliest day (days with one date by `sort_key`, then id), then board order; the
    location's `time_zone`, else the zone the desktop app looks up from its place, never this computer's (6.6 review:
    outside the desktop app there is no lookup, so such a location reads "No time zone"); and the room's north. Its
    `rotation` is read as 0 whatever is stored. Lacking one, it draws nothing and says which. The
    arc is drawn 3 m out (a constant). Copies (a setup started from another, a paste, a duplicate) keep `time`. Its
    layer (6.8) is lighting's.
  - A `mark` (6.7, decision 9) is a position on the floor, its box as an icon's. `icon`: what it was placed as
    (`cast/cast-mark`, `cast/tape-mark`, or `cast/next-position` for one added by Next position; missing reads as
    `cast/tape-mark`); never what it is drawn as, which comes from its owner and its number: a character's position 1
    as `cast/cast-mark`, its later ones as `cast/next-position`, a plain mark as `cast/tape-mark` (placed 0.50 × 0.50,
    0.50 × 0.50 and 0.30 × 0.28 m), a camera's later position as its camera's own icon, dimmed, at the camera's size.
    `character_id` (6.7): the `character` it is for, one of its scene's (`character_ids`, as sceneCharacters reads them).
    `camera_id` (6.7): the `camera` item whose later position it is, in the same setup's plan. Its level: a character's
    mark and a plain mark sit in the scene's `blocking` plan (made in the same step when there is none), so every setup
    of the scene shows them; "This setup only" moves one into a setup's plan (a cheated mark) and back, at the front
    of the plan it goes to (a fresh `sort_key`, as any item). A camera's mark sits in the camera's setup plan. A link
    that doesn't read (a `character_id` naming a character in the Trash, gone, or no longer in the scene's characters;
    a `camera_id` naming a camera in the Trash, gone, or in another plan) reads as none: the mark is a plain mark, its
    props kept, so a restore brings the link back. With both set, a `camera_id` that reads wins.
    `order` (6.7 review): a mark's place among its character's or its camera's positions. The rule (6.7 second
    review): a mark's `order` is unique among its owner's positions across the whole scene (the blocking plans and
    every setup's plan), Trash included, always. The number is worked out from it and never stored. A key as
    `sort_key`s are (base-62 digits, never ending in "0"); anything else reads as none. `sort_key` is drawing order
    only: Bring forward, Send back and a move to another plan never touch `order`, so a position's number never
    changes with them. Positions are numbered, never stored: a view's marks of one character (blocking and that
    setup's only, together) are 1, 2, 3 by `order`; a camera's own item is its position 1 and its marks 2, 3… by
    `order`. A mark with no `order`, or two sharing one (an import's, or 6.7's first build's), sorts after those with
    one, then by `created_at`, then by id. Every edit that writes an `order` first makes that owner's sound, in the same
    op group: each of its marks in the scene with no `order`, or sharing one (the first of a tie, in that sorting, keeps
    it), takes a fresh one after the last sound one, in that sorting (so marks without one keep the places they read
    in, and the rest of a tie come after the others); only then does it write its own. A new position's `order` comes after the owner's last in the scene. Earlier and Later write an
    `order` between the new neighbours' among the positions the view shows, passing as few of that owner's other marks
    between them (another setup's cheated one, one in the Trash) as they can: Later lands just after the mark it steps
    over, Earlier just before it. Next position writes a mark 1 m to the right (+x) of the owner's last position,
    after it in `order`; a camera's at the camera's size, turned as its last position is. The path from each position
    to the next (a straight dashed line with an arrowhead) and a camera's move length are worked out, never stored; no
    `path` items are written. Giving a mark to a character or a camera makes it that owner's last position (a new
    `order`); giving it to a camera moves it into the camera's plan at the camera's size and turn; taking it off a
    camera moves it back to the blocking at a mark's size; a plain mark has no `order`.
    Trashing a camera trashes its marks in the same step, and restoring the camera brings those back; trashing a
    character leaves its marks, which read as plain marks. Copies: a setup started from another re-points each mark's
    `camera_id` to the camera's copy, or takes it off when its camera isn't copied; a paste or duplicate keeps
    `character_id`, and keeps `camera_id` only when the camera is pasted with it (Copy and Cut of a camera take its
    marks with it). A camera's marks copied with their camera keep their `order` (the copy is a new owner). A pasted
    or duplicated character's mark in a scene where that character has any mark (the blocking or any setup's plan, the
    Trash's too) is a new position, after the last; in a scene where it has none it keeps its `order`. A cheated
    character's mark copied with its setup takes a fresh `order` just after its original's, below the next of that
    character's in the scene, so it sits at the same number in its own setup. A mark that loses its camera in a copy
    is a plain mark: no `order`, a tape mark's size about its middle, unturned. A room's separate copy never touches
    marks (they aren't in the room). Its layer (6.8) is the camera department's while its `camera_id` reads, cast
    blocking's otherwise (a camera in the Trash leaves its marks on cast blocking's layer). "This setup only" can't
    be turned off for a camera's mark whose camera link doesn't read: in the blocking it could never read again. A
    scene with two live `blocking` plans (only by an import or History) shows the items of both; new marks go to the first by `sort_key`, then `created_at`, then id. Reach and size as an
    icon's.
  - A camera placed as `camera/dolly-track`, `camera/slider` or `camera/jib-crane` (6.7) shows its longer side as its
    length ("3.00 m track") and resizes without keeping its proportions. Nothing is stored for it.
  - `cast/eyeline` and `cast/background` (6.7) are plain `icon` items in the scene's blocking, as every cast icon is;
    `cast/walk-path` is the path's picture, never placed.
  - An `underlay` (6.9, decision 12) is a picture under a room: a floor plan or a location photo, in the room's plan
    (never a scene's or a setup's: "This setup only" leaves it where it is), so every scene and setup set in the room
    sees it; a room may have several. Its box as an icon's (`x`, `y`, `width`, `height`, `rotation`, metres), its
    picture stretched to it; added with its longer side 10 m, centred in the view, its proportions the picture's.
    `media_id`: its picture, a `media` record of `kind` `image` under the underlay, stored as a board's pictures are
    (the pipeline's picture of at most 2560 px and its thumbnail in `media_files`, `source_path` pointing at the
    original, never the original embedded). A `media_id` naming no live record reads as a missing picture (drawn
    as a board's missing picture is, "This picture is no longer in the project."). `scaled` (6.9): `true` once "Set scale" has set it to scale (absent
    before), so the plan says "Not to scale yet" until then; `scale_m`: the distance typed then, metres, kept for
    History's words. Set scale scales the box about the first of the two points clicked so they are the typed
    distance apart: the first point stays where it was on the plan and on the picture, the picture keeps its shape
    and its turn, one step. An underlay's copy (a room's separate copy, a paste, a duplicate) has a `media` record of
    its own under it naming the same stored picture (`file`), so the bytes are kept once and Empty Trash of the
    original never takes the copy's picture. It goes to the Trash as any item, its picture record with it (its
    child); Empty Trash removes both, and the bytes when nothing else uses them. It has no department layer: its own
    row in the layers' state (`underlay`, this computer's settings, dimmed and locked until changed). Drawn under
    every other item. A PDF isn't read as an underlay in this version.
  - A `measure` (6.9) is a dimension line, stored as a wall is: `width` its length, `height` 0.01 m, `rotation` its
    direction from its start to its end, `name` as a wall's. It belongs to the room (a wall-to-wall dimension is the
    room's); "This setup only" moves one into a setup's plan and back. Its length is drawn as a label in the unit
    shown, never stored; its layer (6.8) is production's. Drawn over the cameras, under the sun paths. Reach and size
    as a wall's; an underlay's as an icon's.

## Schema v13: approvals kept through the upgrade (3.18)

Changes existing data (Kevin Nov 9: "An approval that was current before an upgrade stays current after it"); no
table change. 3.6b's approval rule reads a scene's props, its `characters` among them, so schema 12 as first built
left an approval given before it reading "Changed since approval" on a scene whose names it turned into ids. Schema 12
now re-stamps them itself (below); schema 13 repairs files upgraded before it did.

- For each scene with `department_approvals`, schema 12's own step in History is the newest `update` op on it whose
  `before` holds a `characters` list and whose `after` holds no name there and differs in nothing else but
  `character_ids` (a list it emptied, `[]` or blank names only, came off with no ids written).
- When the scene's `character_ids` and `characters` are still what that step wrote, the scene is read as it is now
  with the step's `before` characters back. Each sign-off current then and not now gets `basis` re-stamped by the rule
  it was made with, on the scene as it is now. A sign-off changed for another reason, or on a scene whose characters
  were edited since, stays as it is.
- The changes are one logged `edit` step in History, and the undo and redo stacks end there, as schemas 9 and 12's
  do; a file with nothing to repair gets no step. The file is backed up first.
- A Restore to a point between schema 12's step and schema 13's, or Open version of a version named there, brings
  back the approvals as they were then, before the repair, and no migration runs again: approving again clears them.
- Any later migration that rewrites what an approval rule reads does the same: every sign-off current just before it
  is re-stamped by its own rule on the records after it (src/core/model/sceneApprovals.ts, `approvalsKeptThrough`).

## Schema v12: scene characters as ids (3.13)

Changes existing data (approved by Kevin Nov 9); no table change. A scene's speaking characters were names
(`characters`, as a script import spelled them); now they're `character_ids`, the ids of the project's `character`
records, in the script's order, so a rename in Cast and crew is a rename everywhere and a call sheet can read who's in
a scene and who plays them.

- Each name is matched to a live `character` of the scene's project, trimmed and in any case ("MARY " is Mary); the
  first by sort key when two share a name. A name with no match gets a new `character` (its name trimmed, after every
  other character, in the Trash too). One in the Trash isn't matched: a new one is made beside it.
- A name listed twice is one id; an empty one is dropped. A value in `characters` that isn't text stays in
  `characters`; otherwise `characters` comes off. A scene with no names left has no `character_ids`.
- Scenes in the Trash are changed too, so a restore brings their characters back.
- The changes, new characters included, are one logged `edit` step in History (`create` ops for the characters,
  `update` ops for the scenes), and the undo and redo stacks end there, as schema 9's do. The file is backed up first.
- From here a script import writes `character_ids` too. A character in the Trash, or gone for good, reads as none.
- A scene's sign-offs current before the upgrade are re-stamped by their own rule on the scene after it (3.18), in
  the same step, so none reads "Changed since approval" because of it.
- Restore to here, or Open version, from before the upgrade puts scenes back with `characters` names (the characters
  it made go with it), and nothing converts them again. A scene without `character_ids` reads its `characters` as the
  upgrade matched them: the project's live characters by name, trimmed and in any case, the first by sort key.

## Schema v11: cached lookups (3.4)

Additive (approved Nov 9). Every lookup the app makes on the network is kept in the project with when it was fetched
(CLAUDE.md, Network rules), so a search pressed twice asks once and its answer is there offline
(src/core/storage/lookups.ts).

`lookups`

| Column | Type | Notes |
|---|---|---|
| id, created_at, updated_at | | As every table |
| kind | text | `address_search` (3.4), `weather` (4.4) or `hospital_search` (4.5). No schema change: the column takes any kind |
| query_key | text | What was asked, as the lookup keys it. For `address_search`: the language and the words, in one case and spacing (`en\|plaza de armas, cusco`), since Nominatim names places in the language asked |
| query | text | The words as asked. For `weather`: the same as `query_key` |
| result | text | The answer as JSON. For `address_search`: a list of `{ "name", "latitude", "longitude" }`, at most five, in the service's order. For `hospital_search`: a list of `{ "name", "address", "latitude", "longitude", "distanceKm", "emergency", "phone", "countryCode" }`, at most five, emergency department first, then nearest (its `query_key` is the language and the place to 3 decimals, `en|-13.517,-71.979`). For `weather`: `{ "expires", "last_modified", "forecast": [...] }` (below) |
| fetched_at | text | When the answer came from the network (ISO 8601) |

- Unique on (`kind`, `query_key`): asking again (Search again) replaces the row.

`weather` (4.4)

- `query_key`: the place's `latitude,longitude` rounded to 4 decimals with all four shown (`-13.5168,-71.9788`), as MET
  Norway's terms ask coordinates to be cut.
- `result`: MET Norway's Locationforecast reduced in Rust (src-tauri/src/weather.rs), in MET's own metric values:
  `expires` (ISO 8601 UTC: the answer's `Expires`, counted from its `Date` header when it has one so a wrong local
  clock doesn't matter, else one hour after it was fetched), `last_modified` (ISO or null; sent back as
  `If-Modified-Since` when an expired forecast is renewed, and a 304 keeps the entries and takes the new `expires`), and
  `forecast`, a list in time order of `{ "time" (UTC, as 2026-11-17T12:00:00Z), "temperature" (°C or null), "wind" (m/s or
  null), "rain1h" and "rain6h" (mm over the hour and over the six hours after `time`, or null), "symbol1h" and
  "symbol6h" (MET symbol codes such as lightrain or partlycloudy_day, or null) }`. An entry covers the time up to the
  next one, by the span that fits; the page prorates each span to the day in the location's time zone.
- `fetched_at` is when the answer came from the network. The app asks again for the place only once `expires` has
  passed; a day's weather is worked out from the entries in the location's time zone, and units are converted for
  display only. The forecast is never part of the `callsheet` record (4.7's "Changed since issued" ignores it).
- Not an op: a cache isn't a step in History and isn't undone. Writing one counts as a change for the 5-minute backups.
- Read back, every answer is checked again; one that can't be read counts as none, and the app asks the network.
- A JSON export carries the table, and an import brings it back.

## Schema v10: notification read state (3.10)

Additive (approved Nov 7 and 9). The notification feed isn't stored: like every rollup, it's worked out from History's
steps (later, suggestions and comments too). What's stored is each person's read state, in two tables
(src/core/storage/notifications.ts).

`notification_cursors`

| Column | Type | Notes |
|---|---|---|
| id, created_at, updated_at | | As every table |
| user_id | text, unique | The person picked with This is me in Cast and crew, else `local` (until sign-in, Phase 9) |
| read_through_seq | integer | Every step at or before this place in the log (`op_groups.seq`) counts as read: Mark all read. A place, never a time, so another computer's clock can't hide a step or read one early; it only moves forward |

`notification_reads`

| Column | Type | Notes |
|---|---|---|
| id, created_at, updated_at | | As every table |
| user_id | text | As above |
| item_kind | text | `op_group`; `suggestion` from 7.2 (one per import of suggestions); `comment` with Phase 9 |
| item_id | text | The op group's id; for `suggestion`, the import's first suggestion's record id (in the file's order); or the comment's record id |
| read_at | text | When it was opened |

- `notification_reads` is unique on (`user_id`, `item_kind`, `item_id`); a second opening keeps the first time. When a
  person's cursor moves, their rows for steps at or before it are deleted.
- Writing read state counts as a change for the 5-minute backups, as Seen does; a step already read, or yours, writes
  nothing when opened.
- Read state isn't an op: marking an item read can't be undone and isn't a step in History.
- An import's notification (7.2) sits at the place in the log of the step that brought it in (`read_through_seq` covers it
  like that step), and is unread until opened or covered, even when the import was the reader's own: it says there is
  something to review. An import is the suggestions of one change file; a suggestion that names none is an import of
  its own. Its item is the import's first suggestion's id. No table, column or schema number changes for it.
- A step by the person reading (its `author` is who they sign as) counts as read: they made it. By name, until sign-in
  brings a stable id: steps signed before a rename read as another's, and two people with no name (both `local`), or
  with the same initials, read as one.
- A JSON export carries the read state, and an import brings it with it.
- Web users' read state will live in Supabase (Phase 9), because the web never edits the .sbd.

## Schema v9: approvals per scene (3.6b)

Approved by Kevin Nov 9; it alters existing data. The director or the DP approves each department once per scene,
in the scene's `department_approvals` prop (Storyboard props, below; src/core/model/sceneApprovals.ts); a shot's
`department_status` keeps Priority, Working on it and Done. No table changes.

- A scene is approved for a department, by an approver (the director, the DP), only if every frame in it was
  approved for that department by that approver. The scene's approval takes the name and time of the latest of those,
  merged into one approval with both roles when one person was both, and a `basis` worked out from the scene as it is,
  so it starts current. Otherwise the scene isn't approved for it. A scene's frames are its live ones; for a scene in
  the Trash, also those that went to the Trash with it. A scene without frames gets nothing.
- Then every shot's `department_status` loses its `approvals`, in the Trash or not; an entry left with nothing comes
  off, and anything else in it stays. Department ids this version doesn't know are carried the same way; an approval
  with neither a director nor a DP among its roles was never one of these, and stays on its shot.
- migrate() backs the file up first, as before every migration. The changes are logged: one `edit` group by `local`,
  with an `update` op per record changed (whole records before and after, `updated_at` set to the upgrade's time), so
  History lists what moved and what came off. Its `stack_below`, `undo_top` and `redo_top` are null, as an
  `empty_trash` group's are, so the undo and redo stacks end there: ⌘Z after the upgrade never writes back an older
  step's record, a scene without its approvals or a frame with its own. Restore to here can still go to a point before
  it, as a choice that undo takes back; that point has the frames' approvals, kept as stored and shown only in
  History's words, and none on its scenes.

## Schema v8: video (Phase 2)

Approved by Kevin Nov 5. Videos stay outside the .sbd (CLAUDE.md): a `media` record of kind `video` points at the
original and keeps what ffprobe read from it (src/core/media/video.ts). A frame plays part of a video through its
`clip` prop; a picture grabbed from a video says where it came from in `from_video`. Those are props and need no
table, but the schema number rises with them, so an older Storiiboard refuses the file ("Update Storiiboard") rather
than show its frames without their clips. The one new table holds LUTs (2.5).

`media` record props, for a video (a child of the project, so two frames can play parts of one video):

| Prop | Value | Notes |
|---|---|---|
| kind | `video` | |
| source_name | text | The clip's file name, as editors and camera reports call it: `A001_C003_0101AB.MP4` |
| source_path | text | As for a picture: relative to the .sbd's folder when inside it (always with `/`), absolute otherwise. Missing only in the browser build |
| source_size | integer | Bytes, when known: tells the same clip from another with its name when relinking |
| duration_frames | integer | Frames at `fps` |
| fps | `{ num, den }` | The exact rate: `{ "num": 24000, "den": 1001 }`, never 23.976. A variable-rate phone clip has the nearest camera rate, which its playback copy is made at, and `duration_frames` is its length at that rate |
| start_timecode | text | As the source writes it: `01:00:00:00`, or `01:00:00;00` for drop-frame; missing when it has none |
| width, height | integer | Stored pixels, before rotation |
| sar | `{ num, den }` | Pixel shape: `{1,1}` square; `{4,3}` for HDV's 1440x1080; `{2,1}` for a 2x anamorphic |
| rotation | 0, 90, 180, 270 | Degrees clockwise to show it upright (a phone held upright: 90) |
| codec | text | ffprobe's name: `h264`, `hevc`, `prores` |
| has_audio, hdr | boolean | HDR is PQ or HLG; shown as SDR once tone-mapped (2.3) |
| bit_depth | integer | 8, 10, 12 |
| poster | text | The id of an image `media` record under the video: a still shown for it where there's no frame yet; optional. A record, not a hash, so Empty Trash and Clean up old pictures count its picture as used like any other |
| lut | text | A `luts` id (2.5); missing for none |

- Frames are counted from 0 at the video's own rate. Timecode is worked out from `start_timecode` and a frame number
  (src/core/media/timecode.ts), never stored per frame, except in `from_video`, where it records what the slate said.
- Relink sets the file's props from the new file and takes off the ones it lacks (`source_path`, `source_size`,
  `start_timecode`); `poster` and `lut` stay, and so do the frames that play the video. One op, so undo puts the old
  file back.
- The page reads a video's file only through Rust (src-tauri/src/video.rs), never for writing, and only one the
  person dropped or chose this session; one they handed over before, which Rust remembers in this computer's app data
  (`known-videos.json`, which only Rust writes); or one inside the open project's own folder that a live video record
  links (relative path, no `..`, no symbolic link or junction anywhere below the project's folder), as when a
  project folder is copied with its footage. Rust decides from the path and the records before it asks the disk. A path a
  project file names elsewhere, a network share among them, is never read until the person relinks it, so a project
  someone sends can't make the app reach for a file or a server.

`clip`, a shot prop: the part of a video the frame plays (2.8).

| Field | Value | Notes |
|---|---|---|
| video_id | text | The video's media record |
| in_frame, out_frame | integer | Both included, at the video's `fps`; `out_frame` ≥ `in_frame` |
| crop | `{ x, y, zoom }` | How the clip sits in the frame (2.6), the frame-picture crop of 1.11; missing when centred |

`from_video`, a prop of a picture's media record: where a still came from (2.7), enough to grab the same frame again
after the video is relinked or its LUT changes.

| Field | Value | Notes |
|---|---|---|
| video_id | text | The video's media record |
| frame | integer | At `fps`, counted from the video stream's first frame (not the file's start, which sound can lead) |
| fps | `{ num, den }` | The video's rate when it was grabbed |
| timecode | text | The frame's source timecode, as on the slate and in the edit |
| source_name | text | The clip's file name when it was grabbed |
| lut_id, lut_name | text or null | The LUT it was graded with, and its name then |

`luts`: LUTs loaded for videos (2.5). Content-addressed like pictures: the same `.cube` loaded twice is stored once,
and a row is never changed after it's written; each door refuses a row whose `cube` isn't the text its `sha256` names
(Import project data leaves such a row out: see "What a stored picture carries"). A video names its LUT by id, so a
LUT change is an op like any other.
The row is written in the same transaction as the op that first names it; an undo leaves it stored (rows are small,
and a redo needs it). Only 3D LUTs are stored (`LUT_3D_SIZE` 2 to 256); the app checks a file before it stores it.

| Column | Type | Notes |
|---|---|---|
| id, created_at, updated_at | | As every table |
| sha256 | text, unique | Hex SHA-256 of `cube` |
| name | text | Shown in the app: the file name without `.cube` |
| file_name | text | As loaded: `SLog3SGamut3.CineToLC-709.cube` |
| byte_size | integer | Length of `cube`, so totals don't read it |
| cube | text | The `.cube` file's text, last for the same reason as `bytes` in media_files |

## Location props (3.3)

A `location` record (under the project) is one place the project shoots, named once and linked from its scenes'
`location_id`. Props: `name`; `status` (`tbd`, `confirmed`, `cancelled`; missing or odd reads as `tbd`); `address`,
`contact_name`, `contact_phone`, `contact_email`, `parking`, `power`, `notes` (text). The contact's phone and email are
private: shown in the app, never logged. No table change.

3.3b, also no table change:
- Photos are `media` records (kind `image`, as a frame's pictures) whose parent is the location, ordered by sort key;
  their bytes are in `media_files` and `thumbnails` as any picture's. From schema 16 (6.27) a photo may carry when and
  where it was taken (`taken_at`, `taken_offset`, `gps_latitude`, `gps_longitude`) and the location its light reference
  (`light_photo_id`): see Schema v16.
- `custom` on a location: its own fields, an object of name to text, as a shot's `custom`.
- `location_id` on a shot: where that frame is shot when it isn't its scene's location. Missing means the scene's.
  A location in the Trash reads as none, for the shot as for the scene.

3.4, also no table change: a place picked from the address search puts `latitude` and `longitude` (numbers, degrees,
WGS 84) and `map_name` (the place's name as the map service wrote it) on the location, together, in one op. All three or
none count: a latitude outside ±90, a longitude outside ±180, or a missing name reads as no place. `address` stays as
typed (an empty one takes `map_name`). Like the address, they're private in History: named, never shown.

4.9, also no table change (additive, like `full_view`; an older version keeps it as it is): `map_moved` on a location is
`true` when the pin on its map was dragged, or moved from the keyboard, to where the crew should go (an entrance, a
basecamp), so the sheet can say "Pin placed by hand". The move sets `latitude`, `longitude` and `map_moved` in one op and
leaves `map_name`. Missing, or anything but `true`, reads as not moved. A new address, a new pick from the address search
and Clear place all take it off with the place. The map's tiles are not in the file: they are kept on the computer, in its
cache folder.

4.3, also no table change (additive, like `full_view`): `time_zone` on a location is an IANA zone id (`America/New_York`)
chosen by hand. Missing, empty or a name the reader doesn't know reads as unset, and the call sheet then uses the zone
looked up offline from the place on the map (`latitude`, `longitude`), else the reading computer's. A new address that
takes the place off the map leaves `time_zone` as it is.

4.5, also no table change (additive, like `full_view`; an older version keeps these props as they are and prints no safety
box): `country_code` is the location's country, ISO 3166-1 alpha-2 in upper case (`PE`); missing or anything else reads as
not set. The call sheet prints the emergency number for it from a table in the code (src/core/model/emergencyNumbers.ts),
or "check locally" for a country not in it. The nearest hospital is kept as `hospital_name`, `hospital_address`,
`hospital_phone` (text), `hospital_latitude` and `hospital_longitude` (numbers, degrees, where it is; a hospital typed by
hand has none), `hospital_emergency` (`true` when OpenStreetMap says it has an emergency department; missing means
unknown, never "none") and `hospital_source` (`osm` when it was picked from the OpenStreetMap search, which the call sheet
then credits; missing for one typed by hand). A hospital exists while any of `hospital_name`, `hospital_address` or `hospital_phone` is set. Typing by hand over a picked hospital takes `hospital_emergency` and the coordinates off with a new name, and the coordinates off with a new address (the call sheet then says to check the emergency room, and gives no distance); `hospital_source` stays `osm` through hand edits until Clear or a new pick. Picking one sets them
in one op, and sets `country_code` too when the location has none; Clear hospital unsets all seven props in one op. The
hospital's address, phone and coordinates are private in History: named, never shown.

## Shoot day props (3.7)

A `shoot_day` record (under the project) is one day of the shoot. Props: `date` (`YYYY-MM-DD`, a real calendar date;
missing or odd reads as none), `call_time` and `wrap_time` (`HH:MM` on a 24-hour clock), `notes` (text). Its number
("Day 3") is worked out from the live days' dates (undated last, then sort order), never stored, so changing a date
renumbers the days. Additive (approved Nov 7 and 9): props on a record type every version has, so no schema number; an
older version keeps them as they are.

- `shoot_day_id` on a `shot`: the day it's shot. A frame is in at most one day. A day in the Trash, or gone for good,
  reads as none: its frames are unscheduled until it's restored. Only "Need to shoot" frames are offered for a day.
- `setup_minutes` on the `project`: the minutes per setup a day's estimate counts (1 to 600; missing means 30).
- `hmu_minutes` on the `project` (4.8): the least minutes HMU needs between a cast member's call and their HMU ready time, for the call sheet's
  "HMU too short" check (0 to 600; missing or odd means 45). Additive: no schema number; an older version ignores it.
- `crew` on a `shoot_day` (3.8): who has confirmed the day, `{ "<person id>": "confirmed" }`; anyone not there is
  pending. Other values and ids this version doesn't know are kept as they are. Who is called is `people_ids` (4.2,
  below).
- `people_ids` on a `shoot_day` (4.2): who is on the day, a list of person ids, in the order added, each once. A day
  without the prop (every day made before 4.2) reads as everyone live in Cast and crew; a day made from 4.2 on starts
  with `[]`, nobody. Ids of people in the Trash or gone are kept as they are and skipped when read, so a restore brings
  them back; taking someone off keeps their `crew` entry and their times. A value that isn't a list of text reads as
  the prop missing and is never written over. Additive (no schema number): an older version ignores it and treats
  everyone as called.
- A day's totals are worked out, never stored: its live "Need to shoot" frames in live scenes; their setups (frames in
  the same setup count once, a frame in none is a setup of its own, as Setups below reads `setup_id`); and setups times
  the minutes per setup. Two days may share a date.

## Setups (6.0)

A `setup` record (under its `scene`) is one camera position and lighting state; several frames can share one.
Additive: a prop on a record type every version has, and the existing `setup_id`, so no schema
number.

- `name` on a `setup`: typed by hand, '' for none ("Setup 2 · Window side").
- Its number ("Setup 2") is its place among the scene's live setups in the scene's order of children, worked out,
  never stored: reordering or trashing one renumbers the rest. Never lettered (shot numbers use the letters).
- `setup_id` on a `shot`: the setup the frame is in, at most one. An id naming a setup in the Trash, a setup in another
  scene, or nothing reads as no setup: the frame is a setup of its own. Every reader (Shoot days included) reads it so.
- Moving a frame to another scene unsets its `setup_id` in the same op group.
- Trashing a scene takes its setups with it; restoring it brings them back.
- A trashed setup's frames keep their `setup_id`, so restoring the setup brings them back into it without touching
  them.

## Attachments (3.11)

A PDF or a link on the project, a scene, a shot, a location or a person is a `media` record under it, as a frame's
picture is. Additive (approved Nov 7 and 9): no schema number.

- `kind: "pdf"`: `file` (the bytes' SHA-256, in `media_files` with `mime` `application/pdf`, `width` and `height` 0,
  `color_space` ''), `source_name` (its file name), `byte_size`. At most 50 MB. Empty Trash and Clean up delete its
  bytes when nothing refers to them any more, as a picture's.
- `kind: "link"`: `url` (http or https), `title` ('' for none).
- A location's photos are its other `media` records; attachments aren't among them.

## The kept script (7.7)

The script a person imports (Fountain, Final Draft or PDF; Word, plain text and Markdown too, see the three formats
below) is kept in the project as a `media` record of kind `script` under the project record (Phase 7 decision 8), so an
assistant can read it (`read_script`, docs/MCP.md) and a revision can be compared with the last. Additive (no table
change, no schema number): `media` was already a record type, and an older version keeps the record as it is (its Assets
tile lists only PDFs and links).

- Props: `kind: "script"`; `file` (the SHA-256, hex, of the text's UTF-8 bytes, which are in `media_files` with `mime`
  `text/plain`, `width` and `height` 0, `color_space` ''); `source_name` (the imported file's name, as picked);
  `format` (`fountain`, `fdx`, `pdf`, `txt`, `docx` or `md`); `byte_size` (the text's UTF-8 bytes); `imported_at` (ISO
  time of the import).
- The text is the script as the import read it: a Fountain file's text, a Final Draft file's XML, each decoded as UTF-8
  (Final Draft's XML in a `.txt` or `.md` file as those are, below); for a PDF, the text the import extracted, laid out
  as the page sets it (each line at its column in Courier 12's 7.2-point characters, a blank line for each empty line, a
  line holding only a form feed between pages), so the import's own layout reader finds the same scenes in it. At most 5
  MB of UTF-8; a script with more imports its scenes and isn't kept (an earlier kept script stays), and the import says
  so.
- Three formats more, `txt`, `docx` and `md` (Kevin, Dec 12): a value each, and nothing else changes in the file. In
  each the text kept is one that Fountain's own rules read as it stands, so every reader (the import, a revision's
  comparison, `read_script`) treats it as a Fountain file's and finds the scenes the import found:
  - `txt`: a `.txt` file's text as decoded: UTF-8, or UTF-16 when the file starts with its mark, else Windows-1252, with
    no U+FEFF left in it. One holding Final Draft's XML is `fdx`, as before. A `.txt` imported before this value existed
    is `fountain`, and stays so.
  - `md`: a Markdown file's text, decoded the same way, with Markdown's marks taken off by rule: headings, emphasis,
    quotes, rules, a link's brackets and address, a code fence's own lines, and the backslash before a mark. HTML in it
    stays as text; lists, tables, inline code and Fountain's own `/*` and `*/` stay as written.
  - `docx`: the text of a Word document's paragraphs, in order: a line for each paragraph, a tab as a tab, a line break
    as a line end, and a blank line put where Fountain's rules need one and the document has none (either side of a
    scene heading, before a character's cue). Never the file's bytes, its properties or its author's name. Left out:
    tracked deletions and the place moved text came from (tracked insertions are in), comments, footnotes and endnotes,
    headers and footers, field codes, text hidden by its own formatting, drawings and text boxes.
  - A version that doesn't know one of the three keeps the record as it is, reads its text as Fountain and so finds the
    same scenes, and names a saved copy `.txt`, as this one does for `docx` and `md`.
- A revision under the same headings (other words, no new scene) is still kept as the latest revision: the import
  writes only the script's update, in an op group of its own, and the dialog says so before Import.
- At most one live: an import writes it in the same op group as the scenes it makes, creating the record when the
  project has no live one, else updating that one in place (`file`, `source_name`, `format`, `byte_size`,
  `imported_at`), so one undo takes both, and History keeps the earlier text's hash in the update's `before`. An import
  of the same text as the one kept (the same hash) leaves the record as it is. If two are live (one restored from the
  Trash, a merged file), the project's script is the one imported last (`imported_at`, then sort key, then id); the
  Assets tile lists both.
- Trash and restore as an attachment's; exports leave it out, as they leave out attachments; the JSON export carries
  it, its bytes in `media_files`.
- Its bytes stay as long as History names them. Clean up old pictures (`historyOnlyPictures` and `cleanUpPictures`,
  src/core/ops/ops.ts) never takes a hash that a `media` record of kind `script` names, live, in the Trash, or in any
  op's `before` or `after`, so an undone revision, an import undone and then overtaken by a new edit, and the text a
  revision replaced all keep their bytes, whatever Empty Trash did to the undo stack; and Settings → Storage never
  counts or lists a script's text as an old picture. Empty Trash deletes the text when the script record itself is
  deleted for good (its ops' `before` and `after` are emptied with it) and nothing else names it. A PDF's bytes (an
  attachment, an issued call sheet) likewise stay while History names them (Kevin, Dec 13).

## Scene breakdown (7.7)

A scene keeps five breakdown lists as plain lines of text (Phase 7 decision 9: a record per item would be a new record
type, not now), shown and edited in the scene's details and suggested by an assistant (`suggest_breakdown`,
docs/MCP.md). Additive (no table change, no schema number): an older version keeps the props as they are, and changing
a record's type never drops them.

- Props on the `scene` record, each an array of strings, absent for an empty list: `breakdown_props`,
  `breakdown_wardrobe`, `breakdown_vehicles`, `breakdown_stunts` and `breakdown_vfx`. Absent reads as empty.
- A line is trimmed text of at most 200 characters (UTF-16 units), on one line: no line break (CR, LF, U+2028, U+2029),
  no other control character, no format character but the zero-width non-joiner and joiner (U+200C, U+200D, which
  Persian, Devanagari and emoji sequences need; a bidi control is refused), no lone surrogate. Round 4: no joiner at
  either end (trimmed as spaces are), and not empty once the joiners are taken out. A line typed in the app is cleaned
  to that rule, the joiners kept between other characters. A list holds at most 200 lines, in the order the person
  keeps them. A line that reads the same as one already on the list, ignoring case and the joiners, isn't added twice.
- Edited in the scene's details: Enter adds a line at the end, a line changes in place (emptied, it goes), and each has
  its own Remove. Each is one update of the scene (src/core/ops/breakdownEdits.ts), so one undo, and History shows the
  list before and after. A list stored as anything but an array of strings (a newer version's: not an array, or an
  array with any entry that isn't text, such as `{ "text": "Oar", "done": true }`) is never written over: it shows its
  text lines (or none), says it was made by a newer version and can't be edited here, a suggestion on it is flagged
  unreadable, and `suggest_breakdown` refuses to add to it ("… was made by a newer version of Storiiboard"). A change
  or a removal names the line it was made on, and writes nothing when that place holds another line by the time it
  lands. Round 4: Remove pressed while another line is being edited saves that edit first; pressed on a line whose own
  change is still landing, it names the line as that change writes it.
- JSON export and import carry the props as they are.
- A suggestion may `update` the five lists (What a suggestion may touch, below).

## Gear props (3.9a)

A `gear_item` record (under the project) is one item in the project's gear catalogue: a package, a lens set, a
light. Props: `name`; `department` (a department id; missing or odd reads as none); `quantity` (a whole number, 1 to
999; missing or odd reads as 1); `source` (`owned` or `rental`; anything else reads as owned); `owner` (who owns it,
or the rental house); `day_rate` (a number to the cent, in the project's currency; missing means no rate); `notes`.
`currency` on the `project`: a three-letter ISO 4217 code (missing or odd reads as `USD`). Additive (approved Nov 7
and 9): props on record types every version has, so no schema number.

`gear_ids` (3.9b) on a `shot` (the gear it needs) and on a `shoot_day` (the day's gear list): `gear_item` ids in the
order picked, each once. Anything in the list that isn't an id is kept as stored and ignored; an item in the Trash or
gone is ignored too. The first consistency check (src/core/checks) reads them: a frame in a day needing a live item
the day's list doesn't have.

## Call sheet props (4.1)

A `callsheet` record (under a `shoot_day`) holds what a day's call sheet adds to the project's own records; everything
else on the sheet (the day, locations, scenes, cast, crew) is read from the records and never copied. Props: `notes`
(the General notes) and `safety_notes` (the Safety notes), both text; an empty note takes its prop off. It is made by the
first note typed, in the same op group, never by viewing a day. Its parent is the day, so it goes with its day: a day in
the Trash hides it, and a restore brings it back. It is not trashed on its own. If a day has more than one live
`callsheet` (two computers, a merged file), the first by sort key is the call sheet and the others are ignored. Additive
(no table change, no schema number): `callsheet` was already a record type, and an older version keeps the records as
they are.

4.2 adds two props, both additive (no schema number; an older version keeps them as they are):

- `department_calls`: `{ "<department id>": "HH:MM" }`, a department's call where it differs from the day's crew call
  (`call_time` on the day). An empty value takes its key off, and the prop with its last key.
- `person_times`: `{ "<person id>": { "call": "HH:MM", "hmu_ready": "HH:MM", "on_set": "HH:MM" } }`. `call` is for
  anyone; `hmu_ready` and `on_set` are offered for cast only, and kept if present on anyone. An empty value takes its
  key off, and a person with nothing left is taken off. A person's call on the sheet is their own `call`; else the
  earliest `department_calls` among their departments; else the day's crew call; else none.

Values that aren't a time, and keys this version doesn't know, read as unset and are written back as they were when
another key is written; a prop that isn't an object is never written over.

## Issued call sheets (4.7)

Issuing a call sheet keeps the PDF as sent. It is a `media` record of kind `pdf` whose parent is the day's `callsheet`
record (made in the same op group when the day has none). Its bytes are in `media_files` by SHA-256, as an attachment's
are (3.11, at most 50 MB), and it has the attachment props `file` (the SHA-256), `source_name` (the file name, with
` v2` before `.pdf` from version 2) and `byte_size`, and:

- `issue_version`: 1, 2, 3…, the highest live issue's plus one. An undone issue's record is gone, so its number is used
  again.
- `issued_at`: ISO time. `issued_by`: the author as the op log records it.
- `fingerprint`: SHA-256 (hex) of the text of everything the PDF prints except the forecast and the issue header: a
  stable JSON (keys sorted) of the sheet's data, the directions links included, the language and the paper not. The
  Call sheet tile compares the newest live issue's with the sheet as it is and shows "Changed since issued".
- `fingerprint_version`: 1. It names the frozen recipe that made `fingerprint`; a recipe is never edited once issues exist,
  a change is a new recipe under the next number. It hashes stored values (the date, the place, the zone, the country
  code, the hospital as kept, the map app's id), not what the app works out from them (links, sun times, emergency
  numbers, distances). The tile compares the live sheet with the newest issue by that issue's own recipe, so an upgrade
  alone never makes an issue read as changed. An issue whose version this app has no recipe for (or with no fingerprint)
  can't be compared: the tile makes no claim either way and still offers the next version.
- `issued_zone`: the IANA zone the header's issue time was written in.

The same op group sets `numbers_locked` on each live scene of the day that was not locked, exactly as the Scenes tile's
lock does (frames get their letters and the slate numbers are kept). A version cannot be deleted on its own; it goes
with its day or with an undo. It is not listed in Assets. Additive: no table change, no schema number; an older version
keeps the records as they are.

## Person props (3.5)

A `person` record (under the project) is one person on the production, cast or crew. Props: `name`; `role` (one of the
app's role ids: `director`, `dp`, `producer`, `first-ad`, `gaffer`, `key-grip`, `production-designer`, `hmu`,
`wardrobe`, `sound`, `editor`, `cast`, `client`, `other`; missing or odd reads as none); `departments` (a list of
department ids, kept in the call sheet's order; unknown ids are ignored); `title` (the call sheet's free text),
`phone`, `email`, `notes` (text); `custom` (their own fields, as a shot's). The phone and email are private: shown in
the app, never logged, never shown in History. No table change.

`full_view` (3.6c, approved by Kevin Nov 9 as an additive change; no schema number, since an older version keeps the
prop as it is and only shows every department, as before): true or false, set from the person's Full view switch.
Missing or odd means never set: then it's on for a director or a DP (a role that approves) and off for everyone else.
Off, the app shows that person's own departments first, the rest under Rest of crew, once they've picked themselves
with This is me. A focus view, not access: the file holds everything for whoever opens it.

`assistant_all_departments` (Kevin, Dec 6, beside `full_view`; additive: no schema number, since an older version keeps
the prop as it is): stored only as `true`, set from the person's "May let the assistant read every department" switch,
and taken off when it is turned off; missing means off. It says this person may let an AI assistant read every
department's files and folders, including those a department marked as not for the assistant (`assistant_may_read` on
a `department` record, below). It is kept for a reader that knows who is at the assistant (the in-app chat, later):
the MCP server opens the file read-only and can't tell which person is asking, so it never reads this prop.

`contact_on_sheet` (4.2, additive: no schema number, since an older version keeps the prop as it is and prints no
contact on a call sheet it doesn't have): true or false, set from the person's "Phone and email on call sheets" switch.
Missing or odd means never set: then it's off for someone who is only cast (departments exactly `cast`, or none and
the role `cast`) and on for everyone else. A call sheet prints a person's phone and email only when it is on, and only
for people on the day (`people_ids`). Never logged, never named in History.

`cast_id` on a `character` (3.5b): the person who plays them, by id; missing means no one yet. A person in the Trash
reads as none; their characters keep the id, so a restore gives them back. After Empty Trash the id names nothing and
reads as no one, as a scene's `location_id` does. No table change.

## Department records (Kevin, Dec 6)

A `department` record (under the project) holds a department's own settings. Departments themselves are the app's fixed
list (src/core/model/department.ts); a record is made only the first time one of its settings is changed, never
ahead, so a new project has none, and at most one live record per department is read (the first by sort key). Props:

- `department`: the department's id (`camera`, `sound`…). A record with an id this version doesn't know is kept as it
  is and read as none.
- `assistant_may_read`: stored only as `false`, "the assistant may not read this department's files and folders", set
  from the department's own view (its workspace's Department tile), "The assistant may read this department's files";
  turned back on, the prop is taken off and the record stays. Missing (or anything but `false`) means it may. It covers
  files and folders only, which arrive with departments by file (a later plan): no record is a department's file today.

`name` (listed since 7.5) is kept as it is if a file has it; nothing writes it. Additive: no table change, no schema
number, no migration; an older version keeps the records as they are.

## Unavailable dates (7.3)

Approved by Kevin Nov 21 as a format addition (docs/PHASE7_DECISIONS.md 6): the dates a person can't work, typed on the
desktop in Cast and crew, whole dates only (no hours). An `availability` record (a type every version has listed since
schema 1) under its `person`, one record per stretch, so a week away is one record. Props:

- `from` and `to`: `YYYY-MM-DD`, real calendar dates (February 30 isn't one), `to` on or after `from`, at most 366 days
  after it. One date alone is a stretch whose `from` and `to` are the same.
- `state`: `unavailable`, the only value written now. Any other value is kept as it is and read as unknown: the stretch
  is shown nowhere and checked against nothing.
- `note`: text, `''` for none (trimmed when typed). It can be private ("surgery"): it is shown in Cast and crew and in
  the Calendar's list for a picked date, never in History.

A record whose dates can't be read (missing, not text, not real dates, out of order, more than 366 days apart) is kept
as it is and ignored, never rewritten. Additive: no table change and no schema number; an older version keeps the
records as they are and shows nothing of them.

- Adding a stretch is a `create` op, one op group; removing one is a `trash` op, one op group, so undo brings it back.
  Availability is not one of the Trash's kinds: a removed stretch is never listed there, and Empty Trash leaves it, as
  it leaves an erased sketch stroke, so its History stays; it goes for good only with its person.
- A person in the Trash takes nothing with them: their stretches stay under them, untouched, and come back with a
  restore. Every reader skips a trashed person's stretches meanwhile. Empty Trash deletes the person and, being under
  them, their stretches.
- Read by the Calendar (a date's mark and its list: on a shoot date, the people on that day; on any other date, anyone
  away) and by the seventh check, "Cast called on a day they marked unavailable" (src/core/checks/unavailableOnDay.ts):
  someone on a live shoot day (`people_ids`, everyone live while the day has no list) whose stretch takes in the day's
  date, cast and crew alike. A day with no date, a person in the Trash or a stretch that can't be read finds nothing.
- Where they go: Project data and Full archive (JSON) carry every `availability` record as every record is carried; as
  Project data, a removed stretch and the stretches of a person in the Trash are left out with the Trash (trashed, or
  under a trashed record). No other export (call sheet PDF, shot list CSV, storyboard PDF, plans, decks) writes them,
  and no version 1 change file's suggestion may touch them (they aren't on the list in "What a suggestion may touch").
  From D.3c a department's copy carries its own people's stretches, dates only, and may send changes to them (What a
  department may change).

## Trash

The Trash holds deleted items until they're restored or the Trash is emptied. It's separate from an archived project
(the project's `state`, below): the names differ in the UI, the code and this file so the two never mix.

- Deleting a frame, shot, scene, note, media item or location (3.3) is a `trash` op. It sets `trashed_at` and
  `trashed_by`, and undo clears them. Restoring from the Trash is a `restore` op, so a restore can be undone too.
- A trashed location's scenes keep their `location_id`, so restoring it puts them back with it; views read a scene as
  having no location meanwhile. Typing or importing its name again restores it rather than making a second. Empty
  Trash deletes it for good, and its scenes' `location_id` then names nothing, which every view reads as no location.
- Trashing a scene trashes its live shots and notes in the same op group (polish 5, Delete scene), so one restore
  brings the whole scene back. A board (5.0) goes the same way with its items. A folder (D.7) goes with the
  folders below it and the files in them (Folders, D.7 part 1).
- Restore (1.20, src/features/trash/trash.ts) brings back what an item needs to be seen again, in its op group: a
  frame or a note's scene when that's in the Trash too, with everything trashed with that scene (polish 5), and the
  frame's scene's numbers (unless locked). A frame's
  old picture comes back as the frame's picture, sending the one it has now to the Trash. A scene comes back with
  the frames and notes trashed in its op group (same `trashed_at` and `trashed_by`), not ones trashed before it.
  Since 6.24 an op group's time is strictly later than every earlier group's in the file, so two steps never share a
  time; files written before may hold such ties.
  Erased sketch strokes aren't listed in the Trash; undo brings them back.
- A deletion applied from a change file is the same `trash` op, with the person who applied it as `trashed_by`. Its op
  group also marks the suggestion applied (`status: approved`), so undoing the Apply undoes both.
- Views, rollups, call sheets, checks and MCP reads skip records with `trashed_at` set unless the caller asks for them.
- Empty Trash, after a confirm, deletes the trashed records, their children and their media bytes for good. Older ops
  that touched them lose those records' data and can no longer be undone. Named versions lose them too; backups keep
  them until they're pruned.
- As built in 1.21 (src/core/ops/ops.ts, `emptyTrash`), in one transaction: every trashed scene, shot, note and media
  record and everything under it is deleted (an erased stroke on a frame still on the board stays, with its ops),
  and so are records that exist only in History and could only come back under what's deleted (a note made and
  undone in a deleted scene: every parent they ever had is gone); their ops keep their rows but `before` and `after` become null; an
  `empty_trash` group of `purge` ops (one per deleted record) is written with `undo_top` and `redo_top` null, so
  neither stack reaches past it; and stored pictures nothing left refers to (no record's props, no remaining op) are
  deleted with their thumbnails. A restore to a point before it never brings a deleted record back, and a record that
  sat under a deleted parent at that point stays where it is.
- Clean up old pictures (1.21, Settings → Storage, after a confirm) deletes stored pictures no record uses, live or
  in the Trash, though older ops may (a picture added and undone), and no named version's step shows (1.23). The log
  is unchanged; a step that brings such a record back shows its picture as removed. It deletes pictures only (Kevin,
  Dec 13): a row is a picture by its own stored type (`media_files.mime` `image/jpeg` or `image/png`), never a
  record's word, so a kept script's text (7.7, "The kept script"), a PDF's bytes (an attachment, an issued call sheet)
  and a file kept byte for byte are never among them. Empty Trash frees those when it deletes their record. One whose
  record was undone stays for the life of the project, unless History brings the record back and it is then trashed
  and the Trash emptied, or what it was under is deleted for good.

## Boards (5.0)

A `board` record (under the project) is one moodboard; its `board_item` records are what is drawn on it. Both record types
were always in the list, so there is no migration and no schema number (additive, approved with Phase 5 decision 1).

`board` props:
- `kind`: `moodboard`, or `deck` (5.5): a board of ordered page frames, presented page by page. Anything else reads as a moodboard.
  A deck also has `page_format` (`16:9`, `9:16`, `4:5`, `a4` or `letter`; the format "Add page" begins with; a missing or odd value
  reads as `16:9`) and, for `a4` and `letter`, `page_orientation` (`portrait` or `landscape`; missing reads as portrait). A deck has no
  `department` and a name; it lists in the Moodboard section with the boards, marked as a deck.
- `scene_ids`, `character_ids`, `location_ids` (5.4): lists of record ids, the scenes, characters and locations the board is about
  ("Linked to: SC 04, MAYA, Rooftop" in the board's strip). Missing or empty is none; an emptied list is taken off the record.
  Additive: no migration, no schema_version change. A linked record in the Trash is not shown, but its id stays in the list,
  so restoring it brings the link back; one deleted for good simply never shows. The links are read the other way (the boards
  that link to a scene, character or location) by scanning the live boards, never stored on the scene, character or location.
- `department`: a department id, or `null` for a free board. A department's board is made the first time it is opened,
  never ahead, so a new project has none. At most one board per department is outside the Trash; a department's board in
  the Trash is restored when that department's board is opened, never made twice.
- `name`: the board's name, or `null`. A department's board has `name: null` and reads as its department's label in the
  language in use (stored values never change with the language); a free board has a name. Renaming a department's
  board is not offered.
- Boards sort among the project's boards by `sort_key`, in the order they were made.

`board_item` props (5.0 had one kind, a rectangle; 5.1a added shapes in colour, text boxes and sticky notes):
- `kind`: `rect`, `ellipse`, `triangle`, `diamond`, `text`, `sticky` (5.1a), `picture`, `video` or `link` (5.1b), `connector` (5.2), `section` (5.3), `shot_card`, `scene_card`, `palette_card` or `brand_card` (5.4), or `page` or `field_card` (5.5). An item whose `kind` this version doesn't know is
  kept and not shown.
- `x`, `y`: the item's top left corner before rotation, in world units. World units are abstract: nothing in the file
  assumes pixels, so Phase 6's plans can give them a scale in metres.
- `width`, `height`: world units, never below 8. Anything smaller reads as 8.
- `rotation`: degrees, clockwise, round the item's centre; 0 up to but not including 360. Missing reads as 0.
- A shape (`rect`, `ellipse`, `triangle`, `diamond`; 5.1a) has optional `fill` and `stroke`, each a `#RRGGBB` string
  (read in either case, kept upper case; anything else reads as not set). Colours are stored as seen, not as theme
  tokens: board content is the person's, so it doesn't follow the theme and prints as seen. A shape without `fill` draws in
  the board's raised colour `#C9C1B1` and one without `stroke` with the board's ink `#16150F` 1.5px outline, as a 5.0
  rectangle always did (in the light theme; from 5.1a these are fixed, in both themes).
- **A missing colour reads as ink; board content is never themed.** A text box with no `color` is ink `#16150F`, on
  screen and in print, in light and dark. The board's canvas is always the paper `#EEE9DF` in both themes, so ink stays
  readable on it; only the controls around the canvas follow the theme. Anything that draws a board (the PDF of 5.6, a deck)
  resolves a missing colour the same way: ink for text and outlines, paper for the page, `#C9C1B1` for an unfilled shape.
  A shape's hit area is its bounding box.
- A `text` item (5.1a) has `text` (the words, with a newline character for new lines), `font_family` (a family name; default `Inter Tight`),
  `font_weight` (100 to 900, rounded to the nearest 100; default 400), `font_italic` (boolean; default false), `font_size` (world
  units, 4 to 1000; default 24), `color` (`#RRGGBB`; missing reads as ink `#16150F`) and `align` (`left`,
  `center` or `right`; default `left`). The box's `width` wraps the text; its `height` is what the text takes at that width
  and is written again whenever the text, font, size or width changes.
- A `sticky` item (5.1a) is a square note with `text`, the same font props (default size 20), `align`, and `color`: its
  background, one of six fixed colours `#FFE97A`, `#FFC9A8`, `#FFB8C8`, `#BFE8B0`, `#B5DDF5`, `#D9C8F0` (missing, or any colour outside the six, reads as
  the first). Its text is always ink (`#16150F`), whatever the theme; each colour passes AA (4.5 to 1) with that ink.
- A `picture` item (5.1b) has only geometry; its picture is its `media` child, a record of kind `image` under the item
  (as a frame's picture is its shot's child), with the props of any stored picture: `file` (the SHA-256 of the stored
  picture in `media_files`, at most 2560 px on the long edge, with its 640 px thumbnail in `thumbnails`), `mime`, `width`,
  `height`, `color_space`, and `source_name` and `source_path` (a pointer to the original, relative to the .sbd's folder
  when it is inside it, absolute otherwise; a pasted picture has neither). **The original is never embedded.** Placed, the
  item's long edge is 400 world units and its shorter edge keeps the picture's aspect. Several files dropped together land
  side by side, left to right, 16 units apart, from the drop point, in one op group. Copy, paste and duplicate make a new
  item and a new `media` record with the same `file`: the bytes are stored once. The copy lives inside the app and carries no bytes: pictures and video cards paste only into the project they were
  copied in (into another they are left out, with a notice, and the other kinds paste), and one whose stored picture has
  since been deleted for good is left out too.
- A `video` item (5.1b) has only geometry; its video is its `media` child of kind `video` (the props of a linked video,
  see Videos: `source_name`, `source_path`, `source_size`, `duration_frames`, `fps`, `width`, `height` and the rest),
  which keeps the file where it is, never copied in, with a `poster` (an image `media` record under the video, the first
  frame, from the frames' pipeline). The card draws the poster, the file name and the length as timecode; its playback
  copy is made as a frame's video's is. A card's video is its own record, not one shared with a frame's.
- A `link` item (5.1b) has `url` (http or https only; an address of any other scheme is not a link card) and an optional
  `title` the person types. The card shows the title, else the address's host and path. Nothing is fetched: no title or
  preview is ever read from the page.
- Trashing a picture, video or link item trashes the item only; its `media` child stays under it, so Restore brings the
  item back whole. Empty Trash deletes the item with everything under it, and the stored picture bytes with them unless
  another record (a frame's picture, another item) or an older step of one still names the same `file`.
- A `connector` item (5.2) joins two things on the board and has no `x`, `y`, `width` or `height` of its own: its path is worked
  out when it is drawn, from its ends. Its props:
  - `from` and `to`: each an object, either `{ "item": <board_item id>, "side": "top" | "right" | "bottom" | "left" | "auto" }`
    (attached) or `{ "x": number, "y": number }` (free, world units). An unknown side reads as `auto`, which picks the side
    facing the other end each time it is drawn. An end that is neither reads the whole connector as unknown (kept, not shown).
  - `route`: `straight` (default), `elbow` (right angles only: it leaves an attached side perpendicular and at least 16 units
    out, then turns at right angles, at most five segments: out, across, along, across, in; between two free ends, one bend; it
    never crosses either box it joins, and two facing sides closer than 32 units split the room, each leaving by half of it) or `curved` (a cubic Bézier
    whose control points leave each attached end perpendicular to its side by a third of the distance; a free end aims at
    the other end). For a turned item the side is the turned side: anchors are the rotated side midpoints, and an elbow
    uses the right angle nearest the turned side's normal.
  - `start_head` and `end_head`: `none` or `arrow` (defaults `none` and `arrow`). The head sits at the very end, pointing
    along the last segment's direction.
  - `color`: `#RRGGBB`; missing reads as ink `#16150F` (board content is never themed). `width`: line width in world units,
    0.5 to 24, default 1.5. `label`: text drawn at the path's middle on a paper patch; missing or empty is none.
  - An attached end follows its item live: moving, resizing or turning an item writes nothing to its connectors. A new
    connector is given a sort key before every other sibling's, so it draws under the items it joins. A connector whose
    attached item is in the Trash, or gone, is not shown until the item is back. A connector may be attached to an item of
    its own board only.
  - Trashing an item trashes the connectors attached to it in the same op group (same `trashed_at` and `trashed_by`).
    Since 6.24 an op group's time is strictly later than every earlier group's in the file, so two steps never share a
    time; files written before may hold such ties. The
    Trash does not list those: it lists the item, and Restore brings the item back with every connector trashed with it, even
    when the connector's other item is still in the Trash: it then stays hidden until that item is back, and is never listed on
    its own. A connector deleted on its own is listed ("Connector on Camera board")
    and restored alone; if one of its items is in the Trash it stays hidden until that item is back. Empty Trash deletes a
    connector listed on its own as any other row, and every connector attached to an item it deletes, live or in the Trash, so
    none is left hanging from nothing.
  - Copy and paste: a connector copied with both of its items is pasted attached to their copies; copied without one of them
    (or with a picture left out of a paste) that end is pasted free where it was; an end that was free moves with the paste.
    The text put on the system clipboard is the connector's label, if it has one.
  - Quick-create (the "+" handles beside one selected sticky note, shape or text box, or ⌘⌥ + an arrow, Ctrl+Shift on Windows):
    one op group makes a copy of the item's kind and style (text empty) 80 units beyond the chosen side, aligned to it and
    turned as it is, and a connector from the original's side to the copy's facing side.
- A `section` item (5.3) is a frame that groups what lies inside it: `x`, `y`, `width`, `height` like any item and no
  rotation (always upright; a stored `rotation` reads as 0), `name` (text, may be empty or missing: it then shows "Section"),
  and `color`, one of six light tints `#E4E8D2`, `#DCE6EE`, `#EEDDD2`, `#E6DDEE`, `#F2E7C9`, `#D6EADF` (missing, or any
  colour outside the six, reads as the first; each passes AA, 4.5 to 1, with ink `#16150F`; fixed, never themed).
  - **What a section holds is worked out, never stored.** It holds the items, and the other sections, whose upright
    rectangle (rotation included) lies wholly inside its box, found again each time it is needed (when a gesture starts, a
    nudge or a layout command is written, a count is announced). Items keep the board as their parent; no record changes
    when something is put in a section or taken out of one, and nothing in the file lists a section's contents.
  - Moving a section (a drag, an arrow-key nudge, Align or Tidy up) moves what it holds in the same op group, by the same
    distance, and the free ends (`{ x, y }`) of connectors that lie inside its box. An attached end follows its item as in
    5.2. Resizing a section moves nothing else. Items already moving with the selection are not moved twice.
  - Draw order: sections first, then connectors, then every other item. Among sections, one wholly inside another is always
    drawn above it, and otherwise the sibling order decides. A section is under what it holds, and its z-order commands
    (forward, backward, front, back) move it among the sections only. A section drawn round other sections is also given a
    sort key before the first of them.
  - The name is drawn above the section's top left corner, 16 world units in Inter Tight bold, and is part of its hit area.
  - Delete trashes the section only; its contents stay where they are. Copy, paste and duplicate of a section alone copy
    only the section; with its contents selected as well they come too. The Trash lists it as "Section 'Act One' on Camera
    board" ("Section on Camera board" without a name).
  - Layout commands change `x` and `y` only (Align, Distribute, Tidy up). The group holds a row for every item the command
    covered, moved or not, which is how History says "Aligned 3 items".
- A **live card** (5.4) shows a record of the project as it is now. It stores which record it shows and nothing it draws: `x`, `y`,
  `width`, `height` and `rotation` like any item, and
  - `shot_card`: `shot_id`, the frame. Drawn from the frame as it is: its picture (the thumbnail, the full picture up close, cropped as
    the storyboard crops it) or else its sketch, its number exactly as on the slate, its shot size, lens and movement, and its
    status shape (Have ■, Need to shoot □, Source ◩).
  - `scene_card`: `scene_id`, the scene. Its heading as the board shows it ("SC 04 INT. KITCHEN — NIGHT"), how many frames it has,
    and its first four frames' thumbnails.
  - `palette_card`: `scene_id`. The scene's `palette` (see Storyboard props) as it is now, swatches in order with their hex.
  - `brand_card`: no other prop. The project's company (see Project record props): its name, its logo picture, brand colours
    and brand fonts, each font set in its own face.
  A card whose frame or scene is in the Trash is drawn dimmed with "In the Trash" and stays on the board; one whose record is gone
  for good says "Shot removed" or "Scene removed". Neither is an error, and nothing is written to the card. Edits to the frame
  change the card with no op on the card. Cards keep their aspect when resized. Copy and paste within the project copy the
  card; into another project a card naming a frame or scene is left out (with the notice of 5.1b), since its record is not there.
  Double-click or Enter on a shot or scene card selects the frame or scene in the Storyboard (one in the Trash opens the Trash
  tile filtered to it instead). The Trash lists a card as "Shot card 4A on Camera board" and History as "Added shot card 4A".
- A **page** (5.5) is a frame of a deck, like a section but with a format: `x`, `y`, `width`, `height` like any item, always upright
  (`rotation` is 0), and
  - `format`: `16:9` (1920 × 1080), `9:16` (1080 × 1920), `4:5` (1080 × 1350), `a4` (1240 × 1754) or `letter` (1275 × 1650), in world
    units, portrait; an odd or missing value reads as `16:9`. `orientation` (`portrait` or `landscape`, for `a4` and `letter` only; the size
    is swapped for landscape). The size is written when the page is made; resizing keeps the format's ratio and rewrites `width` and `height`.
  - `name`: may be empty. `background`: `#RRGGBB`, default `#FFFFFF`; board content, never themed.
  - **Page order is the pages' sibling order** (`sort_key` among the pages only); a page's number is its place in it. Z order commands
    leave pages alone.
  - **What a page holds is worked out, never stored**, as for a section: the live items wholly inside its box. Moving a page moves them
    in the same op group (and the free ends of connectors inside it). An item inside no page is working space: it is never printed
    or presented.
  - Pages are drawn with the sections, under the connectors and the items; a section wholly inside a page is drawn above it. The page's
    number and name are drawn above its top left corner. Pages exist only on a deck.
  - Add page puts a page of the deck's format 200 units right of the last page (level with it); Duplicate page copies the page and
    what it holds (connectors among them) in one op group; Delete page trashes the page alone and what it held stays as working
    space; reordering is one `move`. The Trash lists a page as "Page 3 'The look' on Pitch deck" and History as "page 'The look'".
- A **field card** (5.5) shows one field of the project as it is now, like the live cards of 5.4: `field` (`title`, `logline`, `format`,
  `runtime`, `company`, `dates`, `cast` or `crew`) and the text style of a text box (`font_family`, `font_weight`, `font_italic`,
  `font_size`, `color`, `align`), no `text`. `title` is the project's `title`; `logline`, `format` and `runtime` are the project's
  production details; `company` the attached company's name; `dates` the first and last shoot day (or "Dates to come"); `cast`
  each character and who plays them; `crew` the people outside Cast by department in call-sheet order, name and role. Never a phone,
  an email, an address or a note: decks go to clients. A field with nothing to show draws its name muted on screen and nothing in a
  presentation. Edits to the project change the card with no op on the card.
- A font is named, never stored: `font_family`, `font_weight` and `font_italic` are all a board keeps. The bundled fonts
  (Inter Tight, JetBrains Mono, Archivo, Bodoni Moda, Jost, Outfit) come first, then this computer's, listed through
  Rust (font-kit; CoreText on macOS, DirectWrite on Windows, so Adobe Fonts that are activated appear). A board that names
  a font this computer lacks draws it in Inter Tight and says so once; the name stays stored, so the right font shows
  again on a computer that has it. The font's OpenType `fsType` bits are read when its bytes are loaded and kept in memory
  for the PDF rule of 5.6 (a font whose bits forbid embedding is never embedded); they are not stored in the project.
- **Z order is the sibling order** (decision 1's "z order"): the items' `sort_key`s, back to front, as for every record's
  ordered children (src/core/ops/order.ts). Bringing an item to the front is a `move` op to a key after the last item's;
  a reorder of several items writes those items' rows only. The first is at the back. Siblings in the Trash, and items
  of a kind this version doesn't show, keep their keys and are never moved or tied: a new key is made between them and
  the neighbours, so no two siblings share one. A reorder that changes nothing among the items that show writes nothing.

Edits are ops like any other. Typing into a text box or sticky note in place is one op group, written when editing ends
(Escape, or a click outside), never one per keystroke; a new text box left empty writes nothing at all. A property
change on several selected items is one group. One gesture is one op group: a drag, a resize, a rotate or a reorder of several items is
one group, written when the gesture ends; a nudge by an arrow key is one group per key press; a paste is one group.
Selection, tool and each board's view (zoom 10% to 800%, and where it is looking) are view state, kept in memory for the
session: never an op, never in the project.

Deleting a board or an item is a `trash` op, so the Trash lists it (a board by its name or department; an item as
"Rectangle on Camera board") and Restore is a `restore` op. Trashing a board trashes its live items in the same op group
(same `trashed_at` and `trashed_by`); restoring the board restores those items, not ones deleted before it. Restoring an
item whose board is in the Trash brings the board back with it. Both kinds are among what Empty Trash deletes, a board
with everything under it. Views skip trashed records. Boards and items are in both JSON exports (the Trash and History
only in the full archive) and round-trip with every other record.

## Project record props

These need no table change: they're props on the project record. They're listed because the web review copy, exports
and MCP read them.

| Prop | Value | Notes |
|---|---|---|
| state | `draft`, `active` or `archived` | Archive Project sets `archived`. New projects start as `draft`, as in the prototype; a missing value reads as `active`. The production stage is a separate prop, `stage` |
| stage | `discovery`, `contract`, `preproduction`, `production`, `editing`, `revising`, `pending_invoice`, `complete`, or null | 3.1. The job's progress, as in Kevin's Notion projects; null or missing means none. Never mixed with `state` |
| logline, format, runtime | text | 3.1. Free text: `TVC · 60s`, `12 min` |
| client | `name`, `company`, `email`, `phone` (text) | 3.1. The client contact. Private: shown in the app, never logged. Fields this version doesn't know are kept |
| deliverables | array of `id` (UUID), `text`, `done` (true or false) | 3.1. The deliverables checklist, in order. Fields this version doesn't know are kept |
| company | `profile_id`, `name`, `address`, `phone`, `email`, `website` (text), `logo_id` (a media record under the project, or null), `logo_source` (a mark of the logo copied, to tell whether the profile's changed), `brand_colors` (up to 8 `#RRGGBB`, upper case, each once; 5.4), `brand_fonts` (up to 3 font family names; 5.4) | 3.2. The production company, copied from a profile saved in the app's settings on some computer; it stays as copied until Update from profile. Its logo is a picture (schema 3) whose media record has `role` = `company_logo`; replaced or detached, it goes to the Trash, which doesn't list it on its own (undo brings it back with the company) but counts and clears it with Empty Trash. `logo_source` is null when the project holds no logo. Fields this version doesn't know are kept. `brand_colors` and `brand_fonts` (5.4, the brand kit) are copied from the profile on attach and on Update from profile, as the other details are; a company copied before 5.4 has neither, which reads as none. Anything in them that isn't a `#RRGGBB` colour, or past the limits, is dropped when read |
| theme | object (below) | Phase 1 |
| watermark | `text`, `position` (`top-left`, `top-right`, `center`, `bottom-left`, `bottom-right`), `opacity` (0.05 to 1), `applies_to` (any of `pdf`, `png`, `review`) | 1.24, Watermark Settings. Missing, or empty text, means no watermark |
| aspect_ratio | `2.39:1`, `2:1`, `1.85:1`, `16:9`, `4:3`, `1:1`, `4:5`, `9:16` | 1.6. The storyboard's frame shape; missing reads as `16:9` |
| shot_letters_allow_io | true or false | 1.6. Shot letters skip I and O unless this is true |
| look | text, at most 1,000 characters | 7.9. The project's "look" line for image prompts (film stock, references, what to avoid), typed once in Project details and added at the end of every frame's Copy image prompt. Missing or empty means none; a longer value is cut to 1,000 characters when read |
| assistant_contact_details | `true`, or missing | Kevin, Dec 6 (Phase 7 decision 14). `true`: an AI assistant reading the project through the MCP server may read its stored contact details (a person's phone and email; a location's address, contact name, phone and email, parking and coordinates; the nearest hospital's address, phone and coordinates; the client and the company's contact), set from Settings → AI assistant, "Let the assistant read contact details". Missing (or anything but `true`) means never: the server leaves them out of every answer, as before. Turned off, the prop is taken off. Additive: no schema number, no migration; an older version keeps it as it is and gives no contact details |

Changing any of them is an op, so it undoes and shows in History.

## Storyboard props (1.6)

Scenes are `scene` records under the project, and each frame is a `shot` record under its scene (one panel per
shot), both ordered by `sort_key`. Like every prop, a missing or unreadable value reads as empty.

| Record | Prop | Value | Notes |
|---|---|---|---|
| scene | number | text | As in the script and on the slate: `4`, `4A`, `12`. A scene added between 4 and 5 is `4A` |
| scene | name | text | Shown as the heading until INT/EXT or DAY/NIGHT is set. Older files may have `heading` instead |
| scene | int_ext | `INT`, `EXT`, `INT/EXT` | |
| scene | day_night | `DAY`, `NIGHT`, `DAWN`, `DUSK`, `MAGIC HOUR` | |
| scene | location_id | record id | A `location` record (1.12, script import). Set from the board's "/" menu, by name |
| scene | page_eighths | integer | Script length in eighths of a page (1.17); shown as "1 3/8 pg" |
| scene | character_ids | array of text | Speaking characters, as the ids of the project's `character` records, in the script's order (schema 12; `characters`, an array of names, before it) |
| scene | breakdown_props, breakdown_wardrobe, breakdown_vehicles, breakdown_stunts, breakdown_vfx | array of text | 7.7: the scene's five breakdown lists, plain lines (see Scene breakdown). Missing for an empty list |
| scene | palette | `{ size, colors: [{ hex, locked? }] }` | Polish PP (approved Nov 5; a prop, no table change). The scene's colours from its frames' pictures: `hex` is sRGB `#RRGGBB` as shown on screen (a Display P3 picture is converted colour-managed), `locked` keeps a colour in place when the rest are generated again, `size` (1 to 16, default 8) is how many Generate makes. Missing for a scene without one, as in every older file. With no colours it keeps only its `size`. Fields this version doesn't know are kept |
| location | name | text | 1.12. As typed in the "/" menu, or as the script writes the place (`DINER - BACK ROOM`) |
| character | name | text | 1.17. A speaking character from script import, without extensions such as (V.O.). One per name, whatever its case |
| character | cast_id | id | 3.5b. The person who plays them; missing, trashed or gone reads as no one |
| scene | numbers_locked | true or false | Locks the scene's shot numbers (below) |
| scene | department_approvals | object by department id | 3.6b (schema 9). `{ "camera": [{ "name": "Kevin Matos", "roles": ["dp"], "at": "<ISO time>", "basis": "3:<14 hex digits>" }] }`: the director's or the DP's sign-offs on the whole scene, named as shot approvals were (the approver's name as it was then, or initials, or empty; one person who is both is one approval with both roles). `basis` fingerprints what the department touched in the scene when it was given (cyrb53 over canonical JSON, src/core/model/sceneApprovals.ts). From 3.18 it starts `3:` and covers what `2:` does plus the scene's `character_ids` and `characters` for every department, and each live frame's `t_stop`, `support` and `height` for `camera` and `grip-electric`. A `basis` starting `2:` (3.15's rule) is still read by it, which covers, for every department, the shared fields: the scene's `name`, `heading`, `int_ext`, `day_night` and `location_id`; its live frames in sibling order, each with its `action`, `dialogue`, `size`, `lens_mm`, `move`, `crop`, `clip` and `location_id`, its picture's stored file (the media record's `file`, a sha256) and its strokes' ids; and, for that department alone, its own entry in each frame's `department_status` but `priority` and `approvals` (its `working`, `done` and notes; a value of `false`, `null` or `""` is the same as none). A `basis` without a prefix was made by 3.6b's rule and is still read by it: the scene's props but this one; its live frames and note cards in sibling order, each frame's props but `department_status`, its picture's file and its strokes' ids; and that department's `working` and `done` on each frame. A prefix this version doesn't know reads as changed. Each sign-off is read by the rule it was made with, so a new rule never turns one changed; given again, it takes the newest. When it no longer matches, the app shows "Changed since approval". Missing or empty for a scene without approvals. Departments, approvals and fields this version doesn't know are kept as they are |
| shot | number | text | The full slate number, `4B`; stored, so exports and editors see exactly the board's numbers |
| shot | title | text | Nov 5 (a prop, no table change): an optional title, "Mary wipes the counter", edited in place. Missing for none, as in every older file; an emptied title is taken off |
| shot | size | `EWS`, `WS`, `MS`, `MCU`, `CU`, `ECU`, `INSERT` | |
| shot | lens_mm | number | Focal length |
| shot | t_stop | number | |
| shot | support, height, move | text | From lists in the inspector (1.8); free text is kept |
| shot | status | `have`, `need`, `source` | A new frame is `need` |
| shot | action, dialogue | text | |
| shot | department_status | object by department id | Polish 6 (schema 6). `{ "camera": { "priority": true, "working": true, "done": true, "note": "Use the B body" } }`: only what's set. `note` (D.3d, Kevin Dec 8): the department's own note on the frame, text up to 2,000 characters, trimmed, `''` or absent for none; typed in the Inspector under that department, by anyone (a focus view, not access control). Until schema 9 an entry also kept `approvals`, the frame's own sign-offs by the director or the DP (`{ name, roles, at }`); migration 9 moved them to the scene (`department_approvals`) and took them off. One read from an older point in History is written back as stored. Ids and fields this version doesn't know are kept as they are. Department ids: src/core/model/department.ts |
| shot | departments | array of department ids | Before schema 6 only: read as Priority, taken off by the migration |
| shot | media_id | record id | 1.11. The `media` record the frame shows, a child of the shot. Missing for an empty frame |
| shot | crop | `{ x, y, zoom }` | 1.11. How the picture sits in the frame (below). Missing means centred at zoom 1 |
| shot | picture_ai | true | 7.9. The frame's picture is marked as an AI-generated image, set by hand in the Inspector. Missing means not marked (only `true` counts). It belongs to the picture: any edit that replaces or removes the frame's picture (`media_id` changed or taken off) takes `picture_ai` off in the same op. Shown as an "AI" tag on the board, in the storyboard PDF and as a column in the shot list CSV, headed in the export's language ("AI image", "Imagen IA") and filled "yes" / "sí" or left empty, on every export at a fixed place after the built-in columns and before the custom fields, so no column shifts when a frame is marked; never drawn into exported PNG frames. The mark is the frame's, not the picture record's: it stays while the frame still shows that picture, so restoring from the Trash the picture the frame still names keeps it, and a picture restored after the frame moved on to another comes back unmarked (undo brings the mark back with its picture) |
| shot | shoot_day_id | record id | 3.7. The `shoot_day` it's shot on. Missing, in the Trash or gone reads as unscheduled |
| shot | custom | object of text by field name | 1.19. The frame's own fields (`{ "Drone": "Mavic 3" }`), in the order added. Missing when it has none. The project's list of field names isn't stored: it's every name its live shots use |

**Sketches** (1.13, src/features/storyboard/sketch/strokes.ts). Each stroke of a frame's sketch is a `stroke` record
under its shot, ordered by `sort_key` as drawn, so the History never copies earlier strokes into later ones.

| Prop | Value | Notes |
|---|---|---|
| tool | `pen`, `arrow`, `box` | A box is a framing rectangle |
| points | array of numbers | x, y, x, y… as fractions of the frame (0 to 1 across and down), to four places. An arrow or a box has two points: its ends, or two corners |
| width | number | Line width as a fraction of the frame's height: 0.004, 0.008 or 0.016 |
| pressures | array of numbers | One per point, 0 to 1, only when a pen reported real pressure; a stroke without it has one width |

The eraser takes off whole strokes it touches: each pass, and Clear, trashes them in one op group, so one undo brings
them back. Erased strokes are trashed records, not things a person deleted: the Trash tile (1.20) leaves them out, and
Empty Trash purges them with the frames they belong to.

Strokes are fractions of the frame, so a change of the project's aspect ratio stretches a sketch to the new shape,
while the frame's picture re-crops instead. Redraw a sketch after changing the aspect ratio of a boarded project.

**Notes and locations** (1.12). A note card is a `note` record under its scene, ordered among the scene's shots by
`sort_key`, with one prop, `text`. Notes take no shot number. A `location` record sits under the project with one prop
so far, `name`; the "/" menu reuses a location whose name matches, whatever its case, before it makes a new one.
Phase 3 adds addresses, contacts and parking. New sort keys among a scene's shots and notes are worked out with the
trashed ones included, so a restored item never shares a key with one added since.

**Frame pictures** (1.11, src/features/storyboard/framePictures.ts). A frame's picture is a `media` record under its
shot, and the shot's `media_id` names it. Replacing or removing the picture trashes that media record in the same op
group, so undo brings it back and the bytes stay for History. Several pictures dropped or pasted at once land in one
op group, so one undo takes back the drop. The picture always fills the frame at the project's aspect ratio: at zoom 1
it just covers it, cropped on its long side; `zoom` goes up to 4; `x` and `y` (0 to 1, across and down) are the point
of the picture at the frame's centre. A reader clamps the crop, so the picture never leaves a gap, even after the
aspect ratio changes. src/core/media/crop.ts does the arithmetic.

**Shot numbers** (src/core/model/shotNumbers.ts). A shot is its scene's number plus a letter: A to Z, skipping I and
O unless the project allows them, then AA, AB. While a scene is unlocked, its numbers follow the board, so adding,
moving or deleting a frame renumbers the scene in the same op group. Locked, every shot keeps its number, even if the
scene is renumbered; a new frame takes the next letter after the highest ever used, trashed frames and the scene's
slate numbers included (schema 5, above), so no number in a locked scene is given out twice. Unlocking renumbers the scene to follow
the board again.

### theme

| Field | Notes |
|---|---|
| version | 1 |
| source | `default` (no image: the kit's theme), `image` (from the logo or key image) or `manual` (accent typed in) |
| image_id | The `media` record of the logo or key image, a child of the project; null for `default`. Replacing the image, or Reset to default, trashes that record in the same op group (1.16) |
| mode | `light` or `dark`: the project's preferred mode. A person's Appearance setting can override it |
| candidates | The extracted accents, most saturated first, usually 3 or 4 |
| accent_picked | The accent the person chose or typed, before the contrast adjustment |
| family | The background family the accent's hue snapped to: one of `paper`, `sand`, `clay`, `rose`, `plum`, `violet`, `navy`, `slate`, `teal`, `sage`, `olive`, `ochre` |
| generator | Version of the generator that produced `tokens` |
| tokens | `light` and `dark`, each with `bg`, `surface`, `surface_raised`, `border`, `border_top`, `text`, `text_muted`, `text_inverse`, `accent`, `accent_contrast` |

- The tokens are stored, not recomputed when the project opens, so a newer generator never changes an approved look.
  Regenerate in Settings → Theme recomputes them on purpose.
- A project with no `theme` uses the default theme. No migration writes one in, so every change to a project's theme
  is an op in History (decided Nov 2).

## Migrations (milestone 0.4)

- Migrations live in src/core/storage/migrations, numbered from 1; a file's schema version is the number it has run.
- Before upgrading an existing file, a copy (a clone on a Mac, as below) is written beside it as
  `<name>.sbd.bak-v<from>-YYYY-MM-DD HH-mm` (local time). Migration backups are never pruned.
- Each migration runs in its own transaction together with its `schema_version` bump, so a failure leaves the file at
  the last version that completed.
- A file from a newer schema is refused, unchanged, with "Update Storiiboard to open it".
- A file without a `meta` table is refused as "not a Storiiboard project", unless the app has just created it empty.
  Nothing is added to a file that isn't a project.

## Backups (milestone 0.4; clones and the cap Nov 3)

- Every 5 minutes while a project is open, and only if it changed since the last backup, a copy is written to
  `Backups/<Project> YYYY-MM-DD HH-mm.sbd` in the folder that holds the .sbd. `<Project>` is the .sbd's file name and
  the time is local, for example `Backups/Bey County 2026-11-02 14-05.sbd`. A second backup in the same minute (Back
  up now, Compact project) is `Bey County 2026-11-02 14-05 (2).sbd`, then `(3)`: a name never carries a time that
  hasn't come yet (Kevin, Nov 4, 1.28). Pruning orders a minute's copies by their number.
- A project in a synced folder (iCloud Drive, Dropbox, Google Drive, OneDrive) keeps them in the app's data folder on
  this computer instead (1.4), so a full copy doesn't upload every 5 minutes or sync into conflicts. The folder is
  `Backups/<Project> <key>/` there; Files next to a project, below, has the key. Settings → Backups can keep them next
  to the project.
- On a Mac a backup is an APFS clone of the .sbd (`clonefile`), taken between transactions so nothing in it is
  half-written; with a `-journal` left beside the file by a write that didn't finish, it's a full copy instead. A clone
  shares every block the project hasn't changed since, so it takes almost no space; Time Machine and other copy tools
  still see a complete file. Sharing blocks also means a clone covers a damaged or wrongly edited file, not a failing
  drive.
- Where a clone isn't possible (Windows, exFAT and other drives that aren't APFS, a backups folder on another volume),
  the backup is a full copy made with SQLite's online backup API, up to 1024 pages (4 MB) a step, fewer on a drive
  slow enough that a step takes over 20 ms. Between steps the app lets go of the project, so edits go on, and they
  reach the copy as they're made. The copy is written to `<backup>.partial`, flushed to disk between steps, synced
  once more at the end and only then renamed, never over an existing file. A copy cut off by closing the project or a
  sync replacing it is deleted at once; one cut off by a crash or a quit is deleted when the next backup starts. It
  never sits under a backup's name.
- A copy that finds the file held by another program for about ten seconds stops with "Another program is using the
  project file, so the backup stopped."; the next one tries again.
- Either way the file is never copied with a raw file copy, and each backup is a complete .sbd that opens on its own.
  From D.7 part 4: a scheduled full copy keeps each stored file's bytes once, in `files/<sha-256>` in the backups
  folder, and is then no longer complete on its own: Open backup puts the bytes back (Backups: the store (D.7, part 4)).
  A clone, a migration backup and a backups folder inside a synced folder stay complete.
- Measured Nov 3 on a 614 MB project (1000 frames), with an edit every 5 ms on this Mac, where a commit takes about
  14 ms: a clone took under 15 ms and held an edit at most 29 ms; a full copy took about 3 s and held an edit at most
  25 ms. `VACUUM INTO`, used before, held an edit for 1.2 s. The test is `measures_how_long_a_backup_holds_up_an_edit`
  in src-tauri/src/sbd.rs. Windows, which always makes full copies, hasn't been measured; CI runs the copy's tests
  there.
- "Changed" means a row was written through the open connection since the last backup. Opening a project (its
  migration, its `app_version`) doesn't count, so opening alone never makes a backup.
- Pruning runs after each backup. It keeps the newest 12 backups, plus the newest one from each of the last 14 calendar
  days (today included), and deletes the rest. Both numbers are in Settings → Backups.
- Then a cap: a project's backups share 5 GB (10^9 bytes). Each counts the space only it takes, which is what deleting
  it alone would free: all of a full copy, and for a clone only the blocks no other file still shares (APFS's private
  size), which starts at nothing. A drive that keeps no private sizes (exFAT, HFS+, a network share) counts every
  backup in full. Over the cap, the oldest go first, but the newest 3 always stay, however large. For clones the total
  is a lower bound: a block two old clones still share, and the project no longer has, counts for neither, so the cap
  bounds full copies and only roughly bounds clones.
- Pruning touches only this project's own backups, never other files in the folder: names are made and parsed in
  src/core/storage/backups.ts, and the Rust side refuses to write or delete any name that isn't this project's.
- "Open backup" opens a copy of the backup as a separate project. The original is never overwritten without asking.
  There is no restore of a backup over the project: Open backup is the app's only way back to one. From D.7 part 4:
  for a backup in the store's form it rebuilds a complete .sbd, and says which files it couldn't find; pruning also
  deletes stored files no backup names, and the cap counts each stored file once.
- From D.6b's additions every scheduled backup and every migration backup gets a `meta.file_id` of its own, written
  into the backup before it carries its name (into `<backup>.partial` through the copy's connection for a full copy,
  into a clone made at `<backup>.partial` on a Mac, then renamed), never into the project, with null `file_id` in each of its `copies`
  entries still lacking one (within the row's bound, the row never dropped); it is the one write the app makes into a
  backup, and the rest of the file is as it was (from D.7 part 4: a full copy's store form also takes its stored
  files' bytes out, changing no value). The project itself gives its own entries its id when it opens. The project's id, and so its local backups folder, never changes. So
  a backup is a twin of the project for its department copies: opened directly, or put back over the project by hand,
  it asks one question before it updates a copy, and reads every copy as untrusted until it is answered. Open backup's
  copy gets another id of its own. Before these additions a backup, and Open backup's copy, kept the project's id: a
  backup made by an older version, opened directly, still reads as the project until it ages out (14 days at most with
  the default settings).
- Migration backups (`<name>.sbd.bak-v<from>-YYYY-MM-DD HH-mm`, made before any migration) are separate and are never
  pruned.

## Change files (.sbdchanges)

Suggestions made on the web review copy, and the assistant's (Phase 7 decision 3), come to the desktop as a change file. Importing one never edits the
project: it adds the suggestions to the review queue, where a person applies or rejects each one. The desktop imports
change files from Phase 7; the assistant writes them from Phase 7, the web from Phase 9.

A change file is one UTF-8 JSON object:

```json
{
  "format": "storiiboard.changes",
  "version": 1,
  "id": "8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11",
  "project_id": "0b6e2d0a-3f5c-4d8e-9c1a-7e2f4b5a6c3d",
  "project_name": "Harbor Lights",
  "review_copy": { "id": "c41d…", "published_at": "2026-11-20T18:00:00.000Z" },
  "created_at": "2026-11-21T09:12:00.000Z",
  "created_by": "web",
  "people": [
    { "id": "r1", "name": "Ana Ruiz", "role": "client", "person_id": "5a9e…" }
  ],
  "suggestions": [
    {
      "id": "f2b7…",
      "kind": "trash",
      "target": { "id": "9c3e…", "type": "shot", "label": "SC 04 · 4B", "updated_at": "2026-11-20T17:41:09.000Z" },
      "author": "r1",
      "created_at": "2026-11-21T09:10:31.000Z",
      "note": "We have this in 4A.",
      "data": {}
    }
  ]
}
```

| Field | Notes |
|---|---|
| format, version | `version` goes up only for a change an older app can't read safely. Adding a kind or an optional field doesn't change it here, in version 1, whose reader keeps a suggestion of a kind it doesn't know as one it can't apply. A copy's signed file (version 2 on) refuses a whole file for an op kind it doesn't know, so there a new op kind is a change an older app can't read safely, and the version goes up (Version 3: a copy's folder moves). An app refuses a newer version with "made by a newer Storiiboard" |
| id | This file's id: a UUID, lowercase. A writer never adds to a change file it already wrote: more suggestions go in a new file with a new id (7.1 round 3), since the folder skips, whole, a file whose id it has brought in. 7.6's assistant writes this way |
| project_id | The project record's id. A file for another project is refused |
| project_name | Optional (7.1): the project's name as the writer saw it, shown as text when the file is refused for another project |
| review_copy | Optional (7.1): the published review copy the suggestions were made on. Read by nothing yet |
| created_by | What wrote the file: `web` (the review copy, Phase 9) or `mcp` (the assistant, Phase 7). Shown as text, never trusted |
| people | Who made the suggestions: `id` (the key `suggestions[].author` names), name, Team role and, when known, their `person` record. Never contact details: any other field of a person is left out |
| suggestions[].id | Becomes the suggestion record's id, so importing the same file twice adds nothing. A UUID, lowercase |
| suggestions[].kind | What's suggested (below) |
| suggestions[].target | The record, its type, a label as the reviewer saw it, and its `updated_at` in the review copy; for a `create`, only the type and the label |
| suggestions[].data | Kind-specific (below); empty for `trash` |

Kinds (7.0, Kevin, Nov 16: Phase 7 decision 4). Format version 1 knows four; each is written here before it is built:

| Kind | Means | Status |
|---|---|---|
| `trash` | Send a frame, scene or note to the Trash | v1 |
| `update` | Change some of a record's fields | v1 (7.0) |
| `create` | Add a frame, scene or note | v1 (7.0) |
| `reorder` | Move a frame or note to a new place | v1 (7.0) |
| `restore` | Bring an item back from the Trash (the web's Trash view) | Reserved: waits for the departments' "changes" body |
| `comment` | A comment on a frame, plan or call sheet | Not planned for version 1 |

A person **Applies** or **Rejects** each suggestion, one by one (Phase 7 decision 5): every Apply and every Reject is
an op group of its own, so each can be undone, and undoing either brings the suggestion back to `pending` and the
project to as it was. The stored status stays `approved` or `rejected`; only the words people see say Apply. "Apply
the rest" (7.2) is a run of single applies, each its own group.

### What a suggestion may touch

One table in the code (src/core/model/suggestionScope.ts), by record type, kind and field, with a check for each
field's values. The assistant's row (Phase 7) allows:

| Record | Kinds | Fields |
|---|---|---|
| `shot` (a frame) | `trash`, `update`, `create`, `reorder` | `title`, `size`, `lens_mm`, `t_stop`, `support`, `height`, `move`, `status`, `action`, `dialogue`, `location_id`, `shoot_day_id`, `gear_ids` |
| `scene` | `trash`, `update`, `create` | `name`, `int_ext`, `day_night`, `location_id`, `page_eighths`; `breakdown_props`, `breakdown_wardrobe`, `breakdown_vehicles`, `breakdown_stunts`, `breakdown_vfx` (7.7) |
| `note` | `trash`, `update`, `create`, `reorder` | `text` |
| `shoot_day` | `update` | `gear_ids` (the day's gear list), `call_time` and `wrap_time` (its crew call and wrap, the call sheet's calls) |
| `callsheet` | `update` | `notes`, `safety_notes`, `department_calls`, `person_times` |

Never people's contact details, project settings, files, pictures, sketches or other media; never shot or scene
numbers or their locks, approvals, department status, Seen, `trashed_at` and `trashed_by`, custom fields, a frame's
setup or lens pick, or a scene's characters (`character_ids`: no edit of the app sets them by hand; 7.7's breakdown
brings them back with one). Plan items join the row in 7.6. A row's words ("What the assistant can suggest") are made from the
table, so they always say what the rule allows.

Apply only does what a person could do by hand, with the same edit the app makes. So scenes have no `reorder` (no one
can move a scene on the board today), and a suggestion can empty a field only where a person can empty it: a frame's
title, lens, T-stop, support, height, move, own location, shoot day and gear; a scene's time of day and length; a
note's text (to ''); a day's gear list, crew call and wrap; a call sheet's notes and each call or time.
A frame's size and status and a scene's INT/EXT and location can be changed but not emptied; a frame's action and
dialogue, and a scene's name, are emptied as text ('').

A call sheet is named by its day: `target.id` is the `shoot_day`'s id and `target.type` is `callsheet`, since a day has
no `callsheet` record until its first note (Call sheet props, 4.1). Applied to a day with none, it makes the record with
the fields, as the first note typed does.

### `trash`

`data` is `{}`. The target is a frame, scene or note. Applied, it's the same trash op the board makes: a frame's scene
closes up its letters unless they're locked; a scene takes its live frames, notes and setups with it in the same group.
The applier is `trashed_by`.

```json
{ "id": "f2b7…", "kind": "trash", "target": { "id": "9c3e…", "type": "shot", "label": "SC 04 · 4B", "updated_at": "2026-11-20T17:41:09.000Z" },
  "author": "r1", "created_at": "2026-11-21T09:10:31.000Z", "note": "We have this in 4A.", "data": {} }
```

### `update`

`data` is `{ "props": { field: value }, "before": { field: value } }`: each field to change and its new value, and the
value the suggester saw. Only the fields the scope row allows for the target's type. `null` takes a field off where it
can be empty (a frame's lens, its shoot day; a call sheet's notes); what a field's own edit reads as empty takes it off
too (an empty title, an empty gear list). Applied, only the named fields change, in one op on the target (for a call
sheet, on its `callsheet` record): each field by the edit a person would make for it (the Inspector's, the Days tile's
for a frame's day and a day's crew call and wrap, the Gear picker's for a gear list, the call sheet's own for its notes,
calls and times), one after another, folded into that one op.

- A gear list (`gear_ids`, the row's only list of ids) keeps what a person can't see: every stored entry that isn't a
  live gear item (in the Trash, gone, not an id) stays where it is, and is left out of *changed since*. It changes by
  the Gear picker's own adds and removes: the items a person would untick come off, the ones they'd tick go on at the
  end, so an item already listed keeps its place.
- A call sheet's `department_calls` and `person_times` merge key by key, as the sheet's own edits do: a department or
  a person named is set; `null` or `''` takes that one off (a person given `null` has their call, HMU ready and on set
  taken off); every key not named stays as it is, one this version can't read included. The field itself can't be
  taken off whole. Only the named keys are compared for *changed since*. `person_times` names only the day's people:
  when the day has a list (`people_ids`, 4.2), a person not on it is refused, since the sheet shows only them; a day
  without the list (everyone) takes any live person.
- A frame on no live day goes onto one only if it is Need to shoot, as the Days tile offers it (4.11), where the status
  read is the one it has after Apply (so a suggestion that sets Need to shoot too may). Any other is flagged *can't be
  applied*. A frame already on a live day moves to another whatever its status, as the Days tile's Move to does, and
  taking a frame off a day always can be.
- A scene's breakdown list (7.7, Scene breakdown above) is a list of lines: at most 200, each trimmed text of at most
  200 characters on one line with no control or format character (the joiners aside, never at an end, and never a
  line of joiners alone); `null` or `[]` takes it off. A `create` of a scene may carry its lists under the same rule,
  each kept once ignoring case as the details add them. A suggestion that adds lines has the list as it was
  when suggested in `before` and that list plus the new lines in `props` (a line already there not repeated). Applied,
  it is the details' own edit: the lines in `before` and not in `props` come off, then the lines in `props` and not in
  `before` go on at the end, each only if the list doesn't hold it already (ignoring case) and has room; a line a person
  added since stays. It is *changed since* when the list isn't what `before` holds, and then, like every flagged
  suggestion, never taken by "Apply the rest", which otherwise takes an update that only adds lines to the lists. A line
  repeated in `props` isn't refused: Apply adds it once. The review screen shows it as the lines it adds (and any it
  takes off), list by list, with the list as it is now.
- A field whose stored value isn't even the right shape (a list, an object) is never written over.

```json
{ "id": "a41c…", "kind": "update", "target": { "id": "9c3e…", "type": "shot", "label": "SC 04 · 4B", "updated_at": "2026-11-20T17:41:09.000Z" },
  "author": "r1", "created_at": "2026-11-21T09:11:02.000Z", "note": "Tighter for the reveal.",
  "data": { "props": { "size": "CU", "lens_mm": 85 }, "before": { "size": "MCU", "lens_mm": 50 } } }
```

### `create`

`data` is `{ "type", "parent_id", "after_id", "props" }`: a frame (under a scene), a scene (under the project) or a
note (under a scene), placed after `after_id` among the parent's live children (`null`: first), with `props` among the
fields the scope row allows for that type. `target` has only `type` (the same as `data.type`) and `label`; there is no
record yet. Shot numbers come from the project's own rule, never from the file: a new frame is numbered as one added on
the board, and a new scene takes the board's number for its place (4A after 4, one past the highest at the end), made
by the board's own add. A scene goes only where a person can add one: after a live scene, or (its `after_id` gone) at
the end. A scene with `after_id` `null` (first on the board) on a board that has a live scene is flagged *can't be
applied*: no one can add one before the first by hand, so Apply doesn't either. On a board with no live scene (empty,
or only scenes in the Trash), first and last are the same place: it is added as + Add Scene adds one.

An `after_id` equal to the suggestion's own id, or a chain of `after_id`s through `create`s of the same file that comes
back to it, is flagged *can't be applied* on `after_id`, never *waiting*: it would wait on itself. The same for
`after_suggestion` when its chain of parents comes back round. The chain is followed through both links at once (each
pending `create`'s `after_id` and `after_suggestion`), so a loop that mixes them (a scene after a frame that goes under
that scene) is found too, and flagged on the link of each suggestion that leads back to it. At most 500 links are
followed: a longer chain is read as one that ends, so it shows as *waiting*, not as a loop.

`parent_id` may instead name another `create` suggestion of the same file, for a new scene's new frames; the record
then names it in `after_suggestion`. Such a suggestion can be applied only once that one has been, and is flagged
until then; once it has, the parent is the scene it made. An `after_id` naming a `create` of the same file that has
been applied reads as the record it made, so a new scene's frames keep their order; one not applied yet is *waiting*
(it can't be applied until that one is), and one rejected made nothing, so the place reads as gone (at the end).

Nothing is created until it is applied. A rejected `create` creates nothing and stays in the review log.

```json
{ "id": "c7d2…", "kind": "create", "target": { "type": "shot", "label": "New frame after 4B" },
  "author": "r1", "created_at": "2026-11-21T09:12:40.000Z", "note": "",
  "data": { "type": "shot", "parent_id": "51aa…", "after_id": "9c3e…", "props": { "size": "INSERT", "action": "Her hand on the latch." } } }
```

### `reorder`

`data` is `{ "parent_id", "after_id" }`: the target, a frame or a note, moves to after `after_id` among `parent_id`'s
live frames and notes (`null`: first), as a drag on the board moves it. A frame may move to another scene, and loses
its setup there, as Setups (6.0) says, and is numbered there as the board numbers a frame dropped in; a frame can't
leave a scene whose numbers are locked. A note moves within its own scene. Scenes don't `reorder`: no one can move a
scene on the board by hand today, so a scene's `reorder` is outside the scope. A target already right after `after_id`
(or first, or last for an `after_id` gone) is *no change* and writes no move. `after_id` may name a `create` of the
same file, as for `create`. A shoot day keeps no order of its own frames (a day's frames are read in board order), so
`reorder` is the storyboard's only.

```json
{ "id": "e90b…", "kind": "reorder", "target": { "id": "9c3e…", "type": "shot", "label": "SC 04 · 4B", "updated_at": "2026-11-20T17:41:09.000Z" },
  "author": "r1", "created_at": "2026-11-21T09:13:15.000Z", "note": "Start on the insert.",
  "data": { "parent_id": "51aa…", "after_id": null } }
```

### The `suggestion` record

Importing a change file (7.1) makes a `suggestion` record under the project for each suggestion, all in one op group,
so undoing the import removes them. The assistant's proposals arrive the same way, as change files it writes (Phase 7
decision 3: it never writes the .sbd). Its props:

| Prop | Value |
|---|---|
| kind | `trash`, `update`, `create` or `reorder`; another is kept as it is |
| target_id | The record it acts on (for a call sheet, its day); null for a `create` |
| target_type | That record's type; for a `create`, the type it adds |
| target_label | The target as the suggester saw it, shown as text |
| target_updated_at | The target's `updated_at` when it was suggested |
| status | `pending`, then `approved` (applied) or `rejected` |
| source | `change_file`, or `mcp` for the assistant's; `app` for one made in the app itself (7.8, Suggest coverage; 7.11, a revised script); `copy` for a department copy's (D.4d) |
| scope | The scope row it is read under (7.11): absent for the assistant's; `script_revision` for a revised script's, read only when `source` is `app`; `department:<id>` for a copy's, read only when `source` is `copy` (D.4d); any other value is flagged outside the scope |
| copy_id, copy_group | A copy's (D.4d): the copy it came from and the copy's op group it was part of |
| withdrawn_at | A copy's (D.4d): when the copy said it undid that group; absent or null otherwise |
| change_file_id | The change file's id; for one made in the app, the id of the group it was made in |
| author | `{ "name", "role", "person_id"? }`, copied from the file's `people`; never contact details |
| note | The suggester's words, shown as text |
| data | Kind-specific (above) |
| suggested_at | When it was suggested (`created_at` in the file) |
| decided_by, decided_at | Who applied or rejected it, the author as the op log records it, and when: the time of the op group that applied or rejected it, as `trashed_at` keeps its trash's time (a bring_back keeps it, as it keeps `trashed_at`) |
| created_id | For an applied `create`: the id of the record it made |
| after_suggestion | For a `create` whose parent is another `create` of the same file: that suggestion's id; for a copy's update or trash whose target a pending `create` of the same copy makes (D.4d): that create's id |

Apply is one op group: the target's ops, made by the edits a person makes by hand (the board's, the Inspector's, the
Days tile's, the Gear picker's, the call sheet's), several fields of one record folded into one op, then the
suggestion's own update (`status: approved`, `decided_by`, `decided_at`, and `created_id` for a `create`). Reject is
one op group that updates only the suggestion. History words them "Applied a suggestion: " and the change's own line
("Applied a suggestion that changed nothing" when the project already read as suggested), and "Rejected a suggestion: "
and what it would have done, naming the target by its own record's name as the step left it, and by `target_label`
only when the record is gone.

### Values are untrusted

Every value is checked against its field before anything is written: text bounded in length (200 characters for a
title or a scene's name, 10,000 for an action, a dialogue, a note or a call sheet's notes); numbers finite and in the
field's own range (a focal length above 0 to 2000 mm and inside a picked lens's range, a T-stop from the Inspector's
list, a scene's length from 1 to 7,992 eighths); choices from their lists (shot sizes, statuses, supports, heights,
moves, INT/EXT, times of day, department ids); times as `HH:MM`; ids naming a live record of the right type (a
location, a shoot day, gear items, people), each once in a list. An update or create names at most 50
fields. A suggestion with a value that fails is kept, flagged "can't be applied" naming the field, and never applied.
The record is read bounded and rebuilt clean (as a settings preset is) before anything is shown; no key, however it's
spelled (`__proto__` among them), reaches anything but a field lookup.

### Flags

What the review screen (7.2) shows on a suggestion, worked out from the records as they are now (src/core/model/
suggestion.ts, which 7.5's server shares):

- *Changed since*: for `update`, a named field's value now reads differently from its `before`, field by field, shown
  with the three values (then, suggested, now). Values are compared as they read: what reads as empty (`''`, `[]`,
  `{}`, `null`, a missing prop) is the same as absent, and a map's keys in any order are the same map; a list compares
  only the entries a person can see, and a call sheet's calls and times only the keys named. For the other kinds, the
  target's `updated_at` is newer than `target_updated_at` (or that can't be read); for a scene to the Trash, the newest
  `updated_at` among the scene and the live frames, notes and setups that would go with it, so a frame added since
  counts. A person may still apply it: it writes the suggested value.
- *Gone*: the target or the parent no longer exists (a `create` whose parent suggestion was rejected too). For
  `after_id` alone (not a live child of the parent), it goes at the end instead, and says so.
- *In the Trash*: the target or the parent is trashed.
- *Waiting*: a `create` whose parent is another suggestion not yet applied, or a `create` or `reorder` whose
  `after_id` names a `create` of the same file not yet applied, each with its own words.
- *Locked*: a frame would leave a scene whose shot numbers are locked.
- *Outside the scope*: a kind, type or field the row doesn't allow: kept, listed as refused, never applied "for
  review".
- *Can't be applied*: a value that fails its field's check, or `data` that can't be read for its kind; and, each with
  its own words, what the app can't do by hand: a scene before the board's first live scene, a frame on no day onto
  one while it isn't Need to shoot (its status after Apply). A `create` placed after itself, directly or round a chain,
  is *can't be applied* on `after_id` (or `after_suggestion`) with its own words ("it would wait on itself"), never
  *waiting*; times for someone not on the day are
  refused on `person_times`.
- *Needs a newer Storiiboard*: an unknown kind, status or field (of the record, or of its `data`): kept as it is.
- *No change*: the project already reads as suggested (an update that would write only a key order, a reorder to where
  it is); Apply writes only the decision.

Only *changed since*, *no change* and a gone `after_id` leave Apply open; a suggestion already decided can't be
decided again.

Additive: `suggestion` is a record type every version keeps (it was in the first schema), so no table, column, op
group kind or schema number; an older version keeps the records as they are.

### Suggest coverage (7.8)

Suggest coverage on a scene makes one op group of pending `create` suggestions of frames, under the project, by a rule
in the code (src/core/model/coverage.ts): a master (`WS`), a medium (`MS`), a single (`MCU`) per speaking character, at
most four, and one insert (`INSERT`), each with an action line in the app's language at that moment (a stored value,
which never changes after). Their `source` is `app`, `author` the person picked with This is me, signed as an approval
is (their name, or their initials when the profile asks for initials), else an empty `name`, shown as this app (the
first builds of 7.8 stored `local` there, read the same way). They share one `change_file_id` of their own, so the
review screen shows them as one group. Each goes after the one before it (`after_id` naming that suggestion), the first
after the scene's last live frame or note. The scene's part of the kept script is found by the import's own numbering
(src/core/script/importNumbers.ts), and the script is read only when its stored blob is `text/plain` within 5 MB, asked
before any bytes are read, by the reader the MCP server's `read_script` uses. Nothing new in the format: the props are
the suggestion's own, and a frame keeps no characters, so its characters are named in its action. A scene whose earlier
coverage still waits (a pending `create` of a frame in it with `source` `app`) gets no new group. Applied, rejected and
undone as any `create`. When the frame the first was placed after is trashed or moved to another scene before it is
applied, the first is flagged (what it went after is gone) and Apply the rest, which never takes anything flagged
(decision 5), takes none of the group, since each of the rest waits for the one before it; the first is applied by hand
(it goes at the scene's end), and Apply the rest then takes the rest.

### Suggestions from a revised script (7.11)

Importing a script into a project that already keeps one (The kept script, 7.7) is a revision (Phase 7 decision 17):
the new script is compared with the kept one and with the board, and its changed, new and dropped scenes become pending
suggestions, written by the app in one op group with the kept script's update, as Suggest coverage's are: `source`
`app`, one `change_file_id` of their own for the group, the author as coverage's. A dropped scene is a `trash`, never a
deletion. Only what the script itself changed is suggested (rounds 2 to 4). The kept script's scenes are numbered
against the board as it is now, by the import's own rule; a board scene is the script's where a kept scene matches it
there (its number, INT/EXT and place), or where a kept scene has its number but another heading and a revision's
update of that scene (a `script_revision` update by the app, pending, applied or rejected, whose record is in the file,
not in the Trash, and whose `data.at` is the number the scene has now) proposed the kept scene's heading or replaced
it: the heading proposed is its `data.props`'
`int_ext` and `name`, the one replaced its `data.before`'s, each field the update doesn't hold read from the board as it
is now, and headings are compared as the import matches them (INT/EXT and place, whatever the case). An update of
characters alone claims nothing, and a hand change of such a scene's INT/EXT or place ends its claim (it then reads as
*Number taken*, so nothing is suggested for it: the safe side). Any other scene is never the script's: one the import flagged *Number taken*, one
added by hand, one renamed by hand that no revision has touched, one a revision touched that has since taken this
number by hand. Only the script's scenes are changed or dropped; a new script's scene under another scene's number is
shown as *Number taken* and gets nothing. A field is suggested only where the new script differs from the kept one
and the board doesn't hold the new value already, so a hand edit (a relinked location, an added character) stays;
characters are the board's list plus what the script added, minus what it removed. For a scene the kept script didn't
have, or when the kept script can't be read, the comparison is with the board alone and characters are only added,
never taken off; when it can't be read, nothing is suggested for the Trash and the preview says so. In a script
without printed numbers a changed heading is a new scene, so it reads as a trash of the old scene and a create of the
new one; when both are rejected, every later revision suggests that create again.
Nothing applies without a person: one at a time, or Apply the rest behind its one confirmation, which takes, as today,
only the group's creates that carry no flag (never an update or a trash).

A suggestion names its row in one more prop (Kevin, Dec 7: a second row, only for what the app makes from a script a
person imported):

| Prop | Value |
|---|---|
| scope | Absent: the assistant's row, as every suggestion before 7.11. `script_revision`: the script revision's row, read only when `source` is `app` |

- A revision's update of a scene also records, in `data.at`, the scene's number as the revision saw it (Kevin, Dec 8):
  text, the board scene's `number` when the group was written. Its claim holds only while the scene still has that
  number, so a scene renumbered by hand since claims nothing (it reads as *Number taken*: the safe side). An update
  without `data.at` (one written before Dec 8), or with one that isn't text, claims nothing. `data.at` is read only on
  a `script_revision` update by the app; anywhere else it is an unknown key, as before, and applying an update never
  writes it to the scene.
- Every suggestion of a revision carries `scope: script_revision`, even one the assistant's row could apply (a changed
  name, a dropped scene's trash), so an older version applies none of the group rather than the half it knows.
- Read: no `scope`, the assistant's row; `script_revision` with `source` `app`, the revision's row; any other value, or
  `script_revision` with any other `source`, is flagged *outside the scope* on `scope` and never applied.
- Why a prop of its own and not a new `source` value: an older version reads any `source` under the assistant's row
  and would apply a changed scene's name or INT/EXT, while an unknown prop is *needs a newer Storiiboard* in every
  version that reads suggestions (7.0 on). Why `source` must say `app` too: `source` is the one prop a change file has
  never been able to set (below), while `scope` alone could already sit on a record a 7.1 to 7.10 app brought in, since
  those keep a file's unknown field under its own name.

What the row adds to the assistant's, exactly three things:

| Record | Kinds | Fields |
|---|---|---|
| `scene` | `update`, `create` | the assistant's, and `character_ids`; `number` on a `create` only |
| `character` | `create` | `name` |
| `location` | `create` | `name` |

- **A scene's characters.** `character_ids`: ids in the script's order, each once, at most 500, each a live
  `character` or a `create` of a `character` in the same group (the same `change_file_id`, `source` `app` and `scope`
  `script_revision`). A script's name is matched to the project's live characters as the first import matches it
  (trimmed, any case, the first by sort key); only a name with no match gets a new character, as its own `create`
  holding only its `name`. Its own suggestion, not something the scene's Apply makes on the side: every record a
  revision makes is one a person sees and can refuse (a name the parser misread), History shows it as its own step, and
  a character in five new scenes is one suggestion, not five; the engine already links creates of one group
  (`after_suggestion`, `after_id`), and this is the same link on one more field. An entry naming such a create reads as
  the character it made once applied, makes the scene's suggestion *waiting* while it is pending, and is left out of
  the list once it is rejected (it made nothing). Applied, the list is written whole in the suggested order by one
  edit made for it (no hand edit sets it; 7.7's breakdown brings it back with this one), every stored entry that isn't
  a live character (in the Trash, gone) kept at the end, as a gear list keeps what a person can't see; *changed since*
  compares only live characters. A scene still holding 3.13's `characters` names keeps them; `character_ids` is read
  first. Changed characters show every department's approval as *Changed since approval* (3.18), as they should.
- **A new character.** Applied, it is made as the import makes one: `{ name }`, after the project's characters. When a
  live character has that name by then (trimmed, any case), Apply makes nothing and links to it (`created_id` names
  it), as the import would, and the review says so.
- **A new scene's printed number.** `number`, on a scene's `create` only: an `update` naming it is *outside the scope*,
  so a scene already on the board never takes a number from a revision, and no suggestion sets or takes off a lock. The
  value is the slate's spelling of the printed number (the import's `slateNumber`: `1-a` is 1A) and must be a scene
  number. Applied, the scene is the board's own add, placed after its `after_id` (the board's scene the new script puts
  just before it, or the group's `create` before it, else the board's last: never first), its number this one instead
  of the board's; its frames number from it by the board's rule. A number any scene of the project has, live or in the
  Trash, is flagged *can't be applied* (`taken`, with words naming the number and where it is), as the first import
  leaves such a scene out; checked at every review, so a scene added by hand after the import is caught too. A
  revision proposes a `create` only for a scene the import's rule reads as new (src/core/script/importNumbers.ts); one
  whose number is in the Trash gets none, and the preview says "in the Trash: restore it yourself".
- **A new place.** A `create` of a `location` holding `name` only (at most 200 characters, one line, not empty): no
  address, contact, coordinates or notes. Made as the import makes one: `{ name }`, after the project's locations, those
  in the Trash too. A scene's `location_id` (the assistant's field) may name such a `create` of the same group, read as
  a character's entry is; once it is rejected, `location_id` is left out of what Apply writes (the scene keeps its
  place; a new scene has none). A place the project has live by name (as the import matches it) gets no `create`; nor
  does one only in the Trash, which the first import restores but a suggestion can't: the scene's `location_id` names
  the trashed one, flagged *can't be applied* until a person restores it, and the preview says so. A live location of
  that name by the time it is applied is linked to, as a character is.

A change file can never carry the row:

- The row is chosen by `source`, which only the app writes: the change file reader (src/core/storage/changeFile.ts)
  refuses a suggestion with a field named `source`, as it has since 7.1's first build, and writes `mcp` or
  `change_file` itself. The assistant and the web reach the project only through change files.
- `scope` joins the props the app reads, and with them the props only the app sets: from 7.11 a file whose suggestion
  has a `scope` field is refused whole, rather than kept under its own name.
- A `scope` an earlier version brought in from a file sits on a record whose `source` is `change_file` or `mcp`: flagged
  *outside the scope*, never applied.
- An entry in `character_ids` or `location_id` is followed only to a `create` with `source` `app` and `scope`
  `script_revision` in the same group, so no file's `create` can stand in for a revision's character or place.
- Tests prove each: a file naming `scope` refused, one naming `source` refused, and a brought-in record with `scope`
  `script_revision` and either other `source` never applied under the revision's row.

An older version (7.0 to 7.10) keeps such a suggestion as it is, shows it, and never applies it: `scope` is a prop it
doesn't know, so the suggestion is *needs a newer Storiiboard*, which blocks Apply and Apply the rest; it can still be
rejected. Without that flag nothing new would apply either: `character_ids` and `number` are fields outside its row, a
`character` or `location` `create` is a type outside it, and a `location_id` naming a suggestion isn't a live location.
A version before 7.0 has no review screen and keeps the record as any other.

Additive: `suggestion`, `character` and `location` are record types every version keeps, so no table, column, op
group kind, schema number or change-file version (no change file carries the row).

### Importing (7.1)

A change file is untrusted input: anyone can write one by hand. Whatever is in it, importing it only ever adds
`suggestion` records under the project; it never edits another record, never reaches a file path, never runs anything,
and every word in it is shown as text. Names in it are what the web or the assistant reported; that's one reason every
suggestion still needs a person to apply it. The checks are one pure reader (src/core/storage/changeFile.ts, which 7.5's
server shares to write files of the same shape); Rust adds the size cap before the page sees a byte.

A file is refused whole, nothing stored, with words that say why (never a stack trace), when it is:

- larger than 5 MB (5,242,880 bytes); Rust refuses it before reading, and the page again;
- not UTF-8 text, or not JSON, or JSON nested deeper than 16 arrays and objects (counted before it is parsed);
- not an object whose `format` is `storiiboard.changes` ("isn't a change file");
- of a `version` that isn't a whole number from 1, or above 1: "made by a newer Storiiboard";
- without an `id` that is a lowercase UUID;
- for another project: `project_id` isn't this project's id, refused with "This change file is for another project",
  and its `project_name` as text when it has one;
- holding more than 2,000 suggestions or more than 50 people;
- holding a string over its bound, wherever it is: an id 100 characters (the file's, a person's, a target's, a
  `person_id`); `created_by` and a person's name 100; a Team role, a kind and a target's type 40; a target's label 200;
  a time 40; a note 2,000; any other string, `data` and unknown fields included, 10,000; any key 100;
- holding a suggestion larger than 256 KB (262,144 bytes) as JSON in UTF-8 (7.1 round 3): a bound chosen, not one 7.0
  implies, set to fit two full 10,000-character fields with their `before`: 120,000 bytes of text in any script;
  240,000 at worst as escaped JSON, with room left for the rest;
- holding a suggestion that isn't an object, has no lowercase UUID `id`, or shares its `id` with another in the file; a
  person with no `id` or one shared; or a suggestion field named as one of the record's own props (`status`, `source`,
  `change_file_id`, `target_id`, `target_type`, `target_label`, `target_updated_at`, `suggested_at`, `decided_by`,
  `decided_at`, `created_id`, `after_suggestion`, and from 7.11 `scope`), which only the app sets;
- holding a target field `target.<x>` this version doesn't map whose record prop, `target_<x>`, is already a field of
  the same suggestion, one of the record's own props or a prop 7.0 reads: it can't be both, so the file is refused;
- named by its `id` as a group of suggestions the app made in this project (`source` `app`: a revised script's or
  Suggest coverage's; 7.11), one undone included, as the op log has it (`own_group`): "its id belongs to suggestions
  Storiiboard made itself".

The words name a field only by its position, "suggestion 12, a field" or "person 3, a field", or by the format's own
name for a field of the file (`version`, `id`, `project_id`, …), never by a key the file itself wrote.

Everything else is brought in, each suggestion as a `suggestion` record with the suggestion's own `id`:

| From the file | To the record |
|---|---|
| `kind`, `note`, `data` | `kind`, `note`, `data`, as they are |
| `target.id`, `.type`, `.label`, `.updated_at` | `target_id`, `target_type`, `target_label`, `target_updated_at` |
| `target.<other>` | `target_<other>`, kept as it is |
| `author` | `author`: the named person's `name`, `role` and `person_id` only, else empty |
| `created_at` | `suggested_at` |
| the file's `id` | `change_file_id` |
| `created_by` | `source`: `mcp` when it is `mcp`, else `change_file` |
| a `create`'s `data.parent_id` naming another `create` of the file | `after_suggestion` |
| any other field | kept under its own name, but `__proto__`, which is left out |
| | `status`: `pending` |

A suggestion that fails 7.0's reader (an unknown kind, a field this version doesn't know, `data` it can't read, a
target outside the scope) is still brought in and flagged as it reads, under the assistant's scope row (`scopeRowFor`),
whatever wrote the file. Unknown kinds and unknown fields are kept as they are, shown as "needs a newer Storiiboard",
and never applied or dropped. Fields of the file itself that this version doesn't know aren't stored: the file is
never changed, so they stay in it.

One import is one op group of creates, so one undo removes everything it brought in. A suggestion whose `id` is
already a suggestion in the project was brought in before and adds nothing; one whose `id` is another record's is left
out and the status line says how many. A file that adds nothing writes no op and says "Already brought in" (one from
the folder says nothing); one that adds nothing because every id is another record's says that instead, and one with
`suggestions: []` says it holds none. The status line says "Brought in 12 suggestions from Robin Vale" (the authors'
name when they share one, as text), and History says the same.

Rejecting a suggestion changes nothing in the project; the suggestion stays, `rejected`, in the review log.

### Where change files come from (7.1, Phase 7 decision 3)

- By hand: the project menu's Import changes…, or a `.sbdchanges` file dropped anywhere on the window (a picture
  dropped keeps its meaning; a change file never becomes a picture). Rust reads only the file the Open dialog or the
  drop gave it, by that path, once (the path is taken out of what it was given as it is read), at most 5 MB, and only
  a name ending in `.sbdchanges`. A file brought in by hand comes in again even when the folder's bring-in of it was
  undone: the person chose it.
- From the assistant (7.6): a folder beside the project named for it, `<Project> Suggestions/` beside `<Project>.sbd`
  (`<Project>` is the .sbd's file name, as for `Backups/`), holding the change files the assistant writes and a marker
  file, `storiiboard-folder.json`:

  ```json
  { "format": "storiiboard.suggestions-folder", "project_id": "0b6e2d0a-3f5c-4d8e-9c1a-7e2f4b5a6c3d", "project_name": "Harbor Lights" }
  ```

  The MCP server (7.6) writes one new file per call, named `<YYYY-MM-DD HH-mm-ssZ> <client> <8 hex>.sbdchanges` (the
  time in UTC), first as a temporary file ending in `.writing` (a name this listing skips), never over an existing file;
  it makes the folder with its marker when there is none, and refuses to write when the files waiting in it, with the
  new one, would be more than 1,000 files or 50 MB (7.6 round 2; round 3: files the project's log names as brought in
  don't count). The file holds exactly what the assistant sent (round 3): nothing in it is matched against what the
  project stores. docs/MCP.md, "The one write", has the whole of it.

- The app brings the folder in when the project opens: one pass, as **one** op group, so one undo takes the whole pass
  back. It reads the files it hasn't brought in newest first by their modified time (7.6 round 2). A pass has two budgets (7.1 round 3): it reads at most 1,000 files and 50 MB (52,428,800 bytes) to find what's
  new, and of what's new brings in at most 200 files, 10 MB (10,485,760 bytes) and 2,000 suggestions. A file brought in
  before costs only the read budget. A file that couldn't be read costs the read budget by its listed size and is tried
  again at the next pass; however many there are, the pass says them in one counted line ("3 change files in Harbor
  Lights Suggestions couldn't be read"). What's left waits, with a line that counts only the files not yet looked at or
  not yet brought in ("4 change files not looked at yet in Harbor Lights Suggestions") and Bring in, each press one more
  pass and one more op group. A Bring in pressed after a switch to another project only takes its line away, and a
  switch or a close takes the line about the project left behind away. When the window comes back to the front (the window's own focus event) the folder is only
  looked at: what's new is said with the same line and Bring in, and nothing is brought in, so coming back to the app
  never changes what ⌘Z and ⌘⇧Z do. One look at the folder runs at a time; one asked for meanwhile runs after it, for
  whichever project is open then, and a project switched to always gets its own pass at open.
- Rust finds the folder beside the open project itself, and reads the project's id from the open .sbd itself (the
  page names neither a path nor an id, only the open project's handle). It looks at most at the folder's first 10,000
  entries, and says so when there were more, never silently; among them it lists every regular file whose name ends in
  `.sbdchanges` with its size and modified time, at most 5 MB each (a larger one is named and skipped). The page picks
  the files it hasn't read, newest first by modified time, then by name (7.6 round 2).
- It never follows a link or a Windows junction. The folder must be a real folder, not a link, whose real parent is the
  project's own folder: by identity, never by comparing names (a name in another case, or the other Unicode spelling of
  an accent, is the same folder). A file in it is looked at by its own entry first, never followed: a link or a junction
  there is refused before anything is opened. It is then opened as any program opens it (on Windows without opening the
  reparse point itself, so a OneDrive or Dropbox placeholder is read through its cloud filter; on a Mac with
  `O_NOFOLLOW` and `O_NONBLOCK`, so a link or a FIFO is refused rather than waited on), refused unless what was opened is
  a regular file, and it is "checked to be the file opened": the real path of the open handle must be the folder's real
  path, found once, joined with the file's name. On Windows those two are what protect: a link put in place between
  the look and the open would be followed by the open, and its handle is the target's, so the handle's final path,
  somewhere other than `<real folder>/<name>`, is what refuses it; the same check refuses a folder swapped for a
  junction between the listing and the read. (A Mac and Linux also check that the opened file's device and inode are
  the ones looked at.) The marker is never read as a change file; it is read at most
  64 KB. A folder whose marker names another project is skipped, with a line saying so; one with no marker, or a marker
  that can't be read, is read (a person may have made it). Each file then goes through the checks above, as one
  dropped would.
- What's been brought in: a file or a suggestion id that the project's History ever created a suggestion from (its
  creates of `suggestion` records, undone ones included) is skipped, so a pass that was undone stays undone at the next
  open. While the project stays open, a file is known as read by its name, size and modified time, the session-long
  "read" key: a file rewritten with the same size inside one tick of a coarse timestamp (some drives keep 2 seconds)
  waits for the next open.
- Nothing in the folder is ever deleted, moved or written by the app.
- A renamed project: when no `<Project> Suggestions/` exists but a folder beside the project named `<anything>
  Suggestions` (a real folder, not a link) has a marker naming this project's id, the app asks once per open to rename
  it to `<Project> Suggestions` (Rename / Not now). It is never offered, and Rust refuses it, when `<anything>.sbd`
  sits beside it: that project's folder is its own, though an opened backup or version copy beside it has the same id.
  Renaming is the only write, through Rust, only after the person says so, only from such a folder beside the project,
  only to that name, and never over an existing file or folder: checked first, and refused by the rename itself (on a
  Mac `renamex_np` with `RENAME_EXCL`, on Windows `MoveFileEx` without replacing; Linux, which no release ships for,
  keeps a plain rename after the check). A Mac volume that can't do an exclusive rename (exFAT, FAT, some SMB shares
  answer `ENOTSUP`) gets the plain rename after the check instead, which a folder made in the moment between could be
  replaced by only if it is empty. Until it is renamed its files aren't brought in.

### Version 2: a department copy's changes (D.4)

Departments decisions 4 and 8 (Nov 16), and Kevin's answer 8: a department's copy sends its own work back as a change
file of version 2, signed with the copy's key (`copy_key`, "A copy's key and the project's copies"). Version 1 (the
assistant's, the web's) is unchanged and unsigned. A version 1 reader refuses version 2 as "made by a newer
Storiiboard", as it refuses any version above its own.

```json
{
  "format": "storiiboard.changes",
  "version": 2,
  "project_id": "0b6e2d0a-…",
  "project_name": "Harbor Lights",
  "copy_id": "6f1c…",
  "body": "{\"format\":\"storiiboard.changes.body\",…}",
  "mac": "<64 lowercase hex>"
}
```

- `mac` is HMAC-SHA256 under the copy's key (its 32 bytes, base64url-decoded) over the UTF-8 bytes of
  `storiiboard.changes/2` and a line feed, followed by the UTF-8 bytes of the `body` string as it decodes from the file.
  The body is signed as text, so no canonical JSON is needed; a string that doesn't re-encode to the same bytes (a lone
  surrogate) fails the check.
- The header (`project_id`, `project_name`, `copy_id`) is read only to say why a file is refused. The body repeats
  `project_id` and `copy_id`; after the check passes they must equal the header's, or the file is refused as changed.
- The body: `{"format": "storiiboard.changes.body", "id", "project_id", "copy_id", "created_at", "created_by": "copy",
  "sender": {"name", "person_id"?}, "changes": [...], "undone": [...]}`. Each change is one op group of the copy, in the order made:
  `{"group": "<the copy's op group id>", "at", "author", "ops": [{"kind": "create" | "update" | "trash", "target",
  "data"}]}`, `target` and `data` as a suggestion's of the same kind (an update's `props` are the values after, its
  `before` the values before).

Reading one, in this order, refusing the whole file at the first that fails and writing nothing: the size (5 MB, as
every change file); UTF-8 and JSON within the usual depth; `format`; `version`; `project_id` is this project's ("made for
another project", with its name); `copy_id` is in this project's `copies` ("from a copy this project didn't make"); the
copy isn't revoked ("from the … copy, which was revoked"); `mac` is 64 lowercase hex and checks out, compared in
constant time (`crypto.subtle.verify`) ("changed after it was made"); the body parses within the same bounds and
repeats the header's ids; no op group appears twice. A copy listed with `made` not true is refused as "from a copy
this project didn't make" (never used). The outer object's keys appear once each, `__proto__` never ("changed after it
was made"). Version 2's bounds, checked once the signature has passed: the body nests at most 18 deep (an op's `data`
has the room a suggestion's `data` has in version 1); at most 2,000 changes and undone groups together, and 2,000 ops in all; each `undone` entry a group id, once,
never also in `changes`; every change has at
least one op, of kind `create`, `update` or `trash`; each op at most 256 KB as UTF-8 JSON; strings at most 10,000
characters and keys 100. The sender's name and id and each change's author are cleaned as version 1 cleans names, and
read as the copy's claim only: what a change may touch comes from the copy's departments in `copies`, never from them. Then each change is new, or already brought in, or already dealt
with (applied or rejected here before: "Already dealt with"). D.4b reads and checks a file; D.4c writes one in the copy;
D.4d brings its changes in for review.

Writing one, in a copy (D.4c, "Send my changes…", in any department's copy; one made before D.4 has no `copy_key`
and says to ask for a new copy): the changes are the copy's op groups in effect since "Copy made", oldest first, read by
replaying the log (Empty Trash ends the undo stack, but the work before it is still the copy's): an undo takes its
group out and a redo puts it back under its first id; an undo or a redo is never a change of its own; a restore or
Bring back counts as the change it made. A create names the record by the id it has in the copy (`target.id`;
copies keep ids), so later changes to it name the same id. A record is the department's own only when it was at "Copy
made", or was made in the copy for the department; one moved between departments is never sent after the move. A hard
removal of an own record (History restoring to before it was made) is sent as its `trash`; making it again (Bring
back) as a `create` with its id. Each group
becomes one change holding an op per record it touched, kept only to what the copy's department rows allow (D.3:
`department_status` only the department's own entry, a gear list whole with its before); a group with nothing left is
left out, and the window counts the edits that stay in the copy. Every send carries every change since the copy was
made: the project skips what it has already taken in, so a lost file costs nothing. The body also lists in `undone`
the copy's groups since "Copy made" that are undone now and touched something its department rows name (a group is in `changes` or in `undone`, never both), so a
change the project took in and the copy has since undone is shown as withdrawn. A record made in the copy is sent as
a `create` once a group makes it the department's own (the Gear tile's + New, then its department), as it stands
after that group. A schema upgrade's rewrite is never sent. Empty Trash in a copy erases what
it empties from the log, so the window says first to send, and a send counts emptied edits as "can't be sent". The
writer checks version 2's bounds before it signs: an op past a per-op bound stays in the copy and is counted; more
than 2,000 changes or ops in all is refused with words that say to ask for a new copy (until D.6's "sent through"
marker), and names the file `<Project> <Departments> changes YYYY-MM-DD HH-mm.sbdchanges`.

#### Version 3: a copy's folder moves (to build)

To build: a copy's move of a folder in its department's folders travels as a `reorder` op (What a department may change
in its folder, "A move"), and a file that carries one is version 3. Everything else is version 2's, unchanged.

- **Why a version, not a flag inside version 2:** both would be refused whole by a version from before this, writing
  nothing, but with different words. A version 2 reader takes only `create`, `update` and `trash` ops and refuses any
  other kind as a field out of shape (src/core/storage/signedChangeFile.ts:173 and :286): "This change file wasn't
  brought in: in change 3, a field isn't as the format says.", which blames a file that is sound. A version above its
  own it refuses as made by a newer Storiiboard (signedChangeFile.ts:212; a version before D.4, changeFile.ts:230):
  "This change file was made by a newer Storiiboard. Update Storiiboard to bring it in.", which says what to do. So the
  version goes up, as the `version` field's rule says (it goes up for a change an older app can't read safely). That
  rule's "adding a kind doesn't change it" is version 1's, whose reader keeps a kind it doesn't know; version 2's
  reader refuses one whole, so for a copy's file a new op kind is a new version.
- **Written only when needed:** Send my changes… writes version 3 only when the file holds at least one `reorder` op;
  any other file stays version 2. A project on a version from before this never takes a version 3 file, the copy's
  other changes in it included: it refuses the whole file. Since every send carries every change since the copy was
  made, a copy's later files stay version 3 from its first move in effect on, until that move is undone in the copy,
  or the copy takes an update whose `taken_through` covers the move (a later move is replayed and still sent); until
  then such a project takes none of the copy's changes. So Send my changes… says, in words, when the file it writes
  is version 3: "This file holds a folder move, so the project needs this version of Storiiboard or later to bring it
  in." The words are added to en and es with the code.
- **Signed under its own version:** `mac` is HMAC-SHA256 over `storiiboard.changes/3` and a line feed, then the body,
  as version 2's is over `storiiboard.changes/2`; so a version 3 file whose header is changed to say 2 fails the check
  ("changed after it was made"), and a `reorder` can never be read as version 2's.
- **Read:** as version 2, in the same order and with the same bounds, but that an op's kind may also be `reorder`, with
  `target` and `data` as a version 1 `reorder`'s (`data` `{ "parent_id", "after_id" }`). A version 2 file is read
  exactly as before: a `reorder` op in it is refused whole, as now. A `reorder` whose `after_id` isn't null is out of
  shape (a copy never sends a place among siblings): the file is refused whole, as for any field not as the format
  says. Within a change a `reorder` comes before an `update` of the same folder, as the writer puts them; a change
  with them the other way round is out of shape too. So is a change with two `reorder` ops of one folder, or a
  `reorder` and a `trash` of one folder: the file is refused whole. A `reorder` whose target isn't a folder is read
  (its shape is sound) and comes in outside the scope by the row (What a department may change in its folder, "A
  move"). The Suggestions folder (7.6) still reads version 1 only: a version 3 file there is counted among those that
  couldn't be read, as a version 2 file is.
- **An older version and a move already brought in:** a version from D.7 part 2b on, opening a project in which this
  version brought in a copy's move still pending, reads that suggestion as a `reorder` with `source` `copy` under the
  department's row and applies it through its built folder move. Its own checks still hold (no loop, the 32-deep
  limit, never wider, and the department's ownership re-checked as its records read it: `rowOwns` on the folder as it
  is and as it would be under the new parent, src/core/model/suggestion.ts, `folderMove`), but none of what this
  version adds at Apply (What a department may change in its folder, "A move"): it lacks the unseen-since rule over
  the moved subtree and both parents; the check that the department's copy still carries the folder, both parents and
  everything below the folder; the kept-script check at Apply; and the rule that anything in the Trash in the moved
  subtree makes the move outside the scope. For the Trash it has three cases, as built: the moved folder in the Trash
  gets its own *in the Trash* words, which say to restore first; the new parent in the Trash gets "where it would go
  is in the Trash"; the old parent isn't checked at all, so the move applies while the folder is live. This is listed
  for Kevin; nothing here designs a fix.
- No other field, kind or bound changes; `pending_groups` doesn't change (Taking an update, "Nothing the copy wasn't
  sent rides along").

#### Bringing one in (D.4d)

Departments decisions 4, 5 and 8 (Nov 16) and Kevin's answers of Dec 8: a copy's changes come back as pending
suggestions, each applied or rejected by a person, and each is held to the rows of the departments the project's own
`copies` entry lists for that copy, never to anything the file or the copy says.

- By hand only: Import changes… or a file dropped on the window. The Suggestions folder (7.6) stays the assistant's:
  its pass reads version 1 only, and a version 2 file there is counted among those that couldn't be read, as before.
- The file is read and checked as above. Then, in one transaction, `copies` is read again and the copy checked again
  (listed, made, not revoked): a copy revoked between the check and the write is refused whole, nothing written.
- Each op of each new change becomes one `suggestion` under the project, in the order made, all in one op group, so one
  undo takes the whole file back. Its props: `kind`, `target_*` and `data` as a version 1 suggestion's of the same kind;
  `source` `copy`; `scope` `department:<id>`; `copy_id` (the verified copy's), `copy_group` (the change's `group`);
  `change_file_id` (the body's `id`); `suggested_at` (the change's `at`); `author` (the change's author, cleaned as
  version 1 cleans names, shown as the copy's claim: "sent as Robin Vale"); `status` `pending` (or applied in the same group, for a trusted copy: D.5b);
  and, from D.6b's additions, `copy_update` (the update the body names, a whole number from 1, written only when the
  project's entry lists that update; absent for a file sent from the copy as first made).
- `scope` is the department whose row owns the op, among the copy's departments as the project lists them. An op that
  two of them own in parts (a frame's entries for Wardrobe and Art; a day's gear list adding Camera's and Grip's lines)
  is split into one suggestion per department, each with only its part. An op that none of them owns, and the part of a split
  op that none of them owns, is kept with `scope` `outside`: flagged outside the scope and never applied, whatever
  the record's department reads later. Gear counts as a department's own only as the copy held it: in the project when
  the copy was made (the `copies` entry's `made_at`), that department's then, and with no step since (undo, redo and
  restore included) that changed its `department` or removed it; or made by this copy through a `create` applied here.
  Anything else goes `outside`, so a change from a copy never sets a prop the copy didn't hold. The review names its
  copy by that copy's other suggestions, never by the file.
  A `create` whose `target.id` isn't a lowercase UUID refuses the file whole. Nothing else writes `source` `copy`: a version
  1 file can never set `source` or `scope` (7.1, 7.11).
- A change already in the project (a suggestion with the same `copy_id` and `copy_group` exists, whatever its status)
  is skipped, so a send that repeats earlier changes costs nothing. Undoing a bring-in removes its suggestions, so the
  same file brings them in again, as a file brought in by hand does.
- Read under its row: a `suggestion` whose `source` is `copy` and `scope` is `department:<id>` for a department this
  version knows is read under that department's row (D.3); any other `scope` with `source` `copy` is outside the scope.
- A `create` makes the record with the copy's id (`target.id`), and `created_id` is that id. When the project already
  holds a live record with that id it can't be applied ("The project already has it; its later changes come as their
  own suggestions"). When the project holds it in the Trash, of the same type, Apply restores it and writes the
  create's fields in one op group. Any other type with that id can't be applied.
- An update or trash whose target is made by a `create` of the same copy still pending waits for it: its
  `after_suggestion` names that create, and it is *waiting* until the create is applied.
- An update or trash whose target is in the project's Trash is *in the Trash*, with words that say to restore it from
  the Trash first (taking an own item out of the Trash in the copy isn't sent: D.3's rows hold no restore).
- Withdrawn: for each group in `undone`, every suggestion from the same `copy_id` with that `copy_group` gets
  `withdrawn_at` (the bring-in's time) in the same op group. A withdrawn pending suggestion is flagged "Withdrawn in the
  copy": Reject stays open, Apply doesn't. A withdrawn applied one is shown with words that say the copy took it back,
  and the project's History or Trash takes it back by hand; nothing is undone for the person. A group later sent again
  in `changes` (a redo in the copy) has `withdrawn_at` taken off its suggestions in the bring-in's op group. A group in
  `undone` never matches suggestions from another copy.
- A file whose new changes would make more than 2,000 suggestions is refused whole, with words that say to ask for a
  new copy.
- Apply writes through the same edits a person makes by hand: a frame's own entry in `department_status` (Working on
  it, Done and its note), the department's `department` record, its gear (create, update, trash), its lines on a day's gear list.
  Every field a department's row allows is a prop D.1's table sends with that department's own records, or (D.3c) a
  field the row allows only on the create of a record made in the copy, which the copy held because it made it (a
  stretch's `note`); so a change from a copy never sets a prop the copy didn't hold (a test pins it field by field).
- The status line and History say "Brought in 12 changes from the Wardrobe copy"; nothing new: "Already brought in". A trusted copy's file also applies its clean changes in the same group (D.5b).
- Review (D.5a; departments decisions 6, 7 and 9, Nov 16): the Suggestions tile shows each copy's file as one group,
  named by its copy (its departments, from the project's `copies` entry), "sent as" the copy's claim, with how many
  changes it brought, how many came in outside the scope and how many are decided. The group reads "Changes to
  review" while any of its changes is pending, and once none is, "Changes applied" with the date of the last decision
  (or "Changes rejected" when every one was rejected); a department in the sidebar's Departments list carries the
  mark while changes under it are pending. A group is keyed by its source, its copy and its file's id, so one copy's
  file can't be shown under another's name. Words are Apply and Reject; "Approved" stays for
  scenes. A change whose target is in the project's Trash ("In the Trash since") offers Restore and apply: one op
  group that brings the record back as the Trash's own restore does (with what went to the Trash with it) and then
  writes the change, only when every record the restore brings back is a department row's own as the copy held it
  (since the copy was made, as the bring-in reads it), and only if what was shown is still what would be written.
  "Since the copy was made" is the copies entry's `made_at` for a suggestion without `copy_update`, and the project's
  own `update_times[copy_update-1]` for one with it (D.6b's additions), never a time from the file; a suggestion whose
  `copy_update` the entry doesn't list is never offered Restore and apply. A revoked copy's pending changes keep Apply and Reject but are never offered Restore and apply. Nothing is stored for
  any of this: it is read from the suggestions and the `copies` entry. A trusted copy's file applies on import (D.5b,
  below).

Additive: the new props (`copy_id`, `copy_group`, `withdrawn_at`, and from D.6b's additions `copy_update`) and the
`copy` source are on `suggestion` records, which every version keeps. A version before D.4d reads such a suggestion's
`scope` as outside the scope and never applies it; a version before D.6b's additions reads a suggestion holding
`copy_update`, a prop it doesn't know, as made by a newer version and can't Apply it: it fails closed.

### A trusted copy (D.5b)

Departments decision 6 and Kevin's answer of Dec 12. A file proves its copy (by its key), never a person, so trust is
given to a copy, by a person, in the complete project.

- **Where:** only in the copy's entry in the project's `copies` row: `"trusted": true`, and absent when not trusted
  (an entry from before D.5b reads as not trusted). Never in a copy (its `copy` entry), an update or a change file:
  their writers build every field one by one from the entry and never copy it whole, and a test finds none of the
  `"trusted"` key, the two op kinds below or a `copy-trust:` id in any byte of them, nor in Export → Project data
  (which drops `copies` and History as before). Export → Full archive keeps the row and the ops as they are.
- **Set:** Trust this copy… on a listed, made, unrevoked copy in the Department copy… window, only in a file with no
  `copy` entry (the complete project). Off by default. The window says in plain words what it means: anyone who holds
  this copy, or an update or a backup of it, can change what that department may change, without a review; an update
  keeps the copy's trust; changes already waiting aren't applied by it. Confirming writes one op group, "Trusted the
  Wardrobe copy"; Stop trusting writes "Stopped trusting the Wardrobe copy". The first write is refused whole when the
  entry isn't there as the window saw it (as an update's reservation is), so History never records a step that took
  nothing.
- **A step in History:** the group's one op has no record: `record_id` is `copy-trust:<copy_id>`, an id no record can
  have, `before` and `after` are null, and `kind` is `copy_trusted` or `copy_untrusted`. That is the shape Empty Trash
  already leaves on a purged record's ops, which every reader skips, so no migration is needed. The state an op leaves
  is its kind's, reversed when its group is an undo; applying a trust group (the step, its undo, its redo) sets
  `"trusted": true` on the entry, or removes the field, in the same transaction as the op. An entry that isn't listed,
  isn't made or is revoked is left as it is, and the op still counts as done.
- **Restore to a point and Bring back** only ever take trust away: when they would leave a copy trusted that isn't
  now, they leave it untrusted and write nothing for it; when they would leave it untrusted, they write a
  `copy_untrusted` op. They never grant it (Kevin, Dec 13).
- **Redo after trust ends** (Kevin, Dec 13): ⌘⇧Z or Bring back of an undone trusted bring-in applies its changes again
  even when the copy has been revoked or stopped being trusted since: it is the person's own History step, not a new
  bring-in. Any redo or bring back that applies such changes again (one that names another step too) ends its step in
  History with "(this copy was revoked)" or "(this copy was no longer trusted)" as of that step, or, where its line names
  another step, "(the Camera copy was revoked)" or "(the Camera copy was no longer trusted)"; the Redo button's line
  says "(this copy is revoked)" or "(this copy is no longer trusted)"; and Bring back's notice ends, and a redo's notice
  says, "The Camera copy is revoked." or "The Camera copy is no longer trusted."; all read from the `copies` entry and
  the trust ops, never stored.
- **Read as trusted** only when all hold: the entry says `"trusted": true`; the copy's newest trust op (by the
  `ops_by_record` index) left it trusted; the entry is listed, made and not revoked; and the file is not a twin
  for that entry (the twin rule Update copy… uses: from D.6b's additions, the entry's `file_id` is this file's, or it
  has none and this computer doesn't remember the file as a twin) and has no `copy` entry. Anything else reads as not trusted, so a step an older version undid without touching the row fails closed.
- **Per copy:** a new copy for the same department starts untrusted. Revoke ends trust at once.
- **On import:** a trusted copy's file is brought in as before (D.4d). In the same op group, each change new in this
  file is reviewed, in the copy's order, against the project as the earlier changes of this file leave it, and applied
  through the same edit as Apply when it passes the strict rule Apply the rest uses: no flag at all. That leaves
  pending, for a person, one by one: anything outside the scope (never applied), a target or its parent in the Trash,
  a change since what it was made from, anything that can't be applied as it is, anything withdrawn, and a change
  waiting on a create that wasn't applied. A trash of a record this same file changed first stays pending (its "since"
  is the bring-in's own write). An applied change's suggestion is created applied: decided by the person who brought
  the file in, at the group's time. Changes already brought in before (pending or decided) are left as they are.
  The bring-in's transaction fails, and nothing is written, unless the copy still reads as trusted as the build saw
  it; it is then brought in again untrusted. One undo takes the whole file back.
- **Words:** the notice and History say "Brought in 12 changes from the Wardrobe copy: 9 applied, 3 to review", with
  "(2 to the Trash)" after "applied" for applied trashes of records the Trash lists (a stretch is removed, not
  trashed, and is counted as applied only).
- **A revoked copy:** its pending changes are marked "From a revoked copy" in the review (Updates out, beside Revoke).
- **The assistant** never reads `copies` or a trust op (the MCP server reads no ops and no `copies`).
- **Older versions:** they keep `trusted` when they rewrite an entry (every write there is in place). From D.6a, a
  version refuses Update copy… for an entry holding a field it doesn't know, so an older version can't update a copy
  while it is trusted; Stop trusting removes the field, so it can again. An older version reads a trust step as a step
  whose undo and redo change nothing; D.5b then reads that copy as not trusted until it is trusted again. It brings a
  trusted copy's file in as an untrusted one.

## A department's copy (D.1)

Department copy… in the project menu (src/features/export/DepartmentCopyDialog.tsx) writes a new .sbd for the
departments picked: a partial copy. It is a new database, built from the records chosen, never the project copied and
rows deleted from it (SQLite's free pages keep deleted text). The schema is built, then only the chosen records go in,
then only the bytes of the stored files those records name, in one transaction through Import project data's writer
(src/core/storage/departmentCopy.ts, `importProjectJson`), so every stored file is checked against its name at the
import's door. What goes in is one table, src/core/model/departmentCopy.ts (`COPY_TYPES`): every record type is shared,
a department's, or never, and every prop is listed; a prop the table doesn't name is left out.

### The `copy` meta entry

A row in `meta` with key `copy`, its value a JSON object:

| Field | Type | Notes |
|---|---|---|
| format | number | `1`. A reader that finds a higher one, or can't read the entry, treats the file as an ordinary project |
| kind | text | `partial` (D.1 writes only these) or `complete` (reserved: Collect Project already makes a whole copy) |
| departments | array of text | The copy's own departments, by id (src/core/model/department.ts), in the call sheet's order; at least one |
| made_by | text or null | The person record (in the project and the copy) of whoever made it, from This is me on that computer; null when nobody was picked |
| made_at | text | When it was made (ISO) |
| copy_id | text | A UUID v4 for this copy: a later update for it (D.6) and a change file from it (D.4) name it |
| project_id | text | The complete project's project record id (the copy keeps the same id) |
| made_from_step | text or null | The complete project's newest op group when the copy was made; null for a project with no History |
| leave_out_contacts | boolean | "Leave out contact details" as chosen (D.3b); absent in a copy made before D.3b |
| leave_out_text | boolean | "Leave out dialogue and action" as chosen (D.3b); absent in a copy made before D.3b |

Every id in the entry is 1 to 64 letters, digits, `-` or `_`. A project whose own id isn't (only a hand-made Import
project data file can give it one) can't make a department's copy: the export says so and writes nothing.

The other meta rows: `schema_version` (the project's), `app_version`, a new `file_id` (a copy's backups on this computer
are its own, never the project's), and `slate_numbers_unknown` when the project has it.

### What else the file holds

- `records`: the chosen records (below), none in the Trash, each with only its props that go.
- `op_groups`: one row, kind `copy_made`, "Copy made" in History: no ops, `stack_below`, `undo_top` and `redo_top` all
  null, so ⌘Z never reaches past it and Restore to here never takes the copy's records away (they have no ops). Its
  `author` is the person exporting, as every step names its author.
- `media_files` and `thumbnails`: only those whose SHA-256 a chosen record's props name, after the props that don't go
  are taken off. `luts`: only those a chosen video names by id. `slate_numbers`: only the chosen scenes'.
- Empty, always: `ops`, `versions`, `lookups` (searched addresses), `notification_cursors` and `notification_reads` (read
  marks), `shot_seen` (Seen).
- The project's theme (`theme` on the project record) and its settings presets travel; the lock file doesn't (it is next
  to the project, never in it).

### Which records

- Shared, for every department: the project, scenes, frames, note cards, sketch strokes, characters, setups, plans and
  plan items, locations, people, shoot days and their call sheets, settings presets.
- A department's, by the prop that says which: a `department` record and a `gear_item` by their `department`, a `board`
  by its `department` and a `board_item` by its board's. The copy's departments' go as its own. Another department's
  gear goes as view only (plans read bodies and lenses, and frames and day lists name gear, so a body or lens never
  falls back to another one); another department's `department` record, boards and board items don't go. A gear item
  with no department goes as another department's does, view only (Kevin, Dec 8); a board with none (a free board or a
  deck) isn't in a partial copy.
- Media by allow-list: a picture (`image`) or a video (`video`) under a record that goes, and an issued call sheet's PDF
  (a `pdf` under a `callsheet`) as issued, only for a day with someone from one of the copy's departments on it and
  never with "Leave out contact details", since it prints the phone numbers its day's sheet showed. Nothing else: the
  kept script (7.7: the script file itself is never in a department's copy), Assets' PDFs and links, or a kind a later
  version adds. From D.7 part 2a: Assets' PDFs, links and files go by their sharing, and their folders with them;
  the kept script still never goes (Sharing (D.7, part 2a), What a department's copy carries).
- Never: suggestions, comments, designs.
- Availability (D.3c, Kevin Dec 8): the `availability` records of the copy's own people (a live person whose
  `departments` holds one of the copy's departments, for a cast copy one whose `role` is `cast`, for a client copy one whose `role` is `client`),
  with their dates only: `from`, `to` and `state`. A stretch's `note` never goes into a copy (it can be private), and
  nobody else's stretches go.
- A frame's `department_status` (other departments' ticks and notes) and a scene's `department_approvals` keep only the
  copy's departments' entries.

### Props

- A person's `phone`, `email`, `notes` and `custom` go only by the call sheet's print rule: the person is on a shoot day
  (its `people_ids`, or everyone while it has none) that has someone from one of the copy's departments, and their record
  prints on call sheets (`contact_on_sheet`, else on for crew and off for cast).
- A location's `contact_name` and `contact_phone` go only for the locations of those days' frames (as the call sheet
  reads them: Need-to-shoot frames on the day, a frame's own location, else its scene's). Its `contact_email` never goes
  (no sheet prints it).
- A location's and a frame's `custom`, and a scout photo's `taken_at`, `gps_latitude` and `gps_longitude`, go unless
  "Leave out contact details" is on. With it on, no person's or location's phone, email or custom fields go either, nor
  a scout photo's place and time (a setup lit from a scout photo then can't draw its sun). Notes typed on a location,
  the project or the copy's own gear go as typed either way. Before the copy is written, the window names every text
  that goes as stored holding a phone number or an email the shared filter recognises (src/core/model/assistantView.ts),
  by its record's name and never the value, and the nearest hospital's numbers and issued call sheets that go; it says
  "No phone numbers or emails" only when there are none (Kevin, Dec 8).
- A location's `address` and `parking`, and the nearest hospital's details (`hospital_address` and `hospital_phone`
  among them: public, for safety), always go: every call sheet prints them.
- The project's `company` is rebuilt from an allow-list, never copied raw: `name`, `profile_id`, `logo_id` and
  `logo_source` only as text, `brand_colors` and `brand_fonts` as company.ts cleans them. Its address, phone, email and
  website never go, nor a key not on the list. Its `client` never goes.
- A call sheet's `notes` and `safety_notes`, and a shoot day's `notes`, go only for the copy's days; calls and times
  always.
- Gear in as view only (another department's, or with no department) goes without its `day_rate`, `owner` and
  `notes`; only the copy's own departments' gear keeps them.
- The project's `assistant_contact_details` never goes (Kevin, Dec 8): a copy starts with "Let the assistant read
  contact details" off, whatever the project has, and whoever opens the copy turns it on themselves, with its question.
- A board item's `name`, `format` and `background` (a section's or a page's name, a deck page's format and colour) go
  with the item.
- A media record's `source_path` goes only when it is relative to the project: no leading slash or backslash, no `~`,
  no space at either end, no control or bidi character, and no segment that is `..` or holds a colon (a drive, a scheme,
  a stream). An absolute one names the computer's folders and never goes, and a video without it is relinked in the
  copy. Its `url` (a video's cloud link) never goes; its `source_name` does. A board item's `source_path` (a board
  picture's original) never goes either; the item keeps its stored picture and its `source_name`. For a file in Assets
  (an Assets PDF, link or file), D.7 part 2a's rules hold instead: its `source_path` never goes, and `url` goes only on
  `kind: link` (Sharing (D.7, part 2a), What a department's copy carries).
- "Leave out dialogue and action" takes a frame's `action` and `dialogue` out; frames keep their pictures, shot data and
  headings. A scene approved before the copy was made then reads "Changed since approval" in the copy, since an approval
  covers its frames' action and dialogue.

### In an older version

The entry is additive: no schema change. A version before D.1 opens a copy as an ordinary project with the records it
holds. Its History shows one step worded "a step" (a group kind it doesn't know), with nothing to undo; the `copy` entry
is kept as it is and never read.

## What a department may change (D.3)

The one scope table (src/core/model/suggestionScope.ts, departments decision 5, Nov 16) gains a row per department
beside the assistant's and the script revision's, so the words a person reads ("What Wardrobe can change") and the
rule a change is checked by are one list. D.3a added the rows and their words; D.4's signed change file is the one way a change
reaches a row, read under it since D.4d (`source` `copy`).

A department's row (`department:<id>`, as `wardrobe` or `grip-electric`), each record checked as it is before the
change and as it would be after it, so nothing can be moved into or out of a department by the change itself:
- a frame (`shot`): its own entry in `department_status`, Working on it, Done and its note (D.3d) only. Priority, Seen (not a record
  prop), other departments' entries and approvals (the director's or the DP's, on the scene) are outside it.
- its `department` record: "The assistant may read this department's files" (`assistant_may_read`), and creating that
  record when the department has none.
- its gear (`gear_item` whose `department` is its own): create, update and trash. A gear item with no department is no
  department's. Camera bodies and lenses (`kind` and the camera fields) only in the camera department's row, since
  every department's pickers read them.
- a shoot day's gear list (`gear_ids`): adding and removing its own gear's ids, never another department's, held both to
  what the sender saw and to the list as stored now, so a stale or forged "before" can't take another's line off.

Never in any department's row: the project record (so never the project's "Let the assistant read contact details") and
people (so never a person's "May let the assistant read every department"). The assistant's row and the script
revision's are unchanged, field by field (a test pins both).

D.3b (Kevin's answers of Dec 8) adds two things.

The copy's switches are recorded, and a change is held to them:
- `leave_out_contacts` and `leave_out_text` are booleans: "Leave out contact details" and "Leave out dialogue and
  action". They are recorded twice: in the copy's own `copy` entry, and in its entry in the project's `copies` list.
- A change brought in is held to the project's record of them, never to the copy's own entry or to its file. A field the
  project's copy of D.1's table (`COPY_TYPES`) wouldn't have sent under those switches is outside the scope, flagged
  and never applied. A copy listed before D.3b has neither switch recorded, so it reads as both on.

The plan layer row: a department's row gains the plan items of its own layers in a setup's plan (a `plan` of kind
`setup`).
- Layers map to departments by `LAYER_DEPARTMENT` (src/core/model/planLayers.ts): camera; lighting and grip, both grip
  and electric; set and art, art's; sound; production.
- Rows allowed: create, update and trash, with every prop a plan item holds. An item is checked as it is before the
  change and as it would be after it, so an item never moves into or out of a layer, and never into another plan.
- Never in a department's row:
  - the room (a `room` plan, its walls, doors, windows, set pieces, underlay and north), which belongs to no
    department;
  - blocking (cast marks and moves), since cast and client rows hold availability only;
  - the plans themselves;
  - an item with no layer.
- The assistant's and the script revision's rows are unchanged.

D.3c (Kevin's answers of Dec 8) adds the availability row. Every department's row may create, update and trash the `availability` stretches of its own people, as D.1 picks
them, with each stretch checked as it is before the change and as it would be after it:
- its person must be one of the copy's own people as the copy held them: in the project when the copy was made, with
  the department (or role) then, and with no step since that changed their `departments` or `role`, trashed or
  removed them;
- `from`, `to` and `state` as Cast and crew takes them (real dates, `to` on or after `from`, at most 366 days apart,
  `state` `unavailable`);
- a stretch made in the copy comes back whole: its create carries its `note` too, as typed in the copy, checked as
  Cast and crew checks a note;
- a stretch the copy held (made before the copy) never takes a `note` from the copy, since the copy never held its
  note: an update naming `note` is outside the scope;
- never moved to another person (its parent is checked before and after).
Availability isn't one of the Trash's kinds: a copy's trash of a stretch is a `trash` op as a removal in Cast and crew
is.
The cast and client rows hold availability only (Kevin, Dec 8): from D.3c they hold none of D.3a's frame ticks,
department record, gear or day lines.

D.3d (Kevin's answers of Dec 8) adds a department's own note on a frame, `note` in its entry of `department_status`:
- a department's row may set it in its own entry only (Working on it, Done and the note), never another department's
  entry, Priority or approvals;
- a department's copy holds only its own departments' entries, so only its own notes (D.1 already keeps other
  departments' entries out);
- the assistant's view reads a note as any typed text, through the shared free-text filter (src/core/model/assistantView.ts),
  which holds a phone number or an email back whatever the project's contact switch says; no MCP tool returns a note
  yet (`get_shots` gives the ticks only), and giving one is a change to the tool list, Kevin's;
- a note counts toward that department's approval basis as `working` and `done` do (3.15 already reads it); a note
  typed after an approval turns that department's approval "Changed since approval", never another's.

Later rows, each with Kevin's answer first where it changes the format: its board and its items, files in its folder (D.7).
From D.7 part 2b: folders below its root and the files in its tree, not yet a new stored or beside file (What a
department may change in its folder (D.7, part 2b)).

## A copy's key and the project's copies (D.4)

Departments decision 8 (Nov 16): a random 32-byte key is made when a department's copy is written, kept in the copy and
in the complete project, per copy; every change file a copy sends (D.4) carries an HMAC-SHA256 under it. Two `meta`
rows hold it, never a record, so the key is never in History, the op log, undo, a restore, the assistant's reads or a
record a view shows:

| Key | Where | Value |
|---|---|---|
| `copy_key` | the copy | the copy's key, 32 random bytes (`crypto.getRandomValues`) as base64url without padding: 43 characters |
| `copies` | the complete project | `{"format": 1, "copies": [{"copy_id", "departments", "made_at", "made_by", "key", "made", "revoked_at", "leave_out_contacts", "leave_out_text", "trusted", "updates", "update_times", "file_id"}]}`: every copy listed by this project, in the order listed; the two switches as chosen (D.3b; absent for one listed before, read as both on); `made` false until the copy's file is whole, then true; `revoked_at` null until the copy is revoked (D.6); `trusted` true while a person trusts the copy, absent otherwise (D.5b); `updates` and `update_times` (D.6a); `file_id` the `meta.file_id` of the file that may update the copy, null where a twin the app made marked an entry that had none, absent in an entry from before D.6b's additions (D.6b's additions) |

- The `copies` entry is written to the project before the copy's file is made, so a copy never exists that its project
  doesn't know; read and written in one transaction, so two copies made at once both stay listed. A copy whose file
  then fails to be made, or is cancelled, stays listed with `made: false`, never used.
- Export → Project data leaves both rows out, and importing a Project data file drops them, so a project shared
  without its History carries no keys. Export → Full archive keeps them (it is the .sbd as JSON and must round-trip; its
  description says it holds every copy's key), but for each entry's `file_id`, written as null (D.6b's additions). A twin with the same id and the keys (a Full archive imported, Open
  version, Open backup) can take in the copies' files as the project can: whoever holds it already holds every byte,
  and a change only ever arrives for a person to review. A department's copy never carries `copies`, and carries only its own `copy_key`.
- Every op group's time is strictly later than every listed copy's `made_at` and every time in its `update_times` (D.6a)
  too, as it is later than every earlier group's (D.4d); a copy's or an update's time is itself never earlier than the
  newest step: so a step made after a copy reads as after it, whatever any computer's clock says. An entry that
  can't be read adds nothing.
- The assistant (the MCP server) never reads either row.
- A copy made before D.4 has no `copy_key` and can't send changes: "Ask for a new copy."
- An older version keeps both rows as they are and never reads them.

### Updates out: the project's side (D.6a)

Departments decisions 8 and 9 (Nov 16) and Kevin's answer of Dec 8 on the "sent through" marker.

- The Department copy… window lists the project's copies from `copies`: departments, when made, by whom, and whether
  revoked. Revoke asks first, then sets the entry's `revoked_at` (an ISO time), in a transaction as listing does;
  never an op, so undo never un-revokes. The time comes from History's clock (6.24), never this computer's clock
  alone: later than every time that clock holds for the file (its steps' times and each copy's `made_at`,
  `update_times` and `revoked_at`), and the next step strictly later. The clock is read again from those times
  whenever the file is opened, so this holds after a close and reopen, on another computer or in an opened backup;
  a `revoked_at` that isn't a time, or is more than a year ahead of the newer of the opening computer's clock and the
  file's newest step, adds nothing to it, as a `made_at` doesn't: a later step can then come at or before it, and
  History reads that step as made before the revoke. History reads a step at or after `revoked_at` as made after the
  revoke ("this copy was revoked"), even when the file's last step is ahead of this computer's clock (Kevin, Dec 18). The field and its shape are unchanged: no field is added. A
  revoked copy's files are refused from then on (D.4b) and it gets no update.
  Changes it sent before it was revoked and still pending are neither refused nor removed: a person still decides each.
  The Suggestions tile marks their group "From a revoked copy" while any is pending (built with D.5b; Kevin confirmed
  it Dec 12); they keep Apply and Reject, never Restore and apply (D.5a). Read from the entry's `revoked_at`, nothing
  stored: no format change.
- Update copy… on a listed, made, unrevoked copy writes an update, only from the file the entry records (its
  `file_id`, D.6b's additions): a new .sbd made exactly as a copy is (D.1's writer,
  the departments and the switches the project's entry records, never new ones), with the same `copy_id`, the same
  `copy_key` and the same project id. Its `copy` entry adds two fields:

  | Field | Type | Notes |
  |---|---|---|
  | update | number | 1 for the first update of that copy, then one more each time: the project's entry keeps the count as `updates` (a number, absent for 0) and each update's time as `update_times` (an array of ISO times, `update_times[N-1]` for update N), reserved in one transaction before the file is written, so a failed or cancelled save leaves a gap in the numbers, never a number used twice |
  | taken_through | text or null | The copy's op group id of the newest change the project has brought in from this copy (whatever its status since), as the copy ordered them; null when none |

  From D.6b's additions an update also holds a `pending_groups` meta row: the changes from this copy the project
  holds pending (D.6b's additions).

- `taken_through` is the "sent through" marker: only the project's word moves it, never a send alone, so a lost file
  still costs nothing. The project reads it from the suggestions it holds from that copy (`copy_id`, `copy_group`),
  newest in the copy's own order (the order of the file it came in, files in the order brought in).
- The update file is named `<Project> <Departments> update <N> YYYY-MM-DD HH-mm.sbd`, written whole or not at all
  (`createWhole`), and checked by the same raw-bytes gate as a copy.
- An update is made only when every department and every field of the copy's entry is one this version knows: a newer
  version's department or switch is never dropped from an update.
- Revoking is never undone in the project, but a backup from before it is a project with the same id whose entry
  isn't revoked (as for D.4's list): opening one accepts the copy's files again. A named version is not such a file:
  Open version copies the project as it is now and restores only its records, so its copy holds the project's current
  `copies` row, revokes and counts of updates included. A backup has a `file_id` of its own (D.6b's additions),
  however it is opened, so it writes no update until a person answers the one question; after that it can update a
  copy the project has since revoked, since nothing in the backup knows of the revoke.
- A copy listed before D.3b reads as both switches on, so its update leaves out what the copy itself may hold; taking it
  in the copy (D.6b) takes that text out of the copy.
- Additive: the new fields are in meta rows (`copies` in the project, `copy` in the file); a version before D.6 reads
  an update as an ordinary copy of the same project and never reads the fields. D.6b takes an update in the copy, and a
  change file sent from an update will name it, so the project judges what the sender held from that update's time.

### Taking an update: the copy's side (D.6b)

Departments decision 9 (Nov 16): "The copy replaces everything outside its own scope with the update's version, then
replays its unsent op groups on top", never dropping unsent work silently; Kevin's Dec 8 answer on the marker. Written
after a design review (Dec 9).

- Take update… in a copy's project menu opens an update file and refuses it whole, with words, writing nothing,
  unless: its `copy` entry is format 1 with an `update` field; its `project_id` and `copy_id` are this copy's; its
  `copy_key` equals this copy's (compared in constant time); and its `update` is greater than the update this copy is
  on (`on_update`, 0 for the copy as first made): the same or an older one is "already taken". Taking an update clears the redo
  stack.
- An update file not yet taken (its entry has `update` and its log no `update_taken` group) opened by itself opens
  read-only and is never written: no migration, no `app_version`, no named version, saying "This is update N of your copy:
  open your copy and take it with Take update…", so a holder never works in two files of one copy.
- The copy's own `copy` entry gains `on_update` (the update it is on, absent for 0) and `sent_through` (the update's
  `taken_through`; a later update's replaces it even when it is older, and one this copy's log doesn't hold reads as
  none, so everything after the starting point is unsent again and the project skips what it already has).
- `update_taken` is a new starting point, as "Copy made" is: an op group of that kind with no ops, `stack_below`,
  `undo_top` and `redo_top` null, so ⌘Z never undoes it and Restore never goes before it. The copy's records are
  rewritten to the update's in the same transaction, outside the op log (as a copy's file is first written), so no
  value the update withholds is added to History or the Trash; restoring an old value from a step before the latest
  `update_taken` is barred, as Restore to a point is. Every record becomes the update's, with two exceptions that
  keep the copy's values: props D.1's table never sends of a record the copy made itself (a stretch's note), and the
  fields an unsent op wrote, which the replay below writes; a listed op's values are kept in its `update_marks` entry
  (never on the record, which may be gone or in the Trash) until the person writes them anyway or drops them.
- Then each unsent change is replayed, oldest first, each as a new op group. A replay of a group after `sent_through`
  is linked to its original (`target_group_id`, as a redo is): a send names the original, once, and an undo of the
  replay is the project's withdrawal of it when the replay carried something a send would carry. A replay of the parts
  of a group at or before `sent_through` that D.4c didn't send is a group of its own, sent under its own id, so
  anything in it that has become sendable reaches the project. A move both sides made is listed, never marked.
  Unsent: every op of a group after `sent_through`, and every op of a group up to it that D.4c would not have sent (a
  note card, a frame's action: what stayed in the copy is never overwritten unseen). Against the update:
  - a field that still reads as its `before` is written; a field the update changed is written with the copy's value
    too, and marked "The director also changed this", keeping the update's value; a frame's own entry is compared
    per sub-field (Working on it, Done, the note) and a gear list as the copy's own adds and removes laid on the
    update's list, never the whole field;
  - an op is listed "needs a look" and not written when its record is gone in the update or held in its Trash, the
    update doesn't hold it as the department's own, its parent is gone or not the department's (a stretch's person, a
    plan item's plan or setup, a door's wall), or a create's id is already in the update.
- Marks live in the copy's `meta` as `update_marks`, a JSON list of `{record_id, field, part, theirs, group}` (`part`
  a sub-field or null; at most 2,000; read bounded and rebuilt clean). A "needs a look" entry has `field` null, `part`
  its reason, `theirs` what the copy did (kind, type, parent, place, the props before and after) and `group` the
  original change; a field mark's `group` is the replay's own group, and `original` (optional) the change it replays
  when that replay is a group of its own. Keep mine takes the mark off; Take the
  director's writes the update's value as an op and takes the mark off; a mark goes when its group is undone or its
  field no longer holds the copy's value; a later replay that writes a marked part moves the mark to itself, and a
  mark still undecided at the next update is carried into it while its change is unsent and the field holds the copy's
  value. A send carries a marked field with the `before` it had before the update,
  so the project shows "Changed since", both values side by side.
- The window says how many changes were replayed, how many need a look, how many fields the director also changed,
  and how many changes the project took in but hasn't decided are kept in the copy as waiting there (`pending_groups`,
  D.6b's additions). An update without that row (written before them) carries none: those changes leave the copy
  until the project applies them, and the window says so.
- A send after an update reads the log only from the latest `update_taken`: its changes are the replayed and later
  groups, named by their original groups, while `undone` keeps D.4c's reach over the whole log (every group since
  "Copy made" not in effect that touched the department's rows, a withdrawal made before the update included); its
  body names `update` (the copy's `on_update`, absent for 0). Ownership "at Copy made"
  reads "at the latest update taken". The project judges what the sender held from `update_times[update-1]`, and
  refuses an `update` above its entry's `updates` or with no time.
- A twin's older count can't write a stale update: Update copy… writes only from the file a copy's entry records, by
  its `file_id` (D.6b's additions, which say how a twin is told and the one question that lets it update). For an
  entry from before them, which records no file, the app still remembers on this computer the paths of projects it
  opened as a backup's copy, a named version's copy or an imported Full archive (a setting, never in a project), and
  such an entry in such a file reads as another file's. A file's place and name no longer count: a file in a folder
  named `Backups`, in this computer's local backups, or named as a migration backup (`.sbd.bak-v…`) updates its copies
  as its `file_id` allows (Kevin, Dec 12).
- An update made at another schema version is refused rather than migrated, at Take update and when opened alone; a
  copy can't take its own file. A marked field's pre-update `before` goes on the first change since the update that
  wrote it.
- Additive: `update_taken` is a group kind an older version shows as "a step" with nothing to undo; the new `copy`
  fields and `update_marks` are meta rows an older version keeps and never reads; a body's `update` is read only from
  D.6b.

### D.6b's additions (Dec 12)

Kevin's answers of Dec 12 to the three questions D.6b left open, each a format addition inside his limits, and one
mark with no format change. None of them makes an op: they live in meta rows and in the props a bring-in already
writes.

#### An update carries the changes the project hasn't decided (`pending_groups`)

Before this, a change the project brought in from a copy but hasn't applied or rejected left the copy at Take update…
until the project applied it. Now the update carries those changes, so the copy keeps them, shown as waiting in the
project.

- **Which:** only the project's pending suggestions from that same copy: `source` `copy`, its `copy_id`, `status`
  `pending`, `scope` one of the copy's departments as the project's entry lists them. Never another copy's, the
  assistant's, a web reviewer's or a script revision's; never one withdrawn in the copy (the copy undid it). One
  `outside` the scope (never applied) doesn't go either: its group is listed in `left_out`. Applied and rejected ones
  are already in the update's records.
- **Where:** a meta row `pending_groups` in the update file, written with the records in the same import: `{"format":
  1, "groups": [{"group", "at", "ops": [{"kind", "target", "data"}]}], "left_out": ["<group>", …]}`. A group is the
  copy's op group (`copy_group`) with its pending suggestions as ops, in the copy's order as `taken_through` reads it;
  `at` is the change's `at` as brought in; `kind`, `target` and `data` as the signed body's op of that kind. Nothing
  else of the suggestion goes: no author, note, flags or ids of the project's own. `left_out` lists the copy's own op
  group ids of the pending changes that couldn't go: the copy's ids, which reveal nothing it doesn't hold.
- **Nothing the copy wasn't sent rides along:** each op is rebuilt field by field. It goes only when its target is a
  record this update holds as the copy's department's own (or, for a create, under a parent it holds so); its `data`,
  the values after and the values before alike, keeps only the props D.1's table sends with that record to this copy
  (its departments and the switches the project's entry records) that the department's row (D.3) also lets it change.
  A reorder never goes: `pending_groups` carries `create`, `update` and `trash` ops only (as built, a copy never sent a
  `reorder`; src/core/storage/pendingGroups.ts:26 and :108 drop any other kind). A group none of whose ops is left
  goes into `left_out`, at most 2,000 ids; the writer checks each group's depth as the reader checks the whole row's.
  - To build, when a copy sends its folder moves (Version 3: a copy's folder moves): a pending move still doesn't go
    back with an update. Kevin's limits for the move cover a copy's move coming in, not the project's update carrying
    one out; carrying it would change `pending_groups`' ops and Take update…'s laying and replay, a format change of its
    own. So a pending move's op is dropped as now, and its group, with nothing else left, goes into `left_out`: the
    update puts the folder where the project has it, and Take update… counts the move among "changes waiting in the
    project couldn't come with this update". Since a sent move is no longer among what D.4c wouldn't send, it isn't
    replayed either: it stays in the project, pending, until a person applies or rejects it there.
  - To build, a step that both moved and edited a folder: its group goes with its `update` op only, so it isn't in
    `left_out`, and the dropped move is counted in words of its own: Update copy… says "1 folder move waiting here
    doesn't go with the update", and Take update… says "1 folder move waiting in the project didn't come with this
    update" (with `tn()`'s plural). Take update… finds it from the copy's own log, never the row: a pending group whose
    own step in the copy moved a folder that the group's ops don't move. No field is added to `pending_groups`. Test: a
    step in the copy that moves and renames a folder, pending in the project: Update copy… and Take update… each show
    the "1 folder move…" line, and nothing is added to `pending_groups` (its group carries the `update` op alone).
- **Bounded like a change file:** version 2's bounds, checked as the writer of a change file checks them: at most
  2,000 groups and 2,000 ops in all, each op at most 256 KB as UTF-8 JSON, strings at most 10,000 characters and keys
  100, 18 deep, the row at most 5 MB. Groups are taken whole, oldest first in the copy's order: each is kept while,
  with it, every bound still holds; the first group that would pass a bound, and every group after it, is left out and
  listed in `left_out`, so what goes is always the oldest waiting changes, without a gap. Update copy… says "12
  changes waiting here go with the update", and "3 couldn't go with it" when `left_out` isn't empty.
- **Read as untrusted:** Take update… reads the row as `update_marks` and a change file are read: bounded, rebuilt
  clean, each op held again to the copy's own departments' rows. A row it can't read (one that isn't text included), or
  a group or op out of shape, is left out and counted, `left_out` at most 2,000 ids; nothing in it is trusted, and nothing left out is written into the records.
- **What the copy does with them:** only a plain field update is ever written into the copy's records: an `update`
  op with its `before` present, each of whose fields the update's record still holds as that `before`. Its values
  after are laid on the update's record in the same transaction as the update's records, before the replay, outside
  the op log (as the rewrite is). Every other waiting change is only listed as waiting in the project and never
  written into the records: a trash, a create, a stretch, an update without a `before`, one whose
  `before` no longer matches what the update holds, and one that touches a frame's `department_status` (it sends only
  the ticks and the note that changed, a part of the field, never the field whole, so it is no plain field update). The copy's unsent work then replays on top as before, so a change
  the copy made after a laid one finds the value it was made on. A waiting change the copy's own log holds as undone
  (not in effect there) is never laid, only listed, so the copy's value stands and a later change of its own on that
  field replays with no false mark. The copy keeps the list it read, with the groups it
  couldn't read added to `left_out` (or counted, when even the group's id can't be read), in its own meta row
  `pending_groups`, replaced at each update taken, and written empty when the update carries none.
- **Shown as waiting in the project, never as the copy's own unsent work:** they are never in the copy's History
  (laid outside the log, ⌘Z never reaches them), and never sent again: the project already holds them, and a send
  reads the log only from the latest `update_taken`. Send my changes… counts them apart: "4 changes are waiting in the
  project". Take update… counts the two kinds apart, in words true for each: "2 changes waiting in the project are
  kept here as you made them" (laid) and "1 change is waiting in the project (not shown here)" (listed only), and, when
  `left_out` isn't empty, "3 changes waiting in the project couldn't come with this update". A later edit in the copy on a field a laid change set is the copy's
  own change, sent with that value as its `before`.
- **When a later update no longer lists one,** its fields take that update's values as any field does, unless the
  copy's unsent work wrote them since (the replay). The copy can't tell why (applied, rejected, the bring-in undone,
  or past the bounds), so Take update… says "2 changes are no longer waiting with this update", never that the
  project decided them.
- **Additive:** a version before this neither writes nor reads `pending_groups`; it keeps the row, and its Take
  update… drops those changes as before.

#### The project's identity (`file_id`)

Each `copies` entry records the `meta.file_id` of the project file that may update the copy, and Update copy… writes
an update only from that file. Every file the app makes as a twin of the project, and every backup, gets a `file_id`
of its own, so a twin, whose record of updates may be older than the project's, can't write a stale update without a
person's say. This replaces the rule about folders named `Backups` (Kevin, Dec 12).

- **The id:** a random v4 UUID with nothing of this computer, a path or a person in it, as every `file_id` has been
  since 1.4 (`crypto.randomUUID` in the page; a backup's is made in Rust from the system's random source). It is
  written the first time a file opens when it has none, and given fresh to every new file the app makes: Import
  project data (always, whether or not the file held a row), a department's copy or update, and every twin and backup
  below.
- **Recorded:** a new entry is listed with the file's own `file_id`. An entry without one (listed before this) is
  given it when the project opens (with its `app_version`, and only when some entry lacks the field, so an open
  that has nothing to stamp never rewrites the row), when it lists a copy and when it reserves an update,
  in that same transaction and never as an op, for every entry lacking it; never from a write the op log makes (undo, redo, Restore to a point, Bring back), never in
  Revoke or Stop trusting, and never in a file this computer remembers as a twin (D.6b). A file with no
  `meta.file_id` gets its id written before any entry is given it. The stamp happens only inside the open's, the listing's
  and the reservation's own length checks: when the row with every stamp wouldn't fit (keeping REVOKE_ROOM for every
  unrevoked entry, so a revoke always fits), nothing is stamped, and those entries stay as they are. Until stamped,
  such an entry reads as this file's (or, in a remembered twin, as another file's), so an existing project keeps
  updating its copies with nothing asked.
- **Read:** an entry whose `file_id` is this file's `meta.file_id` may be updated from this file. Any other value
  (another file's id, null, anything out of shape) reads as another file's: Update copy… is off for it, saying "This
  file isn't the one these copies are updated from: it may be a backup, a named version, a copy or an imported
  archive." It is decided per row: in the same file, an entry that names this file stays updatable. Every copy reads as untrusted in such a file (D.5b's twin rule), whatever its entry says.
- **The one question:** in such a file, Update copy… offers "Update copies from this file…", which asks once, in
  plain words: "This file may not know about updates the project has made since. A copy that already has a newer
  update will refuse one from this file, and a copy that gets updates from two files can lose work. If you say yes,
  this file updates the project's copies from now on, and no copy stays trusted: trust them again here if you want
  to. Update copies from this file?" Yes writes this file's `file_id` into every entry of the row and takes `trusted`
  off every entry, in one transaction, bounded as the stamp is (when it wouldn't fit, nothing is written and the
  window says so). It is a step in History of a kind of its own, `file_adopted` ("Updates the project's copies from
  this file"), with `stack_below`, `undo_top` and `redo_top` null: only a reset of the undo and redo stacks, so
  ⌘Z never undoes it and ⌘⇧Z never redoes a step from before it. It is no starting point for anything else: Restore to
  a point before it, a named version from before it (Open version), Bring back and putting back an old value all work
  as before. Trust stays guarded: it holds a `copy_untrusted` op for each copy whose entry said trusted, a restore and
  Bring back only ever take trust away (D.5b), and nothing in History touches `meta.file_id`, so no step from before it
  makes a copy read as trusted again; from then on this file updates its copies with nothing asked, and the file the entries
  named before can too. What it guards against is an older record of updates: the copy refuses an update it already
  has ("already taken"), and one that reuses a number the project already used reaches only a copy that hasn't taken
  that number.
- **Every twin the app makes gets its own id, and its entries are marked:** in the same step that writes the fresh
  `file_id`, before anything else can write the `copies` row, every entry lacking `file_id` is given `"file_id":
  null`, bounded as the stamp is: when the nulls wouldn't fit a row this version reads, the twin is written without
  its `copies` row, whichever twin it is (a row it can't read is left as it is) (a twin holds no copies to update, and the project keeps its own list). `trusted` stays as it was: the
  entries name another file, so none reads as trusted, and the one question's Yes takes it off anyway. Those files:
  - Open version's copy: the fresh id and the nulls are written before the copy is restored to the version's step
    (the restore can write the `copies` row through its trust steps). Open version copies the project as it is now and
    restores only its records, so the copy holds the project's current `copies` row;
  - Open backup's copy (before, it kept the backup's id);
  - Open a copy, offered when another computer has the project open (before, it kept the project's id): it is made by
    the app, not by hand, and the other file is the live one;
  - a Full archive imported: a fresh id always, and the nulls.
  Open backup and Open a copy write their copy first as a hidden draft beside its place
  (`.~sbd-draft-<8 hex digits> <name>.sbd`: the marker first, so no version's draft, whatever the version or the
  project is named, can ever read as one), give it its fresh id and nulls there, and only then name it, as a file made from data is
  made whole: a crash never leaves a copy holding the project's id under a project's name, and a failure deletes the
  draft. Their draft and name must fit the disk and, on Windows, SQLite's path length, as Open version's do: else they
  are refused with words, writing nothing. A file that isn't a project is refused as one, never in SQLite's words. A
  draft a crash left is deleted when the project's next backup starts, by its own pattern only (Files next to a
  project), and only once it hasn't been written for 24 hours (a draft lives for seconds); a version's draft never is.
  Project data carries no `copies`.
- **Every backup gets its own id,** written into the backup, never into the project, before it carries a backup's
  name:
  - a scheduled backup made by SQLite's backup API: written through the copy's own connection into
    `<backup>.partial` after the last step, before it is synced and renamed;
  - a scheduled backup made as an APFS clone (a Mac): the clone is made at `<backup>.partial`, given its id, then
    renamed as the full copy is, so a crash never leaves a backup with the project's id; a few pages then stop being
    shared with the project;
  - a migration backup (`<name>.sbd.bak-v<from>-…`), which is either of the two above: likewise. Neither Open… nor
    Open backup… lists one (both pick only `.sbd` files), so it is opened only after a person renames it;
  - a replaced version kept when a sync replaced the project (`<Project> (replaced …).sbd`, VACUUM INTO): written
    into its `.partial` before the rename, as a backup's.
  In the same write, every `copies` entry of the backup still lacking `file_id` is given null, within the row's
  bound (when that wouldn't fit, the row is left as it is; a backup's row is never dropped); the others name the
  project's id, which is no longer the backup's. The statement is the page's own text, run by Rust from
  src-tauri/sql/backup_file_ids.sql. A backup opened directly from `Backups/`, or put back over the project by hand, therefore names another file: it asks the one
  question before it updates a copy, and reads every copy as untrusted until the question is answered. This is how "a
  restored project can still update its copies, behind one confirmation" holds; the app itself has no restore over
  the project (Open backup is its way back). A backup from before a revoke reads that copy as not revoked; after Yes
  it can update a copy the project has revoked, since nothing in the backup knows of the revoke. A backup made by a
  version before these additions keeps the project's id and its entries: opened directly, it still reads as the
  project until it ages out of the backups (14 days at most with the default settings). So does a backup whose
  `copies` row was too full for the nulls (within REVOKE_ROOM of the 1 MiB bound, only): its legacy entries stay as
  they were and read as the project's own. Accepted.
- **The local backups key** (an FNV-1a hash of `file_id` and path, Files next to a project) is read from the open
  project's own `file_id`, never a backup's: a backup's id is written only into the backup, so the project's key
  never changes. A backup put back over the project by hand keeps its backup's id, so its later backups go to a
  folder of their own.
- **No export carries it:** from this version, Export → Project data and Export → Full archive leave the `meta.file_id`
  row out (the import gives the new file its own, as it always does), and the Full archive writes each `copies`
  entry's `file_id` as null. The assistant never reads it: the MCP server reads `meta` only for `schema_version`, and
  no record holds a `file_id`.
- **A file copied by hand** (Finder, Explorer) keeps its `file_id` and writes updates as the project can. That costs
  two files writing updates of one copy: the copy takes whichever comes with a higher number and refuses the other as
  already taken, and a holder may see one file's work replaced by the other's at the next update. Once two files write
  updates, "update N" can name a different update in each, so the project's judgement of what a sender held (from its
  own `update_times[N-1]`) can be looser than what the copy actually held. It is accepted: the app can't tell a copy by
  hand from a move, a restore from another drive, or a synced file, and refusing those would stop the real project; a
  person who copies a project by hand has two projects either way.
- **Twins made before this** (an Open backup or Open version copy, or a Full archive imported, made by an earlier
  version) kept the project's id or have entries without one. On this computer, while its path is in the remembered
  list (at most 500), such a file reads as a twin; opened on another computer, or once dropped from the list, it reads
  as the project and updates its copies with nothing asked. That is no worse than today.
- **Additive:** an older version keeps `file_id` in an entry and never reads it. From D.6a a version refuses Update
  copy… for an entry holding a field it doesn't know, so once an entry holds `file_id` an older version can't update
  that copy. "Never in an export" holds only from this version: an older version's Full archive carries `meta.file_id`
  and every entry's `file_id`, and its Project data carries the `meta.file_id` row. An older version doesn't give
  backups or twins ids of their own, so a backup it made reads as the project. An older version opening a Full
  archive imported here reads its copies as trusted where their entries say so (it never reads `file_id`): accepted.
  `file_adopted` is a group kind an older version shows as "a step", with nothing to undo.
- **The id read whole:** a stored `meta.file_id` that holds any text is the file's id, whatever its length, and is read
  whole everywhere; only a missing row or an empty value gets a fresh one (meta is STRICT, so the value is always text).

#### A copy's suggestion records the update it came from (`copy_update`)

- A bring-in (D.4d) writes `copy_update` on each suggestion from a body that names `update` (1 or more): the number,
  kept only because the project's entry lists that update (`updates`, `update_times`); a body naming one the entry
  doesn't list is refused whole, as before. Written in the bring-in's own op, so no op of its own. A version 1 file
  can never set it.
- Restore and apply judges what the sender held from the project's own `update_times[copy_update-1]`, never a time
  from the file; a suggestion without `copy_update` from the entry's `made_at`, as before. One whose number the entry
  doesn't list (only a hand-edited file holds one) is never offered Restore and apply.
- The assistant never reads it (as `copy_id` and `copy_group`), and a department's copy never carries suggestions.
- **Additive:** an older version keeps it, but reads a suggestion holding a prop it doesn't know as made by a newer
  version and can't Apply it: it fails closed.

#### A revoked copy's pending changes are marked (Kevin, Dec 12)

Already built with D.5b, nothing new: pending changes from a copy since revoked are marked "From a revoked copy" where
they are reviewed, and stay for a person to decide (Updates out, beside Revoke). No format change.

### Folders (D.7, part 1)

Departments decisions 10 and 11 (Nov 16). Schema 17 (migration 017, no statements; the file is backed up first, as
for every upgrade). Part 1 adds folders in the Assets tile and a file's folder.

#### The `folder` record

A `folder` record is one folder in the Assets tile (src/core/model/folder.ts). Its parent (`parent_id`) is the project
or another folder, so the tree is the records' own; at most 32 folders deep (the folder under the project counts as 1),
checked over the whole subtree that a create, a move or a restore would place (a folder 30 deep can't take a subtree 3
deep), the folders in the Trash below a moved folder counted too.

| Prop | Value | Notes |
|---|---|---|
| name | text or null | Typed, trimmed, 1 to 200 characters. A department's root folder has `null` and reads as its department's label in the language in use, as a department's board does; renaming a root is not offered |
| department | text | Only on a root: a department id (src/core/model/department.ts). A root is a folder under the project with `department`. On any other folder it is kept as it is and never read |

- **A department's root** is made in the project, never in a department's copy, never ahead: the first time that
  department's folder is opened in Assets, as a department's board is. It is a `create` op in an op group of its own.
  One in the Trash is restored rather than made twice. A copy's Assets tile says that a department's folder comes from
  the project.
- **Two live roots for one department** (two computers, a merged file): the first by `created_at`, then by id, is the
  root; the other reads as an ordinary folder under it, with its contents, and is never renamed or moved. Two roots of
  a department that went to the Trash in one step read the same way there, so a restore brings them back together.
- A root with a department id this version doesn't know is kept as it is and listed under the project's own folders,
  read as in no department.
- **The project's own folders** are folders under the project without `department` (and everything under them).
- **A folder's department** is its root's: walk up the parents to the folder under the project. A walk that meets a
  record that isn't a live folder before the project, passes 32 folders or loops (only a hand-edited file holds one)
  reads as no department, and the Assets tile doesn't list the folder.
- **Renaming** is an `update` op of `name`. **Moving** is a `move` op (`parent_id`, `sort_key`) within the tree: never a
  root, never into itself or below itself, and the subtree within 32 deep. The Assets tile moves a folder to the end of
  the folder chosen in its Move to list, when Move is pressed (choosing in the list alone moves nothing).
- **Trash:** sending a folder to the Trash is one op group: a `trash` op for it, every live folder below it and every
  live file whose `folder_id` names any of them, with the same `trashed_at` and `trashed_by`, so Restore brings them
  back together, as a scene comes back with its frames. ⌘Z undoes it as any edit. Restoring a file or a folder whose
  folder is in the Trash restores, in the same op group, that folder and those above it in the Trash, each with
  everything that went to the Trash with it in its step, as a frame brings back its scene whole. Each file comes back
  by its own rule (a location's file with its location, if that's in the Trash too). A restore that would put a folder
  deeper than 32 is refused, and the Trash says so. The Trash lists folders as a kind of their own ("Folder"), each
  with how many files and folders went with it, and not those as rows of their own; Empty Trash's confirm counts them
  too, and deletes a trashed folder for good with the rest, and the bytes of its files as for any trashed media.

#### A file's folder

Files are the `media` records Assets lists (Attachments, 3.11; The kept script, 7.7): kinds `pdf` (one not under a
`callsheet`: an issued sheet is never a file), `link`, `script`, and `file`. A file keeps its record parent (the
project, a scene, a frame, a location or a person it is attached to); its folder is a prop, so filing an attachment
never detaches it. No other media record (a frame's or a location's picture, a video, a board picture, an issued call
sheet) takes it: on those it is kept as it is and never read.

| Prop | Value | Notes |
|---|---|---|
| folder_id | text | The `folder` it is in, set and taken off by an `update` op (the Assets tile's Folder list and its Move button; History calls it "folder"). Missing: the Assets root, in no folder. One that names nothing, a record that isn't a folder, a folder in the Trash or a folder whose chain is broken reads as in no folder |

- `kind: "file"` (any other file) is read now so that no later file is read as something else; nothing in part 1
  makes one. It is an attachment (`ATTACHMENT_KINDS`, `attachmentFields`, src/core/model/attachment.ts), never one of
  a location's photos (`locationPhotos`, src/core/model/location.ts), an attachment and never a picture in the Trash
  (src/features/trash/trash.ts), and History names it by its file name as a file (src/features/history/summary.ts).
  The Assets tile lists it with its name, size and folder, and Delete; it doesn't open one. Nor is it a frame's picture
  in a scene's approval (sceneApprovals.ts) or a location's light reference (scoutPhoto.ts).
  Part 3a changes this: Assets adds files of this kind, with Save a copy, and Open for one whose bytes are a PDF (Files
  kept inside the project, D.7 part 3a).
- A folder counts the files in it that the Assets tile lists: live, on a live holder.

#### Copies and the assistant

- A department's copy (D.1) holds no folder, no folder's name and no `folder_id`: `folder` is left out of every partial
  copy, and the copy still carries no Assets PDF, link, kept script or `file` (`mediaGoes` stays an allow-list). The
  raw-bytes gate holds folder names among its markers (src/core/storage/departmentCopy.test.ts).
  Part 2a changes this: files and folders go by their sharing (Sharing (D.7, part 2a), What a department's copy
  carries).
- The assistant: `folder` is in its table with every prop left out, and `folder_id` too (`ASSISTANT_PROPS`,
  src/core/model/assistantView.ts). No MCP tool returns a folder.

#### Older versions

An older version meeting a `folder` record would stop on it (`Unknown record type`, src/core/ops/ops.ts), and its
readers list a `file` attached to a location as a photo. So it refuses the file: "This project was saved by a newer
version of Storiiboard (file format 17; this version reads up to 16). Update Storiiboard to open it." A department's
copy made from such a project is at 17 too. No table changes; the change file's format and the `copy` and `copies`
entries don't change.

### Sharing (D.7, part 2a)

Departments decisions 10 and 11 (Nov 16) with Kevin's answers 10 and 12. No schema change: schema 17 (Folders, D.7 part
1) covers these props. Part 2a adds sharing on files and folders, and changes what a department's copy and its updates
carry (D.1's Which records; D.6a's updates are fresh copies). The readers: src/core/model/sharing.ts (`sharingOf`, the
inherited value; `whoGets`, who gets it), both kept per records object; the copy's rules in
src/core/model/departmentCopy.ts (`copyContents`, `mediaGoes`).

#### The `folder` record

Part 2a's parts of it: its sharing (Files, below, has the two props), the roots the project makes before a copy or an
update, and a folder in a broken chain read as Sensitive.

- **A department's root** is made in the project, never in a copy, never ahead: the first time that department's folder
  is opened in Assets, and whenever the project writes a department's copy or an update for departments that lack one.
  Each is a `create` op in an op group of its own, written before the copy or update is built (the Department copy…
  window, src/features/export/copyRoots.ts, which says "Made the Assets folder of Wardrobe for this copy."), so the copy
  carries its roots and never makes one. One in the Trash is restored rather than made twice ("Restored the Assets
  folder of Wardrobe from the Trash for this copy."). A root the project can't write stops the copy: nothing is written,
  and the window says which.
  - To build, its History step (Kevin, Dec 13): a root made or restored for a copy or an update (`makeCopyRoots`,
    src/features/export/copyRoots.ts) is an op group of a kind of its own, `copy_root`, holding the same ops as now
    (the root's `create`, or the Trash's `restore` of it and what went with it). On the stacks it is an edit:
    `stack_below` the undo top before it, `undo_top` itself, `redo_top` null, so one ⌘Z takes it back as now and it
    empties ⌘⇧Z's stack; it is no starting point (Restore to a point, Open version, Bring back and putting back an old
    value work across it as across an edit). Every reader that reads an edit's ops reads its ops alike (History's item
    view, Notifications' list of History's steps, worded as History words them, Restore, Bring back, `heldSince`,
    `folderHistorySince`). The readers keyed on group kind, each by name: the op writer's `undo_top`
    (src/core/ops/ops.ts ~509) sets it to the group's own id, as for `edit`, `restore` and `bring_back`; History's lines
    (src/features/history/steps.ts ~130, ~135, ~138) read its ops for the root's name, its pictures (none) and its
    records, as an edit's; History's check of what a step's records were then (steps.ts ~439, `trashedThen`, and ~451,
    the `brought` set) reads its ops as an edit's, `copy_root` joining `edit` in both lists, so a root it restored from
    the Trash counts as brought back by it; `GoneRecord.made` (src/core/ops/ops.ts ~2458) counts its `create` as a
    making, as an edit's, so a root it made and a hard removal took back is offered as made. The readers of a trusted
    bring-in (steps.ts ~203, ~211) and Notifications' reader of a suggestion import (src/features/notifications/
    notificationsStore.ts ~112, whose `alone` reads the import's step) stay `edit` only: a `copy_root` is neither. The
    copy's own readers (src/core/model/copyChanges.ts, src/core/storage/sendChanges.ts, updateState.ts, takeUpdate.ts)
    never meet one: a copy makes no root, and a copy or update carries no History. Tests: ⌘Z takes back the root, then
    the next ⌘Z the step before it; the top bar's Undo line names the department ("Undo: Made the Assets folder of
    Wardrobe for a copy"); Restore to a point before it and Bring back of it work; a `copy_root` that restored a root
    from the Trash, the root later trashed and purged by Empty Trash: History shows the restore as done, never unsure;
    a unit test with a group of a made-up kind (for an older version's reading of `copy_root`, below): History words
    it "a step" (summary.ts's default case) and ⌘Z takes back its ops, read from the group's stored `undo_top`.
    History words it "Made the Assets folder of Wardrobe for a copy", or "Restored the Assets folder of Wardrobe from
    the Trash for a copy", the department read from the root's own op (its `department`, in the language in use);
    "Made an Assets folder for a copy" when the op can't be read (Empty Trash purged it). Its undo and redo read
    "Undid: " and "Redid: " with that line, as for any step. A root made the first time a department's folder opens in
    Assets stays an `edit` ("Added folder Wardrobe"). The words are added to en and es with the code.
  - To build, in an older version: `copy_root` is a group kind it doesn't know. History words it "a step" (and its undo
    "Undid: a step"; src/features/history/summary.ts:2638, the default case); undo and redo read only ops and the stack
    pointers, so ⌘Z and ⌘⇧Z work on it (src/core/ops/ops.ts:630 takes the newest group's stored `undo_top`); its
    readers that read only edits' ops (History's line for a step, src/features/history/steps.ts:130) read none of it,
    and the Full archive and the JSON import keep the row as it is. No migration: the `kind` column has no CHECK.
- **A folder's department** is its root's. A walk that meets a record that isn't a live folder before the project,
  passes 32 folders or loops reads as no department and as Sensitive with no departments: left out of every copy.

#### Files

| Prop | Value | Notes |
|---|---|---|
| sharing | `everybody`, `department` or `sensitive` | On a `folder` and on a file (an Assets `pdf` not under a `callsheet`, a `link`, the kept `script`, a `file`). Missing: inherited (Sharing, below). Anything else reads as `sensitive` with no departments |
| sharing_departments | array of text | With `sharing` `sensitive` only: the departments it is for, each once, in the call sheet's order. Ids this version doesn't know are kept and match no copy. Missing or not a list of text: none |

- No other media record (a frame's or a location's picture, a video, a board picture, an issued call sheet) takes them:
  those go into copies by D.1's rules, as now, and the props are kept as they are and never read on them.
- **A live file in a trashed or missing folder:** a `folder_id` that names nothing, a record that isn't a folder, a
  folder in the Trash or a folder whose chain is broken reads as in no folder, and the file as Sensitive with no
  departments, whatever its own `sharing` says.

#### Sharing

Each file and folder has one of three values, its own or inherited:
- `everybody`: in every department's copy; anyone outside its department sees it view only.
- `department` ("My department"): only in the copies of its own department (its folder's department, above). A file or
  folder in no department's folder with this value is in no partial copy: only the complete project holds it.
- `sensitive`: only in copies for one of `sharing_departments`. Left out, the record, its name and its bytes, of every
  copy not for them (and of the web page export, Phase 8).

Inherited: a record without `sharing` takes the value, and the departments, of the nearest folder above it that has
one; with none all the way up, `department`. So every file and folder that exists before D.7 reads as `department` in
no department: kept out of partial copies, as D.1 kept Assets' PDFs and links out.

"Roles" in this file are departments: a copy is made for departments (D.1), so a Sensitive file names the departments it
is for, `cast` and `client` among them. A person's `role` (director, DP) doesn't enter it: the complete project holds
everything, and who sees what there is a focus view.

**Who gets it:** the set of departments whose copies would carry a file, or, for a folder, the file or folder and
everything below it, each by the rules of What a department's copy carries. It is read from the copy's own reader
(`whoGets`, src/core/model/departmentCopy.ts, kept per records object), so the two never disagree.

**Marking something Sensitive** (or narrowing who gets it) says how many listed, unrevoked copies already hold it (a
copy holds a record only if it was made by the copy's `made_at` or its newest update's time):
"3 copies already hold this file. They keep it until they take their next update." Its next update leaves it out, as
an update is a fresh copy. An update keeps the switches its copy's entry records (D.6a): marking the script Sensitive
never turns "Leave out dialogue and action" on in a copy that exists, and the window says so: "Existing copies keep
their switches: their updates still carry the dialogue and action." The Assets tile sets sharing on each file's and
folder's row: As its folder (inherited), My department, Everybody or Sensitive with its departments, chosen in a list and
set with Set (src/features/assets/SharingControl.tsx), one `update` op; History names the two props "sharing" and
"sensitive for", their values in words. A row whose own value is Everybody or My department, held back by a Sensitive
folder above it, says so: "Held back by the Sensitive folder Leads: it goes only to the copies Leads is for."

#### What a department's copy carries (changes D.1's Which records)

For a copy whose departments are D:
- **A file goes** when its record parent goes (a file attached to a frame in the Trash, or to a record the copy
  doesn't hold, doesn't), its sharing (own or inherited) lets D have it (`everybody`; `department` with its department
  in D; `sensitive` with a department of D in its list), and no folder above it is `sensitive` (own value) without a
  department of D. A Sensitive folder not for D holds everything below it back, whatever their own values say: an
  Everybody file inside it doesn't go.
- **A folder goes** when no folder at or above it is Sensitive without a department of D, and either its own sharing
  lets D have it or something below it goes. So the copy's own roots and their trees go, empty folders included.
  A folder that goes only as the path to something that goes goes unnamed: its `name` left out, read in the copy as
  "Folder" (a root keeps its department, which names it). That is another department's folder, and also one of the
  project's own folders on such a path.
- **Never:** another department's `department` files and folders, a Sensitive one not for D, and anything a Sensitive
  folder not for D holds: no record, no name, no stored bytes (`media_files` and `thumbnails` hold only what a chosen
  record names, as now: the writer reads a hash only from the props that hold one, `file` and `poster` on media and board
  items, never from typed text such as a link's address), and no SHA-256 of theirs in any prop that names a stored file. The one exception is a hash a going record
  carries in its own right: a picture that is a Sensitive file and also a frame's or a board's picture goes as that
  picture, by D.1's rules. Placing a Sensitive file's picture on a frame or a board warns first: "This picture is
  Sensitive in Assets. On a frame it goes in every copy that holds the frame." (`sensitivePictureWarning`.)
- The copy's own departments' files and folders are its own; everything else that goes is view only, as another
  department's gear is.
- Links and PDFs go by sharing like any file. The kept script still never goes (D.1, decision 12): a script marked
  Sensitive only changes the switch below.
- **A Sensitive script** (the project's kept script, Sensitive by its own value or inherited, or held back by a
  Sensitive folder above it not for the copy's departments): "Leave out dialogue and
  action" starts on for every new copy none of whose departments is in its list (answer 12). While it is on, the
  window says why, naming the copy's departments ("On because the script is marked Sensitive and isn't for
  Wardrobe."). The person can turn it off; the window then says "The script is marked Sensitive. With this off, the frames' dialogue and action go in this
  copy." As before, the switch as chosen is recorded in the copy's entry, and its updates keep it.
- **Props of a file or a folder that goes:** every prop above, with D.7's stricter rules:
  - `source_path` never goes from the project, relative or not, on any file (a picture's original included);
  - `url` goes only on `kind: link`; a video's cloud link stays out, as D.1 has it;
  - `folder_id`, `sharing` and `sharing_departments` go on a file only, never on another media record.
- **"Leave out contact details"** on: before the copy is written, the window names each file that goes kept byte for
  byte and may carry where and when it was made (a picture other than a JPEG or PNG, a video, a PDF), by its name:
  "These files are kept as they came and may hold where and when they were made: Recce.heic, Fittings.pdf."

The raw-bytes gate (D.1, src/core/storage/departmentCopy.test.ts) gains, in a copy for wardrobe:
- a camera file left at My department: its name, a marker in its bytes, its SHA-256 in hex;
- a Sensitive file for direction only, in wardrobe's own folder: the same three;
- a Sensitive folder's name, and an Everybody file inside that folder (the same three);
- an Everybody file attached to a frame in the Trash, and one attached to a record the copy doesn't hold (the same
  three);
- the name of a camera subfolder on the path to an Everybody file;
- a Sensitive script's dialogue, with the switch left on.
None is found, in UTF-8 or UTF-16LE, before or after VACUUM INTO; the project holds every marker. An update (D.6a) is
read the same way.

#### The assistant (what D.7 needs)

- `sharing` and `sharing_departments` are left out on `folder` and on `media` (`ASSISTANT_PROPS`,
  src/core/model/assistantView.ts). No tool returns a folder or a file.
- `departmentFileOf` names its first records: a folder is its department's; a file is its folder's department's; in
  no department, none. So a department's "The assistant may read this department's files" (`assistant_may_read:
  false`) now hides that department's folders and files, and a suggestion on one.

### What a department may change in its folder (D.7, part 2b)

Departments decisions 10 and 11 (Nov 16). No schema change: schema 17 (Folders, D.7 part 1) covers these props, and the
change file's format, the `copy` and `copies` entries don't change. Part 2b adds a department's files and folders to its
D.3 row (`folder` and `media` in `departmentRow`, src/core/model/suggestionScope.ts), and `read_script`'s refusal. The
draft's rules are kept as written below; what the build adds to each is a sub-bullet marked "Built". What the row can't
say alone, since it reads more than one record, is the engine's (src/core/model/suggestion.ts: `folderCreateFlags`,
`folderUpdateFlags`, `folderTrash`, `folderMove`, `sharesWider`).

#### What a department may change in its folder (a D.3 row)

A department's row gains files and folders in its own tree, each checked as it is before the change and as it would be
after it, so nothing moves into or out of the department by the change itself:
- **Folders below its root:** create (under a folder of its tree), `name`, `sharing`, `sharing_departments`, move within
  its tree, trash. Its root: `sharing` and `sharing_departments` only; never its `name`, `department`, place or Trash. A
  copy never creates a root: a create of a folder with `department`, or under the project, is outside the scope.
  - Built: whose a folder is, as it is and as it would be, is `folderOwner` (src/core/model/suggestionScope.ts); the row
    is every department's but Cast's and Client's, which hold availability alone.
  - Built: a new folder goes to the end of the folder it is made in, as the Assets tile's Add folder puts it; one whose
    id a live file already names as its folder, or a live folder as its parent, is outside the scope.
  - Built: a change to a folder, or its trash, applies only while the department's copy still carries that folder; else
    it is outside the scope.
- **Files in its tree:** `source_name`, `folder_id` (within its tree), `sharing`, `sharing_departments`, a link's
  `url` and `title`, trash. Create: a link only. A stored or beside file made in the copy can't come back in D.7: its
  bytes don't fit a change file (5 MB at most) and a path names the sender's computer. Such a create is outside the
  scope, listed with "Its file can't come back in a change file yet", and the file stays in the copy.
  - Built: whose a file is is `fileOwner`. `kind` is given on a create only, and only as `link`, so no change makes an
    existing file another kind; `url` and `title` only on a link.
  - Built: a change to a file, or its trash, applies only while the department's copy still carries it; else it is
    outside the scope. A create that names a folder or a file in the Trash is outside the scope: the row offers its
    trash, not its restore.
  - Built: Send my changes… never sends a stored file made in the copy and says so in one counted sentence, naming the
    first three (named ones first, one with no name as "a file with no name"), then "and N more" ("4 new files added
    in this copy don't travel with your changes: Fittings.docx, Swatches.png, Lookbook.pdf and 1 more."; with no name
    at all, only the count), not also among the edits outside the row, and not once it is moved out of the
    department's folders.
- **Never wider:** a change that would grow who gets a file, or anything below a folder (Sharing, above), is outside
  the scope: "Only the project can share this more widely." Who gets it is worked out before and after, over the file
  or the folder and everything below it: a sharing change, a move (into a folder that shares more widely, or out of a
  Sensitive one) and a change to its root's sharing alike. The one exception is a file or folder the copy made itself
  (its create is among the copy's changes). Such a change is listed as refused, never applied, trusted or not.
  - Built: who gets it is read from the sharing alone, one department at a time (`subtreeReach`,
    src/core/model/sharing.ts), giving the copies' own answers without making a copy's contents (sharingReach.test.ts
    holds the two equal over every department and every change of a varied project), and reading no deeper than the
    tree does (32 folders). A folder a copy carried only as the path to something, unnamed, that it would carry by its
    name counts as wider too.
  - Built: "the copy made itself" is each file or folder made new by a create of this copy applied here, while it is
    still shared as this copy's own applied changes left it (`copyMadeIds`); one the project has re-shared since, and
    anything else below it, is not.
  - Built: a file attached through a record other than a scene, a frame, a location or a person (only a hand-edited
    file holds one) can't be read for who gets it, so a change from a copy to it, or to a folder at or above it, is
    outside the scope.
- **Trash:** a folder's trash from a copy is outside the scope while anything below it is something the copy didn't
  hold (a file or a folder another department, or the project, has put there since): "This folder holds things your
  copy hasn't seen."
  - Built: at bring-in, everything below it must be the department's own as the copy held it, else the change comes in
    with `scope` `outside`, as any op none of the copy's departments owns. At Apply each must still go to the
    department's copy, and no step since the change came in may have written it but the groups that applied this copy's
    own changes here: read from the project's History (`folderHistorySince`, src/core/ops/copyHistory.ts) by Apply and
    by the Suggestions tile for the change shown, and anything written after that read is unseen too. A change last
    written by this copy is not thereby seen: another step before it still counts. Read with no History at all,
    anything written since the change came in is unseen.
  - Built: reviewed, an `outside` trash of a folder of one of the copy's departments (as the records tell them: a
    department its changes came in under) says the trash's words when the records show why (something below it that
    department's copy doesn't carry, or written since it came in, as Apply reads it); what only History shows (made,
    moved or re-shared after the copy and before the change came in) keeps the words for outside the scope.
- **A move** arrives as a `reorder` op (its parent and place). At Apply it is checked again against the project as it
  is then: no loop (never into itself or below itself), the depth over the whole moved subtree, and who gets it.
  - Built: the engine checks a `reorder` so ("Can't be applied: a folder can't go into itself or into a folder below
    it."; "Can't be applied: folders go at most 32 deep.") and puts the folder at the end of its new folder, as the
    Assets tile's Move does. Version 2's change file carries only `create`, `update` and `trash` ops (Version 2: a
    department copy's changes), so as built a copy's Send my changes… counts a folder's move among the edits that stay
    in the copy, and what the department may change, in words, offers no move. The "To build" bullets below replace
    this once built.
  - To build, sent (Kevin, Dec 13): Send my changes… sends a folder's move as a `reorder` op, in a version 3 file
    (Version 3: a copy's folder moves), when the folder, its parent before the move and its parent after it are all in
    the department's own folders as the copy's records read them; the folder is never a root. Its `target` is the
    folder (as a `trash` names it) and its `data` `{ "parent_id": <the new parent>, "after_id": null }`: no sort key is
    sent, and none is read. A step that also changed the folder's props sends an `update` op beside it, in the same
    change, the `reorder` first. A move into or out of the department's folders stays in the copy and is counted with
    the edits that stay, as before. Assets has no edit that changes a folder's place among its siblings alone, so a
    move that keeps its parent is never sent. A file's move is unchanged: an `update` of its `folder_id` within its
    tree. What the department may change, in words, now offers moving its folders within its folders.
  - To build, brought in: the scope is judged from the project's own records, never the file's word: the folder named
    by `target.id`, its parent as the project holds it (the old parent: the file names none) and the folder `parent_id`
    names (the new parent) must each be the department's own as the copy held it (What counts as held, below:
    `heldSince`), and the folder not a root; else the op comes in with `scope` `outside`, flagged outside the scope and
    never applied, trusted or not. "The department's own" is one department's: for a copy with several departments, the
    folder, both parents and the moved subtree (below) must all be the SAME department's own, the one whose row the op
    comes in under (`scope` `department:<id>`); a move split between two departments' trees is outside the scope. A
    `reorder` whose target isn't a folder (a frame, a scene, a file or anything else) comes in outside the scope by the
    row: no department's row allows a copy any `reorder` but a folder's, and it is never applied.
  - To build, the moved subtree, defined once and read the same by all three checks that name it (held at bring-in,
    still going to the department's copy at Apply, and the unseen-since rule): every folder whose parent chain reaches
    the moved folder, and every `media` record of any kind (scripts included, not only the files Assets lists) whose
    `folder_id` names the moved folder or one of those folders, live or in the Trash.
    - Held, as a folder's trash already requires (Trash, "Built: at bring-in, everything below it"): at bring-in each
      record in the set must be that department's own as the copy held it, else the op comes in `outside`. A script is
      never in a copy (D.1, decision 12), so a set holding any script, the kept script or another, live or in the
      Trash, makes the move outside the scope; so does a file attached through a record other than a scene, a frame,
      a location or a person (a file on an odd holder chain, as for a change to a folder above it, "Built: a file
      attached through a record other than…"), and anything Sensitive for another department (held back from this
      copy, so the copy never saw it). On purpose, a set holding a picture, a video or an issued call sheet's PDF makes
      the move outside the scope too: a copy never receives one as a file of its folders, so it is never held.
    - The Trash: anything in the Trash in the set (a folder or a media record trashed itself, or a file whose holder is
      in the Trash, which Assets doesn't list either) makes the move outside the scope, at bring-in and again at
      Apply, never applied, with words of its own that offer nothing to do first: "Something in this folder is in the
      Trash, so this move from a copy can't be applied." A later restore of that thing changes nothing the copy did:
      the move was never applied, so the restored record comes back where it was, under the Sensitive settings it had.
      These words win over every other outside-the-scope words whenever the project's records show something in the
      Trash in the moved subtree: reviewed, an `outside` move of a folder of one of the copy's departments is read
      again from the records, as `heldBackTrash` reads an `outside` folder trash (src/core/model/suggestion.ts), and
      says them. Once that thing is restored, the records no longer show it, and the move says the general words for
      outside the scope.
    - The kept script's settings: no copy's move is applied that would leave the kept script under different Sensitive
      settings than it has now (its value as `sharingOf` reads it, own or inherited, or held back by a Sensitive
      folder). This is a backstop, with no test of its own: a move changes the Sensitive settings only of the records
      in its set, and a set holding the kept script is already outside the scope by the held rule at bring-in; at
      Apply the still-goes rule (a script never goes to a copy). Both always fire first.
    - Tests the code carries: (A) a file in the Trash below the moved folder whose own value is Everybody, under a
      folder Sensitive for that department only: the move comes in `outside`, and restoring the file later changes
      nothing the copy did; (B) the kept script in the Trash below the folder: `outside`; a second live script (not
      the kept one) below the folder: `outside`; a file attached to a frame in the Trash, below the folder: `outside`;
      a file on an odd holder chain below the folder: `outside`; a move into a folder Sensitive for another department
      (the new parent not held): `outside`; a set holding a folder or a file another department put there since the
      copy was made: `outside`; a set holding something Sensitive for another department: `outside`; a set written
      since the move came in (a file added, renamed or re-shared below it) makes Apply refuse it with the unseen words;
      a copy with two departments moving a folder of one into a folder of the other: `outside`.
  - To build, made in the copy: the new parent may be a folder a `create` of the same copy makes, held as What counts
    as held reads a new folder; while that create is pending the move is *waiting*, its `after_suggestion` naming it,
    as a copy's update of a record a pending create makes waits (D.4d), and with D.4d's waiting words, none of its
    own. The moved folder may be one the copy made too: while its create is pending, `after_suggestion` names the moved
    folder's create, and the old parent is that create's parent (its `data`'s `parent_id`, judged held as the create
    itself was). When both creates are pending, `after_suggestion` names the moved folder's, and the move stays
    *waiting* after that one applies until the new parent's create applies too, read at Apply from the copy's pending
    suggestions, nothing stored. Test: a move of a folder the copy made into another the copy made, both creates
    pending, is waiting; applying the moved folder's create leaves it waiting; applying the new parent's create lets
    it apply; rejecting either create leaves it never applied.
  - To build, at Apply: the engine's checks stay as built (never into itself or below itself; 32 deep over the whole
    moved subtree, Trash included; never wider), against the project as it is then; a target already in its new folder
    is *no change*. The folder must still go to the department's copy (`receives`, src/core/model/suggestion.ts), as an
    update and a trash of a folder require, and so must every record of the moved subtree (above). For its parent now
    and its new parent, the parent itself still goes to the department's copy (named or as a path); odd chains
    elsewhere under a parent don't matter, the moved subtree is read whole. Else it is outside the scope. "Never wider"
    is judged on the moved subtree only: a move may newly send the new parent's chain to another department's copy as
    unnamed path folders, and stop sending the old parent's, as the Assets tile's own Move and a copy's move of a file
    already do; neither parent's chain is a widening. A move whose folder, or either parent, is in the project's Trash is *in the Trash* and never applied,
    with words of its own that offer nothing to do first ("This folder, or where it was going, is in the Trash, so this
    move can't be applied."); it is never offered Restore and apply. Two pending moves of one folder from one copy: the
    later one (in the copy's op group order) wins; applying the earlier after the later is refused as superseded, with
    words of its own ("A later move of this folder from the same copy has been applied."). A revoked
    copy's pending move keeps Apply and Reject, as its other pending changes do, and is never offered Restore and
    apply. The folder goes to the end of its new folder, its key made only by the guarded helpers of
    src/core/ops/order.ts (`moveFolder`'s `keyAfterKeys`), never from anything in the file; `after_id` (null, or the
    file was refused at bring-in: Version 3, "Read") is never read for a folder, and any other field in `data` is one
    this version doesn't know (needs a newer Storiiboard, never applied). The unseen rule of a folder's trash holds for
    a move too: no step since the change came in may have written the folder, any record of the moved subtree, its
    parent now or the new parent but the groups that applied this copy's own changes here (`folderHistorySince`,
    src/core/ops/copyHistory.ts, read by Apply and by the Suggestions tile for the change shown); else it is outside
    the scope, with words of its own ("This folder or where it goes has changed since this move came in.").
  - To build, trusted or reviewed: a trusted copy's move applies on import with its other changes when it has no flag
    at all (A trusted copy, D.5b); a move of a folder this same file wrote first, or of a folder holding one, stays
    pending, as a trash does. An untrusted copy's move is reviewed in the file's group, Apply and Reject, one by one.
  - To build, words: the review screen says "Move folder Fittings into Swatches" (as History words a folder's move);
    History says "Applied a suggestion: move folder Fittings into Swatches" and "Rejected a suggestion: move folder
    Fittings into Swatches", each folder by its own record's name as the step left it (a root by its department). The
    words are added to en and es with the code.
- **Never:** the kept script, the project's own folders, another department's tree, any `source_path`, `file`,
  `byte_size` or `mime`.
  - Built: what the copy is sent (`copySendsProp`, which every field of a change from the copy is held to) includes a
    folder's `name` and a link's `url` on the department's own folders and links, the only ones the row reaches.
- The assistant's row and the script revision's are unchanged: no folder or file is in them.

What counts as held, as built: bringing a change in (D.4d), a folder or a file is the department's own only as the copy
held it: in the project when the copy was made, and neither it nor any folder above it made (but by this copy), moved or
re-shared since (a folder's parent, `department`, `sharing` or `sharing_departments`; a file's `folder_id`, `kind`,
parent, `sharing` or `sharing_departments`), read from History as gear is (`heldSince`). A step that applied one of this
copy's own changes here (the group that made its suggestion applied) is no move. A change a file or a folder inherits
from a folder above it is caught by that folder's own. A new folder or link is the department's whose folder it is made
in, as held, or a pending create's of the same copy (one from an earlier bring-in by its suggestion's `scope`). A step
that touched a folder, or an Assets PDF, link or file, undone in the copy after it was sent, is withdrawn in the project.

Move to (the Assets tile, a folder's and a file's), as built: once a place is chosen it says what the move changes before
it is made: "These 4 files will be Camera's" when it changes their department; when it shares them more widely, "These
4 files will go to every department's copy" (only when every file goes to every department) or "These 4 files will also
go to the copies of Camera and Art"; and "The copies of Camera and Art will also see this folder's name" for a folder
they had only as a path (`moveWords`, src/core/ops/sharingEdits.ts). A kept script isn't counted among the files.

#### The assistant

`read_script` reads the project's newest kept script over every record, never the assistant's view alone, so one filed
where the assistant can't read is never answered by an older script or one in the Trash in its place. It refuses, as a
tool refusal (an error answer), a script that is Sensitive (own value or inherited, or held back by a Sensitive folder)
or in the folder of a department the project marks "may not read": "The project's script isn't open to the
assistant." (docs/MCP.md, read_script). No tool is added, removed or renamed, and no tool's input changes.

### Files kept inside the project (D.7, part 3a)

Departments decisions 10 and 11 (Nov 16). No schema change: schema 17 (Folders, D.7 part 1) covers the `file` kind.
Part 3a adds files in Assets, kept inside the project, and the size line. Part 3b keeps a file larger than the limit
beside the project (Files, Beside).

#### Files

Kind `file`: any other file. Every file added to Assets is a `file`, pictures included, never an `image` (an `image`
media record is a frame's, a location's or a board's picture, and D.1 carries those by its own rules). Assets' Add
files… (the Open dialog with no filter in the desktop app; a drop on the tile there) opens a window listing each file
with what it adds, the size line, and the folder they go in; Add makes them, on what Attach to names, in one op group,
so one ⌘Z takes the record away (src/features/assets/assetFiles.ts, AddFilesWindow.tsx). The bytes stay, as for any
trashed media.

- `source_name` (its file name), `byte_size`, `mime` (from the bytes' signature where the app knows it, else from the
  name, src/core/media/fileMime.ts; shown only, never used to decide how it opens). The `media_files` row is stored
  under the same type, and that row's type, never the record's `mime` or name, decides what reads a stored file's kind:
  Open, and a department's copy's list of files kept as they came (`storedMimes`, src/core/storage/fileSizes.ts).
- **Looked at before it is read:** a file's size (by its metadata, through Rust's `asset_file_head` in the desktop app)
  and its first bytes decide first; over 200 MB its head is left empty and the file never opened, so an online-only
  file isn't fetched just to be refused. Rust opens it as changes.rs opens a change file (no link followed, and on a
  Mac O_NONBLOCK), and checks its kind and length on the opened handle. Over its cap, or of a kind Save a copy couldn't give back, it is refused with its
  line and never read into the page; Rust's `asset_file_read` holds the same cap (52,428,800 bytes for a file, whatever
  its name; a picture's own for a picture) and refuses a file grown past it. One Add reads at most 200 MB of files in
  all ("This add already holds 200 MB of files: add this one on its own"), and each file's bytes go once it is
  prepared.
- **Kinds:** only a file Save a copy can give back is added, so nothing goes in that can't come out: the desktop Save
  dialog's allow-list (`FILE_COPY_EXTENSIONS` in src-tauri/src/export.rs, matched word for word by
  src/features/assets/fileCopyName.ts), with the export and script kinds. Kinds that run script and carry macros (doc,
  xls, ppt, docm, xlsm, pptm), and archives (zip), are off it: "Files of this kind can't be added yet". rtf, eps and
  xml are on it, since every copy is marked as a download; an `.xml` that is a web page, an SVG, MathML or an Office
  XML document by its bytes is refused ("This XML file could open as a web page, a drawing or an Office document that
  runs code, so Assets doesn't keep it.") and never written out (src-tauri/src/xml_kind.rs). A picture redrawn is
  always added (its copy is its stored JPEG or PNG).
- **Inside** (`byte_size` at most 52,428,800 bytes, "50 MB" as the app counts it, `MAX_PDF_BYTES`, the PDF limit):
  `file`, the SHA-256 of its bytes in `media_files` (`width` and `height` 0, `color_space` ''), as a PDF's. Kept byte
  for byte as it came: a Word file keeps its author's name, a video or a PDF where and when it was made. The window
  that adds one says "Kept exactly as it is, including where and when it was made." The same SHA-256 already in the
  project adds no bytes.
- **A picture** (JPEG, PNG or HEIC, by its bytes) is the one exception: still a `file`, with a picture's `mime`, stored
  as every picture is (What a stored picture carries: redrawn upright from its pixels, at most 2560 px, cleaned; a HEIC
  through the HEIC decoder where the webview can't read one), held by its decode limits and the pictures' own cap (200
  MB), never by 50 MB, so `file`, `mime`, `width`, `height`, `color_space` and `byte_size` are the stored picture's, and `source_path` points at the original as a frame's picture does. A camera's
  JPEG can't be kept byte for byte: the door (6.27b) refuses EXIF in any stored JPEG or PNG. Other pictures (GIF,
  WebP, TIFF) are kept byte for byte.
- **Beside** (larger than the limit): no `file`; `source_path` points at it where it is, as a video's does (relative
  to the .sbd's folder when inside it, always with `/`; absolute otherwise). The file is never copied in or moved.
  Its record also carries `source_name`, `byte_size` and `mime` (from its first bytes, through `asset_file_head`), and
  only a kind Save a copy can give back is kept beside (src/features/assets/assetFiles.ts, `besideAssetFile`;
  src/core/model/besideFile.ts). A picture over the limit is still redrawn and stored inside; one
  over its own cap is refused ("Over 200 MB: a picture this large can't be added"). A browser build's file has no path,
  so one over the limit there is refused as before ("Over 50 MB: files this large come in a later version").
- A `file` record with neither `file` nor `source_path` reads as missing ("Missing" in Assets), except a beside file in
  a department's copy (below).
- **Open and Save a copy:** Save a copy writes the stored bytes out through src/core/storage, as a PDF's copy does,
  under the file's own name (a redrawn picture's with its stored kind, `.jpg` or `.png`). The desktop app's Save dialog
  writes only names ending in a kind it lists (src-tauri/src/export.rs, `FILE_COPY_EXTENSIONS`: documents, pictures,
  sound, video; never a program, a script or an archive), and the page holds the same list (src/features/assets/
  fileCopyName.ts); a file whose name ends otherwise says it can't be saved as a copy. Open is offered only for a file
  whose stored bytes' signature said PDF (its `media_files` row), in the PDF reader as a PDF attachment opens (3.12);
  nothing else is ever opened outside the app. Every Save a copy (a stored PDF, an issued sheet, a file kept byte for
  byte, a redrawn picture, the kept script) is marked as a download is, Mark-of-the-Web on Windows and the quarantine
  flag on a Mac (src-tauri/src/mark.rs), under its temporary name before it takes its own. What the mark does is the
  system's and the program's: on Windows, Word and Excel open such a file in Protected View and Properties shows it came
  from another computer, while a PDF depends on the reader; on a Mac the system asks before an app or a program first
  opens, and what is unpacked from a marked zip carries the mark on, but a document mostly opens with no question.
  Where the drive can't hold the mark the file is saved all the same and the notice says the computer may open it
  without a warning. On Windows, a new file beside it that is the mark made into a file of its own (its name, one to
  three characters, `Zone.Identifier`, and exactly the mark's words) is taken away again; anything else is left alone.
  The app's own exports, an .sbd and a change file are never marked.
- **Clean up old pictures** never deletes the bytes of a `file` stored byte for byte that History still names: they
  stay as a kept script's do, until Empty Trash purges the record. A `file` that is a picture redrawn goes as a picture
  does; a PDF's bytes stay while History names them, as these do (3.11).
- A department's copy (Sharing, D.7 part 2a) carries an inside file that goes with its bytes (`FILE_HASH_PROPS`).
  "Leave out contact details" names the files kept byte for byte that may hold where and when they were made, by their
  stored bytes' type: a PDF, a video, a picture other than a JPEG or PNG, or bytes of no kind the app knows. A JPEG or
  PNG, a picture redrawn, is never among them, whatever its record's `mime` or name says.

A large file beside the project follows the video's rule (Schema v8) and nothing more:
- **Reached** only through Rust, and only one the person dropped or chose this session, one remembered on this
  computer, or one inside the project's own folder by a relative path (no `..`, no link or junction). A path the record
  names elsewhere is never reached: its row reads "Not checked: Relink…". The video's own mechanism does it
  (src-tauri/src/video.rs, `Access` with `Linked::Beside`; the project's records through sbd.rs's `links_inside`, which
  takes a live `file` record with no stored `file`, so never a picture's original). A beside file is only ever a kind
  Save a copy can give back, even one dropped this session. A file is remembered on this computer as a video is, in a
  list of its own with its own limit (`known-beside.json`, so beside files never push videos out; Settings → Storage's
  Forget forgets both), and only once the open project holds it as a beside file, added or relinked to
  (`beside_remember`, by the project's records): never a file only looked at by an Add that was cancelled, and never a
  JPEG, PNG or HEIC by its first bytes.
- **Missing:** "Not found: Wardrobe fittings.mov (1.2 GB)" with Relink…, as a missing video. Relink sets `source_path`,
  `source_name` and `byte_size` from the new file in one op. It takes only a file Add would keep beside: over 50 MB,
  and no picture Assets redraws.
- **No Open; a reveal only inside the project's folder:** open.rs opens only links and files the app wrote itself.
  Show in Finder / Show in Explorer (Kevin, Dec 13) sits beside Save a copy, through the opener's reveal only, never an
  open: `beside_shown` takes the open project's handle and a list of record ids (at most 2,000, answered in the same
  order after one read of the records), `reveal_beside` the handle and one record's id, nothing else. Rust reads the
  record itself (a live `media` of kind `file` with no stored `file`) and shows the file only when its `source_path`
  is relative (no `..`, `.` or empty part, no absolute, drive or UNC form, no backslash or colon), no part is an 8.3
  short name (`~` and a digit) or a Windows device's name (CON, NUL, COM1.mov…), no folder on the way ends in `.{…}`
  (a shell class id, which makes a folder a shell object), it is a kind Save a copy can give back, with no link or
  junction from the project's folder down or as the file, checked just before the reveal (sbd.rs's `no_link_below`),
  and a plain file there now by its metadata alone (nothing read, so a file online only isn't downloaded). A beside
  file anywhere else (another drive, an absolute path, one only remembered on this computer) gets no button, even when
  the app reaches it. The reveal checks it all again; every refusal has one message, with no path. Finder and Explorer
  draw the folder's other files themselves (icons, thumbnails), as when a person opens it. A browser build shows none.
  Every reveal goes through one function, open.rs's `reveal`, and tauri-plugin-opener stays at 2.7.2 (a test reads
  Cargo.lock): on Windows its reveal falls back to opening the parent folder when Explorer can't find the item, but in
  2.7.2 that fallback compares the error with 2 and can't run. Once it can, a folder named like a program
  (`Tools.exe`) could be started, so the fallback is read again before the version moves.
  Save a copy copies it through Rust (src-tauri/src/beside.rs, `beside_save_copy`) from where it is reached to the file
  the Save dialog chose, held to the same allow-list as every copy, and marked as every Save a copy is (above); so is
  each beside file copied into a department's copy's `<Copy name> Files/`, and the window counts any the drive couldn't
  mark.
- **Collect project** (Phase 8, not built) packs every beside file a live record names, and points the packed records
  at them by relative path.
- **A department's copy** carries a beside file's record when the file goes (Sharing, D.7 part 2a), with its name and
  size. The Department copy… window lists the beside files that go, each off by default with its size ("Wardrobe
  fittings.mov, 1.2 GB") and where it stands (found, not checked, not found). One ticked is copied whole into
  `<Copy name> Files/` beside the copy, and the copy's record points at it as `<Copy name> Files/<name>`, the one
  `source_path` the copy's writer sets itself. One not ticked has no path in the copy and reads "Not in this copy".
  - The folder is made new; when `<Copy name> Files/` exists the folder takes the copy's own free name's number
    (`… Files 2/`), so nothing is ever written into a folder the app didn't just make. Two files of one name inside it
    are `name (2).ext`.
  - The files are copied, each to a `.partial` name, synced and renamed, before the copy's .sbd is named. A failure
    (a file that can't be read, a disk full, a name too long for the disk) stops the copy with the file's name, and the
    app deletes what it made: the files it wrote, the folder, the draft. It deletes by identity: a file only while it is
    still the one it made, the folder only once it is empty (src-tauri/src/beside.rs); files it couldn't delete (a
    volume that keeps no identity) are said, with the folder they are in.
  - Rust takes the folder's place from the copy's own staged file (`sbd_create_staged`), never from the page, once the
    copy's rows are in it, and only for a copy whose name the app's own Save dialog chose (`project_choose_file`).
    Before anything is made: the copy's name is still free, every file is a kind Save a copy can give back and
    reachable, every name fits the drive, and all of them fit in its free space; a file ticked twice is copied once.
    Each file is checked again just before it is opened, and its partial is hidden on Windows while it is written.
    What a copy made is its own once its staged file is named, in the same step (`sbd_finish_staged`). Cancel stops
    the copy at its next read (`beside_copy_stop`). A reload of the page, or a quit (which waits up to 3 seconds for a
    copy in flight), stops a copy and deletes what any copy not yet named made, with its staged file; never in the
    launch check.
  - An update carries the record the same way and never the file: Take update… keeps the copy's own `source_path` on a
    beside record whose `source_name` and `byte_size` are unchanged.

#### The size line

Where files are added (the Assets tile's foot, and the window that adds files): "This project: 412 MB, of which files
380 MB".
- "This project": the .sbd's size, as Settings → Storage measures it, measured again when the media records change
  (a token of them, `unchangedToken`) and after Empty Trash, Clean up old pictures and Compact project.
- "Files": the stored bytes of files (the kinds above) inside the .sbd, each SHA-256 once, the Trash's included, since
  they still take space; a file's size is its record's `byte_size`, counted only while the project holds its bytes.
  Beside files and pictures on frames, locations and boards aren't counted.
- Sizes as the app writes them everywhere (`sizeLabel`, src/core/model/attachment.ts: a MB is 1,048,576 bytes), which
  has a GB form (1,073,741,824 bytes and up: "1.2 GB"); no bytes at all read "0 KB".
- For the file being added: "Adds 12.4 MB"; "Already in this project: adds nothing" (same SHA-256); "Over 50 MB: kept
  beside the project, adds nothing to it". A picture reads "Adds about 2.1 MB" (its file's size) until it is prepared.

### Backups: the store (D.7, part 4)

Departments decisions 10 and 11 (Nov 16) with Kevin's answer 10. No schema change: the store's form is a backup's form,
not a schema (Change log, 17). Built in src-tauri/src/store.rs, with the full copy's writer in backup.rs and its use in
sbd.rs; the cap in src/core/storage/backups.ts (`backupsOverCap`).

The store saves disk space, not time: a full copy still reads and writes the whole project once (the online backup API
copies pages), and the store step then adds its own work.

Which backups use it: the step is told the backup's kind (`BackupKind`, src-tauri/src/sbd.rs) and runs only for a
scheduled backup made as a full copy (Windows, exFAT and other drives that aren't APFS, a backups folder on another
volume, a Mac whose clone failed). Compact project's backup is a scheduled one. Never:
- a clone: on a Mac a backup is an APFS clone, which shares the project's blocks, so its files cost nothing again; it
  keeps every byte inline, as the project does;
- a migration backup (never pruned), and a replaced version kept after a sync (VACUUM INTO): complete files;
- a backups folder inside a synced folder (the setting that keeps a synced project's backups next to it): a store
  there would sync file by file and be pruned from two computers, so those backups stay complete;
- the day's whole copy (#376): the first scheduled full copy of each day, kept complete, checked and marked (Backups:
  the one complete copy, below).

- **Where:** `files/<sha-256>` in the backups folder: `Backups/files/` beside the project, or
  `Backups/<Project> <key>/files/` on this computer for a synced project. The name is exactly 64 lowercase hex digits,
  the file's SHA-256, no extension, checked before any file operation; the bytes are exactly a `media_files` row's
  `bytes`. The app reads, writes and deletes only such names there, its own `<sha-256>.partial-<8 hex digits>` (a file
  being written), `<sha-256>.sweep-<8 hex digits>` (a file the sweep set aside to delete), its lock and a lock set aside
  to be taken over or let go of (`.lock.stale-<8 hex digits>`), never a link, never anything else.
- **Shared by the folder:** two projects in one folder share `Backups/`, so they share the store, and a file both hold
  is stored once.
- **The lock:** `files/.lock`, made with create-new around every write to the store, every sweep and every Open
  backup's rebuild, holding a random token of its holder's (compared as raw bytes). Its modified time is set by the
  holder's own clock right after the token is written, then made fresh as the work goes on (before each file of the
  store step, the VACUUM, the sync, the rename, the check after naming, and Open backup's VACUUM INTO) and by the
  holder's own thread every minute until it lets go. One last made fresh more than 10 minutes ago, or dated more than a
  day ahead, is stale and taken over: renamed first to a name of the taker's own (`.lock.stale-<8 hex digits>`),
  checked to be the stale lock it saw (its bytes, or for one that can't be read its length and time, and still stale),
  and only then deleted, so two takers never both hold it. A fresh lock set aside by mistake is put back only by an
  exclusive rename, never over a lock made meanwhile; one that can't go back is deleted only once stale, never while
  live. Its holder lets it go the same way: set aside, its token checked, then deleted, or put back if it was
  another's. A holder whose first read finds no lock reads once more after about 100 ms (a taker may have it set aside
  for a moment). Every lock's time comes from a computer's clock, so computers that share a backups folder (a network
  share) need clocks that agree: one set more than 10 minutes behind another can take over its live lock. A holder that
  finds its token gone stops: a backup fails ("Another backup took over the Backups folder's files while this one was
  being made, so it stopped."). The sweep sets each file aside (`<sha-256>.sweep-<8 hex digits>`), then makes its lock
  fresh, and only then deletes it; one that finds its lock taken puts the file back (or, when the file was written again
  meanwhile, deletes the copy set aside) and stops. A backup that finds it held for 10
  seconds is made complete this time (bytes inline); a sweep that finds it held waits for the next pruning. Something
  that isn't a readable file at the lock's name (a folder, a link, a file that can't be read) is never touched: every
  backup in that folder stays complete,
  and Settings → Backups says so: "Backups here keep their files inside each backup: something named .lock in the
  Backups folder's files folder isn't a file, so its files folder can't be shared safely."
- **Made:** the full copy is made as now (the online backup API into `<backup>.partial`, a step at a time). Then, on the
  copy's own connection, before it is synced and renamed, in this order:
  1. its `file_id` is written into `meta` (D.6b's additions);
  2. under the lock, for each `media_files` row with `byte_size` above 0, by itself: its bytes' SHA-256 is checked
     against the row's name, and a row whose bytes don't match (a file damaged before) keeps them inline in this
     backup. A store file of that name is reused only when its own SHA-256 checks, and its modified time is then set to
     now. Otherwise (none there, another size, or bytes that don't check) the bytes are written to
     `files/<sha-256>.partial-<8 hex digits>`, synced, and renamed into place (over a damaged one, the only file ever
     replaced: content-addressed, so the new bytes are the right ones). The row's `bytes` then become an empty blob
     (`x''`), in Rust's own fixed statements on the copy's connection, never the page's door, which still refuses an
     UPDATE of `media_files` in a project;
  3. `meta` is renamed `backup_meta`, which gains `backup_store` = `{"format": 1}`;
  4. the copy is vacuumed in place, so it takes only what its records and History take. `thumbnails` and `luts` stay
     inline.
  A test holds the order of 1 and 3: `store_backup_writes_its_file_id_before_renaming_meta`. Partials a crash left are
  deleted at the start of step 2, under the lock, unless written in the last 10 minutes. A backup with nothing the
  store could keep (no row with bytes of its `byte_size`, within 52,428,800), or whose files all stayed inline, stays
  complete: `meta` kept, no store form, and no `files/` made for it. After the store step the `files/` folder is synced
  once (macOS and Linux), before the backup is synced and renamed, so the names it uses are on disk first. A failure at
  any point deletes the copy, as a cut-off copy is now; store files already written stay for the next backup to use.
- **Checked after naming:** once the backup has its name, still under the lock, every store file it names is checked
  to be there with its size; one that isn't is written again from the project's own row. One the project no longer
  holds fails the backup: the backup is deleted, as a failed one is, and the next is made. A link or a folder at a
  file's name is never touched, and fails the backup with its own reason: "Something other than a stored file has a
  file's name in the Backups folder, so the backup was deleted. The next one keeps that file inside itself." A failed
  backup is deleted before the lock is let go of, tried once more after a moment, then renamed back to its partial name;
  one that can't be either says so: "The failed backup "<name>" couldn't be deleted: delete it from the Backups
  folder."
- **A backup in the store's form** is one whose `backup_meta` holds `backup_store`. In it, a `media_files` row whose
  `bytes` are empty and whose `byte_size` is above 0 is in the store under its `sha256`; every other row holds its bytes.
  Its other columns are the project's, unchanged. A `backup_store` whose `format` is above 1, or that can't be read, is
  refused as made by a newer version: "This backup was made by a newer version of Storiiboard. Update Storiiboard to
  open it."
- **Why `meta` is renamed:** a file without a `meta` table is no project to every version (Migrations), so no version,
  older or later, can open such a backup as if it were complete. This version looks for `backup_meta` before it reads
  the schema (before migrate, in Rust's open and in the MCP server alike), so opened directly with Open…, a
  double-click, or the MCP server, it says "This is a backup that keeps its files in its Backups folder. Use Open
  backup… so they are put back." An older version says "This file isn't a Storiiboard project."; from D.6b's
  additions its Open backup… refuses it before naming a copy (it checks for `meta` first). An earlier version's Open
  backup may leave a copy beside the project, which no version opens either.
- **Its `file_id`** (D.6b's additions) still holds: written into `meta` before the rename, so it is the backup's own,
  never the project's. It is still the one change to what the backup records: the store's form takes bytes out and
  puts them back, and changes no value.
- **Open backup** rebuilds a complete .sbd. For a backup in the store's form it holds the store's lock, waiting for it
  as a backup does, from before its copy until the rebuild ends (made fresh file by file), so no sweep takes a file it
  names meanwhile; one that stays held is read without it, and a file gone is then said as not found. It copies the
  backup into its hidden draft as now (VACUUM INTO). For a
  backup in the store's form, Rust then reads each stored file from `files/` beside the backup that was opened (the page
  never names the path): a regular file of exactly `byte_size` bytes, at most 52,428,800, whose SHA-256 is the row's
  name. For each, the row's thumbnails are taken out, the row is deleted and inserted again with its bytes (at the
  import's door, which checks hashes), and the thumbnails go back, since a thumbnail must name a row. A row whose file
  is missing, of another size or damaged is deleted with its thumbnails, so no row in the copy is ever empty. Then
  `backup_meta` becomes `meta` without `backup_store`, the draft gets its own `file_id` and nulls (D.6b's additions),
  and it is named, as now. A failure deletes the draft. When any file was missing it opens the rest and says which, by
  the records that used them, as Import project data does: "2 of this backup's 240 stored files weren't found, so the
  copy opened without them: Location contract.pdf (SC 04) and a picture on frame 4A. They show as missing where
  they're used. Keep the Backups folder whole: a backup's files are in its files folder."
- **Pruning** (after each backup, as now: keep, then the cap) deletes this project's backups by the same rules. A
  backup it can't delete (on Windows, a file another program has open a moment) is left for the next pruning, which
  chooses it again; it is never an error notice. Then,
  under the lock, the sweep: a stored file is deleted when no backup in the folder names it. "A backup in the folder"
  is every `*.sbd` directly in it, under any name and of any project, read only (never deleted for another project).
  One that can't be read stops the sweep: nothing is deleted, and Settings → Backups says so with a count: "A file in
  the Backups folder couldn't be read, so 14 stored files no backup uses (230 MB) were kept." A store file modified in
  the last 10 minutes is never deleted either.
- **The cap counts a file once:** a project's total is its backups' own sizes (as now: all of a full copy, a clone's
  private blocks) plus each stored file any of its kept backups names, once, except a stored file one of its 3 newest
  backups names: those are never deleted, so they don't count. Over 5 GB, the oldest backup goes first, never one of
  the newest 3, and only when deleting it frees something (its own size, or a stored file no other kept backup of this
  project names); one that frees nothing is kept and the next is weighed. A file shared with another project's backup
  counts for each, and stays while either names it.
- **Show backups** is today's reveal of the backups folder, and Settings → Backups gains one line where the store is in
  use: "Backups here share one files folder. Copy or move the Backups folder whole, never one backup alone."
- **One complete copy** (answer 10 left whether the newest backup of each day is kept complete): Kevin's answer 1
  (Dec 13), built but for its conversion step; Backups: the one complete copy, below.
- **Older backups and a mixed folder:** a backup made before D.7, a clone and a complete copy hold `meta` and their
  bytes inline: each is complete, opens as now, and names no stored file. A backups folder can hold both forms, and two
  projects' backups; each backup is read by its own form. A version before D.7 prunes only its own project's backups
  by name, never `files/`; its cap counts store-form backups at their own small size. Stored files no backup names are
  deleted at this version's next sweep.
- **In an older version:** a backup in the store's form has no `meta` table, whichever schema it holds: every version,
  older or later, refuses to open it as a project (above), and only this version's Open backup rebuilds it.

### Backups: the one complete copy (Kevin, Dec 13)

Kevin's answer 1 (Dec 13): one complete copy, the newest daily backup whole, with its own bytes, written and checked
before the earlier one changes, never pruned by the cap while it is the only one, shown in Settings → Backups, and a
test that deletes the store folder and opens it. No schema change and no migration: the one addition is a row in a
backup's own `meta` saying it passed its check (the mark, below). A project never holds it, and an older version
ignores it.

Built (#374 to #376): the mark, and every place it is dropped (src/core/storage/backupMark.ts, backup.rs); the
complete copy known and protected (backup.rs `read_form`, sbd.rs `complete_copy` and the delete guard, backups.ts
`newestComplete` and `protect` in the keep rules and the cap); the day's whole copy, its check and its mark (backup.rs
`save_as` and `check_whole`, sbd.rs `decide_whole`); the label Complete and the standing line in Settings → Backups
(src/app/project/BackupsView.tsx). To build: the conversion of the earlier whole copy into the store's form (marked
"To build:" below). Until it is built, an earlier whole copy stays complete, marked and unconverted once a newer one is
named: it is then an ordinary backup and ages out by the keep rules and the cap like any other.

A known limit: a backup the app can never read (a journal left beside it that a read-only open can't recover, a file it
has no permission to open) reads as unknown every time, so the app never prunes or deletes it; it stays until someone
deletes it by hand.

- **The mark:** the `meta` row whose `key` is `backup_checked`. Its `value` is text holding one JSON object with four
  string fields: `name`, the backup's own file name; `file_id`, the copy's own fresh `meta.file_id`; `app_version`,
  the `meta.app_version` in that copy; and `at`, the UTC time of the check from the computer's clock (`{"name":
  "Harbor Lights 2026-12-18 09-05.sbd", "file_id": "6f1c…", "app_version": "0.9.0", "at": "2026-12-18T14:05:31Z"}`).
  `at` is for information only: no reader uses it. The row's other columns are as every `meta` row has them: `id` a
  fresh UUID v4, and `created_at` and `updated_at` both the same UTC time as `at`. Only the whole copy's writer writes
  it (backup.rs), on the copy's own connection, and a copy is named with it only once it has passed its check.
  - A backup is *marked* when it reads as complete (below) and its row's value is that object with all three of: `name`
    equal to its own file name now (some drives and copy tools hand back a name in decomposed form, an accented letter
    as two code points, so the same name could read as another): both are compared after decomposing, by a table in
    backup.rs (`same_name`), the accented letters of Latin-1 and Latin Extended-A (U+00C0 to U+017F, Spanish's
    included), not by full NFC, which would need a Unicode library as a dependency; a name with any other composed
    letter is compared exactly, so handed back decomposed it reads as another name, not marked, and the next backup
    that day is made whole;
    `file_id` equal to that file's own `meta.file_id`; and `app_version` equal to that file's own `meta.app_version`.
    Any other value (not text, not JSON, not an object, a field missing or not a string) is *not marked*, never
    unknown.
  - What this closes: a copy, a clone or a renamed file of a marked backup is not marked (another name); an open of
    the backup in place, by any version, rewrites `app_version` (every open does), so the backup unmarks itself even
    where that version kept the row; a backup an older version makes of such a file gets its own `file_id` (from
    D.6b's additions) and its own name. A backup in the store's form never is marked, whatever its `backup_meta`
    holds. The Backups folder copied elsewhere whole, names kept, keeps its marks: each file is still the whole backup
    that passed.
- **Where the mark never is:** each place below drops it, so nothing made from a marked backup carries one.
  - A project file: the app never writes it there. A project that holds the row (a marked backup opened directly with
    Open…, or a project an older version opened from one) has it ignored, since only the backups' reader looks at it,
    and removed at open in the transaction that writes `app_version` (project.ts, `ensureProjectRecord`, through
    backupMark.ts's `dropMark`). A backup opened directly is from then on a project being edited, no longer the copy
    that passed, so it stops being marked.
  - Every backup as it is made: `backup::give_own_file_id`, which every full copy, clone and migration backup runs
    before it is named, deletes the row first; only the whole copy's writer puts one in, after it.
  - What Open backup, Open version, Open a copy and an imported Full archive make: each becomes a twin through one set
    of statements (fileIdentity.ts, `twinStatements`, where the project's identity is already replaced), which deletes
    the row too. The store's rebuild (store.rs, `rebuild`, which drops `backup_store`) needs nothing: a backup in the
    store's form never holds one.
  - JSON export: Full archive and Project data leave the row out where they leave `file_id` out (projectJson.ts,
    `readChunks`), and Import project data leaves it out whatever a file holds (projectJson.ts, `fillStatements`,
    beside the copy keys). CSV export reads no `meta`.
  - A department's copy and its updates: written from a fixed list of `meta` rows (departmentCopy.ts, `readCopy`), so
    they never carry one; nothing changes there.
  - A backup in the store's form: the whole copy never takes it (a whole copy that didn't pass has the row deleted
    before its store step). To build: a conversion (below) deletes the row on its partial's connection before `meta`
    is renamed.
  An older version ignores the row. One that opens a marked backup as a project carries the row along in that project;
  this version, opening that project, ignores and removes it; a backup the older version makes of it isn't marked,
  since the row names another file.
- **Reads as complete, and the complete copy:** a backup *reads as complete* when it has no `backup_meta` and a readable
  `meta` holding `schema_version` (so a 0-byte file or another SQLite file never does). *The complete copy* of a
  project is its newest backup, by the shared ordering and leaving out names dated after now (below), that reads as
  complete and is marked. When the clock has moved back so far that no marked name is dated at or before now, the
  newest marked one is the complete copy for the label and for protection, though not for deciding whether today's
  copy is whole (that decision sees no complete copy, so today's is whole). Finding it checks nothing: no check when
  the list is read, no walk back through older backups, no memory of checks between runs. An older version's complete
  backup, one left complete because the store's lock was held, one put there by hand: each reads as complete without a
  mark, so each is an ordinary backup.
- **Reading forms:** each backup's form (store, complete, marked) is read on a read-only connection, off the project's
  lock, once, and cached by name, size and modified time; a backup run and a listing read only what changed, and the
  list never opens a file again on each read. The read (backup.rs, `read_form`) runs in one read transaction, so no
  writer slips in between the read of its tables and the read of its mark. A file that answers that it isn't a
  project's (0 bytes, not SQLite, no `meta`, no `schema_version`, a `meta` that isn't a project's) is *other*: an
  ordinary backup that doesn't read as complete. A backup whose form can't be read just now (the system refuses to
  open or read it, or SQLite finds it busy or locked) is *unknown*, never cached: in that pass the page never deletes
  it (keep rules, cap, the hand rule) or prunes it, Rust's delete guard refuses it by its own rule (below), and it is
  read again at the next. A mark that can't be read as the object above is not unknown: it is not marked. An error
  from SQLite while reading the mark (busy, locked, an I/O error) is unknown, never "not marked", so the complete copy
  never loses its protection to a lock.
- **The listing and the page's `now`:** the listing (`sbd_backups`) takes the page's clock as an optional `now`. With
  it, every backup's form is read (from the cache where it still holds), the complete copy is picked, and that pick is
  recorded for the delete guard (below). Without it (a project opening, a new backup's name, whether one is still
  there), no backup file is opened and no form is sent but what the cache already holds; the guard's recorded pick is
  left as it was. A `now` that isn't a real minute is taken as none.
- **Which backup is written whole:** decided after the page-by-page copy ends, off the project's lock, and only for a
  scheduled backup that is a full copy (never a clone) in a backups folder where the store may be used (Backups: the
  store: never a migration backup, never a synced folder's backups). It is whole when this project has no complete
  copy there, or the complete copy's name date (the `YYYY-MM-DD` of `<Project> YYYY-MM-DD HH-mm.sbd`, local time, as
  the keep rules read it) is earlier than the new backup's, and no whole attempt of this project failed its check
  earlier that day in this run of the app (memory only; a check that couldn't read is not a failed one, below). A
  backup dated today whose form is unknown does not stop today's copy from being whole: the decision reads it as not
  marked. The decision (sbd.rs, `decide_whole`) reads the forms only of this project's backups dated that day at or
  before the new one, since only one of those can be a complete copy that stops today's being whole. One whole attempt
  at a time per project and day: the decision claims the day in the run's memory, and a second decision for that day
  while the first attempt is still in progress is not whole; the claim ends when the attempt is remembered, on every
  path, a failed backup included. Whole changes only what happens after the copy ends: no store step, the mark, the
  check. A clone decides nothing and reads nothing. So the first backup of each calendar day the project changes is
  the day's whole copy (Back up now's and Compact project's included: they are scheduled ones). That is the main
  session's reading of Kevin's "the newest daily backup": the keep rules keep the newest 12 plus each of the last 14
  days' newest, but a day's newest isn't known until the day ends, so the whole copy is the day's first, and the
  protection below, not the per-day rule, keeps it.
  - Whole copies are for folders where backups are full copies as a rule. On a Mac that normally clones, a full copy
    made only because the clone couldn't be used this once is never whole: `start_backup` skips the clone when a
    journal stands beside the project (a write that didn't finish) or a recent `.partial` is in the way, and falls back
    to a full copy when `clonefile` fails. So on macOS a full copy is whole only when `clonefile` was tried and the
    volume can't clone at all (it answers that cloning isn't supported, or that the backups folder is on another
    volume); a skip or any other failure leaves it ordinary. Other systems never clone, so there every scheduled full
    copy may be whole.
  - At most one whole copy a day, but for these: a restart after a failed check (the run's memory of it is gone); a
    check that couldn't read (below); the complete copy deleted by hand or opened directly as a project (then nothing
    of that day is marked, so the next backup is whole); and a clock moved back (above).
- **Names dated after now:** "now" is the new backup's own name during a backup, and the page's clock when the list is
  read (the listing takes it as an optional argument, since Rust has no local clock; existing calls and their tests
  stand unchanged). Besides leaving names out, the listing's `now` decides two things: whether forms are read at all,
  and whether the complete copy it picks is recorded for the delete guard (The listing and the page's `now`, above).
  A name dated after now (a clock set back, another computer's ahead) is never the complete copy (but for the label
  and protection when no marked name is dated at or before now, above) and never stops today's copy being whole. One
  ordering, the same in Rust and the page: by the name's time, then its copy number (`(2)` after none, `(10)` after
  `(9)`); one table of cases both test (src-tauri/testdata/backup-order.json). A name whose date or time is no real
  minute (`2026-02-30`) is no backup in that order: Rust (`backup_key`) rejects it as the page's `parseBackup` does.
- **Its form:** the file a complete backup has always been, plus the mark: `meta` with its own `file_id` (D.6b's
  additions) and `backup_checked`, every `media_files` row's bytes inline, no `backup_meta`. It names nothing in
  `files/` and needs nothing there.
- **The order of work on its partial** (`<backup>.partial`, as every full copy): the copy ends; its own `file_id` and
  the mark are written in one transaction on the copy's connection, which is then closed; the partial is synced; its
  modified time is set to now (touched), since the leftover cleanup deletes a partial untouched for 10 minutes and the
  check of a large copy takes a while; the check below reads it back on a new read-only connection, the mark
  included, and closes it; only if it passes is the partial named. A failure to write or sync fails the backup as a
  cut-off copy does today. The touch is best-effort: the mark's commit has just written the file, and a share that
  refuses to set a file's time never fails the backup for it.
  - Every connection that writes to a partial opens with `journal_mode OFF`, and `synchronous OFF` while it is
    written, as today's do (backup.rs, `give_file_own_id` and `Copying::start`): the copy's own, the reopen after a
    failed check (`open_partial`), and, to build, the conversion's copy. The reopen never creates a file: a partial gone
    meanwhile (an antivirus, a cleanup) fails its open and the backup, so no empty file is ever named as a backup. The
    check's connection is read-only and writes nothing. Why: a journal
    would be a `<backup>.partial-journal` file beside the partial, which the leftover cleanup doesn't know and wouldn't
    delete. So "a transaction" on a partial is not atomic: a kill in the middle can leave half of it. That is safe
    only because a partial is never named unchecked: a kill leaves a `.partial`, which nothing reads and the cleanup
    deletes.
- **The check, as read back:** strict, with no exception. Cheap tests first: it opens and reads as complete; its
  `schema_version` is the project's; it has every table the project has (both read under the project's lock as the
  backup starts); the mark is this file's (marked, as above, for the name the partial will be given). Then `PRAGMA
  quick_check` returns `ok`. Then every `media_files` row's bytes are exactly its `byte_size` long, with its `sha256`
  as their SHA-256; and every `luts` row the same way, since that table keeps each LUT's text under its SHA-256:
  `cube`'s UTF-8 bytes are `byte_size` long and hash to `sha256` (src/core/media/lut.ts, `lutStatements`, its one
  writer). So a copy of a project whose own stored file is already damaged fails: such a project gets no new complete
  copy and keeps the older one. The check catches a copy that went wrong (a cut-off copy, a bad write, damage carried
  over from the project), not damage on the drive itself: the read right after a sync usually comes from the system's
  cache, not the disk. Its connection is closed
  before the rename (Windows won't rename a file that's open).
- **A check that couldn't read is not a failed check.** Failed means damage found: `quick_check` not `ok`, a length or
  a hash that doesn't match, another `schema_version`, a missing table, a mark that isn't this file's. A check that
  couldn't read just now (the open or a read refused, busy or locked) removes the mark, and the copy goes on as an
  ordinary scheduled backup, as every full copy did before whole copies: through the store step, or named as it is
  where it can't take the store's form (nothing to store, the store's lock held). It isn't remembered as a failed
  attempt: the next backup that day tries a whole copy again, and the line in Settings about a failed check never
  shows for it.
- **A failed check keeps the copy as it is (Kevin, Dec 18):** the mark is deleted again on a new connection to the
  partial, and the copy is named as it is: an ordinary backup in a complete backup's form, every stored file's bytes
  still in it. It never goes through the store step, so a store step that fails on the same damage can't lose the
  copy, and there are never fewer backups than without whole copies. It names nothing in `files/`, counts against the
  cap at its full size as any full copy does, is never the complete copy and is never converted; it ages out by the
  keep rules and the cap. No version reads it differently: it is the file a complete backup has always been. So a
  named backup carries the mark only if it passed. A mark that can't be deleted (the drive fails) fails the backup, as
  a failed write does today, and the copy is deleted. The earlier complete copy stays the complete copy, protected and
  never converted. A failed check is remembered in the run's memory as soon as the check finds the damage, before
  anything after it, so a backup that then fails (its sync, its rename) still counts as the day's failed attempt. No
  second whole attempt is made that day in this run; after a restart the app has forgotten, so the next backup that
  day makes one more attempt. Settings →
  Backups' store status (`sbd_backup_store_status`) carries the day (`YYYY-MM-DD`, from the backup's name, local time)
  this run's last whole attempt for the project failed, and the page shows the line only while that day is today on
  this computer, since it says "Today's"; the date it names is the complete copy's, written as that copy's row in the
  list reads. While this run's last whole attempt for the project failed, Settings → Backups shows one standing
  line: "Today's complete backup didn't pass its check and was kept as an ordinary backup. The project file or the
  backups drive may be damaged. The backup marked Complete, from 2026-12-17 09-00, is still whole." (es: "El respaldo
  completo de hoy no pasó su revisión y se guardó como un respaldo normal. Puede que el archivo del proyecto o el disco
  de los respaldos estén dañados. El respaldo marcado como Completo, del 2026-12-17 09-00, sigue entero."), or, with
  none: "Today's complete backup didn't pass its check and was kept as an ordinary backup. The project file or the
  backups drive may be damaged. No backup here is marked Complete." (es: "El respaldo completo de hoy no pasó su
  revisión y se guardó como un respaldo normal. Puede que el archivo del proyecto o el disco de los respaldos estén
  dañados. Ningún respaldo de aquí está marcado como Completo.").
- **The cost:** one read-back of the whole copy a day for each project that changes (a full read of the file and a
  SHA-256 of every stored file and LUT), on top of the copy itself; to build: a conversion (below) is a full read and
  write of the earlier copy, at most once a day; the list opens each backup once after it changes, reading only its
  tables and `meta`.
- **The order, so there is never a moment without one:** 1. the new whole copy is written, marked, synced, checked and
  named; 2. pruning runs as now (keep, then the cap), with the new copy as the complete copy; 3. (to build: until then
  this step does nothing, and the earlier copy stays complete) at that prune, after
  its deletes, the earlier copy is converted into the store's form, when every gate below holds, the last one read
  fresh from the files; 4. the sweep, as now. The conversion runs at a prune of this run after the newer copy was
  named: normally the same backup's prune. Compact project's backup prunes nothing, so when its backup is the whole
  copy, its predecessor waits for the next backup's prune. Killed or out of disk at any point: before 1's rename, a
  `.partial` is left (deleted by a later backup once untouched for 10 minutes, as today) and the earlier complete copy
  is untouched; after it, the new copy is complete and marked. During 3, before its rename, the earlier copy is still
  complete and its partial goes the same way; files it put in `files/` stay for the next backup or the sweep. After
  3's rename, the new complete copy stands. On the first backup there is no complete copy until 1's rename: only the
  project. On a drive where a replacing rename isn't atomic (exFAT, FAT), a power cut during 3's rename can lose the
  earlier, converted copy; it was no longer the complete copy.
- **To build: the conversion and its gates** (Rust refuses anything else, whatever the page asks; none of this bullet
  is built yet):
  - only at a prune of this run after it named a new marked copy of the project, and only the backup that was the
    complete copy until then (remembered in memory as the new one is named);
  - the source opened read-only, and that connection closed before `replace_with`;
  - only where the store may be used (`store_ok`), and only a source with a row to store, looked at on a read-only
    connection before anything is copied (`store::has_files_to_store`);
  - on macOS, never a file that still shares blocks with the project: `backup::own_bytes(path)` smaller than its
    length (a clone's private blocks; elsewhere the two are equal);
  - under the store's lock for the whole of it (taken and made fresh as the store step's is), from before its first
    file until the check after its rename, so no sweep runs while the converted copy sits under its `.partial` name;
  - copied with SQLite's backup API into `<its name>.partial`, on a connection with `journal_mode OFF` and
    `synchronous OFF` (as above); on that copy's connection the mark is deleted, then the store step runs as for a new
    backup (each row's bytes checked against its name, put in `files/` or reused there only when the stored file
    checks, the row emptied, `meta` renamed `backup_meta` with `backup_store`, a VACUUM; its own `file_id` kept);
    `files/` is synced, then the partial;
  - before the replacing rename, every file the converted copy names is checked present in `files/` with its size; one
    that isn't stops the conversion, its partial deleted and the earlier copy left complete;
  - the last gate, read fresh from the files, never from the cached forms, before anything is copied and again just
    before the replacing rename: the newer copy this run named still reads as complete and is marked under its own
    name, and is newer than the source by the shared ordering. Otherwise the conversion stops, its partial deleted,
    and the source is dropped from the copies to convert: it stays complete and marked, an ordinary backup (a newer
    copy deleted or opened in between is how the complete copy goes; the source is then read as the complete copy
    again by the ordinary rule, and protected);
  - renamed over the earlier copy by `backup::replace_with`, the one rename that replaces a backup: it refuses a target
    that is missing, or whose size or modified time changed since the conversion started (checked just before), and
    never recreates one;
  - after the rename, checked as a store backup is after naming; a failed check never deletes the backup: it stays in
    the store's form, and the failure is remembered for this run.
  A lock held for 10 seconds, or a refused replace, leaves the earlier copy complete and marked; it is tried again at
  later backups' prunes of this run, each time through every gate (the last read fresh), at most 3 times, then left.
  It is no longer the complete copy, so it is an ordinary backup: only the complete copy is protected, never every
  marked backup (a project whose copies have nothing to store would otherwise keep each day's whole copy forever). It
  still holds every file, and ages out by the keep rules and the cap. No other backup (an older marked one, a complete
  one not marked) is ever converted.
- **The lock:** nothing opens a backup while holding the project's lock: the stem, the backups folder, the project's
  `schema_version` and its table names are read under it, it is let go of, and only then are files opened. Writing
  and checking the whole copy takes no store lock: it uses nothing in `files/`.
- **Protection:** wherever this project has a complete copy, neither the keep rules nor the cap deletes it
  (`backupsToDelete`, `backupsOverCap`), nor does the hand rule that replaces Back up now's last copy: when Back up now
  would replace the complete copy, the replaced copy is kept and the hand backup reports a new copy made, not a
  replacement. It goes only once a newer complete copy is named. It counts against the 5 GB cap at its full size, as
  any full copy does, and names no stored file. Over the cap the oldest others go first, as now, never the newest 3 and
  never it; a complete copy over 5 GB by itself is still kept, as the newest 3 are however large, and the cap then
  deletes every other backup that frees something. A backup whose form is unknown is never chosen by the keep rules'
  deletes or by the cap, but the cap weighs it as if it went (its own size and the stored files only it names come off
  the total when the pass reaches it), so keeping it never makes the cap delete a backup it would otherwise keep; the
  hand rule never replaces one either. Where no backup is marked (a Mac whose backups are all clones, a synced
  folder's backups), nothing changes.
- **Rust's delete guard** (`delete_backup`, under every delete the page asks for): it opens nothing under the project's
  lock. It checks the name there, lets go, and answers from the cached forms; with no cached answer for that file it
  reads that one file's form off the lock before deciding (sbd.rs, `guard_delete`). It uses no clock, neither the
  page's nor the computer's. It refuses to delete a marked backup that is (a) the newest marked backup of the project by
  name order among the forms it knows (names dated after now included, since it has no now: that can only protect
  more), (b) the marked copy this run last named for the project, kept in memory, or (c) the copy the last listing
  with the page's clock picked as the complete copy (recorded by that listing, The listing and the page's `now`,
  above), so a mark dated in the future never leaves the real complete copy unguarded. A backup whose form is unknown
  is refused when it is (c), or when its name is dated after the newest marked backup whose form is known, or always
  when none is known (it could be a newer complete copy; one older than a known marked backup can't be). Everything
  else it allows. The page protects the same thing, the complete copy (Protection, above). Its two refusals: the
  complete one kept, "That backup is the one marked Complete, so it was kept." (es: "Ese respaldo es el marcado como
  Completo, así que se conservó."), and a backup that couldn't be read just now kept, "That backup couldn’t be read
  just now, so it was kept." (es: "Ese respaldo no se pudo leer ahora, así que se conservó.").
- **Two projects in one folder:** each has its own complete copy, read from its own backup names; pruning and the
  conversion (to build) touch only its own.
- **Open backup** of the complete copy is today's Open backup of a complete file: it reads nothing from `files/`, opens
  with `files/` gone, and the copy it makes carries no mark. A backup in the store's form with `files/` gone opens as
  now, without its files, and says which (Backups: the store).
- **Settings → Backups:** wherever this project has a complete copy (never keyed on whether `files/` is there: with it
  deleted the label matters most), it carries a label after its time, "Complete" (es: "Completo"), and under the list:
  "The backup marked Complete holds every file itself, so it opens even if the backups' files folder is lost. A new one
  is made the first time the project is backed up each day." (es: "El respaldo marcado como Completo guarda dentro
  todos sus archivos, así que se abre aunque se pierda la carpeta files de los respaldos. Se hace uno nuevo la primera
  vez que se respalda el proyecto cada día."). Where there is none (a Mac whose backups are all clones), neither shows.
- **In an older version:** the complete copy is an ordinary full backup with one `meta` row it ignores. A version before
  D.7 and D.7's own prune it by name like any other (the keep rules, then the cap at its full size), so they can delete
  it; D.7's sweep reads it as naming nothing. This version then finds no complete copy and writes the next backup whole.
- **Not changed:** the store's form and its `backup_store` format 1, the schema and its migrations, a project's
  `meta`, clones, migration backups, the sweep's rules, backup names, and the keep numbers in Settings.

## Project data as JSON (2.9)

Export → Full archive (JSON) writes the whole .sbd as one UTF-8 JSON file, and Import project data… (the Projects
screen) makes a new project from one (src/core/storage/projectJson.ts). It's the project, not a view of it, so unlike
the other exports it carries everything: every record, live and in the Trash; the History (every op and op group);
named versions; pictures and thumbnails; LUTs; slate numbers; Seen. Imported, the new file holds exactly what the old
one did, every value of every row in the same order, but for its own `meta.file_id` (a new file keys its own local
backups) and `meta.app_version`, which every open writes, and each `copies` entry's `file_id`, which is null in the
new file (D.6b's additions). From those additions neither export writes the `meta.file_id` row nor an entry's
`file_id` (the Full archive writes it as null): the project's identity is never in an export. The import always
writes the new file a fresh `file_id`, whether the JSON holds the row (a file from an older version) or not, and a
Full archive's import also writes null into every `copies` entry's `file_id` lacking one, `trusted` kept as it was, or
leaves the `copies` row out when that wouldn't fit its bound.
Neither export writes a `meta.backup_checked` row (the mark of a backup's complete copy, "Backups: the one complete
copy"), and an import never writes one, whatever the JSON holds: the mark belongs to one backup file only.
SQLite's own row numbers aren't kept, only their order
(nothing reads them). Every record keeps its id, the project record's included, so the copy and the original share
them: a later change file or review copy keyed by project id (Phases 7 and 9) must tell the two files apart by
`file_id`.

Export → Project data (JSON), the default of the two (3.14, Kevin Nov 9), leaves out the Trash and History, since they
can hold deleted material and everyone's names. It writes every table, with these rows left out:
- `records`: every record in the Trash and everything under it (what Empty Trash deletes, and the kinds it doesn't,
  such as an erased sketch stroke with who erased it; a removed unavailable stretch, and a trashed person's stretches,
  7.3); `shot_seen` rows of those frames;
- `media_files` and `thumbnails`: pictures no record left names (by the SHA-256 in its props). A `suggestion` record
  never counts (7.1 round 2): its text came from a change file anyone can write, so a hash in it can't keep a removed
  picture in the export;
- `op_groups`, `ops`, `versions` (points in History), `notification_cursors` and `notification_reads` (they read
  History) and `lookups` (a cache, which can hold a deleted location's address): no rows.

Everything else is as in the full archive, `slate_numbers` included (a number once on a slate is never given again).
A record left may name one left out (a frame's location in the Trash): it reads as none, as after Empty Trash.
Imported, the new project holds exactly what the file did, with no History; exported again it's the same file but for
`app_version` (and, for a file an older version wrote, the `file_id` row it held: "never in an export" holds only
from D.6b's additions). The header says which it is: `"contents": "project_data"` or `"full_archive"` (a file from
before 3.14 has no `contents`, and is a full archive).

```json
{"format":"storiiboard-project","format_version":1,"schema_version":8,"app_version":"0.1.0","exported_at":"2026-11-07T12:00:00.000Z","contents":"full_archive","tables":{
"meta":{"columns":["id","key","value","created_at","updated_at"],"rows":[
["…","schema_version","8","…","…"],
…
]},
"records":{"columns":[…],"rows":[
…
]}
}}
```

- `tables` holds every table of the file, by its name, with its `columns` in the schema's order and its `rows` in the
  order SQLite stored them, one row to a line, so the file reads (and diffs) a row at a time.
- A value is JSON's own: text as a string (a JSON column such as `props` stays the text it is), an integer as a number,
  null as null, and a blob (a picture's bytes) as `{"base64": "…"}`. Every column today is TEXT, INTEGER or BLOB
  (all tables are STRICT), so nothing is rounded.
- Tables come in the order rows refer to each other: meta, media_files, thumbnails, luts, records, op_groups, ops,
  versions, slate_numbers, shot_seen, then any other by name. A table a later schema adds is carried without a change
  to the code, which reads the tables the file has, as long as it's an ordinary rowid table (a WITHOUT ROWID or
  full-text table would need one).
- The export reads one consistent project: if an edit lands while it reads (a still being grabbed), it reads again,
  and after three tries says so rather than write a file that might not import. It's refused before anything is read
  if the project is too large to import back.
- Import refuses a file that isn't UTF-8 JSON in this format, a `format_version` above 1 or a `schema_version` above
  this app's (update Storiiboard), a meta `schema_version` row that isn't the header's, any table or column the named
  schema doesn't have, and rows SQLite won't take as they are (a thumbnail of a picture that isn't there). It builds a new .sbd at that
  `schema_version`, puts every row in in one transaction (foreign keys checked at commit), and opening it then
  upgrades it as any older file is, with a migration backup beside it. It never writes over a file.
- Limits: the page reads the file in one piece, so a project JSON of more than about 400 million characters (roughly
  300 MB of pictures) is refused as too large to import. Video stays outside the project as before: a video record's
  path, relative to the old .sbd, may need Relink if the new file sits elsewhere.

## File type

The installers register `.sbd` as "Storiiboard Project", with Storiiboard as its owner, so a double-click opens it.
On macOS the exported type is `app.storiiboard.project`, conforming to `public.data` and `public.database`; the
MIME type is `application/vnd.storiiboard.project`.

## Compact project (1.27)

Settings → Storage → Compact project rewrites the file without its free space (src/core/storage/compact.ts). Space a
deletion frees inside the file (Empty Trash, Clean up old pictures) is reused for new work, but the file doesn't
shrink; and space freed by builds before 1.21 can still hold old text (see Trash). Compacting removes both from the
project file; the backup made first keeps them until it's pruned. Nothing compacts on its own (Kevin, Nov 4).

1. A backup of the file as it is, as one of the project's scheduled backups (`Backups/`, or the local folder for a
   synced project), taking its turn with them: no other copy of the file is made until the compaction ends. When
   nothing has changed since the schedule's newest backup, that one stands for it. A new one is named for this minute,
   with `(2)` on when a backup made earlier this minute has the name (see Backups); backups are never overwritten, and
   pruning never deletes the one just made. The newest stands only while
   it's still in the Backups folder. A failed backup compacts nothing.
2. SQLite's VACUUM on the open file, in place, after the same on-disk check as a write; refused while a backup copy of
   the file is still being made. It's one write through the rollback journal, so a crash or a kill partway leaves the
   file as it was, rolled back the next time it's opened on this computer (`survives_a_kill_mid_compact` in sbd.rs
   kills it partway through the rewrite, with the file's pages already overwritten, and at moments across the run). A
   sync that replaced the file while it ran sends the app to the newer file, as for any replaced file. It can need up
   to twice the project's size in free disk space: SQLite's temporary copy in the system's temp folder (on a Mac, the
   system volume, even for a project on another drive) and a journal beside the file; short of space, it fails with
   nothing changed.
3. The format, the records, History and every other table are unchanged. The store reads the slate numbers again
   afterwards, since VACUUM may renumber a table's rowids.

Everything that reads or writes project files waits while it runs (one lock covers them), edits and pictures
included; on a large project that's a while, so don't quit meanwhile. A project in a synced folder uploads again in
full afterwards, and is half rewritten while it runs, so another computer shouldn't open it until it's done; the lock
file is refreshed just before, and goes stale after 5 minutes. A Mac backup clone made before stops sharing space with
the project.

## Safety while a project is open (1.2)

Sync services (iCloud Drive, Dropbox, Google Drive, OneDrive) don't carry SQLite's locks between computers and can't
merge a database, so two guards sit around every open project:

- **The check before every write.** After each of its own writes, the app records the file's size and modified time,
  plus its device and inode on Mac and Linux. Before the next write or backup it compares them. If they differ, a
  sync has replaced or rewritten the file: the write is refused ("The project file changed on disk since Storiiboard
  last saved it."), nothing is written, and the app reopens the newer version and says the last change wasn't saved.
  Windows has no stable file id in Rust's std, and sync services there can't rename over a file SQLite has open, so
  size and time cover it.
- **The lock file** (below). Opening a project whose lock is fresh and from another computer asks first: Open a copy,
  Open anyway or Cancel. A lock from this same computer (one left by a crash) or one not refreshed for 5 minutes is
  ignored. It's advice: Open anyway takes it over.

## Files next to a project

| File | What it is | From | Kept |
|---|---|---|---|
| `<Project>.sbd` | The project | 0.4 | |
| `Backups/<Project> YYYY-MM-DD HH-mm.sbd`, `… HH-mm (2).sbd` to `(99)` | Automatic backups (a minute's later copies numbered, 1.28; a copy Windows Explorer's "Keep both" names `(2)` counts as one too) (APFS clones on a Mac, full copies elsewhere), for a project in an ordinary folder. A project in a synced folder keeps them in the app's data folder on this computer instead, in `Backups/<Project> <key>/`, where `<key>` is 8 hex digits of an FNV-1a hash of its `file_id` and path, so copies of a project never share a folder. Settings → Backups can keep them next to the project. The key reads the open project's own `file_id`, never a backup's; from D.6b's additions each backup has a `file_id` of its own | 0.4, 1.4, 1.10b | 12 plus one a day for 14 days; within 5 GB, the newest 3 always |
| `Backups/files/<sha-256>` | One stored file's bytes, named by exactly the 64 lowercase hex digits of their SHA-256, kept once for every scheduled full-copy backup in the folder that names it (any project's: projects in one folder share it). In `Backups/<Project> <key>/files/` for a synced project's local backups; never in a backups folder inside a synced folder | D.7 | Deleted by the sweep once no `*.sbd` in the folder names it, every one could be read, and it hasn't been used for 10 minutes |
| `Backups/files/<sha-256>.partial-<8 hex digits>`, `Backups/files/<sha-256>.sweep-<8 hex digits>` | A stored file being written, renamed once synced; a stored file the sweep set aside to delete | D.7 | Deleted at once; one a crash left, at the start of the next backup's store step, under the lock, unless written in the last 10 minutes |
| `Backups/files/.lock`, `Backups/files/.lock.stale-<8 hex digits>` | Held, made with create-new and holding its holder's random token, while a backup writes to the store, a sweep deletes from it, or Open backup rebuilds from it; made fresh as the work goes on and every minute. The `.stale-` name is a lock set aside to be taken over or let go of | D.7 | Deleted after, only by its holder; stale after 10 minutes (or dated a day ahead), then set aside and deleted at once; one set aside that a crash left goes, once stale, at the next backup's store step |
| `<Copy name> Files/` | Beside a department's copy: the files over 50 MB ticked to go with it, which the copy points at by relative path. Made new (`… Files 2/` when the name is taken); deleted with what it holds if the copy fails | D.7 part 3b | Like any project's files |
| `Backups/<Project> YYYY-MM-DD HH-mm.sbd.partial` (or `… (2).sbd.partial`), `<name>.sbd.bak-v<from>-YYYY-MM-DD HH-mm.partial` | A full copy being made, renamed to its backup name once complete. The migration one sits beside the project, so in a synced folder it uploads while it's written | 1.10b | Deleted when cut off, or when the next backup starts |
| `<name>.sbd.bak-v<from>-YYYY-MM-DD HH-mm` | Copy made before a migration, with a `file_id` of its own from D.6b's additions. Open… and Open backup… list only `.sbd` files, so it opens only once renamed | 0.4 | Never pruned |
| `<Project> YYYY-MM-DD HH-mm (from backup).sbd`, `… HH-mm (2) (from backup).sbd` | A backup opened with Open backup: a separate project, copied out of `Backups/` with VACUUM INTO into a hidden draft, given a `file_id` of its own there and then named, so it updates the project's department copies only after one question (D.6b's additions). A second copy of the same backup is `(from backup 2)` | 0.7 | Like any project |
| `.<Project>.sbd.lock` | While the project is open: which computer has it open. JSON: `app`, `computer` (its name), `machine` (a random id per install), `session`, `opened_at` and `refreshed_at` (ms since the epoch). Hidden: a leading dot on Mac, the hidden attribute on Windows | 1.2 | Deleted on close; rewritten every minute while open; stale after 5 minutes |
| `<Project> (copy).sbd` | Open a copy, chosen when another computer has the project open. A separate project, with a `file_id` of its own from D.6b's additions (one question before it updates the project's copies) | 1.2 | Like any project |
| `<Project> (<version>).sbd` | Open version: a copy restored to a named version's step, a separate project with a `file_id` of its own (D.6b's additions: one question before it updates the project's copies). A second copy of the same version is `(<version> 2)` | 1.23 | Like any project |
| `.<Project> (<version>) <8 hex digits>.sbd` | Open version's draft while it's copied and restored, renamed to the copy's name once it's ready. Hidden: a leading dot on Mac, the hidden attribute on Windows (cleared before the rename) | 1.23 | Deleted if Open version fails. One a crash cuts off stays, hidden, until the person deletes it: the app never deletes a project-shaped file it didn't just make |
| `.~sbd-draft-<8 hex digits> <Project> (copy).sbd`, `.~sbd-draft-<8 hex digits> <backup's name> (from backup).sbd` | Open a copy's and Open backup's draft (D.6b's additions): the copy given its own file id before it takes its name. Hidden as Open version's; the marker first, so a version's draft never reads as one | D.6b's additions | Deleted if the copy fails. One a crash cuts off is deleted when the project's next backup starts, by its own pattern, once it hasn't been written for 24 hours |
| `<name>.sbdchanges` | Suggestions, from the assistant (in the folder below) or brought by hand (Import changes…, or dropped on the window) | Phase 7 (import, 7.1; the assistant, 7.6) | Wherever the person saved it; never deleted, moved or written by the app |
| `<Project> Suggestions/` | The assistant's change files for this project, and its marker `storiiboard-folder.json` (`format`, `project_id`, `project_name`; see Change files). Brought in when the project opens and when the window comes back to the front | 7.1 | Never deleted, moved or written by the app; renamed to match a renamed project only when the person says so |
| `<name>.sbdpack` | Zip of the .sbd and every linked file (Collect Project) | Phase 8 | |
| Review package | Compressed review copy: the records reviewers may see, compressed images, theme and watermark. Uploaded on Publish, or exported as a file | Phase 9 | On the web, 30 days after the last shoot day |

## Change log

| Schema | Milestone | Change |
|---|---|---|
| 1 | 0.4 | First schema: meta, records (with `trashed_at` and `trashed_by`), ops |
| 2 | 0.5b | Append-only History: `op_groups`; `ops.state` and `meta.undo_cursor` removed. Each v1 `undone` or `discarded` mark becomes an `undo` group where that undo must have happened, and `ops.seq` is renumbered to follow the groups |
| 3 | 1.10 | Pictures: `media_files` and `thumbnails`, addressed by SHA-256; record types `note`, `character` and `stroke` |
| 4 | 1.23 | Named versions: `versions` |
| 5 | 1.26 | Slate numbers: `slate_numbers`; `meta.slate_numbers_unknown` |
| 6 | Polish 6 | Department status: each shot's `departments` list becomes `department_status`, the departments that were on as Priority. No table change |
| 7 | Polish 6b | Seen: `shot_seen` |
| 8 | 2.2 | Video: `media` records of kind `video`, the shot prop `clip`, the picture prop `from_video`; `luts` |
| 9 | 3.6b | Approvals per scene: the scene prop `department_approvals`, carried from the frames' where every frame had one; `approvals` off every shot's `department_status`. No table change |
| 10 | 3.10 | Notification read state: `notification_cursors`, `notification_reads` |
| 11 | 3.4 | Cached network lookups: `lookups` |
| 12 | 3.13 | Scene characters as ids: `characters` (names) becomes `character_ids`, characters made for names with none. No table change |
| 13 | 3.18 | Approvals kept through schema 12: sign-offs it left "Changed" re-stamped by their own rule. No table change |
| 14 | 6.1 | Phase 6's props (bodies and lenses on `gear_item`, a frame's `lens_id`, and the props plans write on `scene`, `plan` and `plan_item`; see Schema v14). No table change, nothing rewritten |
| 15 | 6.5.5 | 6.5 canvas polish's props (a sun path's `own_latitude`, `own_longitude` and `own_date`; the `settings_preset` record type; see Schema v15). No table change, nothing rewritten |
| 16 | 6.27 | Scout photos' props, and the 6.6 build-mode milestones' after them (a location's photo's `taken_at`, `taken_offset`, `gps_latitude` and `gps_longitude`; a location's `light_photo_id`; a sun path's `at_photo`; see Schema v16). No table change, nothing rewritten |
| 17 | D.7 | Folders and files: the `folder` record type; on `media`, `folder_id`, `sharing` and `sharing_departments`; the `file` kind. No table change, nothing rewritten (Folders, D.7 part 1; Sharing, D.7 part 2a; Files kept inside the project, D.7 part 3a). A full-copy backup's store form (`backup_meta`, `Backups/files/`) is a backup's form, not a schema (Backups: the store, D.7 part 4) |

Project props (`state`, `theme`, `watermark`) and suggestion records need no table change, so they have no schema
number. Nor do unavailable dates (7.3): `availability` records under a `person`, with `from`, `to`, `state` and `note`
(see Unavailable dates).
Boards (5.0) are the `board` and `board_item` record types and their props (see Boards); they need no table change either.
5.1a adds item kinds and props to `board_item` (shapes with `fill` and `stroke`, `text` and `sticky` items): additive, no table
change and no schema number; an older version keeps an item of a kind it doesn't know and doesn't show it.
5.1b adds the `picture`, `video` and `link` kinds to `board_item` (with `url` and `title` on a link) and `media` records
under a picture or video item: additive, no table change, no migration and no schema_version change.
5.2 adds the `connector` kind to `board_item` (with `from`, `to`, `route`, `start_head`, `end_head`, `color`, `width` and `label`): additive, no
table change, no migration and no schema_version change; an older version keeps a connector and doesn't show it.
5.3 adds the `section` kind to `board_item` (with `name` and `color`; its contents are worked out, not stored): additive, no table
change, no migration and no schema_version change; an older version keeps a section and doesn't show it.
5.4 adds the live card kinds `shot_card`, `scene_card`, `palette_card` and `brand_card` to `board_item` (with `shot_id` or `scene_id`), the
board props `scene_ids`, `character_ids` and `location_ids`, and the project's `company` value gains `brand_colors` and `brand_fonts`: additive, no table
change, no migration and no schema_version change; an older version keeps a card and doesn't show it, and ignores the rest.
5.5 adds the board `kind` `deck` (with `page_format` and `page_orientation`) and the `board_item` kinds `page` (with `format`, `orientation`, `name` and `background`;
its contents are worked out, not stored) and `field_card` (with `field` and a text box's style): additive, no table change, no migration and
no schema_version change; an older version keeps a deck as a board and a page or field card as an item it doesn't show.
7.0 writes the change files' four kinds (`trash`, `update`, `create`, `reorder`) and the `suggestion` record's props (see Change files):
additive, no table change, no migration and no schema_version change; an older version keeps the records as they are.
7.1 brings change files in (Importing, and the `<Project> Suggestions/` folder and its marker; `project_name` and an
optional `review_copy` in the file): it writes only `suggestion` records with 7.0's props, so no table change, no
migration and no schema_version change.
7.7 adds the scene's five breakdown lists (Scene breakdown) and lets a suggestion update them: additive, no table
change, no migration and no schema_version change.
7.9 adds the project's `look` (Project record props) and the frame's `picture_ai` (Storyboard props), which goes with
its picture: additive, no table change, no migration and no schema_version change; an older version keeps both and
shows neither.
The kept script's `format` gains `txt`, `docx` and `md` (Kevin, Dec 12; The kept script): additive, no table change, no
migration and no schema_version change; an older version keeps the record as it is and reads its text as Fountain.
A board picture's `credit` (Kevin, Dec 12; Boards, "A board picture's credit"): additive, no table change, no migration
and no schema_version change; an older version keeps the prop and doesn't show it.
