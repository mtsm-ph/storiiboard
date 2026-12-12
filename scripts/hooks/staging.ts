// Guard hook (Dec 12): no staging everything. `git add -A`, `.`, `..`, `:/` and other pathspec magic, a top-level glob,
// `-u` without a path or `--force`, `git add` fed by xargs or find, and `git commit -a` or with paths would sweep in
// downloaded installers, logs and private notes (CLAUDE.md: stage explicit paths; the session commits only what's
// staged). Everyone, the main session included. `node scripts/hooks/staging.ts` reads the call on stdin; exit 2 refuses.

// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { commandWords, gitCall, isEntry, parse, refusal, run, type HookInput } from './shell.ts';

const HOOK = 'staging.ts';
const WHY = 'Stage each file by its path (git add src/a.ts e2e/b.spec.ts) and commit what is staged.';

/** Paths that mean "everything" or more than this folder. */
const EVERYTHING = new Set(['.', './', '*']);

/** True when a long option is `--name` or git's unique abbreviation of it (`--al` for `--all`). */
function longOption(arg: string, name: string): boolean {
  const option = arg.slice(2).split('=')[0] ?? '';
  return arg.startsWith('--') && option.length >= 2 && name.startsWith(option);
}

/** Why a pathspec stages more than the files it names, or null for a plain path. */
function pathRefusal(path: string): string | null {
  if (EVERYTHING.has(path)) return `"git add ${path}" stages everything`;
  if (/^(\.\.[\\/]?)+$/.test(path)) return `"git add ${path}" stages the folder above`;
  if (path.startsWith(':')) return `"git add ${path}" uses pathspec magic`;
  if (path.includes('$') || path.includes('`')) return `"git add ${path}" stages whatever a variable or substitution holds`;
  const top = path.split(/[\\/]/)[0] ?? '';
  if (top.includes('*')) return `"git add ${path}" stages a glob at the top of the repo`;
  return null;
}

function addRefusal(args: readonly string[], fed: boolean): string | null {
  if (fed) return '"git add" with paths from xargs or find stages files no one named';
  let update = false;
  let paths = 0;
  let options = true;
  for (const arg of args) {
    if (options && arg === '--') {
      options = false;
      continue;
    }
    if (options && arg.startsWith('--')) {
      if (longOption(arg, 'all') || arg === '--no-ignore-removal') return `"git add ${arg}" stages everything`;
      if (longOption(arg, 'force')) return `"git add ${arg}" stages ignored files`;
      if (longOption(arg, 'update')) update = true;
      if (arg.startsWith('--pathspec-from-file')) return `"git add ${arg}" stages paths no one named here`;
      continue;
    }
    if (options && /^-[a-zA-Z]+$/.test(arg)) {
      if (arg.includes('A')) return `"git add ${arg}" stages everything`;
      if (arg.includes('f')) return `"git add ${arg}" stages ignored files`;
      if (arg.includes('u')) update = true;
      continue;
    }
    const found = pathRefusal(arg);
    if (found !== null) return found;
    paths++;
  }
  if (update && paths === 0) return '"git add -u" without a path stages every changed file';
  return null;
}

/** Short options of `git commit` that take a value: the rest of the cluster, or the next word. */
const COMMIT_VALUES = 'mFCct';
/** Short options whose value, if any, is the rest of the cluster only (`-uall`, `-Skey`). */
const COMMIT_ATTACHED = 'uS';
/** Long options of `git commit` that may take their value as the next word. */
const COMMIT_LONG_VALUES = ['--message', '--file', '--template', '--author', '--date', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--trailer', '--cleanup'];

function commitRefusal(args: readonly string[], fed: boolean): string | null {
  if (fed) return '"git commit" with paths from xargs or find commits files no one staged';
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--') {
      if (k + 1 < args.length) return `"git commit -- ${args.slice(k + 1).join(' ')}" commits paths, not what is staged`;
      break;
    }
    if (arg.startsWith('--')) {
      if (longOption(arg, 'all')) return `"git commit ${arg}" commits every changed file`;
      if (arg.startsWith('--pathspec-from-file')) return `"git commit ${arg}" commits paths, not what is staged`;
      if (COMMIT_LONG_VALUES.includes(arg)) k++;
      continue;
    }
    if (/^-[a-zA-Z]/.test(arg)) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg.charAt(j);
        if (flag === 'a') return `"git commit ${arg}" commits every changed file`;
        if (COMMIT_ATTACHED.includes(flag)) break;
        if (COMMIT_VALUES.includes(flag)) {
          if (j === arg.length - 1) k++;
          break;
        }
      }
      continue;
    }
    return `"git commit ... ${arg}" commits paths, not what is staged`;
  }
  return null;
}

export function check(input: HookInput): string | null {
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind !== 'command') continue;
    const git = gitCall(commandWords(cmd.words));
    if (git === null) continue;
    const fed = cmd.fed === true;
    const found = git.sub === 'add' || git.sub === 'stage' ? addRefusal(git.args, fed) : git.sub === 'commit' ? commitRefusal(git.args, fed) : null;
    if (found !== null) return refusal(HOOK, found, WHY);
  }
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
