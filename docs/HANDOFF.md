# Handoff

Written Nov 5, 2026, at a pause, so the work can go on from a cloud session that has only GitHub; updated Nov 9 at the Phase 3 gate (first updated Nov 6 after
2.3a, D1, D2 and 2.3b, all merged). Read `CLAUDE.md` first (the working rules), then `docs/PLAN.md` (scope, phases, status), then this file.
It replaces nothing in either; it says where the work stands and what comes next.

## Only Kevin (keep current; the same list ends every report)

What only Kevin can do or answer, one line each, with what it unblocks. Nothing a session, a review or CI can settle.
Kevin's Dec 8 night note settled D.3b to D.8's format additions, the tile accent's widths, GitHub's Mac shortage (a
line in the report, rerun up to three times) and `mcp/.away` (gone). His second Dec 18 note answered the twelve of that
day's report; the answers are in "start here". Still his:

- **The hook PR a cloud session can't open (Kevin, Dec 18):** the first job in "start here" ends with a pushed branch.
  Kevin opens and merges that one PR by hand; until then a cloud session pushes branches and opens or merges nothing.
- **What waits for his PC (Kevin, Dec 18):** the second Dec 12 note's four (they are in his private notes and nowhere
  else); the second token measurement (the script stays on his PC; due two working days after Dec 18); anything that
  needs his sample files; the by-hand Windows checks.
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
- **Until the hook PR of "start here" is merged,** it can't open or merge a PR: `deletes.ts` refuses the `gh api`
  writes that replace `gh pr`. It pushes its branch and says so in chat.
- **From November, not checked again on Dec 18:** it can't run the desktop app, the installers or anything on a Mac or
  on Windows (the checkpoint's jobs do). The Rust tests need the ffmpeg sidecars in `src-tauri/binaries`, built there
  with `scripts/ffmpeg/build.sh` (see `scripts/ffmpeg/README.md`) or left to CI. The archived section also has the way
  to type-check the Windows code from Linux.

## Open branches and pull requests

- **PR #1, `claude/add-core-features-qkifh` (draft):** from before the v2 rebuild. Leave it alone; it's Kevin's to
  close.
- Every other branch on the remote is merged work, or a `checkpoint/*` branch (CI runs only).

## Where the work stands

A new "start here" replaces the one before it, and the old one goes to the top of docs/handoff-archive.md in the same PR
(Kevin, Dec 14). Gate checklists, reviews and older decisions are there too.

### Next session: start here (Dec 18, second note: Kevin's twelve answers; what only his PC held, for a session there or in the cloud)

- **Stopped mid-work (Kevin, Dec 18, 21:47 UTC): the conversion is unfinished on the pushed branch
  `feat/whole-backup-3`** (no PR; head 1b7de528, on `v2` e2da1040). It holds, in order: the format text for answer 9
  (docs/SBD_FORMAT.md, two bullets); D.3a built and not reviewed (a failed-check copy kept as it is, and the five small
  items; its builder's run: lint clean, 716 Rust tests, 7,308 unit tests); one commit marked UNFINISHED with the
  conversion's first two edits, never compiled or tested. On that head one unit test is red,
  `src/core/i18n/i18n.test.ts › errors raised below the UI › cover every message the Rust commands send` (a new
  refusal's words have no entry yet), and clippy will refuse the dead code. Go on from
  docs/briefs/whole-backup-3b-conversion.md, whose first section says where its builder stopped and what the next
  brief must settle; then the break-it review over the whole branch (docs/briefs/whole-backup-3-review.md, with
  docs/briefs/whole-backup-3a-failed-kept.md), the fixes, a checkpoint that is `v2` plus this PR alone
  (`checkpoint/dec18-f` was never used), and the docs (the section's "To build" lines, the rule file,
  docs/ALPHA_TEST.md). Merged on Dec 18 after the morning's eleven: #378 and #380 (docs) and #379 (a test).
- **Who goes on:** a session on Kevin's PC or a cloud session on this repository (see "What a cloud session can and
  can't do"). What a builder needs that was only in Kevin's private notes is now below or in the two files of
  docs/briefs this section names. They hold decisions and limits; the main session still writes each complete brief.
- **The last chat's first checks** (Dec 18, on Kevin's PC): Claude Code 2.1.348 (the VS Code extension's; the `claude`
  on PATH is still 2.1.302); the chat ran on Fable 5.2. Each of the five hooks refused one harmless command: `git add
  -A --dry-run` (staging.ts), `git reset --hard HEAD` on a clean tree (deletes.ts), `npx vitest --version`
  (installs.ts) and, read by the hook on stdin as a subagent's call (the JSON carries an `agent_id`), `gh pr list`
  (subagent.ts) and `git merge --no-commit --no-ff HEAD` (merge.ts). Its first builder run, later that day, recorded
  claude-opus-5-5, so the model check passed; no reviewer ran. A new chat's first builder run is the model check, as
  always.
- **First for a cloud session, before anything else: the two `gh api` writes.** It can't open or merge a PR: `gh pr`
  fails there, and `deletes.ts` refuses the `gh api` writes that replace it. Kevin, Dec 18: add two to the five of
  `GH_API_WRITES`, for the main session only. His words, the files and the tests are in
  docs/briefs/hooks-gh-api-open-merge.md. The session builds it from a brief with a break-it review, pushes the branch
  and stops there: Kevin opens and merges that one PR by hand. On his PC, `gh pr` goes on as before. Kevin settled the
  brief's readings in his third Dec 18 note (the strict ones; a file for a title or a body only from test-results/).
  A session on his PC leaves this job to a cloud session unless it reaches the end of the list.
- **Then, in Kevin's order:**
  1. The conversion of the earlier whole copy into the store's form, the last step of the one complete backup copy:
     docs/briefs/whole-backup-conversion.md. It carries Kevin's answer 9 and the five small items from #376's last
     review. Begun and unfinished on `feat/whole-backup-3`: the first bullet above.
  2. A reorder from a copy with the History label, as one format change.
  3. The ffmpeg build on UCRT64, in its own PR with a full checkpoint.
  4. The tile accent's numbers on WebKit.
  5. A fix for any test that has failed twice.
- **2, the reorder from a copy (Kevin, Dec 13), inside these limits:**
  - only a move or reorder whose item, old parent and new parent are all inside the department's own folders, judged
    from the project's own records, never the file's word; anything else is outside the scope and never applied;
  - the engine's checks stay (no folder into itself or below itself), sort keys are read as untrusted strings (the
    guarded helpers of src/core/ops/order.ts), and the file's bounds stay;
  - a trusted copy's reorders apply on import like its other in-scope changes; otherwise they are reviewed in the
    file's group;
  - in the same format change, the History label for a root the project made for a copy (a department's root folder,
    which the project makes the first time its folder opens). An older version shows that step as "a step";
  - docs/SBD_FORMAT.md first (today it says a copy doesn't send a folder's move: "A move", under a department's
    folders), then the break-it review. The format text says what a version from before this does with such a file.
    Any format change beyond these two is Kevin's.
- **3, ffmpeg on UCRT64 (Kevin, Dec 13):** MSYS2 retired MINGW64 in March and is dropping packages from it. Same ffmpeg
  source, version and flags: only the environment and its package names change (scripts/ffmpeg/build.sh and its README
  name MINGW64 today; the brief also finds where the Windows installer job starts that shell). The pin doesn't move.
  The PR prints the sidecar's size and the DLLs it imports, before and after: nothing new ships beside it.
  docs/ALPHA_TEST.md gains a line. It changes what the Windows installer carries, so it merges only on a full
  checkpoint, both installers built and both launch checks passed.
- **4, the tile accent's numbers (Kevin, Dec 12):** two Mac timeouts came with the tile accent's tiles (#281), and two
  is enough: don't wait for a third. Measure the tile's ResizeObserver on WebKit: its callbacks, and the time to
  settle, on load and while a column is dragged, before and after #281. Kevin gets the numbers; what follows from them
  is his. WebKit runs only on the checkpoint's Mac job: two Mac runs, one for each side of #281.
- **5, tests that failed twice (Kevin, Dec 13):** a test that failed only under full-suite load and has now failed
  twice gets its fix, counting work instead of seconds where it can, as `editCost.test.ts` does; never a longer
  timeout. Named once so far, so a second time means a fix: `e2e/player.spec.ts:342`, "the frame's clip plays in the
  inspector, in to out, round and round, only when asked (2.8)" (Dec 18, a slow runner); `e2e/boardGrid.spec.ts:255`
  (Dec 13). Earlier ones are in docs/handoff-archive.md. Fixed after its second failure (#379, Dec 18):
  `src/features/history/history.test.ts`, "Show older steps › reads a page at a time, newest first, and an undo still
  names a step older than the page". It made 104 saved steps to fill the tile's page of 100 and now reads pages of 8.
  Every saved step in a unit test is a commit the node driver syncs to disk, about 11 ms alone and several times that
  under full-suite load: count the commits a test makes.
- **Kevin's answers to the twelve of Dec 18's report (his second note of that day):** kept as built: the `.xml` rule
  (1), the complete backup's mark (2), the first backup of each day as the whole one (3), and a project with a damaged
  stored file getting no new complete copy while the older one stays (4). A backup the app can't read is never pruned:
  left so for the alpha (5). No `icu_normalizer`: the table stays (6). Firefox is tried by hand at the alpha (7; its
  line is in docs/ALPHA_TEST.md). Checkpoints ahead of a merge: under "How to work" (8). A copy that fails its check
  is kept as it is, with its line in the format section, in the conversion PR (9). CLAUDE.md's line on when a changed
  agent file takes effect changes once a marker in a new chat shows it, no hurry (10). The compaction setting: a new
  chat is the cure (11). The standing items stand; the Dec 17 cache miss is left unless it happens again; the
  session's line count for Dec 11 to 13 (30,794) is the one to use; no change to the agent files (12).
- **Checkpoints a session may run on its own** (Kevin, Dec 13; standing, he said again in his third Dec 18 note): named
  for the day they are pushed, `checkpoint/decDD-a` to `decDD-j`; `checkpoint/baselines-decDDa` to `decDDc`; launch
  runs as needed, `checkpoint/launch-decDD-1` to `decDD-3`. A checkpoint is cited only for the tree it was. Several PRs
  may share one, as dec18-b did (Kevin, Dec 18): they merge one after another in one sitting, `v2`'s tree after the
  last equals the checkpoint's, and the report names all it held. If one can't merge, stop and tell Kevin. Dec 18 used
  dec18-a to dec18-e.
- **What waits for Kevin's PC:** the second Dec 12 note's four; the second token measurement; anything that needs his
  sample files; the by-hand Windows checks (docs/ALPHA_TEST.md). A cloud session starts none of them.
- **Tokens (Kevin, Dec 18), still standing:** a fix after a review goes to a fresh agent, or back to the same one
  inside five minutes (a finished agent sent more work late pays for its whole context again). A wait on a builder, a
  PR's checks or a checkpoint is one background wait that ends when the thing ends or after 45 minutes, never a loop
  of short looks.
- **Reports (Kevin, Dec 13):** one report when the session stops or the day ends, and its last message is the whole
  summary: every open question written out in full with a recommendation, never a pointer to a file or an earlier
  message. It lists every PR merged, with the checkpoint that proved it and whether its own checks were green on
  `v2`'s head; one line for each milestone built, with its format additions and what covers each; every failed or
  flaky test by name and every refused command; what is left for the alpha, in the order to build it, and what Kevin
  must do by hand; then "Only Kevin". Stop starting new work while there is still budget to finish what is open and
  write the report. The alpha is everything through Phase 7, departments by file, the list above and the second Dec 12
  note's four; Phase 8 comes after Kevin's alpha test. When all of it is merged, Kevin is told the alpha is ready.
- **How to work** (the habits from "Before every push" down were kept only in the PC session's own memory):
  - A checkpoint may be started ahead of the merge beneath it (Kevin, Dec 18). If the PR beneath changes after the
    push, the checkpoint above it is void and runs again.
  - A reviewer reading one branch while a builder is on another reads the touched files from a copy written under
    test-results/. `v2` is merged into a PR's branch without the working tree (`git merge-tree --write-tree`, `git
    commit-tree`, then a push that names the commit and the branch in full: the hook refuses a push whose target it
    can't read). A design that guards data gets its review before any code.
  - Before every push: the whole unit suite, then the names check in front of the push, joined by `&&`, never `;`
    (`node scripts/addedNames.ts origin/v2 && git push …`).
  - A docs-only PR merges on the main session's own read of its whole diff: no checkpoint. Checkpoints run no unit
    tests: only a PR's own checks run Vitest and the mcp tests, so they are read before every merge.
  - Never Prettier: single quotes, about 120 columns, by hand.
  - A piped end-to-end run hides its failures: read the passed and failed counts, not the exit code. Nothing else
    runs beside a local end-to-end run (no edits, lint or Vitest): that once made seven false failures. On Kevin's PC
    only the touched specs run; the whole suite goes to GitHub.
  - Text that holds backticks reaches a command through a file, never inline: the shell runs what is between them.
  - A set-up command runs alone and is checked before any agent starts.
  - A refused command is reported with its exact words and the refusal's, and the work moves on.
  - A dependency request states the release notes and every advisory against that version or fixed later.
  - No phase waits on a by-hand pass: each milestone adds its lines to docs/ALPHA_TEST.md.
  - "Start here" is kept current after every milestone, and every report ends with "Only Kevin".

## Not in the repo

`REPORT.local.md` and the Phase 2 plan's working copy stay on Kevin's PC; everything a session needs from them is
above or in `docs/PLAN.md`. The permission rules file (`.claude/settings.local.json`) is local to that PC too.

So are Kevin's notes and reports, the plans for features not yet built, the token script and its results, his sample
files (`private/`, git-ignored) and the PC session's own memory. What a builder needs from them went into "start here"
and docs/briefs on Dec 18 (Kevin's second note of that day); the second Dec 12 note's four were left out on purpose.
