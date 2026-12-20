// Guard hook (Dec 12): nothing is deleted, discarded, linked or moved out of the repo from a shell call, by anyone
// (CLAUDE.md, Safety: anything that should go, Kevin deletes; no worktrees or junctions). It names the word it matched. A
// `git commit` message is data, so a delete word inside one passes. Round 2: GitHub's side too, a push that deletes,
// forces or lands on v2 or main, and the gh calls that delete, merge past the rules or change the repo's settings (its
// one disk read for them is `.git/HEAD`, for a push that names no branch). `node scripts/hooks/deletes.ts` reads the
// call on stdin.

import { existsSync, readFileSync } from 'node:fs';
// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { argsQuoted, ASSIGNMENT, assignedVars, ENV_ASSIGNMENT, baseName, CdTracker, commandWords, findCommands, gitCall, isAbsolute, isEntry, parse, opaque, pwshSplits, refusal, resolvePath, run, runsElsewhere, sameFolder, scanText, UNREADABLE, xargsCommand, type Cmd, type HookInput } from './shell.ts';

export { resolvePath };

const HOOK = 'deletes.ts';
const WHY = 'Deleting, discarding, links and moves out of the repo are not done from a shell call: give Kevin the exact command.';

/** Commands that delete or link, by name (PowerShell's aliases for Remove-Item among them). */
const NAMES = new Set(['rm', 'rmdir', 'unlink', 'shred', 'truncate', 'rimraf', 'del', 'erase', 'rd', 'ri', 'remove-item', 'clear-content', 'clear-recyclebin', 'mklink', 'ln']);

/** Commands that change the folder later commands run in. */
const CD = new Set(['cd', 'set-location', 'sl', 'chdir', 'pushd', 'push-location']);

/** Matched anywhere in a command's words (a commit message aside) or in code. */
const ANYWHERE: readonly [RegExp, string][] = [
  [/rimraf/i, 'rimraf'],
  [/mklink/i, 'mklink'],
  [/clear-content/i, 'Clear-Content'],
  [/clear-recyclebin/i, 'Clear-RecycleBin'],
  [/IO\.(File|Directory)\]\s*::\s*Delete/i, '[IO.File]::Delete'],
  [/IO\.(File|Directory)\]\s*::\s*Create(Symbolic|Hard)Link/i, '[IO.File]::CreateSymbolicLink'],
  [/\.Delete\s*\(/, '.Delete('],
];

/** Matched in node and python text: what `node -e`, `python -c`, heredoc bodies and piped text run. */
const CODE: readonly [RegExp, string][] = [
  [/\brmSync\b/, 'rmSync'],
  [/\brmdirSync\b/, 'rmdirSync'],
  [/\bunlinkSync\b/, 'unlinkSync'],
  [/\bfsPromises\.(rm|unlink|rmdir)\b/, 'fsPromises.rm'],
  [/\bos\.(remove\w*|unlink|rmdir)\b/, 'os.remove'],
  [/\bshutil\.rmtree\b/, 'shutil.rmtree'],
  [/\bPath\s*\([^)\n]{0,200}\)\s*\.unlink\b/, 'Path(...).unlink'],
  [/\bos\.symlink\b/, 'os.symlink'],
  [/\bos\.link\b/, 'os.link'],
  [/\bsymlinkSync\b/, 'fs.symlink'],
  [/\blinkSync\b/, 'linkSync'],
  // `fs.rm(` and also `require('fs').rm(`, `fs.promises.unlink(`: in script text a `.rm(` is fs's.
  [/\.(rm|unlink|rmdir)\s*\(/, 'fs.rm('],
  [/\.symlink(Sync)?\b/, 'fs.symlink'],
  [/\.link\s*\(/, 'fs.link('],
  // Perl and Ruby: `unlink $f`, `File.delete`, `FileUtils.rm_rf`, File::Path's rmtree, `symlink`/`link` called.
  [/\bunlink\s*[($'"]/, 'unlink'],
  [/\bFile\.(delete|unlink|symlink|link)\b/, 'File.delete'],
  [/\bFileUtils\.(rm\w*|remove\w*|ln\w*)\b/, 'FileUtils.rm'],
  [/\brmtree\b/, 'rmtree'],
  [/\bsymlink\s*[($'"]/, 'symlink'],
  [/\blink\(|\blink\s+[$'"]/, 'link'],
  [/\b(system|exec)\s*\(?\s*['"](rm|rmdir|del|erase|rd|unlink|shred|rimraf)['"]/, 'system(rm)'],
];

/** Each git subcommand's long options this hook reads, so an abbreviation is known to be unique to one of them. */
const GIT_LONG: Record<string, readonly string[]> = {
  reset: ['hard', 'soft', 'mixed', 'merge', 'keep', 'quiet', 'patch', 'no-refresh', 'refresh', 'recurse-submodules', 'no-recurse-submodules', 'pathspec-from-file', 'pathspec-file-nul', 'intent-to-add'],
  checkout: ['force', 'ours', 'theirs', 'patch', 'track', 'no-track', 'guess', 'no-guess', 'orphan', 'overlay', 'no-overlay', 'detach', 'merge', 'conflict', 'quiet', 'progress', 'no-progress', 'ignore-skip-worktree-bits', 'ignore-other-worktrees', 'overwrite-ignore', 'no-overwrite-ignore', 'recurse-submodules', 'no-recurse-submodules', 'pathspec-from-file', 'pathspec-file-nul'],
  switch: ['create', 'force-create', 'detach', 'discard-changes', 'force', 'guess', 'no-guess', 'track', 'no-track', 'merge', 'conflict', 'orphan', 'quiet', 'progress', 'no-progress', 'ignore-other-worktrees', 'recurse-submodules', 'no-recurse-submodules'],
  push: ['all', 'branches', 'mirror', 'delete', 'tags', 'follow-tags', 'no-follow-tags', 'dry-run', 'porcelain', 'prune', 'no-prune', 'force', 'force-with-lease', 'no-force-with-lease', 'force-if-includes', 'no-force-if-includes', 'repo', 'set-upstream', 'thin', 'no-thin', 'quiet', 'verbose', 'progress', 'no-progress', 'recurse-submodules', 'no-recurse-submodules', 'verify', 'no-verify', 'signed', 'no-signed', 'atomic', 'no-atomic', 'push-option', 'receive-pack', 'exec', 'ipv4', 'ipv6'],
  branch: ['delete', 'force', 'move', 'copy', 'list', 'all', 'remotes', 'verbose', 'quiet', 'track', 'no-track', 'set-upstream-to', 'unset-upstream', 'color', 'no-color', 'column', 'no-column', 'sort', 'merged', 'no-merged', 'contains', 'no-contains', 'points-at', 'format', 'show-current', 'edit-description', 'create-reflog', 'abbrev', 'no-abbrev', 'ignore-case', 'omit-empty', 'recurse-submodules'],
};

/**
 * True when `arg` is the long option `--full` or an abbreviation of it: from two letters when no other option of that
 * subcommand starts the same way, as git reads it; from three letters always (an ambiguous one git refuses, and
 * refusing it here is the safe side).
 */
function long(arg: string, full: string, sub = ''): boolean {
  if (!arg.startsWith('--')) return false;
  const name = arg.slice(2).split('=')[0] ?? '';
  if (name.length < 2 || !full.startsWith(name)) return false;
  if (name.length >= 3) return true;
  return (GIT_LONG[sub] ?? [full]).filter((option) => option.startsWith(name)).length === 1;
}

/** A short option cluster (`-df`), not a long option. */
function cluster(arg: string): boolean {
  return /^-[a-zA-Z]+$/.test(arg);
}

/** True when `path` is the repo or inside it (case-insensitive on a drive path). */
export function insideRepo(path: string, root: string, cwd: string): boolean {
  const target = resolvePath(path, cwd);
  const repo = resolvePath(root, root).replace(/\/$/, '');
  const fold = (p: string): string => (/^[A-Z]:/.test(p) ? p.toLowerCase() : p);
  return fold(target) === fold(repo) || fold(target).startsWith(`${fold(repo)}/`);
}

/** Move-Item's options that take a value and aren't the destination. */
const MOVE_ITEM_VALUES = ['path', 'literalpath', 'lp', 'pspath', 'filter', 'include', 'exclude', 'credential'];

/** Where a move sends its files, or null when the words name no destination. */
export function destination(words: readonly string[], name: string, mode: Cmd['mode']): string | null {
  const args = words.slice(1);
  if (name === 'move-item' || name === 'mi' || (mode === 'pwsh' && (name === 'mv' || name === 'move'))) {
    // Named options out first; then the first positional is -Path (unless named) and the next -Destination.
    let named: string | null = null;
    let pathNamed = false;
    const positional: string[] = [];
    for (let k = 0; k < args.length; k++) {
      const arg = args[k] ?? '';
      if (arg.startsWith('-') && arg.length > 1) {
        const [option = '', attached] = arg.slice(1).toLowerCase().split(':');
        if (option === 'debug' || option === 'db') continue;
        if ('destination'.startsWith(option)) {
          named = attached ?? args[k + 1] ?? null;
          if (attached === undefined) k++;
          continue;
        }
        if (MOVE_ITEM_VALUES.some((full) => full.startsWith(option))) {
          if (option.startsWith('p') || option.startsWith('l')) pathNamed = true;
          if (attached === undefined) k++;
        }
        continue;
      }
      positional.push(arg);
    }
    return named ?? (pathNamed ? positional[0] : positional[1]) ?? null;
  }
  if (name === 'move') {
    const positional = args.filter((arg) => !arg.startsWith('/'));
    return positional.length >= 2 ? (positional[positional.length - 1] ?? null) : null;
  }
  const positional: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '-t' || arg === '--target-directory') return args[k + 1] ?? null;
    if (arg.startsWith('--target-directory=')) return arg.slice('--target-directory='.length);
    if (arg === '-S' || arg === '--suffix') k++;
    else if (!arg.startsWith('-')) positional.push(arg);
  }
  return positional.length >= 2 ? (positional[positional.length - 1] ?? null) : null;
}

function moveRefusal(words: readonly string[], name: string, cmd: Cmd, input: HookInput, afterCd: boolean): string | null {
  const dest = destination(words, name, cmd.mode);
  if (dest === null) return null;
  const said = `"${words[0] ?? name}" to "${dest}"`;
  const root = input.projectDir ?? input.cwd;
  if (root === undefined) return `${said}, with no repo folder known to check it against`;
  if (/^~|[$%`]/.test(dest)) return `${said}, a destination that can't be read before it runs`;
  // After a `cd` the folder a relative path starts from isn't known: only an absolute path in the repo passes.
  if (afterCd && !isAbsolute(dest)) return `${said}, a relative destination after a change of folder`;
  if (!insideRepo(dest, root, input.cwd ?? root)) return `${said}, outside the repo`;
  return null;
}

/**
 * True when a lone `git checkout` word reads as a path: `.`, `./` or pathspec magic, a last part with a file extension
 * (`a.ts`), or a file or folder that exists from the repo's root or the call's folder (read only, nothing written).
 */
function namesPath(word: string, input: HookInput): boolean {
  if (word === '.' || word === './' || word.startsWith(':')) return true;
  if (/\.[A-Za-z][A-Za-z0-9]*$/.test(word.split(/[\\/]/).pop() ?? '')) return true;
  const exists = input.exists ?? ((path: string): boolean => existsSync(path));
  const roots = [input.projectDir, input.cwd].filter((root): root is string => root !== undefined);
  if (roots.length === 0) return exists(word);
  return roots.some((root) => exists(resolvePath(word, root)));
}

function gitRefusal(words: readonly string[], input: HookInput): string | null {
  const git = gitCall(words);
  if (git === null || git.sub === null) return null;
  const args = git.args;
  if (['clean', 'worktree', 'restore', 'rm'].includes(git.sub)) return `it runs "git ${git.sub}"`;
  const sub = git.sub;
  const has = (full: string): boolean => args.some((arg) => long(arg, full, sub));
  if (sub === 'reset' && has('hard')) return 'it runs "git reset --hard"';
  if (sub === 'checkout') {
    // A path can't always be told from a branch: only a lone branch that is no path here (or `-b new [start]`, `-`)
    // passes.
    if (has('force') || args.some((arg) => cluster(arg) && arg.includes('f'))) return 'it runs "git checkout -f"';
    for (const full of ['ours', 'theirs', 'patch', 'pathspec-from-file']) {
      if (has(full)) return `it runs "git checkout --${full}"`;
    }
    if (args.some((arg) => cluster(arg) && arg.includes('p'))) return 'it runs "git checkout -p"';
    if (args.includes('--')) return 'it runs "git checkout --"';
    const positional: string[] = [];
    let newBranch = false;
    for (let k = 0; k < args.length; k++) {
      const arg = args[k] ?? '';
      if (['-b', '-B', '-c', '-C', '--orphan'].includes(arg)) {
        newBranch = true;
        k++;
      } else if (!arg.startsWith('-')) positional.push(arg);
    }
    if (positional.length >= 2) return `it runs "git checkout ${positional.join(' ')}", which can discard changes to paths`;
    const only = positional[0];
    if (only !== undefined && !newBranch && namesPath(only, input)) return `it runs "git checkout ${only}", and ${only} is a path: it would discard its changes`;
    return null;
  }
  if (sub === 'switch') {
    if (has('discard-changes')) return 'it runs "git switch --discard-changes"';
    if (has('force') || args.some((arg) => cluster(arg) && arg.includes('f'))) return 'it runs "git switch --force"';
    return null;
  }
  if (sub === 'stash') {
    const action = args.find((arg) => !arg.startsWith('-'));
    if (action === 'drop' || action === 'clear') return `it runs "git stash ${action}"`;
    return null;
  }
  if (sub === 'branch') {
    const shorts = args.filter(cluster).join('');
    const del = shorts.includes('d') || has('delete');
    const force = shorts.includes('f') || has('force');
    if (shorts.includes('D') || (del && force)) return 'it runs "git branch -D"';
  }
  return null;
}

const GITHUB_WHY = "GitHub's branches, history and settings change only by Kevin's hand or by a PR merge: give Kevin the exact command.";
const GIT_WRITE_WHY = "The repo's .git folder (its config, refs and hooks) changes only through git commands the hooks read: give Kevin the exact command.";

/** Branches only Kevin or a PR merge moves, compared lower case (the safe side on a case-insensitive disk). */
const PROTECTED = new Set(['v2', 'main']);

/** git push's options that take the next word as their value. */
const PUSH_VALUES = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec']);

/** git push's long options that delete, rewrite or push more than the branches named. */
const PUSH_REFUSED = ['delete', 'force', 'force-with-lease', 'force-if-includes', 'mirror', 'prune', 'all', 'branches'];

/**
 * Config keys that change what a push does or where it goes, or what git runs (an alias, a pager, an editor, a hook, a
 * credential helper, a filter): never set from a call.
 */
const PUSH_KEYS =
  /^(alias\..+|help\.autocorrect|push\.default|remote\..+\.(push|mirror|url|pushurl)|url\..+\.(insteadof|pushinsteadof)|include\..*|includeif\..*|core\.(pager|editor|sshcommand|hookspath|fsmonitor|askpass)|credential\.(.+\.)?helper|sequence\.editor|diff\.external|gpg\.program|pager\..+|filter\..+)$/i;

/** Sections whose rename or removal changes the same. */
const PUSH_SECTIONS = /^(alias|remote|push|help|url|include|includeif|core|credential|sequence|diff|gpg|pager|filter)(\.|$)/i;

/** Environment variables that hand git settings no command line shows. */
const GIT_CONFIG_ENV = /^GIT_CONFIG(_COUNT|_KEY_\w+|_VALUE_\w+|_PARAMETERS|_GLOBAL|_SYSTEM)?$/;

/** What earlier commands in the same call did that a push depends on. */
interface PushContext {
  /** GIT_DIR or GIT_WORK_TREE was set: the push may act on another repo. */
  gitEnv: boolean;
  /** A GIT_CONFIG* variable was set: git runs with settings no command line shows. */
  configEnv: boolean;
  /** Where a `cd` went: undefined for none, null for a folder that can't be read. */
  cd: string | null | undefined;
  /** GH_HOST was set to something other than github.com (its value as written, or `?` when it can't be read). */
  ghHost?: string;
  /** The call defines a shell function: where a later command runs can't be read (Dec 18). */
  defines?: boolean;
}

function branchName(ref: string): string {
  return ref.replace(/^refs\//i, '').replace(/^heads\//i, '');
}

function protectedBranch(ref: string): boolean {
  return PROTECTED.has(branchName(ref).toLowerCase());
}

/** A short option's letters up to its first `=` (`-md=true` is `md`), or '' for a long option or no option. */
function shortFlags(arg: string): string {
  if (!/^-[^-]/.test(arg)) return '';
  const head = arg.slice(1).split('=')[0] ?? '';
  return /^[a-zA-Z0-9]+$/.test(head) ? head : '';
}

/** The repo's root, or a throw when no repo folder is known. */
function repoRoot(input: HookInput): string {
  const root = input.projectDir ?? input.cwd;
  if (root === undefined) throw new Error('no repo folder known');
  return root;
}

/**
 * The folder git runs in for this call: the call's (after its cds), then each `-C <dir>`; a throw for `--git-dir`,
 * `--work-tree` or a `-C` that can't be read before it runs.
 */
function gitRunsIn(words: readonly string[], input: HookInput, ctx: PushContext): string {
  const root = repoRoot(input);
  let dir = ctx.cd ?? input.cwd ?? root;
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    if (!word.startsWith('-')) break;
    if (word.startsWith('--git-dir') || word.startsWith('--work-tree')) throw new Error(`${word} names another repo`);
    if (word === '-C') {
      const next = words[k + 1] ?? '';
      if (UNREADABLE.test(next) || /^~|[(]/.test(next)) throw new Error(`-C ${next} can't be read before it runs`);
      dir = resolvePath(next, dir);
      k++;
    } else if (word === '-c' || word === '--config-env') k++;
  }
  return dir;
}

/**
 * The branch the checkout is on, from `.git/HEAD`, '' when HEAD is detached; a throw when it can't be read, which the
 * caller refuses. A reftable repo keeps HEAD elsewhere (its `.git/HEAD` says `.invalid`): refused too.
 */
function currentBranch(gitDir: string, input: HookInput): string {
  const exists = input.exists ?? ((path: string): boolean => existsSync(path));
  if (exists(`${gitDir}/reftable`)) throw new Error('the repo keeps its refs in a reftable');
  const read = input.readText ?? ((path: string): string => readFileSync(path, 'utf8'));
  const head = read(`${gitDir}/HEAD`).trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
  if (ref !== null) {
    const branch = ref[1] ?? '';
    if (branch === '' || branch.startsWith('.')) throw new Error(`.git/HEAD names "${branch}"`);
    return branch;
  }
  if (/^[0-9a-f]{40,64}$/i.test(head)) return '';
  throw new Error('.git/HEAD holds neither a branch nor a commit');
}

/**
 * Why the repo's `.git/config` makes a push without `src:dst` push more than it names: a remote's `push` or `mirror`, a
 * `push.default` other than simple, current or nothing, or an include (another file's settings); null when none. A throw
 * when it can't be read.
 */
function configRefusal(gitDir: string, input: HookInput): string | null {
  const read = input.readText ?? ((path: string): string => readFileSync(path, 'utf8'));
  const text = read(`${gitDir}/config`);
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/^\s+/, '');
    const header = /^\[([^\]]*)\]\s*/.exec(line);
    if (header !== null) {
      section = (header[1] ?? '').trim().split(/[\s."]/)[0]?.toLowerCase() ?? '';
      if (section === 'include' || section === 'includeif') return 'the repo\'s config includes another file';
      line = line.slice(header[0].length);
    }
    const entry = /^([A-Za-z][\w-]*)\s*(=\s*(.*))?$/.exec(line);
    if (entry === null) continue;
    const key = (entry[1] ?? '').toLowerCase();
    const value = (entry[3] ?? '').trim().replace(/^"|"$/g, '').toLowerCase();
    if (section === 'remote' && (key === 'push' || key === 'mirror')) return `the repo's config sets remote.*.${key}`;
    if (section === 'push' && key === 'default' && !['simple', 'current', 'nothing'].includes(value)) return `the repo's config sets push.default ${value}`;
  }
  return null;
}

function pushRefusal(cmd: Cmd, words: readonly string[], args: readonly string[], input: HookInput, ctx: PushContext): string | null {
  // Every word, an option's value included: a variable can expand to `+x`, `:x` or several refspecs, and PowerShell
  // reads `("v2")` and `a,b` as more than their text.
  const quoted = argsQuoted(cmd, args);
  const unreadable = args.find((arg, k) => opaque(arg, cmd.mode, quoted[k] ?? false));
  if (unreadable !== undefined) return `it runs "git push ... ${unreadable}", which can't be read before it runs`;
  const positional: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--') {
      positional.push(...args.slice(k + 1));
      break;
    }
    if (arg.startsWith('--')) {
      if (PUSH_REFUSED.some((option) => long(arg, option, 'push'))) return `it runs "git push ${arg}"`;
      if (PUSH_VALUES.has(arg)) k++;
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      // `-o` takes the rest of its cluster, or the next word, as its value.
      const flags = shortFlags(arg);
      const o = flags.indexOf('o');
      if (/[df]/.test(o < 0 ? flags : flags.slice(0, o))) return `it runs "git push ${arg}"`;
      if (o >= 0 && o === flags.length - 1 && !arg.includes('=')) k++;
      continue;
    }
    positional.push(arg);
  }
  if (ctx.gitEnv) return 'it runs "git push" after GIT_DIR or GIT_WORK_TREE is set, so the repo it pushes from is not known';
  const root = input.projectDir ?? input.cwd;
  if (ctx.cd !== undefined && (ctx.cd === null || root === undefined || !sameFolder(ctx.cd, root))) {
    return 'it runs "git push" after a cd to a folder other than the repo\'s root';
  }
  // The first word is the remote; the rest are refspecs (`src:dst`, or one name that is both).
  const refspecs = positional.slice(1);
  let readsHead = refspecs.length === 0;
  let readsConfig = refspecs.length === 0;
  for (const spec of refspecs) {
    if (spec.startsWith('+')) return `it runs "git push ... ${spec}", a forced push`;
    if (spec.startsWith(':')) return `it runs "git push ... ${spec}", which deletes a branch on GitHub`;
    if (spec.includes('*')) return `it runs "git push ... ${spec}", a pattern that pushes branches no one named`;
    // `HEAD@{u}` and the like (PowerShell reads `{...}` as a block, leaving `HEAD@`): a ref git works out as it runs.
    if (spec !== '@' && spec.includes('@')) return `it runs "git push ... ${spec}", a ref that can't be read before it runs`;
    const colon = spec.indexOf(':');
    const dst = colon < 0 ? spec : spec.slice(colon + 1);
    // Without `src:dst`, a remote's push lines or push.default decide where it lands.
    if (colon < 0) readsConfig = true;
    // `git push origin HEAD` pushes to the branch of the same name as the current one.
    if (dst.toUpperCase() === 'HEAD' || dst === '@') readsHead = true;
    else if (protectedBranch(dst)) return `it runs "git push ... ${spec}", which pushes to ${branchName(dst)}`;
  }
  if (!readsHead && !readsConfig) return null;
  const said = positional.length === 0 ? 'git push' : `git push ${positional.join(' ')}`;
  try {
    // What HEAD and the config say holds only for the repo's own root: anywhere else, git reads another folder's.
    const folder = gitRunsIn(words, input, ctx);
    const top = repoRoot(input);
    if (!sameFolder(folder, top)) return `it runs "${said}" from a folder other than the repo's root, so what it pushes can't be read`;
    const gitDir = `${top.replace(/[\\/]+$/, '')}/.git`;
    if (readsHead) {
      const branch = currentBranch(gitDir, input);
      if (protectedBranch(branch)) return `it runs "${said}" on ${branch}, which pushes to ${branch}`;
    }
    if (readsConfig) {
      const config = configRefusal(gitDir, input);
      if (config !== null) return `it runs "${said}" and ${config}`;
    }
    return null;
  } catch (error) {
    return `it runs "${said}" and the current branch can't be read (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** A `-c key=value` or `--config-env key=VAR` before git's subcommand that sets a key a push or an alias depends on. */
function gitConfigOptionRefusal(words: readonly string[]): string | null {
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    if (!word.startsWith('-')) return null;
    let value: string | null = null;
    if (word === '-c' || word === '--config-env') value = words[++k] ?? '';
    else if (word.startsWith('--config-env=')) value = word.slice('--config-env='.length);
    else if (word.startsWith('-c')) value = word.slice(2);
    else if (GIT_VALUE_OPTIONS_HERE.has(word)) k++;
    if (value === null) continue;
    const key = value.split('=')[0] ?? '';
    if (UNREADABLE.test(key)) return `it runs "git ${word} ${value}", a setting that can't be read before it runs`;
    if (PUSH_KEYS.test(key)) return `it runs "git ${word} ${value}", which changes what git runs or where it pushes`;
  }
  return null;
}

/** git's own options before the subcommand that take the next word (as shell.ts's gitCall reads them). */
const GIT_VALUE_OPTIONS_HERE = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix']);

/** `git config` options that only read. */
const CONFIG_READS = ['--get', '--list', '-l', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool'];
/** `git config` options that take the next word. */
const CONFIG_VALUES = new Set(['--file', '-f', '--blob', '--type', '-t', '--default', '--comment', '--value']);

/** `git config` that writes a key a push or an alias depends on (any write form: `key value`, set, --add, unset...). */
function configWriteRefusal(args: readonly string[]): string | null {
  if (args.some((arg) => CONFIG_READS.some((read) => arg === read || arg.startsWith(`${read}=`)))) return null;
  const positional: string[] = [];
  let writes = false;
  let section: string | null = null;
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--rename-section' || arg === '--remove-section') {
      section = args[k + 1] ?? '';
      k++;
      continue;
    }
    if (['--add', '--unset', '--unset-all', '--replace-all'].includes(arg)) writes = true;
    if (arg.startsWith('-')) {
      if (CONFIG_VALUES.has(arg)) k++;
      continue;
    }
    positional.push(arg);
  }
  const [first = '', second = ''] = positional;
  if (first === 'get' || first === 'list') return null;
  if (first === 'rename-section' || first === 'remove-section') section = second;
  if (section !== null) {
    return UNREADABLE.test(section) || PUSH_SECTIONS.test(section) ? `it runs "git config" on the section "${section}"` : null;
  }
  const setForm = first === 'set' || first === 'unset';
  const key = setForm ? second : first;
  if (!setForm && !writes && positional.length < 2) return null;
  if (UNREADABLE.test(key) || PUSH_KEYS.test(key)) return `it runs "git config" setting "${key}", which changes what git runs or where it pushes`;
  return null;
}

/** `git subtree`'s action, past its options (`-P <prefix>` and `--prefix <prefix>` take the next word). */
function subtreeAction(args: readonly string[]): string | undefined {
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '-P' || arg === '--prefix' || arg === '-m' || arg === '--message') {
      k++;
      continue;
    }
    if (!arg.startsWith('-')) return arg;
  }
  return undefined;
}

/** A git call that pushes by another door or changes how a push behaves, named, or null. */
function gitGithubRefusal(cmd: Cmd, words: readonly string[], input: HookInput, ctx: PushContext): string | null {
  if (baseName(words[0]) !== 'git') return null;
  if (ctx.configEnv) return 'it runs git after a GIT_CONFIG variable is set, so its settings can\'t be read';
  const option = gitConfigOptionRefusal(words);
  if (option !== null) return option;
  const git = gitCall(words);
  if (git === null || git.sub === null) return null;
  const args = git.args;
  if (git.sub === 'push') return pushRefusal(cmd, words, args, input, ctx);
  if (git.sub === 'send-pack') return 'it runs "git send-pack", a push by another door';
  if (git.sub === 'subtree' && subtreeAction(args) === 'push') return 'it runs "git subtree push"';
  if (git.sub === 'config') return configWriteRefusal(args);
  if (git.sub === 'remote') {
    const action = args.find((arg) => !arg.startsWith('-'));
    if (action === 'add' && args.some((arg) => arg === '--mirror' || arg.startsWith('--mirror='))) return 'it runs "git remote add --mirror"';
    if (action === 'set-url') return 'it runs "git remote set-url", which changes where a push goes';
  }
  return null;
}

/** gh's options that take the next word as their value: what follows one is its value, not a subcommand. */
const GH_VALUE_FLAGS = new Set([
  '-R', '--repo', '-t', '--title', '-b', '--body', '-F', '--body-file', '-B', '--base', '-H', '--head', '-l', '--label', '-a',
  '--assignee', '-r', '--reviewer', '-m', '--milestone', '-p', '--project', '--json', '-q', '--jq', '--template', '-S',
  '--search', '-L', '--limit', '-s', '--state', '-A', '--author', '--branch', '--commit', '--subject', '-f', '--field',
  '--raw-field', '--header', '-X', '--method', '--input', '--hostname', '--comment', '-w', '--workflow', '-j', '--job',
  '--attempt', '--ref', '--env', '--org', '-c', '--cache', '--match-head-commit', '--notes', '--notes-file', '--target',
]);

/**
 * gh's words: every non-option word (`all`, `-R`/`--repo` values left out), and those that can name a subcommand
 * (`heads`: also leaving out each value of an option known to take one, so `--title delete` is a title).
 */
function ghWords(args: readonly string[]): { all: string[]; heads: string[] } {
  const all: string[] = [];
  const heads: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '-R' || arg === '--repo') {
      k++;
      continue;
    }
    if (arg.startsWith('-')) {
      if (GH_VALUE_FLAGS.has(arg) && k + 1 < args.length) {
        const value = args[k + 1] ?? '';
        all.push(value.toLowerCase());
        k++;
      }
      continue;
    }
    all.push(arg.toLowerCase());
    heads.push(arg.toLowerCase());
  }
  return { all, heads };
}

/** gh api's short options that take a value (the rest of the cluster, or the next word). */
const GH_API_VALUES = 'FfHpqt';

/**
 * The value a short option gets from `rest`, the text after it in its word, as gh's flag library reads it (T7): nothing
 * takes the next word; exactly `=` is the value `=` and the next word stays its own; `=abc` is `abc`; else the text.
 */
function shortValue(rest: string, next: string | undefined): { value: string; takesNext: boolean } {
  if (rest === '') return { value: next ?? '', takesNext: true };
  if (rest === '=') return { value: '=', takesNext: false };
  return { value: rest.startsWith('=') ? rest.slice(1) : rest, takesNext: false };
}

/** Every HTTP method `gh api` is given: `-X DELETE`, `-XDELETE`, `-X=DELETE`, `-iX DELETE`, `--method[=]DELETE`. */
function ghMethods(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--method') {
      out.push(args[k + 1] ?? '');
      k++;
      continue;
    }
    if (arg.startsWith('--method=')) {
      out.push(arg.slice('--method='.length));
      continue;
    }
    if (!/^-[^-]/.test(arg)) continue;
    const head = arg.slice(1);
    for (let j = 0; j < head.length; j++) {
      const c = head.charAt(j);
      if (c === '=') break;
      if (c === 'X' || GH_API_VALUES.includes(c)) {
        const { value, takesNext } = shortValue(head.slice(j + 1), args[k + 1]);
        if (c === 'X') out.push(value);
        if (takesNext) k++;
        break;
      }
    }
  }
  return out;
}

/** `gh api` sends a body (and so defaults to POST) with `-f`, `-F`, `--field`, `--raw-field` or `--input`. */
function ghApiSendsBody(args: readonly string[]): boolean {
  return args.some((arg) => /^--(field|raw-field|input)(=|$)/.test(arg) || (!arg.startsWith('--') && /^-[a-zA-Z]*[fF]/.test(arg)));
}

/** GraphQL mutations that move or delete refs, merge branches or delete the repo. */
const GH_GRAPHQL = /deleteRef|updateRefs?|mergeBranch|deleteRepository/i;

/**
 * The fields an entry reads (Kevin, Dec 18). The hook must see what the write does, so: each `required` field exactly
 * once, by `-f`/`--raw-field` (gh types nothing), its value matching; every other field one of `others`, once. `-F`
 * only for a `typed` value listed (`draft=true`) or, for a name in `files`, `@<path>` under test-results/.
 */
export interface GhApiFields {
  required: Readonly<Record<string, RegExp>>;
  others: readonly string[];
  files: readonly string[];
  typed: Readonly<Record<string, readonly string[]>>;
}

/**
 * One write the allow list lets through: its endpoint, matched with a leading `/` or `https://api.github.com/`, a
 * trailing `/` and a query string taken off (`OWNER` and `REPO` one path segment each, gh's `{owner}`/`{repo}` and
 * `:owner`/`:repo` included; `ID` is digits); the one method it may use; and, for the two that change what lands on
 * GitHub's branches (Dec 18), the fields it must carry and the main session alone.
 */
export interface GhApiWrite {
  path: string;
  method: 'POST' | 'PUT';
  fields?: GhApiFields;
  mainOnly?: boolean;
}

/**
 * The only `gh api` writes this hook lets through (Kevin, Dec 13: every other write is refused). Dec 18: a cloud
 * session's `gh pr` fails (its proxy refuses GraphQL), so opening a PR against v2 and merging one, as a merge commit at
 * the head whose checks were read, come through REST too. Never a squash, a rebase or a branch deletion.
 */
export const GH_API_WRITES: readonly GhApiWrite[] = [
  { path: 'repos/OWNER/REPO/actions/runs/ID/rerun', method: 'POST' }, // rerun a checkpoint run
  { path: 'repos/OWNER/REPO/actions/runs/ID/rerun-failed-jobs', method: 'POST' }, // rerun a checkpoint run's failed jobs
  { path: 'repos/OWNER/REPO/actions/jobs/ID/rerun', method: 'POST' }, // rerun one job
  { path: 'repos/OWNER/REPO/actions/runs/ID/cancel', method: 'POST' }, // cancel an outdated run
  { path: 'repos/OWNER/REPO/issues/ID/comments', method: 'POST' }, // a PR comment (a baseline change says what changed)
  {
    // open a PR, only against v2
    path: 'repos/OWNER/REPO/pulls',
    method: 'POST',
    fields: { required: { base: /^v2$/ }, others: ['title', 'body', 'head', 'draft'], files: ['title', 'body'], typed: { draft: ['true', 'false'] } },
    mainOnly: true,
  },
  {
    // merge a PR as a merge commit, only at the full commit id whose checks were read (GitHub refuses a moved head)
    path: 'repos/OWNER/REPO/pulls/ID/merge',
    method: 'PUT',
    fields: { required: { merge_method: /^merge$/, sha: /^[0-9a-fA-F]{40}$/ }, others: ['commit_title', 'commit_message'], files: ['commit_title', 'commit_message'], typed: {} },
    mainOnly: true,
  },
];

/** One owner or repo segment: a name GitHub allows (never `.` or `..`), or gh's placeholder for it. */
const GH_SEGMENT = (placeholder: string): string => `(?:(?!\\.\\.?/)[A-Za-z0-9_.-]+|\\{${placeholder}\\}|:${placeholder})`;

const GH_API_WRITE_PATTERNS: readonly { pattern: RegExp; entry: GhApiWrite }[] = GH_API_WRITES.map((entry) => ({
  pattern: new RegExp(`^${entry.path.replace('OWNER', GH_SEGMENT('owner')).replace('REPO', GH_SEGMENT('repo')).replace('ID', '[0-9]+')}$`),
  entry,
}));

/** gh api's long options that take the next word as their value (`--repo` is gh's own, read as ghWords reads it). */
const GH_API_LONG_VALUES = new Set(['--method', '--field', '--raw-field', '--header', '--input', '--jq', '--template', '--preview', '--hostname', '--cache', '--repo']);

interface GhField {
  /** `-F`/`--field`: gh reads `@file` and types the value; `-f`/`--raw-field` sends the text as it is. */
  typed: boolean;
  value: string;
}

interface GhApiParts {
  positional: string[];
  /** Where each positional word sits in the call's arguments (the endpoint's placeholders are read there, Dec 18). */
  positionalAt: number[];
  methods: string[];
  fields: GhField[];
  headers: string[];
  hosts: string[];
  /** Every option gh reads, by name (`--jq`, `-q`; a cluster's letters one by one), never an option's value. */
  options: string[];
}

/**
 * `gh api`'s words as gh reads them, each option's value skipped: the positional ones but the `api` that names the
 * subcommand (the endpoint among them; an option before `api` may put it there), its methods (`-X`, `--method`), its
 * fields (`-f`, `-F`, `--field`, `--raw-field`, clusters and `=` forms included), headers (`-H`, `--header`) and hosts
 * (`--hostname`). `--template --method=GET` is a template, not a method (T6).
 */
function ghApiParts(args: readonly string[]): GhApiParts {
  const positional: string[] = [];
  const positionalAt: number[] = [];
  const options: string[] = [];
  const methods: string[] = [];
  const fields: GhField[] = [];
  const headers: string[] = [];
  const hosts: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--') {
      positional.push(...args.slice(k + 1));
      positionalAt.push(...args.slice(k + 1).map((_word, j) => k + 1 + j));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq < 0 ? arg : arg.slice(0, eq);
      options.push(name);
      const takes = eq < 0 && GH_API_LONG_VALUES.has(name);
      const value = eq < 0 ? (takes ? (args[k + 1] ?? '') : null) : arg.slice(eq + 1);
      if (takes) k++;
      if (name === '--method' && value !== null) methods.push(value);
      if ((name === '--field' || name === '--raw-field') && value !== null) fields.push({ typed: name === '--field', value });
      if (name === '--header' && value !== null) headers.push(value);
      if (name === '--hostname' && value !== null) hosts.push(value);
      continue;
    }
    if (!/^-./.test(arg)) {
      positional.push(arg);
      positionalAt.push(k);
      continue;
    }
    const head = arg.slice(1);
    for (let j = 0; j < head.length; j++) {
      const c = head.charAt(j);
      if (c === '=') break;
      options.push(`-${c}`);
      if (c === 'X' || c === 'R' || GH_API_VALUES.includes(c)) {
        const { value, takesNext } = shortValue(head.slice(j + 1), args[k + 1]);
        if (takesNext) k++;
        if (c === 'X') methods.push(value);
        if (c === 'f' || c === 'F') fields.push({ typed: c === 'F', value });
        if (c === 'H') headers.push(value);
        break;
      }
    }
  }
  const api = positional.findIndex((word) => word.toLowerCase() === 'api');
  if (api >= 0) {
    positional.splice(api, 1);
    positionalAt.splice(api, 1);
  }
  return { positional, positionalAt, methods, fields, headers, hosts, options };
}

/** gh api's options for its output, whose values ghApiParts skips unread (Dec 18): never on the two entries with fields. */
const GH_API_OUTPUT: ReadonlySet<string> = new Set(['--jq', '-q', '--template', '-t', '--preview', '-p', '--cache']);

/** Headers that ask a server to read the request as another method: a POST that GitHub could take as a DELETE. */
const METHOD_OVERRIDE = /^\s*x-(http-)?method-override\s*(:|$)/i;

/** The endpoint as the allow list reads it: past `https://api.github.com/` or one `/`, without a query or a last `/`. */
function ghApiPath(endpoint: string): string {
  let path = endpoint;
  if (path.toLowerCase().startsWith('https://api.github.com/')) path = path.slice('https://api.github.com/'.length);
  else if (path.startsWith('/')) path = path.slice(1);
  const query = path.indexOf('?');
  if (query >= 0) path = path.slice(0, query);
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

/**
 * True when the shell may expand a `$` somewhere in this command's text (one outside single quotes), so a `$` in a word
 * may be a variable. GraphQL's own `$variables` pass only inside single quotes.
 */
function dollarExpands(raw: string, mode: Cmd['mode']): boolean {
  if (mode === 'cmd') return false;
  const escape = mode === 'pwsh' ? '`' : '\\';
  let state: 'plain' | 'single' | 'double' = 'plain';
  for (let k = 0; k < raw.length; k++) {
    const c = raw.charAt(k);
    if (state === 'single') {
      if (c === "'") state = 'plain';
      continue;
    }
    if (c === escape) {
      k++;
      continue;
    }
    if (c === '$' || (mode === 'bash' && c === '`')) return true;
    if (c === '"') state = state === 'double' ? 'plain' : 'double';
    else if (c === "'" && state === 'plain') state = 'single';
  }
  return false;
}

/** A GraphQL call that writes, or whose query can't be read before it runs, named, or null (Kevin, Dec 13). */
function ghGraphqlRefusal(cmd: Cmd, args: readonly string[], fields: readonly GhField[]): string | null {
  if (/\bmutation\b/i.test(args.join(' '))) return 'it runs "gh api graphql" with a mutation, a write on GitHub';
  if (args.some((arg) => arg === '--input' || arg.startsWith('--input='))) return 'it runs "gh api graphql" with --input, so its query can\'t be read before it runs';
  for (const field of fields) {
    const eq = field.value.indexOf('=');
    const key = eq < 0 ? field.value : field.value.slice(0, eq);
    const value = eq < 0 ? '' : field.value.slice(eq + 1);
    if (key.toLowerCase() !== 'query' && !opaque(key, cmd.mode, false)) continue;
    if (field.typed && value.startsWith('@')) return `it runs "gh api graphql" with ${key}=${value}, a query read from a file as it runs`;
    if (/[`%]/.test(value) || (value.includes('$') && dollarExpands(cmd.raw, cmd.mode))) {
      return 'it runs "gh api graphql" with a query that can\'t be read before it runs';
    }
  }
  return null;
}

/** Where a `gh api` call runs, for the two entries that read it (Dec 18). */
interface GhApiWhere {
  subagent: boolean;
  /** The repo's root, or undefined when no repo folder is known. */
  root: string | undefined;
  /** The folder the call runs in after its cds, or null when that can't be read. */
  folder: string | null | undefined;
  /** The whole tool call as the hook received it: opening or merging must be all of it (Dec 18). */
  raw: string;
  /** The hook input's own `cwd`: the folder a call that stands alone runs in. */
  cwd: string | undefined;
  /** The hook input's project folder (CLAUDE_PROJECT_DIR) alone, never the cwd in its place (Dec 19). */
  projectDir: string | undefined;
  /** True when the tool call is PowerShell's. */
  pwsh: boolean;
}

/**
 * Why `-F name=@<path>` can't be a PR's text, or null. Only a file under test-results/, by a relative path from the
 * repo's root, so a private file (`.env`, private/, .claude/settings.local.json) can't become a PR's title or body
 * (Kevin, Dec 18). The hook reads words, never the disk: a link inside test-results/ that points out of it is its known
 * gap (test-results/ holds only what the sessions write there).
 */
function ghApiFileRefusal(path: string, where: GhApiWhere): string | null {
  if (path === '-' || path === '') return 'standard input';
  if (UNREADABLE.test(path)) return 'a path that can\'t be read before it runs';
  if (isAbsolute(path) || /^[a-zA-Z]:/.test(path) || path.startsWith('~')) return 'a path that isn\'t relative to the repo\'s root';
  if (path.includes('..')) return 'a path with ".."';
  if (!path.startsWith('test-results/')) return 'a path outside test-results/';
  // A relative path names another folder's file after a cd: only from the repo's root does it mean test-results/.
  if (where.root === undefined || where.folder === null || where.folder === undefined || !sameFolder(where.folder, where.root)) {
    return 'a relative path read from a folder other than the repo\'s root';
  }
  // Second break-it review (Dec 18): the call stands alone, so gh runs in the hook input's own cwd, whatever the cd
  // tracking above made of it. Only that cwd being the root makes `test-results/` the repo's.
  if (where.cwd === undefined || !sameFolder(where.cwd, where.root)) return 'a relative path read from a folder other than the repo\'s root';
  // Third round (Dec 19): fail closed. The root must be the project folder the hook was given, never the cwd standing
  // in for it, and the cwd that folder exactly.
  if (where.projectDir === undefined || where.projectDir === '') return 'a relative path read with no project folder (CLAUDE_PROJECT_DIR) to check it against';
  if (!exactFolder(where.cwd, where.projectDir)) return 'a relative path read from a folder other than the repo\'s root';
  return null;
}

/**
 * True when two folders are the same (Dec 19): case-sensitive, as on macOS and Linux a folder's case may tell two
 * apart, except a Windows path (a drive letter or a backslash), where case never does.
 */
function exactFolder(a: string, b: string): boolean {
  const windows = [a, b].some((path) => /^[a-zA-Z]:/.test(path) || path.includes('\\'));
  const fold = (path: string): string => {
    const full = resolvePath(path, '/').replace(/\/+$/, '');
    return windows ? full.toLowerCase() : full;
  };
  return fold(a) === fold(b);
}

/** gh api's options allowed on opening or merging (Dec 18, second review): `true` for one that takes a value. */
const GH_API_ALONE_LONG: Readonly<Record<string, boolean>> = {
  '--method': true,
  '--raw-field': true,
  '--field': true,
  '--header': true,
  '--hostname': true,
  '--silent': false,
  '--include': false,
  '--verbose': false,
};
const GH_API_ALONE_SHORT: Readonly<Record<string, boolean>> = { '-X': true, '-f': true, '-F': true, '-H': true, '-i': false };

/**
 * The call's words read straight from the raw text, independent of the shared reader (Dec 18, second review), or why
 * the text isn't one plain `gh api` call. Outside single quotes it may hold no shell syntax at all: no other command,
 * redirection, subshell, substitution, comment or line break, so a word is spaces apart and a single-quoted span is
 * its text. Third round (Dec 19): quoted or not, only printable ASCII, a space and a tab, so nothing some shell reads
 * as a quote, a space or a line break gets through (a curly quote, U+0085, U+200B, a no-break space). A single-quoted
 * span opens only at a word's start or right after its field's `name=`, closes only before a space, a tab or the end,
 * and is never empty; and no `~`, which Bash may read as a home folder.
 */
function ghApiAloneWords(raw: string): string[] | string {
  const words: string[] = [];
  let word: string | null = null;
  let single = false;
  let empty = false;
  for (let k = 0; k < raw.length; k++) {
    const c = raw.charAt(k);
    if (c === '\n' || c === '\r') return single ? 'a line break' : `"${c === '\n' ? '\\n' : '\\r'}" outside single quotes`;
    if (c !== ' ' && c !== '\t' && (c < '!' || c > '~')) return 'a character other than printable ASCII, a space or a tab';
    if (c === '~') return 'a "~"';
    if (single) {
      if (c === "'") {
        if (empty) return 'an empty single-quoted span';
        single = false;
        const next = raw.charAt(k + 1);
        if (next !== '' && next !== ' ' && next !== '\t') return 'a single quote that closes inside a word';
      } else {
        word = (word ?? '') + c;
        empty = false;
      }
      continue;
    }
    if (c === ' ' || c === '\t') {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    if (/[;&|<>()`#]/.test(c)) return `"${c}" outside single quotes`;
    if (c === "'") {
      // A shell joins quoted and plain text into one word; only `name='...'` is read here as gh reads it.
      if (word !== null && !/^[A-Za-z_]+=$/.test(word)) return 'a single quote that opens inside a word, other than right after a field\'s name=';
      word ??= '';
      single = true;
      empty = true;
      continue;
    }
    word = (word ?? '') + c;
  }
  if (single) return 'an unclosed single quote';
  if (word !== null) words.push(word);
  return words;
}

/**
 * Why opening or merging a PR isn't one plain call the hook reads whole, or null (Dec 18, second break-it review). The
 * shared reader splits some lines where the shells don't, so these two writes, unlike every other gh call, must be the
 * whole tool call (rule 1), its words plain in both shells (rule 3) and its options gh api's known few (rule 4). Third
 * round (Dec 19): never in PowerShell, which splits words where this reading can't follow (`'title=x'-fbase=main`) and
 * which this project's sessions don't run.
 */
function ghApiAloneRefusal(raw: string, pwsh: boolean): string | null {
  if (pwsh) return 'opening or merging a PR through gh api runs in Bash only';
  const alone = 'opening or merging a PR through gh api runs alone on its line:';
  const words = ghApiAloneWords(raw);
  if (typeof words === 'string') return `${alone} it holds ${words}`;
  if (words[0] !== 'gh' || words[1] !== 'api') return `${alone} it must start "gh api", with nothing in front`;
  const args = words.slice(2);
  let endpointSeen = false;
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    let value: string | undefined;
    let option: string | undefined;
    let isEndpoint = false;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      option = eq < 0 ? arg : arg.slice(0, eq);
      const takes = GH_API_ALONE_LONG[option];
      if (!Object.hasOwn(GH_API_ALONE_LONG, option) || takes === undefined) return `${alone} "${option}" isn't one of the options it may carry`;
      if (eq >= 0 && !takes) return `${alone} "${arg}" gives a value to an option that takes none`;
      value = takes ? (eq >= 0 ? arg.slice(eq + 1) : args[++k]) : '';
    } else if (arg.startsWith('-')) {
      option = arg.slice(0, 2);
      const takes = GH_API_ALONE_SHORT[option];
      if (!Object.hasOwn(GH_API_ALONE_SHORT, option) || takes === undefined) return `${alone} "${arg}" isn't one of the options it may carry`;
      if (!takes && arg.length > 2) return `${alone} "${arg}" isn't one of the options it may carry`;
      value = takes ? (arg.length > 2 ? arg.slice(2) : args[++k]) : '';
    } else {
      if (endpointSeen) return `${alone} "${arg}" is a second endpoint`;
      endpointSeen = true;
      isEndpoint = true;
      value = arg;
    }
    if (value === undefined) return `${alone} "${arg}" has no value`;
    // The option's own name is one of the lists' above, so its value is all there is to read. gh reads `-F=x` as `x`.
    const read = option !== undefined && !option.startsWith('--') && value.length > 1 && value.startsWith('=') ? value.slice(1) : value;
    const field = option === '-F' || option === '--field';
    // The one `@` allowed: a title or body file under test-results/ (the field checks above name which fields may).
    const text = isEndpoint ? read.replace(/\{(owner|repo)\}/g, '') : field && /^[A-Za-z_]+=@test-results\/[^@]*$/.test(read) ? read.replace('=@', '=') : read;
    const bad = /[$%{}@*?[\]"\\]/.exec(text);
    if (bad !== null) return `${alone} "${value}" holds "${bad[0]}", which a shell or gh may read as more than its text`;
  }
  return null;
}

/**
 * Why a write on an entry with fields (opening or merging a PR, Dec 18) is refused, or null. Its method is the entry's
 * by every reading (gh's own and the wider one), no query string or `--input` (a body or a field the hook can't read),
 * and every field as `GhApiFields` says.
 */
function ghApiFieldsRefusal(cmd: Cmd, args: readonly string[], endpoint: string, entry: GhApiWrite, parts: GhApiParts, wider: readonly string[], where: GhApiWhere): string | null {
  const spec = entry.fields;
  if (spec === undefined) return null;
  const said = `it runs "gh api ${endpoint}" with ${entry.method}`;
  if (entry.mainOnly === true && where.subagent) return `${said} from a subagent: only the main session opens or merges a PR`;
  // xargs and find -exec add words of their own (`echo -Fbody=@.env | xargs gh api ...`): the call isn't all it shows.
  if (cmd.fed === true) return `${said} through xargs or find -exec, which add arguments the hook can't read`;
  // cmd splits and unquotes its words again on Windows (`cmd /c`, Start-Process): what gh gets isn't what the hook read.
  if (cmd.mode === 'cmd') return `${said} under cmd, which splits its words again as it runs`;
  if (!wider.every((method) => method.toUpperCase() === entry.method)) return `${said} and another method by a second reading (${wider.join(' then ')})`;
  if (endpoint.includes('?')) return `${said} and a query string, which may carry fields the hook doesn't read`;
  if (args.some((arg) => arg === '--input' || arg.startsWith('--input='))) return `${said} and --input, a body the hook can't read`;
  // ghApiParts skips these options' values, so a value the shell splits or expands into flags would go unread; and the
  // main session reads the reply without them.
  const output = parts.options.find((option) => GH_API_OUTPUT.has(option));
  if (output !== undefined) return `${said} and ${output}, an option whose value the hook doesn't read`;
  const quoted = argsQuoted(cmd, args);
  for (let k = 0; k < args.length; k++) {
    // gh fills the endpoint's own placeholders in; anywhere else a `{...}` is a word the hook can't read.
    const arg = parts.positionalAt[0] === k ? (args[k] ?? '').replace(/\{(owner|repo)\}/g, '') : (args[k] ?? '');
    const plain = quoted[k] ?? false;
    // Every word, an option's value included: Bash's word splitting, `{a,b}` and PowerShell's arrays turn one into flags.
    if (opaque(arg, cmd.mode, plain)) return `${said} and "${args[k] ?? ''}", a word that can't be read before it runs`;
    if (cmd.mode === 'bash' && !plain && /[*?[]/.test(arg)) return `${said} and "${arg}", a word Bash may expand to file names`;
  }
  const seen = new Set<string>();
  for (const field of parts.fields) {
    const eq = field.value.indexOf('=');
    const name = eq < 0 ? field.value : field.value.slice(0, eq);
    const value = eq < 0 ? '' : field.value.slice(eq + 1);
    const flag = field.typed ? '-F' : '-f';
    if (eq < 0 || opaque(name, cmd.mode, false)) return `${said} and the field "${field.value}", whose name the hook can't read`;
    // Own names only: `in` also finds what every object inherits (`constructor`, `__proto__`).
    if (!Object.hasOwn(spec.required, name) && !spec.others.includes(name)) return `${said} and the field "${name}", which isn't one this write may carry`;
    if (seen.has(name)) return `${said} and the field "${name}" twice`;
    seen.add(name);
    // Windows hands gh one command line that gh splits again: a `"` in a value can end it and start new flags.
    if (field.value.includes('"')) return `${said} and ${flag} ${name}=${value}, a value with a double quote, which Windows may split into more flags`;
    const required = Object.hasOwn(spec.required, name) ? spec.required[name] : undefined;
    if (field.typed) {
      if (Object.hasOwn(spec.typed, name) && spec.typed[name]?.includes(value) === true) continue;
      if (spec.files.includes(name) && value.startsWith('@')) {
        const file = ghApiFileRefusal(value.slice(1), where);
        if (file !== null) return `${said} and -F ${name}=${value}, ${file}: a PR's text comes only from a file under test-results/`;
        continue;
      }
      // -F types a value or reads a file: what GitHub gets isn't the text the hook sees.
      return `${said} and -F ${name}=${value}, which gh types or reads from a file: give it as -f ${name}=<value>`;
    }
    if (required !== undefined) {
      const wanted = name === 'sha' ? 'a full commit id (40 hex digits)' : required.source.replace(/^\^|\$$/g, '');
      if (opaque(value, cmd.mode, false) || !required.test(value)) return `${said} and ${flag} ${name}=${value}, where ${name} must be ${wanted}`;
      continue;
    }
    // Free text, but never one the shell fills in as it runs: a substitution could put a private file in a PR's text.
    if (/[`%]/.test(value) || (value.includes('$') && dollarExpands(cmd.raw, cmd.mode))) {
      return `${said} and ${flag} ${name}=${value}, text that can't be read before it runs: put it in a file under test-results/`;
    }
  }
  const missing = Object.keys(spec.required).find((name) => !seen.has(name));
  if (missing !== undefined) return `${said} and no ${missing} field the hook can read (-f ${missing}=...), which this write requires`;
  // Last, so every refusal above keeps its own words: what passed them must still be one plain call (Dec 18).
  return ghApiAloneRefusal(where.raw, where.pwsh || cmd.mode === 'pwsh');
}

/**
 * True when a word may name opening or merging a PR, read loosely (Dec 19, third round): `pulls` or `pulls/<n>/merge` in
 * any case, behind any segments (`repos/$R/`, `repos/{owner}/{repo}/`), a query (`?`) or a fragment (`#`) cut off.
 */
function loosePulls(word: string): boolean {
  const path = (word.replace(/^[a-z]+:\/\/[^/]*\//i, '').split(/[?#]/)[0] ?? '').replace(/\/+$/, '');
  return /(^|\/)pulls(\/[^/]*\/merge)?$/i.test(path);
}

/**
 * True when the raw text is one plain `gh api` call whose endpoint the hook reads for sure and which isn't a pulls one
 * (Dec 19, third round): a comment whose text names a pulls endpoint (`-f 'body=see repos/{owner}/{repo}/pulls'`) stays
 * as it was. Plain means ghApiAloneWords reads it, only known options come before the endpoint, and nothing outside
 * single quotes that a shell may split, expand or glob into more words.
 */
function plainNotPulls(raw: string): boolean {
  const words = ghApiAloneWords(raw);
  if (typeof words === 'string' || words[0] !== 'gh' || words[1] !== 'api') return false;
  if (/[$,@{}"\\*?[\]%]/.test(raw.replace(/'[^']*'/g, '').replace(/\{(owner|repo)\}/g, ''))) return false;
  const args = words.slice(2);
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const option = eq < 0 ? arg : arg.slice(0, eq);
      if (!Object.hasOwn(GH_API_ALONE_LONG, option)) return false;
      if (eq < 0 && GH_API_ALONE_LONG[option] === true) k++;
    } else if (arg.startsWith('-')) {
      const option = arg.slice(0, 2);
      const takes = Object.hasOwn(GH_API_ALONE_SHORT, option) ? GH_API_ALONE_SHORT[option] : undefined;
      // `-iX PUT` hides a method behind a flag that takes none: not read here.
      if (takes === undefined || (!takes && arg.length > 2)) return false;
      if (takes && arg.length === 2) k++;
    } else {
      return !loosePulls(arg);
    }
  }
  return false;
}

/**
 * True when the raw text may open or merge a PR through gh api, read loosely and on the safe side (Dec 18, second
 * review): the words `gh` and `api`, a pulls endpoint, and a method other than GET or HEAD, or no method and a field or
 * `--input`. The shared reader doesn't see gh behind every runner (`stdbuf -oL gh api ...`), so this reads the text
 * itself, quotes and all: a commit message that spells out such a call is refused too. Third round (Dec 19): quotes and
 * backslashes are taken out first (`"g"h`, `pul''ls`, `--met''hod`), a backslash read as a folder's too
 * (`C:\tools\gh.exe`), a PowerShell backtick both ways, and a `$`, backtick or `%` anywhere counts as a possible write.
 */
function looseGhApiWrite(raw: string): boolean {
  if (plainNotPulls(raw)) return false;
  const split = (text: string): string[] => text.split(/[\s;&|<>()`]+/).filter((word) => word !== '');
  const unquoted = raw.replace(/['"]/g, '');
  const words = split(unquoted.replace(/\\/g, ''));
  const all = [unquoted.replace(/\\/g, ''), unquoted.replace(/\\/g, '/')].flatMap((text) => [...split(text), ...split(text.replace(/`/g, ''))]);
  if (!all.some((word) => /^(.*\/)?gh(\.exe)?$/i.test(word)) || !all.some((word) => word.toLowerCase() === 'api')) return false;
  if (!all.some(loosePulls)) return false;
  if (/[$`%]/.test(raw)) return true;
  const methods: string[] = [];
  for (let k = 0; k < words.length; k++) {
    const method = /^(?:-[A-Za-z]*X|--method)(=?)(.*)$/.exec(words[k] ?? '');
    if (method === null) continue;
    methods.push(method[1] === '' && method[2] === '' ? (words[k + 1] ?? '') : (method[2] ?? ''));
  }
  if (methods.length > 0) return methods.some((method) => !['GET', 'HEAD'].includes(method.toUpperCase()));
  return words.some((word) => /^--(field|raw-field|input)(=|$)/.test(word) || /^-[A-Za-z]*[fF]/.test(word));
}

/**
 * A `gh api` write that isn't on `GH_API_WRITES`, named, or null (Kevin, Dec 13). A read is every given method GET or
 * HEAD, or no method and no body (`-X GET -f x=1` stays a read: the fields become a query). GraphQL is a read unless it
 * holds a mutation or a query that can't be read first. The methods are gh's own reading (`ghApiParts`), never the
 * wider one the DELETE checks use: a method that is another option's value doesn't make a read. `envHost` is GH_HOST's
 * value when the command set it to another host.
 */
function ghApiWriteRefusal(cmd: Cmd, args: readonly string[], envHost: string | undefined, wider: readonly string[], where: GhApiWhere): string | null {
  const parts = ghApiParts(args);
  const { positional, methods, fields, headers, hosts } = parts;
  // On every call, read or write: an override header turns a GET or an allowed POST into another method, and one that
  // can't be read may be one.
  for (const header of headers) {
    if (METHOD_OVERRIDE.test(header)) return `it runs "gh api" with the header "${header}", which asks for another method`;
    if (opaque(header.split(':')[0] ?? '', cmd.mode, false)) return `it runs "gh api" with a header that can't be read before it runs (${header})`;
  }
  const [endpoint] = positional;
  const hidden = endpoint !== undefined && opaque(endpoint.replace(/\{(owner|repo|branch)\}/g, ''), cmd.mode, false);
  if (positional.length === 1 && endpoint !== undefined && !hidden && ghApiPath(endpoint).toLowerCase() === 'graphql') {
    return ghGraphqlRefusal(cmd, args, fields);
  }
  const readMethod = (method: string): boolean => ['GET', 'HEAD'].includes(method.toUpperCase());
  // A belt (T7): a read only when the wider reading (`ghMethods`) names no other method either. Telling when its extra
  // method is only an option's value isn't simple, so the doubt is a refusal.
  const reads = (methods.length > 0 ? methods.every(readMethod) : !ghApiSendsBody(args)) && wider.every(readMethod);
  if (reads) {
    // An endpoint that can't be read may be graphql: a mutation sent to it is still a write.
    if (hidden && /\bmutation\b/i.test(args.join(' '))) return `it runs "gh api ${endpoint}" with a mutation, on an endpoint that can't be read before it runs`;
    return null;
  }
  const said = methods.length > 0 ? methods.join(' then ') : wider.length > 0 ? `${wider.join(' then ')} (as one reading has it)` : 'POST (it sends a body)';
  if (positional.length !== 1 || endpoint === undefined) {
    const found = positional.length === 0 ? 'no endpoint' : 'more than one endpoint';
    return `it runs "gh api" with ${said} and ${found} the hook can read, a write on GitHub that isn't on this hook's short allow list (GH_API_WRITES)`;
  }
  // The list is for github.com: a write to another host, or one whose endpoint carries a fragment, isn't on it.
  const host = hosts.find((name) => name.toLowerCase() !== 'github.com');
  if (host !== undefined) return `it runs "gh api ${endpoint}" with ${said} on --hostname ${host}, a write the allow list (GH_API_WRITES) is not for`;
  if (envHost !== undefined) return `it runs "gh api ${endpoint}" with ${said} after GH_HOST=${envHost}, a write the allow list (GH_API_WRITES) is not for`;
  if (endpoint.includes('#')) return `it runs "gh api ${endpoint}" with ${said} and a fragment (#), a write that isn't on this hook's short allow list (GH_API_WRITES)`;
  const entry = hidden ? undefined : GH_API_WRITE_PATTERNS.find(({ pattern }) => pattern.test(ghApiPath(endpoint)))?.entry;
  // No method given is a POST (it sends a body): only a POST entry takes it. The merge is the one PUT.
  const asked = entry !== undefined && methods.every((method) => method.toUpperCase() === entry.method) && (methods.length > 0 || entry.method === 'POST');
  if (entry !== undefined && asked) return ghApiFieldsRefusal(cmd, args, endpoint, entry, parts, wider, where);
  return `it runs "gh api ${endpoint}" with ${said}, a write on GitHub that isn't on this hook's short allow list (GH_API_WRITES)`;
}

function ghApiRefusal(cmd: Cmd, args: readonly string[], all: readonly string[], isApi: boolean, envHost: string | undefined, where: GhApiWhere): string | null {
  const methods = ghMethods(args);
  for (const method of methods) {
    if (opaque(method, 'bash', false)) return `it runs "gh api" with a method that can't be read before it runs (${method})`;
    if (method.toUpperCase() === 'DELETE') return 'it runs "gh api" with the DELETE method';
  }
  const endpoint = all.find((word) => word.includes('/merges') || word.includes('/git/refs'));
  if (endpoint !== undefined) {
    const writes = methods.length > 0 ? methods.some((method) => method.toUpperCase() !== 'GET') : ghApiSendsBody(args);
    if (writes) return `it runs "gh api ${endpoint}" with a method other than GET, which merges or moves a branch`;
  }
  if (all.includes('graphql')) {
    const mutation = GH_GRAPHQL.exec(args.join(' '));
    if (mutation !== null) return `it runs "gh api graphql" with ${mutation[0]}`;
  }
  // The write rule (Dec 13) reads only a call whose subcommand is api: `gh pr comment --body api` is no api call.
  return isApi ? ghApiWriteRefusal(cmd, args, envHost, methods, where) : null;
}

/**
 * The subcommand as gh's root finds it (cobra's stripFlags, T6): the root knows only help and version, so every other
 * option takes the next word with it (`gh -i x api` runs api), save a short cluster or a `=` form.
 */
function ghRootSubcommand(args: readonly string[]): string | undefined {
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--') return args[k + 1]?.toLowerCase();
    if (!arg.startsWith('-') || arg === '-') return arg === '' ? undefined : arg.toLowerCase();
    if (arg.includes('=') || ['-h', '--help', '--version'].includes(arg)) continue;
    if (arg.startsWith('--') || arg.length === 2) k++;
  }
  return undefined;
}

function ghRefusal(cmd: Cmd, words: readonly string[], envHost: string | undefined, where: GhApiWhere): string | null {
  if (baseName(words[0]) !== 'gh') return null;
  const args = words.slice(1);
  const quoted = argsQuoted(cmd, args);
  const split = args.find((arg, k) => pwshSplits(arg, cmd.mode, quoted[k] ?? false));
  if (split !== undefined) return `it runs gh with "${split}", which PowerShell reads as more than its text`;
  // PowerShell's stop-parsing token hands the rest of the line to gh as raw text, quotes and all, which Windows splits
  // again: the hook's words aren't gh's. Nothing legitimate needs it (Dec 18).
  if (args.includes('--%')) return 'it runs gh with "--%", after which PowerShell passes the line on unread';
  const { all, heads } = ghWords(args);
  const said = `gh ${heads.join(' ')}`;
  if (heads.slice(0, 3).some((word) => word.startsWith('delete') || word.endsWith('-delete'))) return `it runs "${said}"`;
  const has = (word: string): boolean => all.includes(word);
  if (has('api')) {
    // Either reading may be gh's: ghWords skips the values of gh's known options, the root's own skips one word per option.
    const isApi = heads[0] === 'api' || ghRootSubcommand(args) === 'api';
    const api = ghApiRefusal(cmd, args, all, isApi, envHost, where);
    if (api !== null) return api;
  }
  if (has('pr') && (has('merge') || has('close'))) {
    const flag = args.find((arg) => arg.startsWith('--delete-branch') || arg === '--admin' || arg.startsWith('--admin=') || shortFlags(arg).includes('d'));
    if (flag !== undefined) return `it runs "gh pr merge|close ... ${flag}", which deletes the branch or goes past its rules`;
  }
  if (has('repo')) {
    const action = ['delete', 'edit', 'archive', 'unarchive', 'rename'].find(has);
    if (action !== undefined) return `it runs "gh repo ${action}"`;
    if (has('sync') && args.some((arg) => arg.startsWith('--force') || shortFlags(arg).includes('f'))) return 'it runs "gh repo sync --force"';
  }
  const [group] = all;
  if ((group === 'secret' || group === 'variable') && has('remove')) return `it runs "gh ${group} remove"`;
  if (group === 'release' && has('create')) return 'it runs "gh release create": this repo has no releases';
  if (group === 'workflow' && has('disable')) return 'it runs "gh workflow disable"';
  if (group === 'alias' && (has('set') || has('import'))) return 'it runs "gh alias set|import", which changes what a gh word runs';
  return null;
}

/**
 * Every value a command gives GH_HOST (`GH_HOST=x`, `export GH_HOST=x`, `$env:GH_HOST = 'x'`, `${env:GH_HOST}=x`; T7:
 * all of them, not the first), with `?` for one that adds to it (`+=`) or sets an element, and `['?']` when the
 * reader's list says it sets GH_HOST in a form read no further (Set-Item, SetEnvironmentVariable).
 */
function ghHostValues(cmd: Cmd): string[] {
  const words = cmd.words;
  const out: string[] = [];
  for (let k = 0; k < words.length; k++) {
    const word = words[k] ?? '';
    const plain = ASSIGNMENT.exec(word);
    if (plain !== null && plain[1]?.toUpperCase() === 'GH_HOST') out.push(plain[0] === `${plain[1]}=` ? word.slice(plain[0].length) : '?');
    const env = ENV_ASSIGNMENT.exec(word);
    if (env === null || env[1]?.toUpperCase() !== 'GH_HOST') continue;
    const op = env[2] === '' ? (words[k + 1] ?? '') : env[2];
    const value = env[2] === '' ? words[k + 2] : word.slice(env[0].length);
    if (op === '=') out.push(value ?? '?');
    else if (op === '+=') out.push('?');
  }
  return out.length > 0 ? out : ['?'];
}

/**
 * True when a runner in front of the command moves its folder (`sudo -D docs`, `sudo --chdir=docs`, `env -C`): read on
 * the safe side, any such option on any runner (Dec 18).
 */
function runnerChdir(cmd: Cmd, words: readonly string[]): boolean {
  const front = cmd.words.slice(0, cmd.words.length - words.length);
  return front.some((word) => /^--chdir(=|$)/.test(word) || /^-[a-zA-Z]*[CD]/.test(word));
}

/**
 * A shell function's definition (Bash `f() {`, `function f`; PowerShell `function f {`, `filter f {`): a cd in its body
 * is tracked where it is defined, not where it is called, so after one no folder is known (Dec 18).
 */
const FUNCTION_DEF = /(^|[\s;&|({])[\w.:-]+\s*\(\s*\)\s*[{(]/;

/** A push or a gh call that changes GitHub's branches, history or settings, named, or null. */
function githubRefusal(cmd: Cmd, words: readonly string[], input: HookInput, ctx: PushContext): string | null {
  const root = input.projectDir ?? input.cwd;
  const lost = ctx.cd === null || ctx.defines === true || runnerChdir(cmd, words);
  const folder = lost ? null : (ctx.cd ?? input.cwd ?? root);
  const where: GhApiWhere = { subagent: input.subagent, root, folder, raw: input.command, cwd: input.cwd, projectDir: input.projectDir, pwsh: input.tool === 'PowerShell' };
  return gitGithubRefusal(cmd, words, input, ctx) ?? ghRefusal(cmd, words, ctx.ghHost, where);
}

/** True when a path, read from `base` (or as written when no folder is known), runs through a `.git` folder. */
function inGitFolder(path: string, base: string | null): boolean {
  const full = base === null ? path.replace(/\\/g, '/') : resolvePath(path, base);
  return full.split('/').some((part) => part.toLowerCase() === '.git');
}

/** PowerShell's content writers and the options whose value is never the file. */
const CONTENT_WRITERS = new Set(['add-content', 'ac', 'set-content', 'sc', 'out-file']);
const CONTENT_VALUES = /^-(value|inputobject|encoding|stream|width)$/i;

/** The files a command writes: its redirections, tee's, the content writers', `sed -i`'s, a copy's or move's target. */
function writtenFiles(cmd: Cmd, words: readonly string[]): string[] {
  const out = [...(cmd.outputs ?? [])];
  const name = baseName(words[0]);
  const args = words.slice(1);
  if (name === 'tee' || name === 'tee-object') out.push(...args.filter((arg) => !arg.startsWith('-')));
  if (CONTENT_WRITERS.has(name)) {
    for (let k = 0; k < args.length; k++) {
      const arg = args[k] ?? '';
      if (CONTENT_VALUES.test(arg)) k++;
      else if (/^-(path|literalpath|filepath):/i.test(arg)) out.push(arg.slice(arg.indexOf(':') + 1));
      else if (!arg.startsWith('-')) out.push(arg);
    }
  }
  if (name === 'sed' && args.some((arg) => arg.startsWith('--in-place') || /^-[a-zA-Z]*i/.test(arg))) {
    const scripted = args.some((arg) => arg === '-e' || arg === '-f' || arg.startsWith('--expression') || arg.startsWith('--file'));
    const plain: string[] = [];
    for (let k = 0; k < args.length; k++) {
      const arg = args[k] ?? '';
      if (arg === '-e' || arg === '-f' || arg === '--expression' || arg === '--file') k++;
      else if (!arg.startsWith('-')) plain.push(arg);
    }
    out.push(...(scripted ? plain : plain.slice(1)));
  }
  if (['cp', 'copy-item', 'cpi', 'copy', 'mv', 'move-item', 'mi', 'move'].includes(name)) {
    const as = name === 'copy-item' || name === 'cpi' || (cmd.mode === 'pwsh' && (name === 'cp' || name === 'copy')) ? 'move-item' : name === 'copy' ? 'move' : name;
    const dest = destination(words, as, cmd.mode);
    if (dest !== null) out.push(dest);
  }
  return out;
}

/** A write into `.git/` from the shell, named, or null. */
function gitWriteRefusal(cmd: Cmd, words: readonly string[], input: HookInput, ctx: PushContext): string | null {
  const base = ctx.cd === null ? null : (ctx.cd ?? input.cwd ?? input.projectDir ?? null);
  const file = writtenFiles(cmd, words).find((path) => inGitFolder(path, base));
  return file === undefined ? null : `it writes "${file}", inside a .git folder`;
}

/** The delete, discard, link or move a command's words make, named, or null. */
function wordsRefusal(words: readonly string[], cmd: Cmd, input: HookInput, afterCd: boolean): string | null {
  const name = baseName(words[0]);
  if (name === '') return null;
  if (NAMES.has(name)) return `it runs "${words[0] ?? name}"`;
  if (name === 'xargs') {
    const inner = wordsRefusal(xargsCommand(words), cmd, input, afterCd);
    return inner === null ? null : `xargs: ${inner}`;
  }
  if (name === 'find') {
    if (words.includes('-delete')) return 'it runs "find -delete"';
    for (const inner of findCommands(words)) {
      const found = wordsRefusal(commandWords(inner), cmd, input, afterCd);
      if (found !== null) return `find -exec: ${found}`;
    }
    return null;
  }
  if (name === 'robocopy') {
    const flag = words.find((word) => /^\/(mir|purge|move|mov)$/i.test(word));
    return flag === undefined ? null : `it runs "robocopy ${flag}", which deletes files`;
  }
  if (name === 'fsutil' && words.some((word) => word.toLowerCase() === 'hardlink')) return 'it runs "fsutil hardlink"';
  if (name === 'new-item' || name === 'ni') {
    const kind = /junction|symboliclink|hardlink/i.exec(words.join(' '));
    return kind === null ? null : `it makes a link ("New-Item ... ${kind[0]}")`;
  }
  if (name === 'cp' || name === 'copy-item' || name === 'cpi' || name === 'copy') {
    const gnu = name === 'cp' && cmd.mode !== 'pwsh';
    // GNU cp's -s (symbolic) and -l (hard) in any cluster; PowerShell's Copy-Item has no such switch, so only these words.
    const link = words
      .slice(1)
      .find((arg) => ['-s', '-l', '-al'].includes(arg) || long(arg, 'symbolic-link') || long(arg, 'link') || (gnu && cluster(arg) && /[sl]/.test(arg)));
    return link === undefined ? null : `it makes a link ("${words[0] ?? name} ${link}")`;
  }
  if (['mv', 'move-item', 'move', 'mi'].includes(name)) return moveRefusal(words, name, cmd, input, afterCd);
  return gitRefusal(words, input);
}

export function check(input: HookInput): string | null {
  let afterCd = false;
  const ctx: PushContext = { gitEnv: false, configEnv: false, cd: undefined };
  const cds = new CdTracker();
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind === 'source') {
      // The whole text before its commands: a definition anywhere in it leaves every folder unknown.
      if (FUNCTION_DEF.test(cmd.raw)) ctx.defines = true;
      continue;
    }
    if (cmd.kind === 'command') {
      const first = (cmd.words[0] ?? '').toLowerCase();
      if (first === 'function' || (cmd.mode === 'pwsh' && first === 'filter')) ctx.defines = true;
      // Only real assignments count (`A=1 cmd`, export, env, `$env:`, Set-Item Env:), never a word that names one.
      const words = commandWords(cmd.words);
      const vars = assignedVars(cmd, words);
      if (vars.includes('GIT_DIR') || vars.includes('GIT_WORK_TREE')) ctx.gitEnv = true;
      if (vars.some((variable) => GIT_CONFIG_ENV.test(variable))) ctx.configEnv = true;
      if (vars.includes('GH_HOST')) {
        const host = ghHostValues(cmd).find((value) => value.toLowerCase() !== 'github.com');
        if (host !== undefined) ctx.ghHost = host;
      }
      ctx.cd = runsElsewhere(cmd, words) ? null : cds.at(cmd.nest ?? 0);
      const github = githubRefusal(cmd, words, input, ctx);
      if (github !== null) return refusal(HOOK, github, GITHUB_WHY);
      const gitWrite = gitWriteRefusal(cmd, words, input, ctx);
      if (gitWrite !== null) return refusal(HOOK, gitWrite, GIT_WRITE_WHY);
      const found = wordsRefusal(words, cmd, input, afterCd);
      if (found !== null) return refusal(HOOK, found, WHY);
      if (CD.has(baseName(words[0]))) afterCd = true;
      cds.see(cmd, words, input.cwd ?? input.projectDir, vars);
    }
    const text = scanText(cmd);
    for (const [pattern, word] of ANYWHERE) {
      if (pattern.test(text)) return refusal(HOOK, `it holds "${word}"`, WHY);
    }
    if (cmd.mode === 'pwsh' && /\.delete\s*\(/i.test(text)) return refusal(HOOK, 'it holds ".Delete("', WHY);
    if (cmd.kind === 'code') {
      for (const [pattern, word] of CODE) {
        if (pattern.test(text)) return refusal(HOOK, `its code holds "${word}"`, WHY);
      }
    }
  }
  // After every other check, so their words stand: opening or merging a PR the reader didn't find as gh still stands
  // alone (Dec 18, second break-it review).
  if (looseGhApiWrite(input.command)) {
    const alone = ghApiAloneRefusal(input.command, input.tool === 'PowerShell');
    if (alone !== null) return refusal(HOOK, alone, GITHUB_WHY);
  }
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
