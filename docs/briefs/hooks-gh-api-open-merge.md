# The guard hooks: two more `gh api` writes, so a cloud session can open and merge a PR (Kevin, Dec 18)

For the session that builds this. Its main session writes the builder's brief from this file, and a break-it review
follows. The branch is pushed and left: Kevin opens and merges this one PR by hand (until it is merged, no cloud session
can).

## Why

In a cloud session `gh pr` and `gh issue` fail: GitHub's proxy there refuses GraphQL. `gh api` (REST) and `gh run` work.
`scripts/hooks/deletes.ts` refuses every write through `gh api` but the five of `GH_API_WRITES`, each a POST (Kevin,
Dec 13), so such a session can push a branch and then neither open nor merge its PR. On Kevin's PC `gh pr` goes on as
before: this adds a second way and replaces nothing.

## Kevin's decision, in his words

Add two to the five, for the main session only (a subagent's gh stays refused):

- open a PR: `gh api repos/{owner}/{repo}/pulls` as a POST, only when a field the hook can read says base=v2;
- merge a PR: `gh api -X PUT repos/{owner}/{repo}/pulls/<number>/merge`, only when fields the hook can read say
  merge_method=merge and sha=<a full commit id>, so the head that merges is the head whose checks were read.

Title and body may be anything, a file too.

## What the code does today (read it again before the brief; line numbers as of `v2` on Dec 18)

- scripts/hooks/deletes.ts, about lines 595 to 800: `GH_API_WRITES` (five endpoint shapes), `GH_API_WRITE_PATTERNS`,
  `ghApiParts` (gh's own reading of the words: the positional ones, methods, fields with `typed` for `-F` and
  `--field`, headers, hosts), `ghApiWriteRefusal` (a write passes only when every method is POST, the one endpoint can
  be read and matches a pattern, the host is github.com and no header asks for another method) and `ghApiRefusal`
  (DELETE, `/merges`, `/git/refs`, GraphQL mutations).
- scripts/hooks/deletes.test.ts: "gh api writes (Kevin, Dec 13): refused unless on the short allow list" (about line
  556), with one assertion that pins the list itself (`expect(GH_API_WRITES).toEqual([...])`, about line 681). That
  assertion changes with the list, and the brief says so: a builder never changes an existing assertion unasked.
- scripts/hooks/subagent.ts refuses every gh command a subagent runs. That stays, and a test pins it for these two.
- gh's fields: `-f` and `--raw-field` send their text as it is; `-F` and `--field` type the value (`true`, `false`,
  `null`, a whole number) and read `@file`; `--input <file>` sends a file as the whole body, and then the hook can read
  no field of it.

## The readings, settled (Kevin, Dec 18, his third note: "the strict readings, all three")

- A file for a title or a body is taken only from test-results/, by a relative path with no `..`, never from standard
  input, so a private file can't become a PR's text (Kevin, Dec 18). So `-F body=@test-results/pr.md` passes, and
  `-F body=@-`, an absolute path, a path that starts anywhere else and one that holds `..` are refused.
- The list stops being "each a POST": an entry gains its method and the fields it requires. The merge is the only PUT,
  and only on `repos/OWNER/REPO/pulls/ID/merge`.
- "A field the hook can read": exactly one field of that name, given as `name=value` in the command's own words, its
  value plain text with nothing the shell fills in when it runs (no variable, no substitution, no `@file`), as the
  hook's `opaque` already judges. `base` is exactly `v2`; `merge_method` exactly `merge`; `sha` exactly 40 hex digits.
  They go with `-f`, so gh types nothing. The same name twice, or one the hook can't read: refused.
- `--input` is refused on both: the body would be a file the hook hasn't read. So "a file too" means `-F body=@<file>`
  (and `title`), under the rule above; the hook needn't read the file's content.
- Other fields: on opening, `title`, `body`, `head` and `draft`, nothing else; on merging, `commit_title` and
  `commit_message`, nothing else. Any other name is refused (`maintainer_can_modify`, `head_repo`, `issue`).
- Everything the five already refuse stays refused for these two: another host, GH_HOST, a header that asks for another
  method, a fragment, more than one endpoint, a method that can't be read, PowerShell's splitting.
- `gh pr merge` keeps its own rules on the PC (`--admin` and `-d` refused, as today). Through `gh api` only a merge
  commit passes: never a squash, a rebase or a branch deletion.

## Tests to add

- Allowed: the two calls as Kevin wrote them, with `{owner}/{repo}`, `:owner/:repo` and written-out names, a leading
  `/`, `--method PUT`, `-f` and `--raw-field`, `-F title=@test-results/title.txt`, `-F body=@test-results/pr.md`,
  `draft=true`.
- Refused, a file for a title or a body: `@-` (standard input); an absolute path, a drive path and a home path
  (`@/tmp/x`, `@C:/x`, `@~/x`); a path outside test-results/ (`@private/x.md`, `@.env`, `@docs/x.md`); `..` anywhere
  (`@test-results/../private/x.md`, with `\` too); a path from a variable or a substitution; the same after a `cd`
  that leaves the repo's root, where a relative path names another folder.
- Refused, opening: no `base`; `base=main`; `base=v2` twice; `base=v2` then `base=main`; `-F base=@file`; a `base` from
  a variable; `--input pr.json`; `pulls` with PATCH or PUT; `pulls/7` (an edit); a query string that names a `base`; a
  field name outside the list.
- Refused, merging: `pulls/7/merge` with POST, with no method, with no `sha`, a short `sha`, a `sha` from a variable or
  a substitution, `merge_method=squash` or `rebase`, no `merge_method`, `merge_method` twice, `--input`;
  `pulls/7/update-branch`; `pulls/7/requested_reviewers`.
- Both, from a subagent (subagent.ts) and through PowerShell.
- The list assertion gains the two entries; scripts/hooks/replay.test.ts and entry.test.ts stay green unchanged.

## Break-it questions for the reviewer

- Can a PR be opened against `main`, or any base but `v2`, by any spelling gh accepts (a nested field, a JSON body, a
  query string, a second `base`, gh's `{branch}` placeholder, a header)?
- Can a merge go through without a full commit id, with another merge method, or as another method than PUT?
- Can the two new entries let through a write that was refused before, on any other endpoint?
- Can a subagent reach either?
- Can `-F body=@<file>` or `-F title=@<file>` send a file from anywhere but test-results/ (a `.env` file,
  `.claude/settings.local.json`, anything under `private/`): by a link inside test-results/ that points out of it, a
  `cd` first, another spelling of the path, a second `body` field, or gh reading standard input?
- Does a call the hook can't read fail closed?

## Checks, and what not to touch

- `npm run lint`, the whole unit suite (`npm run test:unit`), then the names check in front of the push, joined by `&&`
  (`node scripts/addedNames.ts origin/v2 && git push …`).
- Not touched: `.claude/settings.json` (a session can't write it), the other four hooks, GitHub's rulesets, the
  workflows.
- CLAUDE.md's "Guard hooks" lines ("refused but five, each a POST") are the main session's to bring in step, in the
  same PR.
- It merges on its own checks: no checkpoint job runs the hooks' tests.

## Using the two, once merged

- As built after two break-it reviews (Dec 18-19): the call stands alone on its line (nothing before or after it, no
  redirection), from a session whose folder is the repo's root; every word is plain (no `$ % { } * ? [ ] "` or
  backslash, quoted or not), so a title with any of those comes from `-F title=@test-results/<file>`; only gh api's
  method, field, header and output-free options. A commit message that spells out such a call goes through `git
  commit -F <file>`.
- Open: `gh api -X POST repos/{owner}/{repo}/pulls -f base=v2 -f head=<branch> -f title=<title> -F
  body=@test-results/<file>`, run from the repo's root.
- Before a merge, as always: every one of the PR's own checks green on a commit that holds `v2`'s head, read by REST for
  that commit (`gh api repos/{owner}/{repo}/commits/<full id>/check-runs`); a missing check is a red check.
- Merge: `gh api -X PUT repos/{owner}/{repo}/pulls/<number>/merge -f merge_method=merge -f sha=<that full id>`. GitHub
  refuses it when the head has moved since, which is the point.
