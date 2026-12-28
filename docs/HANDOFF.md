# Handoff

Written Nov 5, 2026, at a pause, so the work can go on from a cloud session that has only GitHub; updated Nov 9 at the Phase 3 gate (first updated Nov 6 after
2.3a, D1, D2 and 2.3b, all merged). Read `CLAUDE.md` first (the working rules), then `docs/PLAN.md` (scope, phases, status), then this file.
It replaces nothing in either; it says where the work stands and what comes next.

## Only Kevin (keep current; the same list ends every report)

What only Kevin can do or answer, one line each, with what it unblocks. Nothing a session, a review or CI can settle.
Kevin's Dec 8 night note settled D.3b to D.8's format additions, the tile accent's widths, GitHub's Mac shortage (a
line in the report, rerun up to three times) and `mcp/.away` (gone). His second Dec 18 note answered the twelve of that
day's report; the answers are in "start here". Still his:

- **One line for his settings (Dec 28):** `"attribution": { "sessionUrl": false },` in `.claude/settings.json`, between
  `"env"` and `"permissions"`. His note counts it as made, and this clone doesn't hold it. A session can't write that
  file.
- **The Windows probe (Dec 19):** are Google Drive's streaming drive (`G:\My Drive`) and Box Drive known as synced? Its
  line is in docs/ALPHA_TEST.md.
- **Left as they are by his answer (Dec 20):** the two format questions of a copy's folder move (an update can't tell the
  copy which moves the project rejected; an older version applies a pending copy move without the new checks).
- **What only his PC can do:** anything that needs his sample files, and the by-hand Windows checks. The second Dec 12
  note's four and the second token measurement are under way there (Dec 28).
- **The `claude` on PATH:** still 2.1.302 (winget wouldn't upgrade it); `claude doctor` waits until it is 2.1.314 or
  later. The chat itself runs on the VS Code extension's version (2.1.358 on Dec 28).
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
- **The branches of the last four features:** the table in "start here" (Dec 28).
- Every other branch on the remote is merged work, a `checkpoint/*` branch (CI runs only) or one of the never-to-merge
  ones named there.

## Where the work stands

A new "start here" replaces the one before it, and the old one goes to the top of docs/handoff-archive.md in the same PR
(Kevin, Dec 14). Gate checklists, reviews and older decisions are there too.

### Next session: start here (Dec 28: both checkpoints are in `v2`; the last four features are being built)

Kevin is back on his PC, and a session there took over from the cloud one (his Dec 28 note). **His go-ahead to merge
into `v2` without asking stands until he writes "stop"**, always by CLAUDE.md's rules. It goes on without him while work
remains: a blocked item goes on the list and the next is taken; what a later PR could undo it decides, and lists under
"Decided for you".

- **Checkpoint one is merged** (`checkpoint/dec25-a`, run 51704129488, green on its second try, when GitHub had Macs for
  the two jobs that never got one): #386, #388 (`ci/mac-shards`) and #389 (`build/ffmpeg-ucrt64`), in that order. After
  the third, `v2`'s tree was exactly the checkpoint's. The shards stay as built.
- **Checkpoint two is merged as one PR**, #387 from `docs/mcp-up-to-date` (his Dec 28 note): the twelve branches of the
  Dec 27 table, each as its own merge, the three files resolved by hand (362264a2, b1ae1cd6; a reviewer read both
  sides), and the MCP docs. Two commits of fixes went onto it:
  - 3a187877, found by the branch's first run on Windows: two tests that write a file's schema table by hand (Node 24
    opens SQLite in its defensive mode), in the app and in `mcp/`, and a line of clippy's.
  - a3565805: `textShapes.spec.ts` asks for the exact label "Size", since the strip's new "Size and rotation" group made
    two. `checkpoint/dec28-a` was red for it in both engines; no assertion changed.
  `checkpoint/dec28-b` (run 52252415366) was green. One test was flaky, `locations.spec.ts:38`: WebKit closed itself
  while the test was setting up. One of its Mac jobs got a machine only on the fourth try.
- **Then** docs/ALPHA_TEST.md (#394), read again against what merged, and this file.
- **Next: the four of his second Dec 12 note**, in its order. Those with a branch on GitHub are in the table. The note,
  the plans and the briefs are in his private notes on that PC and nowhere else, so a cloud session can't go on with
  them. When they are merged the alpha is complete: the session stops and tells him, with docs/ALPHA_TEST.md up to date.
  Nothing from the sweep's list before his alpha test.

| Branch, in merge order | What it holds | State |
|---|---|---|
| `fix/player-late-picture` (#390) | the Player's late-frame test times a jump from when the last frame was due; it was flaky on Nov 19 and 20 and in `checkpoint/dec28-a` | own checks green; for `checkpoint/dec28-d` |
| `feat/script-formats` (#391) | script import reads .docx, .txt and .md too | own checks green, break-it review done; for `checkpoint/dec28-d` |
| `feat/picture-credit` (#392) | a board picture's credit, and Find on Unsplash | reviewed; `checkpoint/dec28-c` was red for its held-font test in WebKit, a wait of the test's own, fixed in ce9b9536; for `checkpoint/dec28-d` |
| `feat/connect-claude-code` (#393) | the MCP server inside the app, and the window with Claude Code's command | own checks green, break-it review done, screenshots made on all three systems; for `checkpoint/dec28-d` |

Never to merge: `wip/checkpoint-two` and `wip/checkpoint-two-old` (builds of checkpoint two, replaced by #387),
`probe/tile-accent` (the measuring spec; it ran as dec19-d and dec19-e). #1 stays Kevin's.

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
  not acquired by Runner"), which counts as GitHub's machine. On Dec 28 most of them waited, one through three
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
  "Decided for you" stand. The four of the second Dec 12 note come next, then the alpha is his to test; the second token
  measurement after the first full day on the PC.

**Still standing from the section of Dec 18, second note** (in docs/handoff-archive.md): "How to work", "Reports",
"Tokens" and "Checkpoints a session may run on its own". Its list is built but for its fifth item, which waits for a
test's second failure: `e2e/player.spec.ts:342` and `e2e/boardGrid.spec.ts:255` have failed once each, and neither
failed in a checkpoint since. The sweep's ranked list is in Kevin's private notes.

## Not in the repo

`REPORT.local.md` and the Phase 2 plan's working copy stay on Kevin's PC; everything a session needs from them is
above or in `docs/PLAN.md`. The permission rules file (`.claude/settings.local.json`) is local to that PC too.

So are Kevin's notes and reports, the plans for features not yet built, the token script and its results, his sample
files (`private/`, git-ignored) and the PC session's own memory. What a builder needs from them went into "start here"
and docs/briefs on Dec 18 (Kevin's second note of that day); the second Dec 12 note's four are left out on purpose.
