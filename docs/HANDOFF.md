# Handoff

Written Nov 5, 2026, at a pause, so the work can go on from a cloud session that has only GitHub; updated Nov 9 at the Phase 3 gate (first updated Nov 6 after
2.3a, D1, D2 and 2.3b, all merged). Read `CLAUDE.md` first (the working rules), then `docs/PLAN.md` (scope, phases, status), then this file.
It replaces nothing in either; it says where the work stands and what comes next.

## Only Kevin (keep current; the same list ends every report)

What only Kevin can do or answer, one line each, with what it unblocks. Nothing a session, a review or CI can settle.
Kevin's Dec 8 night note settled D.3b to D.8's format additions, the tile accent's widths, GitHub's Mac shortage (a
line in the report, rerun up to three times) and `mcp/.away` (gone). Still his:

- **The `claude` on PATH:** still 2.1.302 (winget wouldn't upgrade it); `claude doctor` waits until it is 2.1.314 or
  later. The chat itself runs on the VS Code extension's version (2.1.348 on Dec 17).
- **Three old lines here hold a name the names check refuses** (in the two sections below): may a made-up name go in
  their place? Then both sections move to the archive and this file is about 95 lines.
- **Dec 17's readings he can overrule:** "the project's own folder" for showing a beside file is the folder the .sbd is
  in; a revoke keeps the computer's time, not History's, so with two clocks that disagree a step's "(this copy was
  revoked)" can be wrong or missing; an opened backup doesn't say a copy is "no longer trusted"; an undone PDF's or
  issued sheet's bytes stay for the life of the project; the stored files in `Backups/files` carry no downloaded mark;
  whether a knowledge-graph skill gets a trial (after the second measurement).
- **Phase 8, the service switch:** read from this repo's raw address, which stops the day the repo goes private; it
  needs an address that doesn't depend on that (Kevin, Dec 13: build nothing now).
- **Readings he can overrule (Dec 9):** the tile accent's widths are the smallest that fit (278/776/354 and
  400/660/356, not 276/782/350 and 400/664/352); department notes sit under one "Department notes" fold in the
  Inspector; a camera trashed with its later positions is never offered Restore and apply; a revoked copy's changes
  keep Apply but never Restore and apply; "Changes rejected" when every change of a file was rejected; copies made
  before D.3c (dev only) aren't told apart; the real place name stays in the hundreds of test lines written before the rule (only lines a PR adds are checked).
- **Readings he can overrule (Dec 7 and 8):** Copy image prompt last in the frame menu; Bring back's redo after Clean
  up; the mend at open; the contact filter's " at " rule; the department copy names the nearest hospital's numbers;
  the checked rename on exFAT; `list_suggestions` naming availability's and a board item's fields.
- **His Mac, the HDR HEIF.**
- Standing, for him alone: any format or schema change he hasn't answered, a dependency he hasn't approved, any change to
  the tool list, anything on main, anything that deletes, a screenshot change no item explains, a red job the session
  can't explain.

## What a cloud session can and can't do

- **Can:** read and change the code; run `npm run lint`, `npm test` (Vitest) and the Chromium end-to-end tests on
  Linux; open, review and merge pull requests; push checkpoint branches.
- **Can't:** run the desktop app; test the GPU encoders (Media Foundation on Windows, VideoToolbox on a Mac); build or
  try the installers; run anything on a Mac or on Windows. Those come from CI:
  - every pull request runs the quick checks on Linux (lint, types, unit tests, Rust tests with the ffmpeg sidecar);
  - a push to `checkpoint/<name>` runs the smoke and screenshot tests on Linux and on the Mac, builds both installers,
    and runs the Rust tests on the Mac and on Windows (so the real encoders run there; Windows' runner has no GPU, so
    only Microsoft's software H.264 encoder runs there, never the hardware one);
  - a push to `checkpoint/baselines-<name>` regenerates the Linux and Mac screenshot baselines as artifacts.
- The Rust tests need the ffmpeg sidecars in `src-tauri/binaries` (git ignores them). In a Linux session, build them
  with `scripts/ffmpeg/build.sh x86_64-unknown-linux-gnu src-tauri/binaries` (needs `nasm`; about 10 minutes), or
  leave the Rust tests to CI. See `scripts/ffmpeg/README.md`.
- **Network (Nov 6):** the default cloud environment blocks ffmpeg.org, so the build script can't download. This
  session made a personal environment, **storiiboard** (Kevin approved it), that also allows ffmpeg.org,
  downloads.videolan.org (dav1d), github.com and codeload.github.com; start new sessions on it. GitHub's archive
  downloads were still refused through the proxy even so; `git clone --depth 1 --branch release-3.0.6` of zimg works,
  and `git archive --format=tar --prefix=zimg-release-3.0.6/ HEAD | gzip -n` reproduces GitHub's tarball byte for byte
  (its SHA-256 matches the pin), so the pinned file can be made locally.
- **The reviewer agent** (`.claude/agents/reviewer.md`: read-only, reads a diff file, reports findings by severity) is
  loaded only when a session starts on a branch that has it. This session started on `main`, which doesn't, so its
  reviews ran on the `Plan` agent type (no Edit or Write tools) with `reviewer.md`'s instructions given word for word
  and "Read, Grep and Glob only, no shell". Start sessions on `v2` to get the agent itself. Write the diff
  (`git diff origin/v2...HEAD`) to a file it can read and point it there.
- **Windows and Mac code without a Windows or a Mac (D2):** `rustup target add x86_64-pc-windows-gnu`,
  `apt-get install -y gcc-mingw-w64-x86-64`, then `TAURI_CONFIG='{"bundle":{"externalBin":[]}}' cargo clippy --target
  x86_64-pc-windows-gnu --all-targets -- -D warnings` in `src-tauri` type-checks and lints the whole app and its tests
  for Windows (the override only skips Tauri's check for the Windows sidecars). For the Mac, `rustup target add
  aarch64-apple-darwin` and a scratch crate that includes a module by `#[path]` with `libc` checks code that uses only
  `libc` (the app as a whole needs a Mac's C toolchain). Neither runs anything: the checkpoint still does.

## Open branches and pull requests

- **PR #1, `claude/add-core-features-qkifh` (draft):** from before the v2 rebuild. Leave it alone; it's Kevin's to
  close.
- Every other branch on the remote is merged work, or a `checkpoint/*` branch (CI runs only).

## Where the work stands

A new "start here" replaces the one before it, and the old one goes to the top of docs/handoff-archive.md in the same PR
(Kevin, Dec 14). Gate checklists, reviews and older decisions are there too.

### Next session: start here (Dec 17: tokens measured, files slimmed, hooks and four of Kevin's answers built)

- **First checks passed** on Claude Code 2.1.348 (the VS Code extension's; the `claude` on PATH is still 2.1.302, so
  `claude doctor` was skipped): each of the five hooks refused a harmless command, and the builder and the reviewer ran
  on claude-opus-5-5.
- **Tokens (Kevin, Dec 14):** measured for Dec 11 to 13 with a script kept on Kevin's PC (git-ignored): builders used
  72% of all tokens, mostly re-reading their own long contexts; CLAUDE.md, loaded into every context, was 6.4% of all
  cache reads. #359 moved all but the live parts of this file to docs/handoff-archive.md; #360 split CLAUDE.md into a
  core and one rule file per area in `.claude/rules/`, loaded when a file its paths cover is read (shown with a marker
  for a builder and a reviewer). A chat reads CLAUDE.md as it starts, so the shorter one counts from the next chat: the
  second measurement is due after two working days from then, with the same script, side by side.
- **Merged:** #361, the hooks refuse a `gh api` write unless it is one of five (and an assignment written `NAME+=value`
  before a command no longer hides it from any hook), on its own checks; #362, D.5b's redo words, on dec17-a (its Mac
  end-to-end job rerun once: GitHub's machine lost contact); #363, Clean up old pictures deletes pictures only, and #364,
  Show in Finder or Explorer for a file kept beside the project, on dec17-b. Every PR's own checks green on `v2`'s head;
  no failed or flaky test in any run; both launch checks passing every step.
- **Merged too:** #365, Save a copy marks its files as downloaded (Mark-of-the-Web, the Mac's quarantine flag), on dec17-c.
- **Next, in Kevin's Dec 13 order:** the kinds Save a copy gives back gain rtf, eps and xml (#365 is in, so this is free to go); question 1,
  one complete backup copy (docs/SBD_FORMAT.md first); questions 2 and 3 as one format change (a reorder from a copy;
  the History label for a root made for a copy); question 10, the ffmpeg build on UCRT64 in its own PR with a full
  checkpoint; the tile accent's numbers on WebKit; then the second Dec 12 note's four, in its order. Still open from that
  note: the Send window saying new files don't travel, with their count (6); the script switch's reason (8);
  `read_script`'s words (9); a fix for any test that has failed twice under full-suite load.
- **How to work, from the numbers:** a builder's brief names line ranges, not whole files, and a round of fixes after a
  review goes to a fresh builder with a short brief once the first one's context is long. Before any push: the whole
  unit suite, then the names check, the push chained behind it.

## Two old sections that stay here for now

They belong in docs/handoff-archive.md; a check on added lines stops three of theirs, so Kevin decides (Only Kevin).

### Phase 6 gate: Kevin's checklist (riskiest first; from the installers of the checkpoint named in "start here")

The gate (Kevin, Nov 13): plan a real Bey County setup and show the PDF to a gaffer.

1. **The real setup, end to end.** In Bey County: a scene's room (trace a floor plan or a photo as the underlay,
   Set scale with a distance you know), walls with typed lengths (try 12' 6"), doors and windows, set pieces;
   two setups; cameras linked to their frames; lights with their gear items and watts, flags and diffusion at
   crew sizes; cast marks with positions; north and the sun path for the shoot day.
2. **The PDF on paper.** Plan tile → Export… → Setup plan (PDF), then the scene's packet and, from Shoot days, the
   day's. Print at 100% and lay a scale rule on a wall you typed: at 1:50 a 4.00 m wall is 80 mm (in feet, 1/4" =
   1'-0"). Read it as the gaffer would: beams, watts and heights, the legend's total, each frame's lens and field of
   view. Then show it to the gaffer.
3. **A lens you know.** FX3 body in Gear (the entry is your own figures: check 35.6 × 20.0 against Sony's page),
   a lens you own on a frame: does the cone match what the camera sees in that room? An anamorphic on its side, if
   you ever shoot it: the squeeze turns with the camera (my reading; say if it's wrong).
4. **The sun.** For a location and day you know, compare the sun's direction and height at a time with a sun app
   or the real sky; with no zone on the location and none found, it must say "No time zone", never guess.
5. **The Mac (WebKit runs only there).** Draw, drag from the Library, turn with the handles and with comma and
   period, copy from the right-click menu then paste, paste a screenshot as an underlay, drop a picture from
   Finder, pinch to zoom, and export a PDF. Text inside icons (Parking's P, marks' letters) in the bundled face.
6. **Windows.** Drag from the Library and reorder setups by drag (pointer events, not HTML5); drop a picture from
   Explorer onto the plan and onto the storyboard with both open; the deck's Pages panel drag (DESKTOP_GAPS B1).
7. **Speed on your computers.** A big plan on the Mac and on a mid Windows laptop: pan, zoom, drag. Here: p95
   16.7 ms with 300 items in Chromium.
8. **An older project.** Open a real project from before Phase 6: a backup is taken, the file reads schema 14,
   nothing shows "Changed since approval" or "Changed since issued", day numbers are as they were.
9. **Layers.** Set This is me to a gaffer and open a plan with no saved layers: lighting and grip shown, the rest
   dimmed. Solo, hide and lock; nothing of it reaches History or the file.
10. **The Setup layout.** Your saved Setup layout, if it was a default, becomes the new one (Setups and Layers
    left, Selection and Library right); a layout you changed is kept, with new tiles in the Layout menu.
11. **Left from before:** attach a company with a logo (5.12); the Inspector's Shoot day row (5.11); the Phase 5
    items above (Bodoni title, Show in Finder/Explorer, deck weights).
12. **Words.** Spanish: "Emplazamiento" for a setup (tile title "Emplaz."), the icons' names, "Espacio" for a
    room. English: "Setup", "This setup only", "Start from another setup".

### 3.2: review

Round 1: one high and five mediums, fixed. History read an attach or detach with a logo as "Set the picture of an
item": it now says "Attached (Updated, Detached) the production company Zima Blue Pictures". Picking in the menu
attached at once, so the arrow keys attached a profile per press (and lost focus): the menu only picks; Attach (or
Replace company) copies, and controls are never disabled under focus. Logos could fill the browser store the app's
settings share, silently stopping the backups' numbers and the rest from saving: logos are smaller (320 px, at most
150k characters, stepped down to fit), and all logos together are capped (600k), refused in words past it. A replaced
logo in the Trash could be restored as a picture nothing shows: it's marked as the company's (`role: company_logo`),
left out of the Trash's list (undo brings it back with the company; Empty Trash clears it), and Update from profile
keeps the same logo rather than make another. A `logo_id` naming a frame, a scene or the project itself was trashed
on Detach: only a picture under the project is ever taken as the logo. The project's own logo now shows. Lows fixed:
Remove profile asks first (it can't be undone); text cut by characters, so a long name with an emoji reads back the
same; a too-heavy logo is made smaller rather than refused; a double click can't attach twice; no English word
stored as the logo's file name; the Settings store has a module of its own (no import circle); Open App settings
puts focus on the App tab; a copy whose profile id is empty can't read as None. Tests: the budget, the round trip of a
long name, logo kept when unchanged, a bad `logo_id`, History's three lines, the Trash's list; end to end, the arrow
keys attach nothing, the project's logo shown.

Round 2: no high; one medium fixed. Leaving old company logos out of the Trash's list left Empty Trash off while they
were all there was, so they could pile up with no way to clear them: Empty Trash now counts them (to be offered, in
the Trash tile and Settings → Storage) and its confirm names them ("1 item and 2 old company logos"). Lows fixed: only a
picture marked as the company's is ever taken as its logo (never the theme's image a `logo_id` names); focus goes back
to the menu once its button's work is done; an undo or redo of what's attached resets the menu; a copy with no logo in
the project keeps no logo mark, so it reads as differing from its profile and Update puts the logo back; History's
company lines keep the "picture removed" tag; the format doc names the `role` mark; tidier imports. Low left: a logo
saved before the new 150k cap (dev builds only, before 3.2 shipped) is dropped on load.

Round 3: no high, no medium; review done. Lows fixed: focus goes back to the menu after an action only if the person
hasn't moved on; with only old logos waiting, the Trash tile and Settings → Storage say so beside the Empty Trash they
turn on; a copy whose logo isn't in the project any more offers Update. Low left: after an Empty Trash of only old
logos, the notice counts "0 items" (the space freed is still said). The screenshot baselines for Settings (its App
tab now shows Company profiles) were regenerated on Linux and the Mac (`checkpoint/baselines-3.2-r1`) and committed;
the Windows ones are Kevin's to regenerate (checklist item 7).

## Not in the repo

`REPORT.local.md` and the Phase 2 plan's working copy stay on Kevin's PC; everything a session needs from them is
above or in `docs/PLAN.md`. The permission rules file (`.claude/settings.local.json`) is local to that PC too.
