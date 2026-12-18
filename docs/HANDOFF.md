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
- **After his alpha test (Kevin, Dec 18):** whether an undone PDF's or issued call sheet's bytes get a way to be freed;
  they stay for the life of the project now.
- **After the second measurement (Kevin, Dec 18):** whether a code graph or Claude Code's own code intelligence plugins
  get a trial. Install neither and fetch neither until he says.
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
- **Kevin's Dec 18 answers:** kept as built: a file anywhere but the project's own folder has no Show in Finder or
  Explorer button; an opened backup's redo says nothing of trust; the stored files in `Backups/files` carry no downloaded
  mark; CLAUDE.md keeps its length (the aim was tokens). To build: Revoke takes History's clock, in a small PR of its
  own. How to work: a checkpoint is cited only for the PR whose tree it was (`v2` plus that PR), and a report says what
  else one held; while waiting on a builder, a PR's checks or a checkpoint, never a loop of short looks and never more
  than about 50 minutes without a request; merged branches are no longer listed in reports.

## Not in the repo

`REPORT.local.md` and the Phase 2 plan's working copy stay on Kevin's PC; everything a session needs from them is
above or in `docs/PLAN.md`. The permission rules file (`.claude/settings.local.json`) is local to that PC too.
