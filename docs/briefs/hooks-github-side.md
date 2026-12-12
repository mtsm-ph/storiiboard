# Brief: guard hooks, second round (Dec 12)

The five PreToolUse guard hooks (scripts/hooks/*.ts, shared reader shell.ts, wired in .claude/settings.json) gain the
refusals below, each with tests, and a replay shows what changes. Read CLAUDE.md's "Guard hooks" section and the
existing hooks and tests first; follow their style (refusal() messages, HOOK and WHY constants, one `check`).

## Do not touch
- .claude/settings.json and every other settings file: writes to them are blocked, and the main session hands those
  changes to Kevin. Do not try to work around the block.
- merge.ts and subagent.ts: no change.
- No existing test or assertion is weakened, skipped or removed (CLAUDE.md, Safety). If one must change, stop and
  report.
- No new dependency. No npx. Vitest only through `npm run test:unit -- <paths>`.

## 1. deletes.ts: GitHub's side
Refuse, for every caller (main session and subagents), with a WHY that says GitHub's branches, history and settings
change only by Kevin's hand or by a PR merge:
- `git push` with any of: `--delete`, `-d` (also inside a short-flag cluster), a refspec starting with `:` (`:name`),
  `--force`, `-f`, `--force-with-lease` (with or without `=value`), `--force-if-includes`, a refspec starting with `+`,
  `--mirror`, `--prune`, `--all`.
- `git push` whose destination is `v2` or `main`: the part after `:` in a refspec, or the whole refspec when it has no
  `:` (`git push origin v2`, `HEAD:v2`, `x:refs/heads/main`, `refs/heads/v2`). Compare branch names after stripping
  `refs/heads/`, case-insensitively (safe side).
- A bare `git push` / `git push origin` with no refspec when the checkout's current branch is v2 or main: read
  `<repo root>/.git/HEAD` (a file; `ref: refs/heads/v2`). If it can't be read, refuse (fail closed).
- Still passes: `git push origin v2:checkpoint/dec12-a`, `git push origin origin/v2:refs/heads/checkpoint/x`,
  `git push -u origin feat/x`, `git push origin HEAD:feat/x`, `git push` on a feature branch.
- `gh` with any subcommand word `delete` or starting with `delete` (`gh repo delete`, `gh release delete`,
  `gh release delete-asset`, `gh run delete`, `gh cache delete`, `gh label delete`, `gh secret delete`,
  `gh variable delete`, `gh ruleset …delete`, any future one): the non-option words before the first option.
- `gh api` with `-X DELETE`, `-XDELETE`, `-X=DELETE`, `--method DELETE`, `--method=DELETE` (any case).
- `gh pr merge` or `gh pr close` with `--delete-branch` or `-d` (also in a cluster); `gh pr merge --admin`.
- `gh repo edit`, `gh repo archive`, `gh repo rename`.
- The same through every wrapper the existing hooks already see through (xargs, find -exec, env, bash -c, a
  PowerShell call, a `&&` chain, a subshell): use shell.ts's parse and gitCall the way deletes.ts already does.

## 2. installs.ts: versions nobody named
Refuse:
- `npm update`, `npm up`, `npm upgrade`, `npm udpate` (npm's own aliases), and the pnpm and yarn equivalents
  (`pnpm update|up|upgrade`, `yarn upgrade|up|upgrade-interactive`).
- `npm audit fix` in any form (`--force`, `--audit-level`, through `-w`), and `pnpm audit --fix`, `yarn npm audit
  --fix` if the reader sees them. `npm audit` alone (a read) still passes.
- `cargo update`, unless it names exactly one crate (`-p <crate>` or `--package <crate>`, one only) and
  `--precise <version>` with an exact version (EXACT_CRATE_VERSION). `cargo update --manifest-path src-tauri/Cargo.toml
  -p ring --precise 0.17.14` passes; `cargo update`, `cargo update -p ring`, two `-p`, `--precise` without `-p`,
  `--aggressive`, `--recursive`, `--workspace` are refused.
- WHY: they move versions nobody named.

## 3. staging.ts: never staged
Refuse, however the add is spelled (`git add`, `git stage`, `git add -f`/`--force` already refused, `git add -- x`,
`./x`, `x/`, a quoted path, a path with backslashes, a folder that contains it, `git update-index --add`,
`git commit` with paths, through xargs or `-C <dir>`), any path that is or is under:
- `private/` (also `private` itself and any glob that starts there),
- `.claude/settings.local.json`,
- a file named `.env` or `.env.<anything>` in any folder.
The message names the path and says it stays on this computer. Paths are compared after normalising `./`, `\` and a
trailing `/`, case-insensitively.

## 4. .gitignore
Add, under a comment saying why (secrets and this computer's settings never enter the repo, Kevin Dec 12):
`.claude/settings.local.json`, `.env`, `.env.*`, `*.p12`, `*.pfx`, `*.pem`, `*.key`. Then show
`git ls-files -ci --exclude-standard` prints nothing (nothing tracked matches).

## 5. Tests
In the existing test files (deletes.test.ts, installs.test.ts, staging.test.ts), one `it` per shape above, refusals
and passes both, including the "still passes" lines. Run `npm run test:unit -- scripts/hooks`,
`node node_modules/typescript/bin/tsc --noEmit` and `node node_modules/eslint/bin/eslint.js scripts/hooks` (no npx).

## 6. Replay
Run `node scripts/hooks/replay.ts private/hook-replay/commands.jsonl` before your changes (save the output as
private/hook-replay/before-round2.txt) and after (private/hook-replay/after-round2.txt). These files hold real past
commands: they stay in private/, never in test-results/ or the repo. Report per hook the counts before and after, and
every command newly refused, cut to 120 characters, with any path that holds a user's home folder replaced by
`<home>`. A newly refused command the main session needs for its work (a push to a checkpoint or feature branch, a
`gh pr merge` without `-d`) is a bug: fix it.

## 7. Docs
CLAUDE.md's "Guard hooks" section: one line per hook on what it now also refuses. Keep the lines short.

## Report
Files changed; test counts per file before and after; the replay table; anything you couldn't do and why.
