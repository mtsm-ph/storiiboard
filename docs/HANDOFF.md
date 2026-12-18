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
- **Dec 18's readings he can overrule:** an `.xml` is refused by its bytes when it could open as a web page, a drawing
  or an Office document (strict: a DOCTYPE naming a DTD, any named reference beyond XML's five, an unusual encoding and
  Excel 2003 XML are refused too); "the newest daily backup" is the first backup of each day; the checked whole copy
  carries a mark, one `meta` row that exists only in that backup; a project with a damaged stored file gets no new
  complete copy and keeps the older one; a Mac that normally clones never gets a whole copy; a backup the app can't
  read is never pruned by it.
- **A dependency question:** names are compared after decomposing accented Latin letters by a table; exact Unicode
  normalisation would mean naming `icu_normalizer` (already in Cargo.lock through another crate) as a dependency.
- **Firefox was never tried** for the `.xml` rule (not installed where the probe ran): one by-hand line in
  docs/ALPHA_TEST.md.
- **The 200,000 compaction setting did not take effect** in the Dec 18 chat (it passed 700,000 without compacting).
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

### Next session: start here (Dec 18: Kevin's ten answers; Save a copy's kinds; four small ones; the complete backup copy begun)

- **First checks passed** on Claude Code 2.1.348 (the VS Code extension's; the `claude` on PATH is still 2.1.302): each
  of the five hooks refused a harmless command. The chat itself ran on Fable 5.2, the builders and reviewers on
  claude-opus-5-5. Every chat now says in its first lines which model it runs on (Kevin, Dec 18).
- **Tokens (Kevin, Dec 18):** the measurement gained input, the two kinds of cache write, list price, cache misses
  and compactions. No change to the agent files: 0.9% and 0.8% of builders' turns and 0.4% and 4.1% of reviewers'
  followed a pause of five minutes to an hour (the test was 1 in 20), and every such pause was a finished agent sent
  more work late, each one a cache miss. So: a fix after a review goes to a fresh agent, or back to the same one
  inside five minutes. The second measurement is due two working days from Dec 18, with the same script and the new
  columns, and with the share of finding-things turns that looked for a symbol.
- **Merged:** #367, the two old sections of this file to the archive, "Compact instructions" in CLAUDE.md, one line in
  the Phase 8 checklist. #368, Save a copy's kinds gain rtf, eps and xml, on dec18-a: an `.xml` that could open as a
  web page, a drawing or an Office document is refused by its bytes, in Rust and on the page, after four break-it
  reviews and a probe in Chromium and WebKit. #369 to #372 on dec18-b, which held #368 too: Send my changes says once,
  with a count, that new files don't travel; the Department copy window says why "Leave out dialogue and action" is
  on; `read_script` says "The script isn't shared with this assistant."; Revoke takes its time from History's clock,
  and the clock reads every revoke when a project opens. #373, the format section for the one complete backup copy.
  #374, #375 and #376, its first three steps, on dec18-c, dec18-d and dec18-e: the mark's row dropped everywhere it
  must never be; the complete copy known and never removed; the day's whole copy written, checked as read back and
  marked.
- **Checkpoints:** dec18-b took three attempts: one Player test failed on a slow runner and passed on the rerun
  (`e2e/player.spec.ts:342`, "the frame's clip plays in the inspector, in to out, round and round, only when asked
  (2.8)": named once; a second time means a fix), GitHub never started its Mac installer job, then failed it on a
  name lookup, then ran it green. A unit test timed out once in a local whole-suite run and passed alone:
  `src/features/history/history.test.ts`, "Show older steps › reads a page at a time, newest first, and an undo
  still names a step older than the page".
- **Next, in Kevin's Dec 18 order:** the last step of the complete backup copy, the conversion of the earlier whole
  copy into the store's form (the section in docs/SBD_FORMAT.md says "To build" for it; the build plan is on Kevin's
  PC, git-ignored); then a reorder from a copy with the History label, as one format change; the ffmpeg build on
  UCRT64 in its own PR with a full checkpoint; the tile accent's numbers on WebKit; the second Dec 12 note's four; a
  fix for any test that has failed twice under full-suite load.
- **Carried into the conversion PR, from #376's second review (lows):** in the Rust test
  `a_failed_check_is_remembered_before_the_store_step_runs`, assert that `back_up` returned an error, and run it (red
  means the test needs a store step that really fails); a Drop guard so the whole-attempt claim can't leak on a panic;
  `give_file_own_id` (the Mac clone path) opens without create, as `open_partial` does; the comments on
  `Checked::Unread`, `check_whole` and the unused last parameter of `needs_whole`; the Settings line on a Backups tile
  left open across midnight.
- **How to work, learned Dec 18:** a reviewer reading one branch while a builder is on another reads the touched files
  from a snapshot written under test-results/; `v2` is merged into a PR's branch without the working tree
  (`git merge-tree --write-tree`, `git commit-tree`, then a push that names the commit and the branch in full: the
  hook refuses a push whose target it can't read); a wait on a builder, a PR's checks or a checkpoint is one
  background wait that ends when the thing ends or after 45 minutes; a checkpoint is cited only for the PR whose tree
  it was, and a report says what else it held; a design that guards data gets its review before any code.

## Not in the repo

`REPORT.local.md` and the Phase 2 plan's working copy stay on Kevin's PC; everything a session needs from them is
above or in `docs/PLAN.md`. The permission rules file (`.claude/settings.local.json`) is local to that PC too.
