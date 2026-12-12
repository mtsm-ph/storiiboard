# Brief: Claude Code guard hooks, the deny twins and the committed settings (Dec 12)

You may edit `.claude/` and `scripts/hooks/` for this brief, and CLAUDE.md's one new section named below. Nothing else
outside them except where this brief names a file. Never commit, push or merge.

## Goal

Five PreToolUse hooks that refuse common mistakes in shell commands, for the Bash tool and the PowerShell tool alike.
They are tripwires against mistakes, not a wall: a command inside a script file gets past them, and that's accepted.

## Facts already checked (Claude Code 2.1.302, this machine)

- A PreToolUse hook gets JSON on stdin: `tool_name` ("Bash" or "PowerShell"), `tool_input.command` (string),
  `hook_event_name`, `cwd`, and, only when a subagent made the call, `agent_id` and `agent_type` (e.g. "builder",
  "reviewer"). The main session's calls carry neither. This was tested live: treat either field being present (any
  value) as "a subagent made this call".
- Exit 2 blocks the call and stderr is shown to the model. Any other exit code, a crash, or a hook that fails to start
  lets the call through. Therefore every hook fails closed: the whole body in try/catch, and bad JSON, a missing or
  non-string `tool_input.command`, an unknown `tool_name` for the matcher, or any thrown error exits 2 with a short
  stderr line. Exit 0 with no output allows.
- Hooks run through Git Bash on Windows by default. Use `node "$CLAUDE_PROJECT_DIR/scripts/hooks/<name>.ts"` as each
  command, so a `cd` in the session doesn't break the path. Node is v24: plain TypeScript runs as is (type stripping),
  as scripts/addedNames.ts does. No enums, no parameter properties, no dependencies, no network, nothing written to
  disk, no environment read but what the input gives.

## Files

- `scripts/hooks/shell.ts`: the shared reader. `readInput(stdin text) -> { tool, command, subagent: boolean }` (throws
  on anything malformed); `segments(command) -> string[]`: the command split into simple commands on `;`, `&&`, `||`,
  `|`, `&` (not `&&`) and newlines, outside quotes; and, recursively, the inner text of `cmd /c ...`, `cmd /k`,
  `bash -c`, `sh -c`, `powershell`/`pwsh` `-Command`/`-c`/`-EncodedCommand` (decode the base64 UTF-16LE), `node -e`/
  `--eval`/`-p`, `python`/`python3`/`py` `-c`, `$(...)`, backticks in Bash and `& { ... }` in PowerShell. Heredoc
  bodies are kept as text and scanned too (a refusal is the safe side). Also `run(main)`: reads stdin, calls the
  hook's check, writes the reason to stderr and exits 2 on a refusal or any error, else exits 0.
- One file per hook, each exporting `check(input) -> string | null` (the refusal's reason, or null) and calling
  `run(check)` when it is the entry point (the `import.meta.url` / `pathToFileURL(process.argv[1])` test that
  scripts/addedNames.ts uses):
  1. `scripts/hooks/staging.ts`: refuses `git add` or `git stage` with `-A`, `--all`, `.`, `:/`, `:/.`, `*`, `-u`/
     `--update` without a path, `-f`/`--force`; `git commit` with `-a`, `-am`, any short-flag cluster holding `a`, or
     `--all`. Lets through `git add src/a.ts e2e/b.spec.ts`, `git add -p src/x.ts`, `git commit -F -`, `git commit -m x`.
  2. `scripts/hooks/subagent.ts` (only when `subagent` is true; the main session always passes): git is allowed only
     as `status`, `diff`, `log`, `show`, `blame`, `ls-files`, `grep`, `rev-parse`, `merge-base`, `cat-file` (global
     options before the subcommand, like `-C <dir>` or `--no-pager`, are read past; `-c key=value` before the
     subcommand is refused). Any other git subcommand is refused. `gh` is refused whole. Any command holding
     `--update-snapshots` or `-u` on `playwright test` is refused. This is an allow list: an unknown subcommand is
     refused.
  3. `scripts/hooks/deletes.ts` (everyone): refuses, wherever they appear among the segments: `rm`, `rmdir`, `unlink`,
     `shred`, `truncate`, `rimraf`, `del`, `erase`, `rd`, `ri`, `Remove-Item`, `Clear-Content`, `Clear-RecycleBin`,
     `find ... -delete`, `find ... -exec rm`, `xargs rm`; `.Delete(` on any object; `[IO.File]::Delete`,
     `[System.IO.Directory]::Delete` in any spelling; in node and python text `rmSync`, `rmdirSync`, `unlinkSync`,
     `fs.rm(`, `fs.unlink(`, `fs.rmdir(`, `fsPromises.rm`, `os.remove`, `os.unlink`, `os.rmdir`, `shutil.rmtree`,
     `Path(...).unlink`; `git clean`, `git worktree`, `git reset --hard`, `git restore` (any form), `git checkout --`
     and `git checkout .`, `git stash drop` and `git stash clear`, `git branch -D`; `robocopy` with `/MIR` or
     `/PURGE`; links of any kind: `mklink` anywhere, `ln` as a command, `New-Item` with `-ItemType` `Junction`,
     `SymbolicLink` or `HardLink` (any case, abbreviation `-it`/`-Type`), `fs.symlink`, `os.symlink`; `mv` or
     `Move-Item`/`move`/`mi` whose destination is outside the repo. `git rm` in any form. A refusal names the matched word. Lets through words inside a `-m` or `--message` value of `git
     commit` (the message is data), `grep -r rm src`, `echo "remove"`, `npm run lint`, and paths that merely contain
     the letters (`src/rmx.ts`, `docs/format.md`).
  4. `scripts/hooks/installs.ts` (everyone): refuses `npx`, `npm exec`, `pnpm dlx`, `pnpm exec`, `yarn dlx`, `bunx` of
     a tool not in the repo's `node_modules/.bin` (read the directory listing once, from `$CLAUDE_PROJECT_DIR` or the
     input's `cwd`; that read is the one disk read allowed), and always `npx vitest` / `npx prettier` (CLAUDE.md: Vitest
     through `npm test` or `npm run test:unit`; never Prettier); `--yes`/`-y`/`--package` on npx; a download piped into a
     shell (`curl`/`wget`/`iwr`/`Invoke-WebRequest`/`irm`/`Invoke-RestMethod` with `| sh`, `| bash`, `| iex`,
     `| Invoke-Expression`, or `iex (...)` around one); `npm install`/`npm i`/`npm add`/`yarn add`/`pnpm add` naming a
     package without an exact version (`pkg@1.2.3` passes; `pkg`, `pkg@^1`, `pkg@latest`, a URL or git spec is
     refused; plain `npm install` and `npm ci` pass); `cargo install` without `--version <exact>` or `@x.y.z`; `cargo
     add` likewise; `pip`/`pip3`/`python -m pip` install, `winget`, `choco`, `scoop` install, `gh extension install`,
     whole.
  5. `scripts/hooks/merge.ts` (subagents only): refuses `gh pr merge` and any `gh api` call whose path ends in
     `/merge` or is `.../merges`, or with `-X PUT`/`--method PUT` on a pulls path; also `git merge`, `git push`,
     `git rebase`. (The subagent hook refuses gh whole already: this one stays as its own named guard so the merge
     rule has one file to point at.) The main session passes.
- `scripts/hooks/*.test.ts`: Vitest tests per hook: a table of commands it must refuse and a table it must let
  through, for Bash and for PowerShell spellings, main session and subagent, plus the fail-closed cases (bad JSON,
  no command, a non-string command, an encoded command that won't decode). Made-up commands and paths only
  (`C:/Users/robin/…`). Also a test that `.claude/settings.json` registers all five hooks on `Bash|PowerShell`, each
  with `"timeout": 10`, and that every deny in "The twins" below is present.
- `scripts/hooks/replay.ts`: `node scripts/hooks/replay.ts <file.jsonl>` reads lines `{ tool, sub, agentType,
  command }`, runs every hook's `check` on each (with `subagent` from `sub`), and prints, per hook, the count refused
  and each refused command on one line (truncated to 200 characters). It writes nothing. Its test uses a small made-up
  file built in the test.

## .claude/settings.json (new, committed)

```json
{
  "permissions": {
    "blockWritesOutsideWorkingDirectories": true,
    "deny": [ the path-free twins below, and the Agent and Workflow denies:
      "Agent(general-purpose)", "Agent(claude)", "Agent(fork)", "Agent(Explore)", "Agent(Plan)",
      "Agent(statusline-setup)", "Workflow" ]
  },
  "hooks": { "PreToolUse": [ { "matcher": "Bash|PowerShell", "hooks": [ five command hooks, timeout 10 each ] } ] }
}
```

Leave `.claude/settings.local.json` alone: the main session edits it.

## The twins (every Bash deny with its PowerShell twin)

Bash | PowerShell
- `rm *`, `rm` | `rm *`, `Remove-Item *`, `Remove-Item`
- `rmdir *` | `rmdir *`, `rd *`
- `unlink *` | `unlink *`
- `shred *` | `shred *`
- `truncate *` | `truncate *`, `Clear-Content *`
- `*Clear-Content*` | `Clear-Content *`
- `*Clear-RecycleBin*` | `Clear-RecycleBin *`
- `find * -delete*` | `*find * -delete*`
- `find * -exec rm*` | `*find * -exec rm*`
- `xargs rm*` | `xargs rm*`
- `del *` | `del *`, `erase *`, `ri *`
- `git clean*` | `git clean*`
- `git worktree *` | `git worktree *`
- `cmd *rmdir*`, `cmd *rd *`, `cmd *del *`, `cmd *erase *` | the same four
- `*mklink*` | `*mklink*`
- `ln *` | `ln *`
- `*New-Item*Junction*`, `*New-Item*SymbolicLink*`, `*New-Item*HardLink*` | `New-Item *Junction*`,
  `New-Item *SymbolicLink*`, `New-Item *HardLink*`
- `*IO.File]::Delete*`, `*IO.Directory]::Delete*` | the same two
- `*rimraf*` | `*rimraf*`

## Other edits

- `.claude/agents/builder.md`: the npx rule (lines 25 and 26) becomes: run only tools already in the repo's
  dependencies, nothing fetched through npx; Vitest only through `npm test` or `npm run test:unit -- <paths>`, never
  `npx vitest`; `npx playwright` is allowed. The baselines line becomes: "Never regenerate screenshot baselines; the
  main session does."
- `.claude/agents/reviewer.md`: add: any change under `.claude/` or `.github/` that the brief didn't ask for is a
  finding.
- CLAUDE.md: a new section `## Guard hooks (Dec 12)` after `## Safety`, five to eight lines: they guard against
  mistakes and are not a wall; each hook's file and what it refuses in a few words; they fail closed; if one refuses
  something the work needs, the hook is not changed to get through: the exact command goes to Kevin.

## Checks

- `npm run test:unit -- scripts/hooks` (never `npx vitest`), `npm run lint`. Both green. No end-to-end run.
- Feed each hook a sample stdin by hand with `node` and show it exits 2 for a refusal and 0 for a pass, and 2 for
  `not json`.

## Don't

- Don't touch `src/`, `e2e/`, `src-tauri/`, `.github/`, `package.json` or the lock files.
- Don't run any command the hooks would refuse to test them: the tests call `check()` with strings.
