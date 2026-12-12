// Guard hook (Dec 12): nothing is deleted, discarded, linked or moved out of the repo from a shell call, by anyone
// (CLAUDE.md, Safety: anything that should go, Kevin deletes; no worktrees or junctions). It names the word it matched. A
// `git commit` message is data, so a delete word inside one passes. Round 2: GitHub's side too, a push that deletes,
// forces or lands on v2 or main, and the gh calls that delete, merge past the rules or change the repo's settings (its
// one disk read for them is `.git/HEAD`, for a push that names no branch). `node scripts/hooks/deletes.ts` reads the
// call on stdin.

import { existsSync, readFileSync } from 'node:fs';
// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { baseName, CdTracker, commandWords, findCommands, gitCall, isAbsolute, isEntry, parse, refusal, resolvePath, run, sameFolder, scanText, xargsCommand, type Cmd, type HookInput } from './shell.ts';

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

/** Branches only Kevin or a PR merge moves, compared lower case (the safe side on a case-insensitive disk). */
const PROTECTED = new Set(['v2', 'main']);

/** git push's options that take the next word as their value. */
const PUSH_VALUES = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec']);

/** git push's long options that delete, rewrite or push more than the branches named. */
const PUSH_REFUSED = ['delete', 'force', 'force-with-lease', 'force-if-includes', 'mirror', 'prune', 'all', 'branches'];

/** A word whose meaning comes only when it runs: a variable, a substitution or a brace expansion (`$x`, `%x%`, `@{u}`). */
const UNREADABLE = /[$%`]|\{.*\}/;

/** Config keys that change what a push does or where it goes, or what a git word runs: never set from a call. */
const PUSH_KEYS = /^(alias\..+|help\.autocorrect|push\.default|remote\..+\.(push|mirror|url|pushurl)|url\..+\.(insteadof|pushinsteadof)|include\..*|includeif\..*)$/i;

/** Sections whose rename or removal changes the same. */
const PUSH_SECTIONS = /^(alias|remote|push|help|url|include|includeif)(\.|$)/i;

/** What earlier commands in the same call did that a push depends on. */
interface PushContext {
  /** GIT_DIR or GIT_WORK_TREE was set: the push may act on another repo. */
  gitEnv: boolean;
  /** Where a `cd` went: undefined for none, null for a folder that can't be read. */
  cd: string | null | undefined;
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

/** The repo's `.git` folder for a push: the root's, or `-C <dir>`'s; a throw when it can't be known. */
function gitFolder(words: readonly string[], input: HookInput, ctx: PushContext): string {
  const root = input.projectDir ?? input.cwd;
  if (root === undefined) throw new Error('no repo folder known');
  let dir = ctx.cd ?? input.cwd ?? root;
  let named = false;
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    if (!word.startsWith('-')) break;
    if (word.startsWith('--git-dir') || word.startsWith('--work-tree')) throw new Error(`${word} names another repo`);
    if (word === '-C') {
      const next = words[k + 1] ?? '';
      if (UNREADABLE.test(next) || next.startsWith('~')) throw new Error(`-C ${next} can't be read before it runs`);
      dir = resolvePath(next, dir);
      named = true;
      k++;
    } else if (word === '-c' || word === '--config-env') k++;
  }
  return `${(named ? dir : root).replace(/[\\/]+$/, '')}/.git`;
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
 * Why the repo's `.git/config` makes a push that names no branch push more than the current one: a remote's `push` or
 * `mirror`, a `push.default` other than simple, current or nothing, or an include (another file's settings); null when
 * none. A throw when it can't be read.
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

function pushRefusal(words: readonly string[], args: readonly string[], input: HookInput, ctx: PushContext): string | null {
  // Every word, an option's value included: a variable can expand to `+x`, `:x` or several refspecs.
  const unreadable = args.find((arg) => UNREADABLE.test(arg));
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
  const fromGit = (said: string, bare: boolean): string | null => {
    try {
      const gitDir = gitFolder(words, input, ctx);
      const branch = currentBranch(gitDir, input);
      if (protectedBranch(branch)) return `it runs "${said}" on ${branch}, which pushes to ${branch}`;
      if (bare) {
        const config = configRefusal(gitDir, input);
        if (config !== null) return `it runs "${said}" and ${config}`;
      }
      return null;
    } catch (error) {
      return `it runs "${said}" and the current branch can't be read (${error instanceof Error ? error.message : String(error)})`;
    }
  };
  // The first word is the remote; the rest are refspecs (`src:dst`, or one name that is both).
  const refspecs = positional.slice(1);
  if (refspecs.length === 0) return fromGit(positional[0] === undefined ? 'git push' : `git push ${positional[0]}`, true);
  for (const spec of refspecs) {
    if (spec.startsWith('+')) return `it runs "git push ... ${spec}", a forced push`;
    if (spec.startsWith(':')) return `it runs "git push ... ${spec}", which deletes a branch on GitHub`;
    if (spec.includes('*')) return `it runs "git push ... ${spec}", a pattern that pushes branches no one named`;
    // `HEAD@{u}` and the like (PowerShell reads `{...}` as a block, leaving `HEAD@`): a ref git works out as it runs.
    if (spec !== '@' && spec.includes('@')) return `it runs "git push ... ${spec}", a ref that can't be read before it runs`;
    const colon = spec.indexOf(':');
    const dst = colon < 0 ? spec : spec.slice(colon + 1);
    // `git push origin HEAD` pushes to the branch of the same name as the current one.
    if (dst.toUpperCase() === 'HEAD' || dst === '@') {
      const found = fromGit(`git push ... ${spec}`, false);
      if (found !== null) return found;
    } else if (protectedBranch(dst)) return `it runs "git push ... ${spec}", which pushes to ${branchName(dst)}`;
  }
  return null;
}

/** A `-c key=value` or `--config-env key=VAR` before git's subcommand that sets a key a push or an alias depends on. */
function gitConfigOptionRefusal(words: readonly string[]): string | null {
  if (baseName(words[0]) !== 'git') return null;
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

/** A git call that pushes by another door or changes how a push behaves, named, or null. */
function gitGithubRefusal(words: readonly string[], input: HookInput, ctx: PushContext): string | null {
  const option = gitConfigOptionRefusal(words);
  if (option !== null) return option;
  const git = gitCall(words);
  if (git === null || git.sub === null) return null;
  const args = git.args;
  if (git.sub === 'push') return pushRefusal(words, args, input, ctx);
  if (git.sub === 'send-pack') return 'it runs "git send-pack", a push by another door';
  if (git.sub === 'subtree' && args.find((arg) => !arg.startsWith('-')) === 'push') return 'it runs "git subtree push"';
  if (git.sub === 'config') return configWriteRefusal(args);
  if (git.sub === 'remote') {
    const action = args.find((arg) => !arg.startsWith('-'));
    if (action === 'add' && args.some((arg) => arg === '--mirror' || arg.startsWith('--mirror='))) return 'it runs "git remote add --mirror"';
    if (action === 'set-url') return 'it runs "git remote set-url", which changes where a push goes';
  }
  return null;
}

/**
 * The `gh` words that name what it does: the non-option words, read past `-R`/`--repo <value>` and past every option
 * that carries its value inside it (`-Rx/y`, `--repo=x`, `--x=y`, `-x=y`), up to the first other option.
 */
function ghWords(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '-R' || arg === '--repo') {
      k++;
      continue;
    }
    if (arg.startsWith('-') && (arg.includes('=') || /^-R./.test(arg))) continue;
    if (arg.startsWith('-')) break;
    out.push(arg.toLowerCase());
  }
  return out;
}

/** gh api's short options that take a value (the rest of the cluster, or the next word). */
const GH_API_VALUES = 'FfHpqt';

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
      if (c === 'X') {
        const rest = head.slice(j + 1).replace(/^=/, '');
        if (rest === '') {
          out.push(args[k + 1] ?? '');
          k++;
        } else out.push(rest);
        break;
      }
      if (c === '=') break;
      if (GH_API_VALUES.includes(c)) {
        if (j === head.length - 1) k++;
        break;
      }
    }
  }
  return out;
}

function ghRefusal(words: readonly string[]): string | null {
  if (baseName(words[0]) !== 'gh') return null;
  const args = words.slice(1);
  const subs = ghWords(args);
  const said = `gh ${subs.join(' ')}`;
  if (subs.some((word) => word.startsWith('delete') || word.endsWith('-delete'))) return `it runs "${said}"`;
  const [group, action] = subs;
  if (group === 'api') {
    for (const method of ghMethods(args)) {
      if (UNREADABLE.test(method)) return `it runs "gh api" with a method that can't be read before it runs (${method})`;
      if (method.toUpperCase() === 'DELETE') return 'it runs "gh api" with the DELETE method';
    }
  }
  if (group === 'pr' && (action === 'merge' || action === 'close')) {
    const flag = args.find((arg) => arg.startsWith('--delete-branch') || arg === '--admin' || arg.startsWith('--admin=') || shortFlags(arg).includes('d'));
    if (flag !== undefined) return `it runs "gh pr ${action} ${flag}", which deletes the branch or goes past its rules`;
  }
  if (group === 'repo') {
    if (action === 'edit' || action === 'archive' || action === 'unarchive' || action === 'rename') return `it runs "gh repo ${action}"`;
    if (action === 'sync' && args.some((arg) => arg.startsWith('--force') || shortFlags(arg).includes('f'))) return 'it runs "gh repo sync --force"';
  }
  if ((group === 'secret' || group === 'variable') && action === 'remove') return `it runs "${said}"`;
  if (group === 'release' && action === 'create') return 'it runs "gh release create": this repo has no releases';
  if (group === 'workflow' && action === 'disable') return 'it runs "gh workflow disable"';
  if (group === 'alias' && (action === 'set' || action === 'import')) return `it runs "gh alias ${action}", which changes what a gh word runs`;
  return null;
}

/** A word that sets GIT_DIR or GIT_WORK_TREE (`GIT_DIR=x`, `export GIT_DIR=x`, `$env:GIT_DIR = 'x'`). */
const GIT_ENV = /^(\$env:)?GIT_(DIR|WORK_TREE)(=|$)/i;

/** A push or a gh call that changes GitHub's branches, history or settings, named, or null. */
function githubRefusal(words: readonly string[], input: HookInput, ctx: PushContext): string | null {
  return gitGithubRefusal(words, input, ctx) ?? ghRefusal(words);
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
  const ctx: PushContext = { gitEnv: false, cd: undefined };
  const cds = new CdTracker();
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind === 'source') continue;
    if (cmd.kind === 'command') {
      if (cmd.words.some((word) => GIT_ENV.test(word))) ctx.gitEnv = true;
      const words = commandWords(cmd.words);
      ctx.cd = cds.at(cmd.nest ?? 0);
      const github = githubRefusal(words, input, ctx);
      if (github !== null) return refusal(HOOK, github, GITHUB_WHY);
      const found = wordsRefusal(words, cmd, input, afterCd);
      if (found !== null) return refusal(HOOK, found, WHY);
      if (CD.has(baseName(words[0]))) afterCd = true;
      cds.see(cmd, words, input.cwd ?? input.projectDir);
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
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
