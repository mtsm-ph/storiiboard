// Guard hook (Dec 12): nothing is deleted, discarded, linked or moved out of the repo from a shell call, by anyone
// (CLAUDE.md, Safety: anything that should go, Kevin deletes; no worktrees or junctions). It names the word it matched. A
// `git commit` message is data, so a delete word inside one passes. `node scripts/hooks/deletes.ts` reads the call on
// stdin.

import { existsSync } from 'node:fs';
// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { baseName, commandWords, findCommands, gitCall, isEntry, parse, refusal, run, scanText, xargsCommand, type Cmd, type HookInput } from './shell.ts';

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

/** A path as one comparable form: forward slashes, `/c/x` as `C:/x`, relative ones from `base`, `.` and `..` resolved. */
export function resolvePath(path: string, base: string): string {
  const slashed = (p: string): string => p.replace(/\\/g, '/').replace(/^\/([a-zA-Z])(\/|$)/, (_m, drive: string) => `${drive}:/`);
  let full = slashed(path);
  if (!isAbsolute(full)) full = `${slashed(base).replace(/\/+$/, '')}/${full}`;
  const drive = /^[a-zA-Z]:/.exec(full)?.[0].toUpperCase() ?? '';
  const parts: string[] = [];
  for (const part of full.slice(drive.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `${drive}/${parts.join('/')}`;
}

function isAbsolute(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\');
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
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind === 'source') continue;
    if (cmd.kind === 'command') {
      const words = commandWords(cmd.words);
      const found = wordsRefusal(words, cmd, input, afterCd);
      if (found !== null) return refusal(HOOK, found, WHY);
      if (CD.has(baseName(words[0]))) afterCd = true;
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
