# Handoff

Written Nov 5, 2026, at a pause, so the work can go on from a cloud session that has only GitHub; updated Nov 9 at the Phase 3 gate (first updated Nov 6 after
2.3a, D1, D2 and 2.3b, all merged). Read `CLAUDE.md` first (the working rules), then `docs/PLAN.md` (scope, phases, status), then this file.
It replaces nothing in either; it says where the work stands and what comes next.

## Only Kevin (keep current; the same list ends every report)

What only Kevin can do or answer, one line each, with what it unblocks. Nothing a session, a review or CI can settle.
Kevin's Dec 8 night note settled D.3b to D.8's format additions, the tile accent's widths, GitHub's Mac shortage (a
line in the report, rerun up to three times) and `mcp/.away` (gone). His second Dec 18 note answered the twelve of that
day's report; the answers are in "start here". Still his:

- **To unblock checkpoint one (Dec 27):** "Re-run failed jobs" on run 51704129488, and "Ready for review" on #386. Both
  are in "start here". A cloud session can do neither.
- **The Windows probe (Dec 19):** are Google Drive's streaming drive (`G:\My Drive`) and Box Drive known as synced? Its
  line is in docs/ALPHA_TEST.md on `docs/alpha-test-proven`.
- **Left as they are by his answer (Dec 20):** the two format questions of a copy's folder move (an update can't tell the
  copy which moves the project rejected; an older version applies a pending copy move without the new checks).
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
- **PRs from there (since #382, Dec 19):** it opens a PR against `v2` and merges one through `gh api`, each call alone on
  its line. What it still can't do is in "start here", under "What no other file says".
- **From November, not checked again on Dec 18:** it can't run the desktop app, the installers or anything on a Mac or
  on Windows (the checkpoint's jobs do). The Rust tests need the ffmpeg sidecars in `src-tauri/binaries`, built there
  with `scripts/ffmpeg/build.sh` (see `scripts/ffmpeg/README.md`) or left to CI. The archived section also has the way
  to type-check the Windows code from Linux.

## Open branches and pull requests

- **PR #1, `claude/add-core-features-qkifh` (draft):** from before the v2 rebuild. Leave it alone; it's Kevin's to
  close.
- **#386, `fix/clippy-new-rust` (draft)**, and the other unmerged branches: the table in "start here" (Dec 27).
- Every other branch on the remote is merged work, or a `checkpoint/*` branch (CI runs only).

## Where the work stands

A new "start here" replaces the one before it, and the old one goes to the top of docs/handoff-archive.md in the same PR
(Kevin, Dec 14). Gate checklists, reviews and older decisions are there too.

### Next session: start here (Dec 27: the merge phase stopped between checkpoint one and its first merge)

Written Dec 28 by the cloud session that stopped, at Kevin's word (his Dec 27 note), for a session that knows nothing. He
goes on from his PC. **His go-ahead to merge without asking has ended:** a session merges only once he gives it again.

- **Where it stands:** `v2` is e8209884 (#385). Nothing may merge into it before checkpoint one's three PRs, docs
  included, or `checkpoint/dec25-a` stops counting. No run is going.
- **Checkpoint one = `checkpoint/dec25-a`** (62007264, run 51704129488): `v2` + #386 + `ci/mac-shards` +
  `build/ffmpeg-ucrt64`, merged in that order.
  - Green: Advisories, the shard check, Smoke, the ffmpeg sources, the Windows installer with its launch check, Linux
    end to end (795 passed), Mac end to end 1/3 (277) and 3/3 (265). No failed or flaky test.
  - Never ran: Mac end to end 2/3 and the Mac installer. GitHub had no Mac free and cancelled them after 15 minutes.
  - To finish: rerun the two ("Re-run failed jobs"; from a PC `gh run rerun 51704129488 --failed`) and take #386 out of
    draft (`gh pr ready 386`). GitHub reruns a run for 30 days, so until Jan 24. After that, push the same tree again
    under a new checkpoint name.
  - Then the three merge in that order. After each merge, `v2` goes into the next branch and its own checks run again.
    After the third, `git diff origin/v2 origin/checkpoint/dec25-a` prints nothing.
- **Checkpoint two = `wip/checkpoint-two`** (b7fdc5f3), never run on GitHub: `v2` at 0939e388 + #385 + the two CI and
  build branches + the twelve below, in the table's order.
  - Green on a cloud machine, on the same tree but for one added test: lint, 7,793 unit, 229 mcp, 767 Rust. The added
    test then passed alone.
  - Before its push: merge the new `v2` into it. A trial merge with dec25-a on Dec 28 had no conflict. Then run the
    checks, and push it as a checkpoint named for that day.
  - Three conflicts were resolved by hand, and a reviewer read both sides and each result: `backup.rs`
    (`give_file_own_id`) and `nodeDriver.ts` (`configure`) in 362264a2, and an import line of `mcp/test/tools.test.ts` in
    b1ae1cd6. 362264a2 also adds what neither branch had: the trigger check on Open backup's draft and on the
    conversion's partial, and `trusted_schema` off in `store::quick_check`. 7ea42619 tests the partial's check. The
    draft's check has no test: no hook sits between the source's check and the copy.
  - Its PRs then merge one after another in the table's order. For the two branches with conflicts, take the chain's own
    resolution, never a new one: 7ea42619 for `fix/sbd-no-triggers`, b1ae1cd6's `tools.test.ts` for
    `fix/mcp-folder-names`. At the end `v2`'s tree is the checkpoint's.
- **Last, each a docs PR on its own checks:** `docs/mcp-up-to-date`, then `docs/alpha-test-proven` (read again against
  what really merged), then this branch, `docs/dec27-handoff`. Bring this section up to date first.

Every unmerged branch, in merge order. "Own suite" is lint, unit and Rust or mcp tests on the branch itself, on a cloud
machine. None but #386 has a PR yet.

| Branch | Head | What it does | What proved it |
|---|---|---|---|
| `fix/clippy-new-rust` (#386, draft) | c2bf884c | two lines for Rust 1.101's clippy; hono 4.13.26 in mcp/ | its own checks, all green; dec25-a but for the Mac installer. It changes Rust, so it needs both installers |
| `ci/mac-shards` | 2705f0b9 | the Mac suite on three Macs | dec25-a: the shard check, 1/3 and 3/3; 2/3 never ran |
| `build/ffmpeg-ucrt64` | 6f4d5314 | the Windows sidecars on UCRT64 | dec24-a and dec25-a: the Windows installer and launch check |
| `feat/whole-backup-3` | c9891461 | the older whole backup shrinks to the store's form | dec19-f, all green (Mac 792), on a `v2` that has moved; reviewed |
| `fix/sbd-no-triggers` | 9b54b2ea | a received .sbd holding a trigger or a view is refused | own suite; reviewed; conflicts, see above |
| `feat/copy-reorder` | 04a69351 | a department's copy can move its folders (change file version 3); the History label | own suite; three design reviews and a code review |
| `fix/backup-clock-back` | e82a6b29 | backups made after the clock goes back aren't pruned | own suite; its test failed first |
| `fix/lock-no-links` | 564040fa | the lock file is never written through a link | own suite; its test failed first |
| `fix/hospital-pin` | 2c004c78 | the hospital search sends the place rounded to about 100 m | own suite; its test failed first |
| `fix/callsheet-zone-named` | 19b4c400 | the call sheet names its time zone when a place's own is unknown | own suite; its test failed first |
| `fix/script-parse-linear` | c786995c | a hostile script no longer hangs the import | own suite; its test failed first |
| `fix/synced-windows-business` | 9402fdca | a business OneDrive or a Dropbox team folder is known as synced | own suite; its Windows part only on Kevin's PC |
| `feat/board-keyboard-size` | d24a9375 | a board item's size and turn from the keyboard (F6) | own suite; its new end-to-end tests first run on GitHub in checkpoint two |
| `fix/mcp-folder-names` | 69016c8d | the assistant gets no folder's or file's name, nor a hidden department's suggestions on them | own suite; its tests failed first; conflicts, see above |
| `fix/es-fetched-at` | 2a29b481 | a forecast fetched on another day says its day | own suite; its test failed first |
| `docs/mcp-up-to-date` | 486de7b2 | docs/MCP.md and the MCP rule file match the code; stands on `wip/checkpoint-two` | mcp tests; read against the code |
| `docs/alpha-test-proven` | 2d1f3f61 | which ALPHA_TEST lines CI already proves; new checks | read only |

Never to merge: `wip/checkpoint-two` (the chain above), `wip/checkpoint-two-old` (an earlier build of it, marked
UNFINISHED), `probe/tile-accent` (the measuring spec; it ran as dec19-d and dec19-e). #1 stays Kevin's.

**What no other file says**

- A cloud session can't rerun a job (GitHub answers 403), take a PR out of draft (`deletes.ts` refuses it) or download
  an artifact (its proxy blocks the host; `gh api …/actions/jobs/<id>/logs` works). So it never opens a PR as a draft.
- The app's own safety check refused a merge until Kevin gave his go-ahead in that chat. What he says in another chat
  doesn't count there.
- The hooks run from the working tree: on a commit older than #382 they refuse the PR writes. A `gh api` line that names
  a PR and also holds `;`, `&` or another command is refused, reads included. A push names the full sha.
- `v2` can go red with no change of ours: CI takes the newest stable Rust, and Advisories reads the day's advisories. Both
  happened on Dec 24. A PR meets both at once, so fixes for both go in one PR.
- The shards need two more Macs at once than before (four with the installer, not two). dec24-a got none and dec25-a
  got two. Whether that is worth it is Kevin's: merge as built, or keep the shards for days with Macs free.
- `npm run failed-tests` also reads the last local end-to-end run, however old: look at the report's date.
- A trigger whose row in the schema table is retyped as a table, or blank, needs no check of ours: SQLite itself refuses
  the file as malformed (tried on 3.53.1).
- The MCP server drops an argument a tool doesn't define; it doesn't refuse it. docs/mcp-up-to-date says so.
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

**Still standing from the section before this one** (now at the top of docs/handoff-archive.md): "How to work",
"Reports", "Tokens", "Checkpoints a session may run on its own" and "What waits for Kevin's PC". Its list is built but
for its fifth item, which waits for a test's second failure: `e2e/player.spec.ts:342` and `e2e/boardGrid.spec.ts:255`
have failed once each, and neither failed in a checkpoint since. After the merges the alpha is his to test. The sweep's ranked list was
only on the cloud machine; Kevin has it from chat, for his private notes.

## Not in the repo

`REPORT.local.md` and the Phase 2 plan's working copy stay on Kevin's PC; everything a session needs from them is
above or in `docs/PLAN.md`. The permission rules file (`.claude/settings.local.json`) is local to that PC too.

So are Kevin's notes and reports, the plans for features not yet built, the token script and its results, his sample
files (`private/`, git-ignored) and the PC session's own memory. What a builder needs from them went into "start here"
and docs/briefs on Dec 18 (Kevin's second note of that day); the second Dec 12 note's four were left out on purpose.
