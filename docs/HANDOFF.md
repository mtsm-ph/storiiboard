# Handoff

Written Nov 5, 2026, at a pause, so the work can go on from a cloud session that has only GitHub; updated Nov 9 at the Phase 3 gate (first updated Nov 6 after
2.3a, D1, D2 and 2.3b, all merged). Read `CLAUDE.md` first (the working rules), then `docs/PLAN.md` (scope, phases, status), then this file.
It replaces nothing in either; it says where the work stands and what comes next.

## Only Kevin (keep current; the same list ends every report)

What only Kevin can do or answer, one line each, with what it unblocks. Nothing a session, a review or CI can settle.
Kevin's Dec 8 night note settled D.3b to D.8's format additions, the tile accent's widths, GitHub's Mac shortage (a
line in the report, rerun up to three times) and `mcp/.away` (gone). His second Dec 18 note answered the twelve of that
day's report; the answers are in docs/handoff-archive.md, under that day. Still his:

- **One line for his settings (Dec 28):** `"attribution": { "sessionUrl": false },` in `.claude/settings.json`, between
  `"env"` and `"permissions"`. His note counts it as made, and this clone doesn't hold it. A session can't write that
  file.
- **The Windows probe (Dec 19):** are Google Drive's streaming drive (`G:\My Drive`) and Box Drive known as synced? Its
  line is in docs/ALPHA_TEST.md.
- **Left as they are by his answer (Dec 20):** the two format questions of a copy's folder move (an update can't tell the
  copy which moves the project rejected; an older version applies a pending copy move without the new checks).
- **His alpha test**, from docs/ALPHA_TEST.md: everything waits for what he finds. The installers are the artifacts of
  `checkpoint/dec28-f` (run 52329831733); GitHub deletes them a week after the run.
- **What only his PC can do:** anything that needs his sample files, and the by-hand Windows checks.
- **macOS 13.0 to 13.2 (Dec 28):** the app can't start there. Eleven regular expressions use lookbehind (ten in
  src/core/model/assistantView.ts, one in src/core/model/breakdown.ts), which Safari's engine reads only from 16.4
  (macOS 13.3), and the page reads them as it loads. Read from the built file and caniuse's table; no Mac that old was
  tried. Asked: ask for macOS 13.3 (one line in src-tauri/tauri.conf.json, and "macOS 13" in CLAUDE.md and PLAN.md).
  Tailwind 4 names Safari 16.4 as its own minimum, so rewriting the eleven wouldn't be enough by itself.
- **A comma in a project's name (Dec 28, #393):** it isn't on his list of plain characters, so "Harbor, Lights" gets the
  JSON instead of a command in Connect Claude Code.
- **One sentence of `read_script`'s description (Dec 28):** it names Fountain, Final Draft and PDF only
  (mcp/src/server.ts); the tool list's text is his.
- **To delete, when he likes:** mcp/test/fromMcp.mjs, which nothing uses since #393.
- **The `claude` on PATH:** still 2.1.302 (winget wouldn't upgrade it); `claude doctor` waits until it is 2.1.314 or
  later. The chat itself runs on the VS Code extension's version (2.1.358 on Dec 28).
- **After his alpha test (Kevin, Dec 18):** whether an undone PDF's or issued call sheet's bytes get a way to be freed;
  they stay for the life of the project now.
- **The second token measurement is made (Dec 28; its numbers are in his private notes), so this is his now (Kevin,
  Dec 18):** whether a code graph or Claude Code's own code intelligence plugins get a trial. Install neither and fetch
  neither until he says.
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
- Standing, for him alone: any other change to the file format or a schema; a dependency he hasn't approved, and any
  dependency version under two weeks old; any change to the tool list; any change to a pinned action, and any change to
  the repo's settings on GitHub beyond the ones in his notes; anything on main, and anything else that deletes; a
  screenshot change no milestone's brief explains; a red job the session can't explain.

## What a cloud session can and can't do

Written again on Dec 18 (Kevin's second note of that day). Each line down to "What it lacks" was checked on a cloud
machine that day. November's section is in docs/handoff-archive.md.

- **Where it starts:** started from the Code tab on this one repository, a cloud session reads CLAUDE.md, the rule
  files, the two agents (the builder and the reviewer), and the hooks and deny rules of `.claude/settings.json`. As a
  thread inside a Project it gets none of the hooks or deny rules: never build from one.
- **Its branch and environment:** it starts on `v2`, never `main`, in the environment named storiiboard.
- **GitHub from there:** `gh pr` and `gh issue` fail (GitHub's proxy refuses GraphQL); `gh api` (REST) and `gh run`
  work. Every PR opens against `v2`. The proxy refuses branch deletions and tags; any branch can be pushed; GitHub's
  rulesets apply.
- **The hooks run there:** Node 22 runs them. `staging.ts` refused `git add -A` on a cloud machine on Dec 18.
- **Its first checks:** the branch is `v2`; each of the five hooks refuses one harmless command (if one passes, the
  session stops: it isn't reading the repo's settings); the model it runs on; the builder and reviewer agents exist.
- **What it lacks:** there is no `private/` there: Kevin's notes, the plans and the token script stay on his PC. Its
  machine pauses when idle, so a long wait may need a word from Kevin. A report there is printed in chat, never written
  into the repo.
- **PRs from there (since #382, Dec 19):** it opens a PR against `v2` and merges one through `gh api`, each call alone on
  its line. What it still can't do is in "start here", under "What no other file says".
- **From November, not checked again on Dec 18:** it can't run the desktop app, the installers or anything on a Mac or
  on Windows (the checkpoint's jobs do). The Rust tests need the ffmpeg sidecars in `src-tauri/binaries`, built there
  with `scripts/ffmpeg/build.sh` (see `scripts/ffmpeg/README.md`) or left to CI. The archived section also has the way
  to type-check the Windows code from Linux.

## Open branches and pull requests

- **PR #1, `claude/add-core-features-qkifh` (draft):** from before the v2 rebuild. Leave it alone; it's Kevin's to
  close.
- Every other branch on the remote is merged work, a `checkpoint/*` branch (CI runs only), or one never to merge:
  `wip/checkpoint-two` and `wip/checkpoint-two-old` (builds of checkpoint two, replaced by #387), `probe/tile-accent`
  (the measuring spec; it ran as dec19-d and dec19-e).

## Where the work stands

A new "start here" replaces the one before it, and the old one goes to the top of docs/handoff-archive.md in the same PR
(Kevin, Dec 14). Gate checklists, reviews and older decisions are there too.

### Next session: start here (Dec 28: the alpha is complete, and Kevin's to test)

Everything planned before the alpha test is in `v2`. **A new session builds nothing until Kevin writes back**: nothing
from the sweep's list, nothing of Phase 8, no new idea. He tries the installed app by hand from docs/ALPHA_TEST.md. What
he finds comes first; then what he put off until after his test (under "Only Kevin"); then Phase 8, planned with him
before any code. **His go-ahead to merge into `v2` without asking stands until he writes "stop"** (his Dec 28 note),
always by CLAUDE.md's rules.

What Dec 28 merged, all on Kevin's PC:

| PR | What | Checkpoint |
|---|---|---|
| #386, #388, #389 | clippy on Rust 1.101, the Mac suite in three shards, the Windows sidecars on UCRT64 | dec25-a, green on its second try |
| #387 | checkpoint two as one PR: the older whole backup converted, folder moves from a copy, and the sweep's fixes | dec28-b |
| #394, #395 | docs/ALPHA_TEST.md with what CI proves on each line; this file | docs only |
| #390 | the Player's late-frame test times a jump from when the last frame was due | dec28-d |
| #391 | script import reads Word, plain text and Markdown too | dec28-d |
| #392 | a board picture's credit, and Find on Unsplash | dec28-d |
| #393 | Connect Claude Code: the MCP server inside the app, and the window with its command | dec28-d |
| #396 | Export as a web page | dec28-f |

The checkpoints: `dec28-a` was red for a test's label (`textShapes.spec.ts`) and `dec28-c` for a test's wait
(`boardCredit.spec.ts:204`), both fixed in the tests themselves. `dec28-e` was stopped by hand once #396 had a newer
commit. `dec28-b`, `dec28-d` and `dec28-f` were green; `dec28-f` took four tries, since GitHub had no Mac for up to
three of its jobs. **Flaky once each, so the next time gets a fix, not a rerun:** the ⌘⌥G test of `sections.spec.ts`
(`dec28-a`) and `locations.spec.ts:38` (`dec28-b`); WebKit closed itself both times (below). `player.spec.ts:392`, flaky
in `dec28-a`, is fixed by #390. Nothing flaked in `dec28-d` or `dec28-f`.

The four features' notes, plans and briefs are in Kevin's private notes on his PC; what a session needs to know is under
"As built" in docs/PLAN.md and in the rule files.

**What no other file says**

- A cloud session can't rerun a job (GitHub answers 403), take a PR out of draft (`deletes.ts` refuses it) or download
  an artifact (its proxy blocks the host; `gh api …/actions/jobs/<id>/logs` works). So it never opens a PR as a draft.
- The app's own safety check refused a merge until Kevin gave his go-ahead in that chat. What he says in another chat
  doesn't count there.
- The hooks run from the working tree: on a commit older than #382 they refuse the PR writes. A `gh api` line that names
  a PR and also holds `;`, `&` or another command is refused, reads included. A push names the full sha.
- `v2` can go red with no change of ours: CI takes the newest stable Rust, and Advisories reads the day's advisories. Both
  happened on Dec 24. A PR meets both at once, so fixes for both go in one PR.
- The shards need four Macs at once with the installer. A job that waits 15 minutes for one is cancelled by GitHub ("was
  not acquired by Runner"), which counts as GitHub's machine. On Dec 28 most of them waited, two through three
  cancellations. A run can be rerun only once every job in it has ended: `gh run rerun <id> --failed`, from a PC.
- On Kevin's PC the unit suite goes alone, on half the threads, then the others: all five suites at once made seven
  tests pass their time limits (Dec 28).
- WebKit on GitHub's Macs closes itself now and then while a test is setting up, always while the "Set up" window is
  awaited just after the project-name prompt (once in November, once each in dec28-a and dec28-b, in three different
  specs). The test passes on its second try. The app itself asks for no name that way: only the memory build does.
- `npm run failed-tests` also reads the last local end-to-end run, however old: look at the report's date.
- A trigger whose row in the schema table is retyped as a table, or blank, needs no check of ours: SQLite itself refuses
  the file as malformed (tried on 3.53.1).
- dec19-d and dec19-e, the tile accent's probe, ended red in Advisories alone: the old tree still held cross-spawn 7.0.6,
  fixed on `v2` in #349. The Mac job that measured was green on both. ResizeObserver callbacks before and after #281:
  6 and 10 on load, 132 and 210 in a drag; at most 5 ms in them either way; the time to settle didn't grow.

**Kevin's answers since Dec 19**

- Dec 20: the seven "Decided for you" of the Dec 19 report stand. Both format questions stay as they are. The tile
  accent's numbers clear it: nothing to change. The Google Drive and Box probe waits for his PC. Two checkpoints, not one
  for each PR; a conflict resolved by hand is read by the reviewer before the push. From the sweep's ranked list only
  items 11, 12 and 14 (built, in the table); the rest, and the other Spanish wording, wait until after his alpha test.
- Dec 24: merge without asking, by the rules. Ended by his Dec 27 note.
- Dec 25: hono 4.13.26, twelve days old, approved for #386. It is the only exception to the two weeks.
- Dec 27: he goes on from his PC. From now on no claude.ai link in a commit message or a PR: leave the Claude-Session
  line out, whatever the app's own instructions add.
- Dec 28: the go-ahead to merge, given again, until he writes "stop". Checkpoint two as one PR. The shards stay as
  built, and the limit of three reruns didn't count for checkpoint one's two Mac jobs. The cloud session's three
  "Decided for you" stand. After the four of the second Dec 12 note the alpha is his to test.

**Still standing from the section of Dec 18, second note** (in docs/handoff-archive.md): "How to work", "Reports",
"Tokens" and "Checkpoints a session may run on its own". Its list is built but for its fifth item, which waits for a
test's second failure: `e2e/player.spec.ts:342` and `e2e/boardGrid.spec.ts:255` have failed once each, and neither
failed in a checkpoint since. The sweep's ranked list is in Kevin's private notes.

## Not in the repo

`REPORT.local.md` and the Phase 2 plan's working copy stay on Kevin's PC; everything a session needs from them is
above or in `docs/PLAN.md`. The permission rules file (`.claude/settings.local.json`) is local to that PC too.

So are Kevin's notes and reports, the plans for features not yet built, the token script and its results, his sample
files (`private/`, git-ignored) and the PC session's own memory. What a builder needs from them went into "start here"
and docs/briefs on Dec 18 (Kevin's second note of that day). The second Dec 12 note's four are in docs/PLAN.md, each
under its own "As built".
