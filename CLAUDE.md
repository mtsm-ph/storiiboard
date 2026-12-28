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
- Network (Kevin, Nov 9): one HTTP client for every need, reqwest with rustls (ring, as Tauri's updater uses it), only
  in src-tauri/src/net.rs.
- PDFs: pdf-lib; QR codes: qrcode-generator. Sun times: SunCalc. A place's time zone: tzf-rs in Rust,
  offline (Kevin, Nov 10; src-tauri/src/timezone.rs). This computer's fonts for boards: font-kit in Rust (Kevin, Nov 10).
  A Word script's text: flate2 and quick-xml in Rust (Kevin, Dec 12; src-tauri/src/docx.rs). Maps: react-konva, tiles
  fetched through Rust and cached on disk. 3D (Phase 10): three.js through react-three-fiber.
- The app carries the built MCP server as one file and never starts it (Kevin, Dec 12), so its build needs mcp/'s
  packages: `npm ci --prefix mcp`, then `npm run build --prefix mcp`, before the first cargo command or `tauri dev`
  (`tauri build` runs the second itself; CI and the installers run both).
- Web companion: same React code, Supabase backend, Vercel hosting.
- CI (Kevin, Nov 4): every PR runs quick checks on Linux (lint, types, unit tests, Rust tests); a newer push cancels
  the outdated run. A checkpoint run (.github/workflows/checkpoint.yml) adds the end-to-end smoke set
  (e2e/smoke.spec.ts) on Linux, the whole end-to-end suite in WebKit on 3 Macs (shards; Dec 18) and in Chromium on
  Linux at one worker per core (`--workers=100%`, Kevin, Nov 18: 4 cores while the repo is public, 2 once private;
  if timeouts still show, the default, never a longer timeout), and the Mac and Windows installers, each listing what
  its bundle carries and then starting the app it just built in its launch check (below). A job red only because of
  GitHub's machine is rerun, never waved through, and the report says so; red twice for the same cause goes to Kevin.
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

## Rules by area (.claude/rules)
Each file below loads by itself when a file it covers is read. A new file, a file only searched or read through the
shell, or a plan made without opening one doesn't load it: read it yourself before planning, briefing, reviewing or
building in that area. A new line about one area goes in its rule file, never here (Kevin, Dec 14).
- photos.md: HEIC photos on Windows; scout photos, their EXIF and cleaning; the sun from a photo.
- network.md: services and every outside host: the service switch, weather, map tiles, geocoding, hospitals.
- testing.md: Vitest and Playwright set-up; end-to-end tests under the app's policy.
- ci.md: pinned actions.
- launch-check.md: the installers' self-check in the real webviews; which PRs may merge on a `checkpoint/launch-*` run
  (read it before any such merge).
- project-file.md: backups, synced folders, .sbdpack and .sbdchanges.
- presets.md: settings presets.
- history.md: History, versions, backups as one model ("snapshot" is not a term here); Trash; Notifications.
- storyboard.md: the storyboard.
- video.md: the Player, proxies, stills; cloud links; missing media.
- birdseye.md: the plan: rooms, setups, cameras, lights, sun, heights, export; the canvas's `draw` rule, readers that
  run per edit, `TILES_ADDED` for any new tile.
- canvas.md: the tool strip; trackpad mode.
- department-status.md: status per frame, approvals (they survive a format upgrade), perspective views.
- schedule.md: shoot days; Calendar; which tiles open where.
- gear-assets.md: the gear catalogue; Assets.
- callsheets.md: call sheets; the location map.
- moodboards.md: boards and decks, pictures on them, fonts.
- script.md: script import, breakdown, revised scripts.
- set-3d.md: 3D set (Phase 10).
- navigation.md: the sidebar, workspaces, the project menu.
- themes.md: project themes and the accent reader; `makeCanvas`, never `new OffscreenCanvas`.
- export.md: the export registry; the web page export, a trust boundary.
- suggestions.md: suggestions, change files, the review screen.
- departments-by-file.md: a department's copy, its changes, trust, updates, folders and sharing; the backup file store's
  sweep; what the assistant may read of a department.
- web.md: the web companion (Phase 9).
- mcp.md: the MCP server and what the assistant is given.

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

## Network rules
- Every request goes through src-tauri/src/net.rs (Kevin, Nov 9), only to hosts on its fixed list in the code, over
  HTTPS, with a generic app name in the User-Agent, never a person's name or email. A new host is added there with
  the rule it follows. Dependencies are pinned to a release at least two weeks old.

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
    - A file Assets keeps beside the project (Kevin, Dec 13; `reveal_beside`): the same reveal, by its record's id,
      only by a relative path inside its folder, no `..`, no link on the way checked just before it, only if it exists.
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
  artifacts (unit-test-report, e2e-test-report-linux and -macos-N) and lists them in the log. Each run rewrites its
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
  Any write through `gh api` is refused but seven (`GH_API_WRITES`): five POSTs, rerun a run, its failed jobs or a job,
  cancel a run, comment on a PR (Kevin, Dec 13); and, main session only, opening a PR against v2 and merging one as a
  merge commit at a full sha (Kevin, Dec 18). GraphQL is a read unless it holds a mutation or can't be read first.
- scripts/hooks/installs.ts: npx of a tool not in node_modules/.bin, `npx vitest`, downloads run as scripts, installs
  without an exact version; npm, pnpm and yarn update, upgrade and audit fix; `cargo update` unless it names one crate
  with `--precise <exact version>`. scripts/hooks/merge.ts: a subagent's merge, push or rebase. The shared reader:
  shell.ts.
- Settings files (.claude/settings.json included) can't be written by a session while
  `blockWritesOutsideWorkingDirectories` is on: a change to them goes to Kevin as exact text.
- A hook that refuses something the work needs is never changed to get through: the exact command goes to Kevin.

## Compact instructions (Kevin, Dec 18 and 19)
- Write the summary as bullet points, under 200 lines.
- A summary keeps:
  - the full path of Kevin's current note and the item in hand, with its next step;
  - the current branch and head;
  - every open PR and pushed branch with its state, and the PR-to-open list in order;
  - the checkpoint names used today and what each held;
  - runs still going, with their ids;
  - every failed or flaky test and every refused command so far;
  - the session's mistakes so far;
  - what waits for Kevin under Only Kevin, and the Decided-for-you items.
- After a compaction: read Kevin's note again, and the rule file of the area in hand before the next brief.
