// Guard hook (Dec 12): a subagent never merges, pushes or rebases (CLAUDE.md: the main session does all of git, and
// merges on a checkpoint). subagent.ts refuses gh whole already; this stays its own guard so the merge rule has one file
// to point at. The main session's calls pass. `node scripts/hooks/merge.ts` reads the call on stdin.

// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { baseName, commandWords, gitCall, isEntry, parse, refusal, run, type HookInput } from './shell.ts';

const HOOK = 'merge.ts';
const WHY = 'Merging, pushing and rebasing are the main session\'s.';

/** gh's options that take a value, so its subcommands and the API path are found after them. */
const GH_VALUES = new Set(['-R', '--repo', '-X', '--method', '-f', '-F', '--field', '--raw-field', '-H', '--header', '--input', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview']);

function ghRefusal(args: readonly string[]): string | null {
  const positional: string[] = [];
  let method = '';
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '-X' || arg === '--method') method = args[k + 1] ?? '';
    else if (arg.startsWith('--method=')) method = arg.slice('--method='.length);
    else if (/^-X./.test(arg)) method = arg.slice(2);
    if (arg.startsWith('-')) {
      if (GH_VALUES.has(arg)) k++;
      continue;
    }
    positional.push(arg);
  }
  if (positional[0] === 'pr' && positional[1] === 'merge') return '"gh pr merge"';
  if (positional[0] === 'api') {
    const path = (positional[1] ?? '').split('?')[0] ?? '';
    const mutation = /mergePullRequest|enablePullRequestAutoMerge/i.exec(args.join(' '));
    if (path.toLowerCase() === 'graphql' && mutation !== null) return `"gh api graphql" with ${mutation[0]}`;
    if (/\/merges?\/?$/i.test(path)) return `"gh api ${path}"`;
    if (method.toUpperCase() === 'PUT' && /(^|\/)pulls(\/|$)/i.test(path)) return `"gh api -X PUT ${path}"`;
  }
  return null;
}

export function check(input: HookInput): string | null {
  if (!input.subagent) return null;
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind !== 'command') continue;
    const words = commandWords(cmd.words);
    const git = gitCall(words);
    if (git !== null && (git.sub === 'merge' || git.sub === 'push' || git.sub === 'rebase')) {
      return refusal(HOOK, `a subagent runs no "git ${git.sub}"`, WHY);
    }
    if (baseName(words[0]) === 'gh') {
      const found = ghRefusal(words.slice(1));
      if (found !== null) return refusal(HOOK, `a subagent runs no ${found}`, WHY);
    }
  }
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
