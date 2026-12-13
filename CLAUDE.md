# Storiiboard — CLAUDE.md

## What this is
- Free pre-production tool for filmmakers, producers and content creators. Free to use, not open source (Kevin,
  Nov 16): created by Kevin Matos, all rights reserved; terms come with the first release.
- Mission: production tools people own, instead of renting them from corporations.
- Core: fast storyboarding. Every shot links to its scene, location, shoot day, people and gear.
- Production flows out of the storyboard: schedule, call sheets, gear lists, bird's-eye plans.
- Three surfaces:
  - Desktop app (Tauri): where production decisions are made; works offline. Windows 10 22H2 and 11 (x64), macOS 13
    or later on Apple silicon (Kevin, Nov 10; CI runs only Windows Server, so Windows 10 is a by-hand pass).
  - Web companion: cast, crew and clients view, comment, suggest, mark availability.
  - MCP server: AI assistants read the project and propose changes.
- First user is Kevin Matos, a working DP. Build for real shoots, not demos.

## Read first
- docs/PLAN.md: current phase, scope and exit criteria.
- Build only the current phase. Ask before starting anything outside it.
- design/DESIGN.md and design/tokens set the look. /prototype is only an inventory of screens and flows: keep its
  features, never its look, and never import from it.

## Film vocabulary (use it correctly)
- Shot sizes: EWS, WS, MS, MCU, CU, ECU, insert.
- Lens focal length in mm; sensor width in mm; aperture as T-stop.
- Scene headings: INT/EXT, DAY/NIGHT, scene number; shot numbers 1A, 1B, 1C.
- Setup = one camera position and lighting state; several shots can share one.
- Call time, crew call, shooting call, wrap, company move.
- Departments: direction, camera, grip and electric, art, HMU, wardrobe, sound, production, post, cast, client.
- Editors need scene and shot numbers that match the slate exactly.

## Stack
- Shell: Tauri 2 (Rust). UI: React, TypeScript (strict), Vite, Tailwind.
- State: Zustand. Every canvas: react-konva.
- Project file: SQLite through Rust commands (rusqlite) in src-tauri; SQL and schema live in src/core/storage.
- Video: ffmpeg sidecar, LGPL build, for proxies, stills and trims.
- HEIC photos on Windows (6.27n, Kevin, Nov 19 and 20): WebView2 can't decode a HEIC, so when the page's own decode
  fails and the file looks like one (its type, its name or the HEIF brand in its first bytes), the page asks Rust
  (`heic_picture`, src-tauri/src/heic.rs, through src/core/media/image.ts and src/app/heicPicture.ts). ffmpeg decodes
  it, upright, fitted inside 2560 px, as a PNG tagged with the file's own colour: its ICC profile carried (at most
  64 KiB, else the photo is refused), else its four-number tag as cICP, else sRGB. The page then stores from it what
  a Mac stores. 64 MiB in at most, 10 s, two decodes at a time, an HDR photo refused with a line, and over 120
  megapixels refused before any decode (the picture, and its grid's tiles as ffmpeg counts them; 6.27v). A key image
  and a company logo come in the same way (`readablePicture` in image.ts, 6.27z). The Mac changes nothing: WebKit
  reads HEIC itself. While two or more files are being added the status line counts them ("Reading 3 of 30…").
- Network (Kevin, Nov 9): one HTTP client for every need, reqwest with rustls (ring, as Tauri's updater uses it), only
  in src-tauri/src/net.rs.
- PDFs: pdf-lib; QR codes: qrcode-generator. Sun times: SunCalc. A place's time zone: tzf-rs in Rust,
  offline (Kevin, Nov 10; src-tauri/src/timezone.rs). This computer's fonts for boards: font-kit in Rust (Kevin, Nov 10). Maps: react-konva, tiles fetched through Rust and cached on disk. 3D (Phase 10): three.js
  through react-three-fiber.
- Web companion: same React code, Supabase backend, Vercel hosting.
- Tests: Vitest (unit), Playwright (end to end). Dev builds opened with `?files=memory` keep real projects in the page
  (sql.js, dev only, src/app/fileAccess.ts), so end-to-end tests can create, edit, reload and reopen projects. The
  tests' server has no hot reload and its page opens no socket (Kevin, Nov 11; `noDevSocket` in vite.config.ts), so
  no console error is ever filtered.
- CI (Kevin, Nov 4): every PR runs quick checks on Linux (lint, types, unit tests, Rust tests); a newer push cancels
  the outdated run. A checkpoint run (.github/workflows/checkpoint.yml) adds the end-to-end smoke set
  (e2e/smoke.spec.ts) on Linux, the whole end-to-end suite in WebKit on a Mac (Kevin, Nov 14) and in Chromium on
  Linux at one worker per core (`--workers=100%`, Kevin, Nov 18: 4 cores while the repo is public, 2 once private;
  if timeouts still show, the default, never a longer timeout), and the Mac and Windows installers, each listing what
  its bundle carries and then starting the app it just built in its launch check (below). A job red only because of
  GitHub's machine is rerun, never waved through, and the report says so; red twice for the same cause goes to Kevin.
- Actions are pinned by full commit SHA, the version in a comment on the same line (Kevin, Dec 12): GitHub's own and
  the four outside ones (rust-toolchain, rust-cache, setup-msys2, tauri-action). A pin moves only on Kevin's word, to a
  release at least two weeks old. Every checkout has `persist-credentials: false`.
- Merging on a checkpoint (Kevin, Nov 20): a green job is green, retries and all. A flaky test holds a merge only when
  that checkpoint's own PRs added or changed it, or changed the code it tests; every flaky test is named in the
  report, and one that has been flaky in two checkpoints is fixed before the next. One stack's red doesn't hold
  another: when a checkpoint is red in one job and a PR in it can't have caused that (it touches nothing the failing
  tests run; Kevin, Nov 20 night), that PR merges, the report says why, and the session checks that `v2` plus the
  held PR is the checkpoint's tree. Every PR's checks also fail when a line it adds names one of three real names, held only as hashes
  (scripts/addedNames.ts in .github/workflows/names.yml, on every PR, docs included; Kevin Dec 8). A PR that changes only tests no checkpoint job runs (unit tests, mcp tests) may
  merge on its own PR checks, as #272 did (Kevin, Dec 6). A PR that changes Rust merges only on a run where both
  installers were built and both launch checks passed (Kevin, Dec 7 night). A test that flakes a second time gets a
  fix, not a rerun.
- A PR merges only when every one of its own checks is green on a commit that holds `v2`'s head (Kevin, Dec 12): merge
  `v2` into it first, and into a stacked PR after its parent merges. A missing check is a red check. `v2` plus the PR
  is the checkpoint's tree at the moment of the merge.
- The end-to-end tests run under the installed app's content security policy (6.13): a violation fails the test.
  Every worker runs under its own, stricter policy (src-tauri/worker-csp.txt, 6.27i: no network, no eval), which the
  app sends on every JavaScript response (src-tauri/src/worker_csp.rs) and the test server likewise; Tauri puts the
  page's policy only on .html, and a worker never inherits it.
- The launch check (6.27l, Kevin, Nov 20): with `STORIIBOARD_LAUNCH_CHECK=1` in the environment, and only then, the
  app starts in a self-check mode (src-tauri/src/launch_check.rs, src/app/launchCheck). It makes the main window,
  loads the page, breaks the page's policy once on purpose to see it refused and reported, reads a built-in PDF
  through the PDF worker, fetches both worker scripts and reads their policy, sees no other violation, and only then
  reads a built-in picture through the accent reader's worker (the one step that needs a canvas, so everything else is
  proven first on every machine; Kevin, Dec 6), looks once more for violations, then quits with 0. A step that fails is named on stdout and by the exit code (10 + n; 30 + n
  when the 90 s limit ends; 3 for a quit before the end). The mode does nothing else: none of the app's own start-up
  work, no project, no request (net.rs refuses every one). Both installer jobs run it on the app just built
  (scripts/launchCheck.sh). What it can and can't prove is in docs/briefs/launch-check.md. It is the one test that
  runs in the real webviews: Playwright's WebKit is newer than any Safari, so an end-to-end test can pass where the
  Mac app fails. Its first run on a Mac found one (6.27p): pdf.js's `getTextContent` reads a stream with `for await`,
  which Safari's engine lacks, so the Mac app could not read a PDF; src/features/script/readPdf.ts reads through
  `streamTextContent` and a reader instead, and src/app/pdfjsUse.test.ts keeps it so. Its accents step asks the
  worker alone. When the worker fails at its canvas (not at decoding the picture) and the page reads the same picture,
  the step passes by the page and says so, and scripts/launchCheck.sh refuses such a pass unless it is given
  `--accents-by-page-ok`, which only the Mac installer job gives (6.27r, Kevin, Nov 20: GitHub's Mac has a virtual
  GPU; Windows and a real Mac stay strict). The verdict is the page's own read (Kevin, Dec 6): when the page itself
  reads no canvas back, whatever the worker did, the step says "can't be checked on this machine", which the flag lets
  through with `launch check: canvas: can't be checked on this machine` in the log and the job summary (each report
  counts those runs) and which is red without it. A branch named `checkpoint/launch-<name>` runs only the ffmpeg sources
  and the two installers, launch check included: about a quarter of an hour. It is a checkpoint to merge on only for a
  PR that changes the launch check alone (its page file, its Rust module, its script, their tests, docs; Kevin, Nov 21),
  since no other run exercises it; for anything else, never.
- src/app/tauriContract.test.ts checks every call the page makes against the commands in lib.rs (6.14), and the
  commands are tested in Rust through tauri's `test` feature (6.16). No HTML5 drag and drop anywhere in the app
  (lint and src/app/noHtmlDrag.test.ts, 6.15).
- A failing functional or data-safety test gets fixed, never skipped.

## Repo layout
- src/app: screens and routing.
- src/features/<tool>: storyboard, video, birdseye, locations, people, gear, schedule, callsheets, moodboards, decks, cloud, availability, suggestions (the review screen), history, trash, export.
- src/core/model: record types and schema.
- src/core/ops: operations, undo, history.
- src/core/storage: .sbd read and write. The only code that touches the disk.
- src/core/net: weather, geocoding, maps, cloud links.
- src/core/checks: consistency checks shared by the app and MCP.
- src/ui: shared components, theme, bundled fonts, plan icons.
- design: DESIGN.md, tokens and logo sources, copied from Kevin's design kit (the kit folder itself stays out of git).
- src-tauri: Rust shell, .sbd file association, ffmpeg sidecar.
- mcp: MCP server.
- web: web companion entry point.
- docs: PLAN.md, SBD_FORMAT.md, MCP.md.

## The .sbd project file
- One project = one .sbd file = one SQLite database.
- It holds all records, the edit log, images and thumbnails.
- Video stays outside the file: a linked path or cloud link, plus a cached thumbnail.
- Store media paths relative to the .sbd when possible; absolute otherwise.
- Every table has id (UUID v4), created_at, updated_at.
- The meta table holds schema_version. Migrations live in src/core/storage/migrations.
- Copy the file to a backup before running any migration.
- A new file made from data (Import project data, a department's copy) is whole or not there (Kevin, Dec 8): written
  under a hidden `.<name>.partial-<hex>` beside the target and renamed without replacing when whole; on a failure only
  the file it made goes, by its identity (src-tauri/src/sbd.rs, `createWhole` in src/core/storage/driver.ts).
- Backups: every 5 minutes, only if the project changed, write a copy named `<Project> YYYY-MM-DD HH-mm.sbd`
  (<Project> is its file name).
  - Where: in `Backups/` next to the .sbd. For a project in a synced folder (iCloud Drive, Dropbox, Google Drive,
    OneDrive), in a local folder on this computer instead, so copies don't upload every 5 minutes or sync into
    conflicts. Settings → Backups has Show backups, and a setting to keep synced projects' backups next to the project.
  - How: on a Mac, an APFS clone of the .sbd, taken between saves so it's consistent; it shares unchanged data with
    the project, so it takes almost no space. Where a clone isn't possible (Windows, exFAT, another volume), a full
    copy with SQLite's step-by-step backup API, so no edit waits more than about 100 ms. Never a raw file copy.
  - Keep the last 12 copies plus one per day for 14 days, and delete older ones. Both numbers are in Settings.
    Backups share a 5 GB cap per project, each counted by the space it alone takes (all of a full copy, next to
    nothing for a fresh clone): over it, delete the oldest first, but always keep the 3 newest.
    Pruning touches only this project's own backups.
  - "Open backup" opens a copy as a separate project; it never overwrites the original without asking.
  - Per-edit saving stays as it is; backups are an extra safety net.
- Synced folders (Phase 1): the .sbd works in iCloud Drive, Dropbox, Google Drive or OneDrive, but must be open on one
  computer at a time.
  - Detect synced folders; say so once at New and at Open. New project starts in a local folder when Documents is synced.
  - A lock file next to the .sbd says which computer has it open, so a second computer can warn before opening it.
  - Before every write, check that the file on disk is still the one open. If a sync replaced it, stop writing and
    reopen the new version; never write to a file that's no longer there.
- .sbdpack = zip of the .sbd plus all linked media ("Collect project").
- .sbdchanges = a change file of suggestions from the web review copy (see Review below).
- Document every schema change in docs/SBD_FORMAT.md.
- JSON and CSV export must always round-trip without data loss.

## Data model
- Every record has: id, type, props, parent_id, ordered children.
- Changing a record's type never drops its props.
- Records: project, scene, shot, stroke, note, setup, media, location, person, character, department, gear_item, shoot_day, callsheet, plan, plan_item, board, board_item, design, comment, suggestion, availability.
- A shot links to: one scene, at most one location, shoot_day and setup, and many people, gear items and media.
- Views (storyboard, shot list, schedule, call sheet, deck) read records. They never copy data.
- Rollups (day totals, a location's shot list) are computed, never stored.
- Deleting a frame, shot, scene, note or media item moves it to the Trash: trashed_at and trashed_by are set on the
  record through an op, so undo brings it back. Restore is an op too.
- Views, rollups, call sheets, checks and MCP reads skip trashed records unless the caller asks for them.
- Two different things, never mixed in UI, code or file: the Trash (deleted items) and an archived project (the
  project record's state prop: draft, active, archived; "Archive Project" in the project menu).
- Users can add custom props to shots, locations and people.
- A settings preset (6.5.8) is a `settings_preset` record under the project: this computer's look and layout only
  (one list in src/core/model/settingsPreset.ts, and a test that every setting is in it or in the never list).
  Applying changes this computer's settings, never who "me" is, language, units, paper, backups or trackpad mode;
  it shows what will change and saves "Before [name]" first. A preset travels with the file, so it is read as
  untrusted input: bounded, rebuilt clean, and anything this version can't read is left as it is and named.

## Edits, undo and autosave
- Every change is an operation: id, record_id, kind, before, after, author, timestamp.
- The UI, MCP, imports and web suggestions all apply edits through src/core/ops.
- A stored sort key can be any string (an imported or hand-edited file): code never hands one to `keyBetween`
  directly, but through the guarded helpers beside it in src/core/ops/order.ts (6.22, 6.23), so an edit never throws.
- Undo and redo walk the op log. Every canvas action is undoable. ⌘Z undoes project edits only, never a layout change
  (the Layout menu has Undo layout change for those).
- The log is append-only; undo never destroys history. Every undo, redo and restore is an op group of its own, saved
  like any edit and linked to the group it undid, redid or restored to. A new edit after an undo clears ⌘⇧Z's redo
  stack, but the undone work stays in History and can be restored.
- Restore to any earlier point in History is a new op group too, so it can be undone.
- An op group's time is strictly later than every earlier group's in its file (6.24, `stepTime` in
  src/core/ops/ops.ts): two steps never share a time, so "trashed at the same time by the same person" means one
  step. Never treat equal times from anywhere else as one step.
- Each op commits to SQLite in a transaction right away. There is no Save button. The status bar's Saved sign (6.5.4)
  shows the time of the last change that reached the file and of the newest backup, from events the app already
  has: no timer, no polling.
- Going back in time, one model ("snapshot" is not a term here):
  - History is the op log, inside the .sbd, kept for the life of the project. Undo, the History panel and
    notifications read it. Nothing is ever deleted from it; only Empty Trash removes trashed records' data.
  - Named versions are named points in History, inside the .sbd, kept until deleted. Open version copies the project,
    restores the copy to that point and opens it as a separate project.
  - Backups are copies outside the .sbd (see above), for a lost or damaged file: APFS clones on a Mac, full copies
    elsewhere. A clone shares the project's unchanged blocks on disk, so it covers a damaged or wrongly edited file,
    not a failing drive.

## Tool rules
- Storyboard: keyboard-first; "/" menu inserts frame, scene, note, location; drag to reorder; auto shot numbers.
- Video: play proxies, never originals. Comma and period step frames; I and O set in and out.
  - Crop, then grab a still or a short clip straight into a frame.
  - Proxies are H.264 from the hardware encoder (VideoToolbox on Mac, Media Foundation on Windows).
- Bird's-eye view (Phase 6; docs/PHASE6_DECISIONS.md, Kevin, Nov 13): top-down plan in real units. The file is
  always metres; the screen shows metres or feet by this computer's region (a Settings override), and lengths can be
  typed as "3.5m", "12ft" or 12' 6".
  - Items: walls, doors, windows, set pieces, cast marks and paths, cameras, lights, flags, diffusion. Each is a
    `plan_item` record under its `plan`, every change an op.
  - Three levels, each drawn once and shown live, never copied; an item's level is the `plan` it sits in:
    - The room (walls, doors, windows, set pieces, the underlay and its scale, north): a `plan` of kind `room` that
      scenes point to (`room_id`). A scene starts from a new room or one already drawn (its location's first); "Make
      a separate copy" gives a scene its own version.
    - Blocking (cast marks and paths): a `plan` of kind `blocking` under the scene, shown in each of its setups.
    - Cameras, lights, grip, sound and production items: a `plan` of kind `setup` under its setup. A new setup
      starts empty or from another setup's state, copied.
    - Anything can also be placed in one setup only (a cheated mark, an extra set piece).
    - Built in 6.2a: src/core/model/plan.ts (the readers; `scene.room_id` has one), src/core/model/length.ts, the
      plan host in src/features/birdseye/plan (1 canvas unit = 1 cm, converted only in planScale.ts; a wall is a
      rotated rectangle that snaps by its middle line's ends), the Plan and Selection tiles. The canvas core's
      scale, host tools and point-to-point runs (src/ui/canvas: scale.ts, pathRun.ts) are optional props: a board
      passes none and must behave exactly as before.
    - Built in 6.2b to 6.4: doors and windows sit in a wall (src/core/model/openings.ts); shared rooms and copies
      (planRooms.ts); the Library places the kit's icons, drawn as vectors from a generated table (scripts/
      planIconBoxes.ts writes iconBoxes.ts; never rasters); cameras (planCamera.ts, cameraLinks.ts: a frame is on
      one camera only), the Frames tile, the lens check (src/core/checks/planLens.ts). A deferred write (a wall run,
      a Library drop) carries the project it began in and writes nothing into another.
    - Built in 6.5 to 6.11: lights, flags and diffusion (planLight.ts), the legend (planLegend.ts), north and the
      sun (sunPath.ts, planSun.ts: the location's own zone only), marks and moves (planBlocking.ts: a mark's `order`
      numbers it, never its drawing order), layers (planLayers.ts: this computer's settings, never the project),
      underlay and measure, plans on paper (src/features/export/planPages.ts, planRender.tsx: to a round scale, every
      layer printed), and the 300-item performance test (e2e/perf.spec.ts, SB_PERF=1).
    - Built in 6.17 to 6.21 (Kevin, Nov 14 and 15): walls stop cones and beams (src/core/model/planSightlines.ts; a
      Stop at walls switch per camera and light, `stop_at_walls` stored only when false), and the cut follows a drag,
      a turn and a resize live, made by the drop's own function (liveSights.ts through the canvas core's optional
      `liveItems`); an icon with a real footprint is drawn as an outline at true size, a symbol at its own size;
      a department's print shows the room (walls, doors and windows in full), the set pieces, the cameras with their
      cones and the cast marks dimmed, and that department's items in full (set pieces in full on art's); the watermark on a plan sits inside the plan box
      (src/features/export/planStamp.ts), never over the legend or the title. The canvas keeps an item's drawing
      while its `draw` function is the same: a host hands a new `draw` whenever what it shows changes. Readers that
      tiles call on every edit read an index kept per records object (src/core/model/recordIndex.ts), never a scan. A
      reader that depends on only some records keeps its result by a token of those records (`unchangedToken`,
      6.26; the sun's list of record types is `SUN_TYPES` in sunSources.ts and a new reader's type joins it), and
      chrome that an edit doesn't concern doesn't redraw: src/features/birdseye/plan/editCost.test.ts counts the
      work one edit causes and fails when a per-edit reader appears.
  - The tools of a plan and of a board are one vertical strip of icons at the canvas's top-left (6.5.2,
    src/ui/canvas/ToolStrip.tsx; one SVG file per tool in src/ui/canvas/toolIcons, replaceable one by one). A host
    passes the strip's width as the canvas core's optional left inset, so nothing is fitted under it.
  - Trackpad mode (6.5.3; on by default on a Mac, off elsewhere; this computer's, never a preset's): on, two
    fingers pan and a pinch zooms; off, the wheel zooms at the pointer, Ctrl + wheel scrolls up and down, Shift +
    wheel sideways. A pinch zooms in both. One function decides (src/ui/canvas/wheel.ts), for plans and boards.
  - Setups are numbered within the scene (Setup 1, 2, 3), never lettered: shot numbers use the letters (12A). The
    number comes from the order, never stored. Built in 6.0: src/core/model/setup.ts (`frameSetupId` is the one
    reader: a setup in another scene, in the Trash or gone reads as none), the Setups tile
    (src/features/birdseye), the frame menu and the Inspector's Setup row. A tile new to a built-in workspace is
    added once to a saved layout (`TILES_ADDED` in src/app/shell/docking/layoutStore.ts). Lists reorder by pointer
    events, never HTML5 drag and drop (it is off in the Windows app while file drop is on).
  - Camera bodies and lenses are `gear_item` records: a body has its recording mode's sensor width and height in mm
    (a short table from the makers' spec pages; phones use 36 × 24 mm, "Focal lengths as full-frame equivalents"); a
    lens has its focal range and squeeze.
  - Camera field of view = 2 * atan(width / (2 * focal_length)), where width is what the project's frame sees, not
    the whole sensor: the mode's area after de-squeeze (sensor_width × squeeze, by sensor_height), with the project's
    `aspect_ratio` fitted inside. An anamorphic lens on its side: the squeeze turns with the camera (Kevin, Nov 14),
    so "On its side" de-squeezes first, then turns the de-squeezed area; on a 35.6 × 20.0 mm mode with a 2× lens
    and a 2.39:1 frame, 50 mm on its side sees 20.0 mm of width, 22.6°. One
    function: src/core/model/fieldOfView.ts (6.1). Bodies, lenses and a frame's lens (`lens_id`; one reader,
    `frameLens`): src/core/model/cameraGear.ts; the sensor table: sensorModes.ts, each entry with its source.
    A camera reads its lens live from its frame, never a copy.
  - A light carries its watts (from its gear item, or typed); the legend totals the setup's watts. A height that's
    set shows as a small label by its item and in the legend.
  - North is one per room. The sun path draws the real sun for the frames' location and shoot day (SunCalc, the
    location's time zone); with no location, day or north it says what's missing and draws nothing.
    Quick sun (6.5.5): a sun path can hold its own coordinates and date for a setup with no location or shoot day;
    the setup's win where one frame gives both, a setup half is never paired with another frame's half, and the
    item says which it uses (one reader: src/core/model/sunSources.ts, what `get_plan` will return). Coordinates
    are typed or pasted in any form Google Maps copies (src/core/model/coordinates.ts), on a sun path and on a
    location (no address search, no request). A compass at the plan's top right shows north and the sun: chrome,
    never printed, never stored.
    Scout photos (6.27, Kevin Nov 16 and 17): a location's photo keeps its EXIF date, time and GPS (read in Rust,
    src-tauri/src/exif.rs, which checks every block itself before the library reads it; a HEIC's block is found by
    heic.rs's own box reader, its Exif item through iinf and iloc, no library code copied: 6.27y; a refused photo,
    or a HEIC whose boxes can't be followed, still imports and the status line says so); one photo can be the
    location's light reference. Every picture the
    page encodes is cleaned in `canvasBlob` (6.27b, src/core/media/cleanPicture.ts): kept by a list, never removed by
    one, the colour profile at most 64 KiB as stored; Rust's door (picture_door.rs, sbd.rs) and the in-page build
    refuse anything else, both readers tested against one shared list of statements; an import leaves out a stored
    file whose bytes don't match its hash and says where. With a setup's
    "light reference" switch on (`at_photo`), the sun is drawn wholly from the photo, with or without a shoot
    day: its date and time, its own GPS or else its location's place, and the zone of the place used (the
    location's at its own pin); the mark and the Selection tile say which place.
    Sun through the windows (6.5.6, src/core/model/windowSun.ts): for a window in an outside wall, its facing and
    the hours direct sun can come through on that date, always with "Buildings and trees outside aren't known";
    a rollup, never stored. Heights for the 3D set (planHeights.ts), optional, in metres: a room's ceiling, a
    window's sill and top (its height is top − sill when both are set), a door's height.
  - Layers per department: camera (DP), lighting (gaffer), grip, art, cast blocking. A focus view, not access control.
  - A plan never follows the app's theme, as boards: it is paper and ink, or the Dark view (Kevin, Nov 16, 6.5.1):
    a toggle on the canvas, remembered on this computer, never in the project. PDFs, PNGs and prints stay on paper.
  - Export: PDF and PNG per setup, and two packets, each one PDF: a scene (a page per setup) and a shoot day (every
    setup with a frame that day, in the day's order). Paper by region, as call sheets.
- Department status: per frame, Priority, Seen (automatic), Working on it and Done for each department; Approved per
  scene (3.6b), only by the director or the DP, showing "Changed since approval" once what that department touches
  (3.15: picture, sketch, action, dialogue, shot size, lens and movement for every department; its own notes and
  ticks for it alone; 3.18: T-stop, support and height for camera and grip-electric, the scene's characters for every
  department) in the scene changes. An approval current before an upgrade stays current after it: neither a format
  upgrade nor a change to this rule may show "Changed since approval" (Kevin, Nov 9). Each scene heading on the board shows how many departments are approved
  and a dot with "changed" when any changed since (3.16). A department's name in the Inspector opens its workspace
  (3.6a). Perspective views (3.6c): the director, the DP and anyone with Full view (a switch per person in Cast and crew) see every department first;
  everyone else sees their own, the rest folded under Rest of crew. A focus view, not access control.
- Shoot days (3.7): the Shoot days tile in Production. A day has a date, call and wrap; "Need to shoot" frames go into
  at most one day (`shoot_day_id`), a scene at a time or one by one; totals (frames, setups, hours at the project's
  minutes per setup) are worked out, and a day's number comes from its date. Each day has a Confirmed toggle per
  person (3.8), shown in the Calendar's schedule as "1 of 3 confirmed".
- Gear (3.9a): the Gear tile in Production is the project's catalogue (`gear_item`: name, department, quantity, owned
  or rented and from whom, day rate in the project's `currency`). A shoot day's gear list and a frame's gear pick from
  it (`gear_ids`, 3.9b); the first check in src/core/checks finds a frame needing gear its day's list lacks.
- Assets (3.11): the Assets tile keeps PDFs (inside the .sbd, at most 50 MB, bytes in `media_files`) and links on
  the project, a scene, a frame, a location or a person, as `media` records of kind `pdf` or `link`. Open (3.12: a
  PDF as a read-only copy in the PDF reader, a link in the browser), Save a copy, Copy link.
- Call sheets: generated per shoot_day from linked records, with editable notes; PDF and web. Built in 4.1: the Call
  sheet tile in Production (src/core/model/callsheet.ts), a `callsheet` record under its day holding only its notes,
  never their text in History. Built in 4.2: who's on a day is the day's `people_ids` (a day without it, from before
  4.2, means everyone), calls and cast times on the `callsheet` record, and a person's `contact_on_sheet`. Built in
  4.3: sun times per location (src/core/model/sunTimes.ts), in the location's `time_zone` or the zone tzf-rs finds.
  Built in 4.4: the forecast per location (src-tauri/src/weather.rs, src/features/callsheets/forecast.ts), cached in
  `lookups` and in memory, renewed with If-Modified-Since; Settings → App, Weather units. Built in 4.5: Find nearest
  hospital (src-tauri/src/hospital.rs, sharing geocode.rs's queue), a safety box per location, the emergency number
  from src/core/model/emergencyNumbers.ts by the location's `country_code`. Built in 4.6: Export PDF… on the Call sheet
  tile (src/features/callsheets/callSheetPdf.ts), Paper by region or chosen, Settings → App, Directions open in.
  Built in 4.7: Issue keeps the PDF as a `media` record under the `callsheet`, locks the day's scenes in the same op
  group, and compares later sheets through a fingerprint recipe frozen per version (src/features/callsheets/
  fingerprint.ts: a new recipe is a new version; never edit an old one). Built in 4.8: `callSheetChecks` in
  src/core/checks (location details, departments, HMU, golden hour, rain), cached per records, saying which checks it
  skipped without a zone or forecast; a strip on the sheet, a count in Shoot days, an ask before issuing.
  Built in 4.9: the location map (src/features/locations/LocationMap.tsx), tiles through src-tauri/src/tiles.rs
  (cache in the app's cache folder, 200 MB, at most 2 requests, only the tiles in view via src/app/tileQueue.ts), the
  pin dragged or moved from the keyboard (`map_moved`), one's own tile server in Settings → Online services (asked
  natively by Rust, no key in the address).
  Built in 4.10: the map on the call sheet, on screen (read-only) and in the PDF, composed from the tiles into one
  image per location (src/features/callsheets/composeMap.ts, gatherSheetMaps.ts), with its credit.
  Built in 4.11 (Kevin, Nov 10): the sheet lists only Need-to-shoot frames (`sheetFrames`); the Calendar keeps all.
  Built in 4.12: the header prints the attached company's name and logo (the logo redrawn in sRGB for the PDF).
  Built in 4.13: each emergency number is an emergency line or ambulance only, labelled so; every entry names its
  official source in src/core/model/emergencyNumbers.ts.
  - Include call times, scenes, cast with character and HMU times, crew by department, locations with map and parking,
    nearest hospital, weather, sunrise and sunset, golden hour, gear and notes.
  - Answered Nov 9 (docs/PHASE4_DECISIONS.md): live while drafting; Issue keeps the PDF as sent and locks the day's
    shot numbers in the same step, then "Changed since issued" (a new forecast doesn't count); each issued PDF prints
    its version and issue time, "Revised" from version 2 (in Spanish "Emitir", "Emitida" and "Actualizada", never
    "Revisada", which reads as "checked": Kevin, Nov 11). Calls are overrides of the day's crew call per department
    and per person; cast call, HMU ready and on set. Only the people on the day ("Add everyone" for a small crew);
    phone and email print only where the person's record allows it (on by default for crew, off for cast). Times in
    the location's time zone, editable on the location. Sun: golden hour from 6° above to 4° below the horizon, blue
    hour 4° to 6° below. Weather units by region (°F and mph in the US, °C and km/h elsewhere), a Settings override;
    the sheet says when the forecast was fetched. Paper by region (Letter or A4), a choice in Export. The safety box
    prints the location's country's emergency number from an editable table in the code.
  - The map on paper: address, coordinates, link and QR (4.6), then a map image from the tile cache with its credit
    (4.10). The QR and Copy map link give directions in the app chosen in Settings: Google Maps (default), Apple Maps
    or OpenStreetMap. A link only; the app never contacts Google.
- Location map (4.9): drawn with react-konva from tiles fetched through Rust; the pin can be dragged to where the crew
  should go (an entrance, a basecamp), which saves the location's place.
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
  - Shot and scene cards are live, never copies. Video is a card with a still that opens the Player.
  - Fonts: the bundled ones plus this computer's (font-kit). A missing font shows its fallback and says which; a PDF
    never embeds a font whose `fsType` bits forbid it: the fallback is used and the export says so.
    The bundled families print at every weight from the static files their publishers ship (OFL; Kevin, Nov 11;
    src/features/export/fonts, each listed with its source and SHA-256); one is generated with fonttools only if a
    weight isn't published.
- Cloud links: one shared link per project; list, download and relink media.
- Missing media: flag it clearly and offer relink. Device-wide file search is a later phase.
- Script import: Fountain, Final Draft (.fdx) and PDF.
  - Parse scene headings by rule, not AI; create scene, location and character records.
  - AI breakdown (props, wardrobe, vehicles, stunts, VFX) arrives only as suggestions.
  - A revised script (7.11, Dec 7; src/features/script/revision.ts): importing into a project that keeps a script
    shows "N changed, N new, N dropped" first, then writes them as suggestions (`source: app`, `scope:
    script_revision`, never from a change file) in one op group with the new kept script; only what the script itself
    changed since the kept one, on scenes that are the script's (docs/SBD_FORMAT.md, 7.11; a revision's update claims
    its scene only while the scene keeps the number it saw, `data.at`, Dec 8). A dropped scene is a
    suggested trash; History restores the board as it was in one step.
- 3D set (Phase 10): react-three-fiber blockout built from the bird's-eye plan; look through any camera.
  - Export glTF (.glb) with cameras and KHR_lights_punctual lights.
  - Open in Blender: run the user's installed Blender in the background with a bundled Python script.
  - Never bundle Blender. Ship a Storiiboard application template with a simplified layout.
- Trash (Phase 1): trashed frames, shots, scenes, notes and media, filtered by scene and type; restore with one
  click; "Empty Trash" asks to confirm, then deletes for good.
- History (Phase 1, project menu): every step, undos and redos included, and every change to an item (field, before
  and after, who, when). Restore the project from any point, or an old value; either is a new op group. Name a version
  from here.
- Notifications (Phase 3): the History feed plus suggestions and comments: what changed, who, when, with a link to
  the item. Read and unread state per user, stored in the .sbd; marking an item read is not an op. Built in 3.10: the
  reader is This is me, else `local`; steps you made count as read; the status bar's count opens the tile.
  - Unread count; filters for all, unread and the current scene; Mark all read. Filtered to one item, it is that
    item's history.
- Calendar (Phase 3): month and week views of shoot days and availability, plus a shoot schedule list. The week
  starts as this computer's region says, in every language, or as Settings → App sets it (3.17). Picking a day
  narrows the list; each day shows its scenes, its location's status and how many crew have confirmed.
- Calendar, Notifications and Trash are tiles any workspace can open. Calendar is in the Production workspace's default
  layout; Notifications and Trash are in none. Project checks (7.4, src/features/checks) runs every check over the whole
  project from one function (`allChecks`, src/core/checks), in Production's default layout; Suggestions (7.2) is in none.
- Navigation (D3): left sidebar with the project switcher, then Storyboard (its scenes inline, "SC 04  Scene Name",
  and "+ Add Scene"), Assets, Team, Setup (the bird's-eye view), Production (schedule, calendar, call sheets,
  locations, gear, cast and crew), Moodboard. Each section is a workspace. Below the sections, Departments: the
  department workspaces the person has opened (3.6a), in call-sheet order; Delete takes one off. Then Your
  workspaces: the person's own (3.6d), saved from the Layout menu and renamed, duplicated or deleted in Manage
  workspaces…; kept in this computer's settings, never in a project. At its foot: the web
  version (Phase 9), Hide sidebar, a Settings gear (Settings is an in-app window, not a section) and the person's
  local profile.
  - Project menu, top right: History, Watermark Settings, Export Project, Import changes… (7.1), Department copy… (D.1),
    Archive Project.
  - Switching projects opens the other .sbd in place, without reloading the window.
- Project themes (Phase 1): colours come from the project's logo or key image, worked out on the device.
  - The accent is the most saturated usable colour, adjusted only as far as AA needs. Backgrounds come from 12
    curated hue families, light and dark, so no theme can be unreadable.
  - The theme's tokens are stored in the project record; a project without an image uses the default theme.
  - Run every generated theme through the axe checks, light and dark.
  - The image's accents are read in a Web Worker; when the worker can't start, dies, reports an error or takes too
    long, the page reads them itself, and a person sees an error only when the page fails too (6.27r, Kevin, Nov 20).
    No code calls `new OffscreenCanvas` directly: `makeCanvas` (src/core/media/makeCanvas.ts, re-exported by
    canvas.ts) falls back to a `<canvas>` where there is none (macOS 13.0 to 13.2).
- Export (Phase 1): src/features/export is a registry; a format is one file plus one line. Per scene or whole
  project. Exports skip the Trash, and files go to disk through src/core/storage.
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

## Network rules
- Every request goes through src-tauri/src/net.rs (Kevin, Nov 9), only to hosts on its fixed list in the code, over
  HTTPS, with a generic app name in the User-Agent, never a person's name or email. A new host is added there with
  the rule it follows. Dependencies are pinned to a release at least two weeks old.
- Service switch (4.0, Kevin, Nov 9): a small JSON file in this repo, read through net.rs at most once a day and only
  just before an online service is used. It can turn a service off (with a message where the service is used) or move
  it to another server already on the code's list; it can never add a host. Unreadable: the last copy, then the
  defaults in code. Settings lists every online service the app may contact, what for and when; the README tells
  service operators what each is used for and to reach us through GitHub issues. Tests use a fixture, never GitHub.
  Built in 4.0: src-tauri/src/services.rs (a new service is one line in its `REGISTRY`, its host in net.rs and its
  words in src/app/servicesStatus.ts), Settings → Online services.
- Weather (Kevin, Nov 9): MET Norway's Locationforecast (api.met.no), free for any use, paid shoots included; credit
  "Data from MET Norway" (CC BY 4.0) on call sheets; coordinates cut to 4 decimals; never asked again before the
  answer's `Expires`; only when a call sheet is opened or refreshed. Not Open-Meteo (its free API is non-commercial).
- Map tiles (Kevin, Nov 9): OpenStreetMap's tile policy (tile.openstreetmap.org): the app's User-Agent, the credit
  always visible, cache headers honored (7 days when there are none), only the tiles being viewed, never a download
  for offline. A tile provider of one's own, set in Settings, adds that one host, and Settings says so where it's set.
- Nearest hospital (Kevin, Nov 9): Nominatim, only when the person presses Find, or typed by hand; never Google
  Places. Hospitals OSM marks with an emergency department first; the rest with a note to check for a 24-hour
  emergency room.
- Geocoding: Nominatim only when the user presses Search; at most 1 request per second;
  app name in the User-Agent; cache results in the .sbd; never autocomplete. Built in 3.4: Search address in the
  Locations tile (src-tauri/src/geocode.rs), cached in `lookups`; tests read a recorded answer, never the service.
- Google Maps only with the user's own key from Settings. A directions link that opens Google Maps (4.6) isn't a
  request: the app itself never contacts Google.
- Dropbox: a public folder link with dl=1 downloads as one zip.
- Google Drive: "anyone with the link" folders through the Drive API with a project API key.
- Cache every lookup in the .sbd with a fetched_at timestamp.
- Everything except lookups, cloud links and publishing works offline.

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
  docs/SBD_FORMAT.md). "One complete copy" is Kevin's and not built.
- D.8 (merged Dec 13): `list_shots` gives each shot its departments' notes through the shared filter; a department the
  assistant may not read keeps its notes out of every answer (docs/MCP.md).

## Web companion
- Read-only views: call sheets, compressed storyboard (images only, no video, no tools), latest bird's-eye plans.
- Interactive: comments, suggestions, availability (whole dates only, no hours).
- Main navigation includes Calendar, Notifications and Trash.
  - Cast and crew see only their own days and updates.
  - Team members with Trash access see the full Trash. A restore from the web is a suggestion for the desktop.
- The desktop app publishes a review copy: compressed, read-only, in the project's theme. The web never edits the .sbd.
- Team members with reviewer access can suggest deleting a shot or scene; it shows grayed out until decided.
- Suggestions and comments come back to the desktop as a change file the producer downloads and imports.
- Access by per-person invite link (magic link). The one exception is an optional view-only link per project: off by
  default; storyboard and bird's-eye plans only; never call sheets or contact details; no suggestions or comments; it
  expires with the review copy.
- Contact details are visible only to people on that call sheet.
- Supabase row-level security on every table, with tests for each policy.
- Company workspaces: roles owner, approver (CEO, marketing), creator, crew, editor, cast, client.
- Published review copies expire 30 days after the last shoot day by default.

## MCP server
- Transports: stdio for Claude Desktop and Claude Code; local HTTP bound to 127.0.0.1 with an Origin check and a token.
- Read tools: project summary, scenes, shots, schedule, call sheets, people, gear, locations, plans, suggestions.
- Read tools leave out trashed records unless the call asks for them.
- Write tools only create suggestions. A person approves them in the app.
- The check tool runs src/core/checks and returns findings.
- The script tool reads an imported script and proposes scenes and a breakdown as suggestions.
- Checks:
  - Cast called on a day they marked unavailable.
  - A shot needs gear that is not on that day's list.
  - Golden-hour shot scheduled at midday; exterior on a day with rain forecast.
  - Location missing address, contact or parking note.
  - Department missing from a call sheet that needs it (for example, sound on dialogue scenes).
  - HMU time too short before a cast member's call.
  - Storyboard lens differs from the camera lens in the bird's-eye plan.
- Never send project data anywhere except the client that called the server.
- Built (7.5, 7.6; Nov 21): `mcp/`, a Node program (22.16 or later) with its own package.json, the only place the MCP SDK
  and zod live; the app's build, tests and lint never need it. It opens the project read-only (no lock, no journal, a
  WAL file refused) and writes only one new change file per propose call into `<Project> Suggestions/`. What the
  assistant is given goes through one table (src/core/model/assistantView.ts: every prop of every record type, given
  or left out; stored contact fields and coordinates only when the project's own switch, "Let the assistant read
  contact details", is on: it asks first and names what is sent, Kevin, Dec 7), a free-text scrub, and a last guard
  on typed text. Local HTTP built (7.10, Dec 7; mcp/src/http.ts): off until switched on in Settings → AI assistant,
  this computer's, a token shown once whose SHA-256 alone Rust writes (src-tauri/src/mcp_http.rs), 127.0.0.1 only,
  the switch read again on every request; the app never starts the server. No
  answer, refusal, count, listing or timing may depend on comparing what the assistant sent with a value it can't see.
  docs/MCP.md has the tools and what each returns or writes; Settings → AI assistant lists them from one list.
- Optional in-app chat uses the user's own key (Anthropic, OpenAI, Gemini, OpenRouter) from the OS keychain.

## Security and privacy
- No secrets in code or the repo. User keys live in the OS keychain.
- Call sheets hold phone numbers and addresses: treat them as private data.
- Never log personal data.
- Opening outside the app (Kevin, Nov 9): only http and https links, and files the app wrote itself (a PDF goes to a
  read-only temp copy first), through src-tauri/src/open.rs. The page has no opener permission; never open anything
  else, executables above all.
  - Show in Finder / Show in Explorer (Kevin, Nov 11): the one other thing, through the opener's reveal only. It shows
    a board picture's recorded original in its folder, selected; it never opens the file, and only when the file
    exists. Rust finds the path from the picture's own record in the open .sbd (src-tauri/src/open.rs, built in 5.9:
    not in the Trash, a picture's file name, checked by metadata alone so nothing is read or downloaded); the page
    never names one.
  - Show backups: the project's own backups folder, through open.rs (6.15, B5).

## Code style
- TypeScript strict; no `any`.
- Small components, one feature per folder.
- Name things with the film terms users already know.
- Every word people see (screens, notices, dialogs, PDF and CSV exports) comes from the translation files in
  src/core/i18n/locales through `t()` or `tn()`. Stored values never change with the language, nor do the file names
  other tools rely on (backups, `SC004_4A.png` frames, opened copies); export names and the PDF's words follow it.
- Comment the why, not the what. People will fork this code.
- Accessible: everything keyboard reachable, labels on icon buttons, AA contrast.

## Design
- Full rules: [design/DESIGN.md](design/DESIGN.md); values: design/tokens. Build from src/ui components and the semantic token classes (bg-surface, text-text-muted…); no hex values or --sb-* names in components.
- Feel: a technical film poster printed on paper. Boxed tiles, 1.5px rules, 10px uppercase mono labels, gauges, bold type.
- Light: paper #EEE9DF with grain, oatmeal #C9C1B1 for wells and selected rows, ink #16150F, muted #5E5A52.
- Dark (data-theme="dark" on <html>): abyssal #1B2632, panels #2C3B4D, paper text, muted #A9B2BC; tile outlines #0E151C; the top bar keeps paper outlines.
- The accent (#DF5E27 in the default theme) only for: active workspace (the active sidebar section), selected frame, playhead, primary buttons, active scene marker. Never a large fill. Text on the accent is ink.
- The logo uses Signal Orange #E0612B, a fixed brand token, never the accent.
- Project themes (Phase 1) swap colour tokens only: the accent changes and backgrounds tint. The logo, warning, golden hour and department colours never change.
- Truffle #A35139 for warnings (paper text); Burning Flame #FFB162 for golden hour (ink text).
- Department colours are tags, never state. Selection is an ink fill. Shot status is a shape: Have ■, Need to shoot □, Source ◩.
- Inter Tight for UI; JetBrains Mono for every technical value (lens mm, T-stop, shot and scene numbers, times, timecode).
- No radius and no shadow inside the app. Tiles: 26px title bar, 8px gaps; 44px top bar, 248px sidebar, 24px status bar.
- The S mark stands alone, never with the wordmark; solid S at 32px and below; never recolour the dots.
- AA: muted text never sits on oatmeal; focus rings are ink, never orange (on an ink fill use text-inverse, on orange use accent-contrast); orange marks always pair with a second cue.
- Fonts are bundled in src/ui/fonts; never load fonts from Google or any CDN.

## Workflow
- Start each phase in plan mode and wait for Kevin's approval.
- One PR per milestone, small enough to review in 15 minutes.
- Every PR adds or updates tests for the flow it touches.
- Before saying done: `npm run lint && npm test && npm run e2e` (local end-to-end runs use 4 workers, so other projects still run beside them: playwright.config.ts, Kevin, Nov 17). On Windows, run the end-to-end tests with
  `--project=chromium` (WebView2's engine): Playwright's Windows WebKit lacks OffscreenCanvas, which Safari has, so
  WebKit runs on a Mac.
- Ask before adding a dependency or changing the .sbd schema or the MCP tools.
- Update the status in docs/PLAN.md at the end of each PR.
- A doc says a thing is built only once it is merged (Kevin, Dec 8): never ahead of the merge.
- Vitest runs through `npm test` or `npm run test:unit -- <paths>`, never `npx vitest` (Dec 8): started from a path
  with a lowercase drive (`c:\…`), Vitest on Windows loads its runner twice and every file fails; scripts/vitest.mjs
  starts it with an uppercase drive.
- Who does what (Kevin, Nov 9; models Nov 13): the main session plans each milestone, writes the briefs, diagnoses
  what a builder can't fix, judges review findings, does all of git (commits, PRs, merges), runs the CI checkpoints,
  keeps CLAUDE.md, PLAN.md and HANDOFF.md and writes Kevin's reports. The builder (.claude/agents/builder.md) writes
  the code and its tests from a brief; the reviewer (.claude/agents/reviewer.md) reviews, read-only.
  - Models (Kevin, Nov 13 and 20): the main session runs on the model Kevin starts it with (Opus 5.5 for now); the
    builder on claude-opus-5-5 at effort medium; the reviewer on claude-opus-5-5 at effort high. The agents' models and
    effort are set in their files; start them without a model. Agent files are read when a chat starts, so a change to
    one takes effect in the next chat.
  - The main session costs the most per token, so it writes no long code itself and keeps its own reading small:
    fixes from a review go back to a builder, and a brief still carries everything a builder needs.
  - The first builder run in a new chat is the model check: its transcript must record the model builder.md names
    (claude-opus-5-5). If it doesn't, stop and tell Kevin.
  - A builder starts with none of the main session's context, so every brief is complete: the goal, the decisions
    that apply, the files, the tests to add, the checks to run and what not to touch. A big milestone is several
    briefs. One builder at a time, in this checkout, never two in parallel.
- Every report lists the name of every test that failed, flaky ones included (3.19, Kevin Nov 9): `npm run
  failed-tests` reads the last local run's reports (test-results/unit.json, test-results/e2e.json); CI keeps them as
  artifacts (unit-test-report, e2e-test-report-linux and -macos) and lists them in the log. Each run rewrites its
  report, so list them right after the full run, before any rerun; a red `npm test` with nothing listed is an error
  outside every test file (in the log). If the Player's grab-a-still test fails again, its cause is found before
  going on.
- Screenshot baselines (Kevin, Nov 9): a change regenerates every baseline it touches (all systems, both engines) on
  its PR's branch and pushes, with a PR comment on what changed; Kevin compares old and new in Files changed and says
  merge.

## Safety (Kevin, Nov 4; builder Nov 9)
- Reviewers and every other subagent are read-only: they read and report; they never delete, move or install
  anything. The builder is the one exception: it edits and writes files in this checkout and runs checks, installs
  only what its brief names, touches CI or .claude only when the brief says so, and never commits, pushes or merges.
  The main session runs any test or probe a reviewer asks for.
- Never delete anything outside this repo's own build output: node_modules, dist, src-tauri/target, test-results,
  playwright-report. Anything else that should go, Kevin deletes.
- No git worktrees or directory junctions: removing a worktree once deleted a real node_modules through a junction.
- Existing tests (Kevin, Nov 14): a builder never weakens, skips or deletes an existing test or assertion to get its
  work through: it stops and reports. The reviewer treats any changed or removed assertion in an existing test as a
  finding, unless the brief asked for it, so the reviewer is given the brief with the diff.
- Tools (Kevin, Nov 14): a builder runs only tools already in the repo's dependencies: nothing fetched through npx.
- Builders' logs and probes go in test-results/, never the repo root or e2e/ (Kevin, Nov 14).
- The public repo (Kevin, Nov 16) holds only what is needed to build and test the app, and stays public until the
  app is fully built.
  - Plans and decision sheets for features not yet built live in `private/` (git-ignored); a plan moves into docs/
    when its feature is built. Documents already public stay where they are; history is never rewritten.
  - Never a LICENSE file from an open-source template. Never a description, topics, a website link, GitHub Pages or
    releases on this repo, and nothing that links to it from outside.
  - Never commit a user name or a path with one (Kevin, Nov 18): briefs say "the repo folder", tests use made-up
    paths (`C:/Users/robin/…`).
  - New tests, fixtures and code comments use made-up project names (Harbor Lights), never one of Kevin's (Dec 7
    night).
  - What Kevin must open, check or delete himself (Dec 7) gets its exact full path in chat and in his private notes
    and reports, in a code block; committed files, PRs and comments keep paths from the repo's root.
  - Never commit Kevin's email address, a password, a key or a real person's contact details. Fixtures use made-up
    people.
  - A checkpoint runs only when Kevin asks for one by name.

## Guard hooks (Dec 12)
- Five PreToolUse hooks (.claude/settings.json) read every Bash and PowerShell call: tripwires against mistakes, not a
  wall (a command inside a script file gets past them). Each fails closed: what it can't read is refused (exit 2).
- scripts/hooks/staging.ts: `git add -A`, `.`, `-u` with no path, `--force`; `git commit -a`; and (Dec 12, second
  round) any path under private/, .claude/settings.local.json or a `.env` file, in every spelling its tests list
  (.gitignore is the backstop). Everyone. Known gaps, on purpose: git named by a variable or full path, and push
  settings in the global or system git config; GitHub's ruleset on v2 and main is the wall, the hooks a tripwire.
- scripts/hooks/subagent.ts: a subagent's git is reads only (status, diff, log…), no gh, no baseline regeneration.
- scripts/hooks/deletes.ts: deletes, links, `git clean`/`restore`/`reset --hard` and the like, moves out of the repo;
  and GitHub's side: a push that deletes, forces (`-f`, `--force-with-lease`, `+ref`), mirrors, prunes or pushes all,
  a push to v2 or main (a bare push reads `.git/HEAD`), any gh `delete…`, `gh api -X DELETE`, `gh pr merge|close -d`,
  `gh pr merge --admin`, `gh repo edit|archive|rename`. A push of v2 to a checkpoint branch passes.
- scripts/hooks/installs.ts: npx of a tool not in node_modules/.bin, `npx vitest`, downloads run as scripts, installs
  without an exact version; npm, pnpm and yarn update, upgrade and audit fix; `cargo update` unless it names one crate
  with `--precise <exact version>`. scripts/hooks/merge.ts: a subagent's merge, push or rebase. The shared reader:
  shell.ts.
- Settings files (.claude/settings.json included) can't be written by a session while
  `blockWritesOutsideWorkingDirectories` is on: a change to them goes to Kevin as exact text.
- A hook that refuses something the work needs is never changed to get through: the exact command goes to Kevin.
