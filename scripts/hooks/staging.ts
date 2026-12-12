// Guard hook (Dec 12): no staging everything. `git add -A`, `.`, `..`, `:/` and other pathspec magic, a top-level glob,
// `-u` without a path or `--force`, `git add` fed by xargs or find, and `git commit -a` or with paths would sweep in
// downloaded installers, logs and private notes (CLAUDE.md: stage explicit paths; the session commits only what's
// staged). Everyone, the main session included. `node scripts/hooks/staging.ts` reads the call on stdin; exit 2 refuses.

// Round 2: whatever the spelling, nothing under private/, no .claude/settings.local.json and no .env file is ever staged.

// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { argsQuoted, assignedVars, CdTracker, commandWords, gitCall, isAbsolute, isEntry, parse, pwshSplits, refusal, resolvePath, run, runsElsewhere, UNREADABLE, type HookInput } from './shell.ts';

const HOOK = 'staging.ts';
const WHY = 'Stage each file by its path (git add src/a.ts e2e/b.spec.ts) and commit what is staged.';
const PRIVATE_WHY = 'private/, .claude/settings.local.json and .env files are never staged or committed.';

/** Paths from the repo's root, lower case, that stay on this computer, with everything under them. */
const NEVER_STAGED = ['private', '.claude/settings.local.json'];
/** A file named `.env` or `.env.<anything>`, in any folder. */
const ENV_FILE = /^\.env(\..*)?$/;
/** Where a path is read from when the call names no folder: its own form, for comparing only. */
const NO_ROOT = 'Z:/no-repo-root';

/** The folder git runs in: `start` (a cd's, else the call's), then each `-C <dir>` before the subcommand in turn. */
function gitFolder(words: readonly string[], input: HookInput, start: string | undefined): string {
  let dir = start ?? input.cwd ?? input.projectDir ?? NO_ROOT;
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    if (!word.startsWith('-')) break;
    if (word === '-C') {
      dir = resolvePath(words[k + 1] ?? '', dir);
      k++;
    } else if (word === '-c') k++;
  }
  return dir;
}

/** A path as it stands from the repo's root, lower case, without `./`, backslashes or a trailing `/`. */
function fromRoot(path: string, folder: string, input: HookInput): string {
  const root = resolvePath(input.projectDir ?? input.cwd ?? NO_ROOT, '/').toLowerCase();
  const full = resolvePath(path, folder).toLowerCase();
  if (full === root) return '';
  return full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;
}

/** A glob's one part as a pattern (`*`, `?`, `[...]`), the rest literal. */
function globPattern(part: string): RegExp {
  const source = part.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${source}$`);
}

/** Why a path that is, holds or may match something that stays on this computer is refused, or null. */
function privateRefusal(path: string, folder: string, input: HookInput): string | null {
  if (input.projectDir === undefined && input.cwd === undefined && isAbsolute(path)) {
    return `"${path}" is a full path and the repo's folder isn't known, so it may name what stays on this computer`;
  }
  const rel = fromRoot(path, folder, input);
  const said = `"${path}" stays on this computer`;
  const glob = /[*?[]/.test(rel);
  const prefix = glob ? rel.slice(0, rel.search(/[*?[]/)) : rel;
  for (const kept of NEVER_STAGED) {
    if (rel === '' || rel === kept || rel.startsWith(`${kept}/`) || kept.startsWith(`${rel}/`)) return said;
    if (glob && (kept.startsWith(prefix) || prefix.startsWith(`${kept}/`))) return said;
  }
  const last = rel.split('/').pop() ?? '';
  if (ENV_FILE.test(last)) return said;
  // A glob's last part that can name a dot file (`.env*`, `.e?v`) is refused if it matches one.
  if (glob && last.startsWith('.') && ['.env', '.env.local'].some((name) => globPattern(last).test(name))) return said;
  return null;
}

/** The words of a call that are paths, past its options (and after `--`, all of them). */
function pathWords(args: readonly string[]): string[] {
  const out: string[] = [];
  let options = true;
  for (const arg of args) {
    if (options && arg === '--') {
      options = false;
      continue;
    }
    if (options && arg.startsWith('-')) continue;
    out.push(arg);
  }
  return out;
}

function anyPrivate(paths: readonly string[], folder: string, input: HookInput): string | null {
  for (const path of paths) {
    // `.`, `*`, `..` and pathspec magic keep their own refusal, which says what they stage.
    if (pathRefusal(path) !== null) continue;
    const found = privateRefusal(path, folder, input);
    if (found !== null) return found;
  }
  return null;
}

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

/** The paths a `git commit` names: its words that are no option or an option's value, and everything after `--`. */
function commitPaths(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--') {
      out.push(...args.slice(k + 1));
      break;
    }
    if (arg.startsWith('--')) {
      if (COMMIT_LONG_VALUES.includes(arg)) k++;
      continue;
    }
    if (/^-[a-zA-Z]/.test(arg)) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg.charAt(j);
        if (COMMIT_ATTACHED.includes(flag)) break;
        if (COMMIT_VALUES.includes(flag)) {
          if (j === arg.length - 1) k++;
          break;
        }
      }
      continue;
    }
    out.push(arg);
  }
  return out;
}

/** True when `arg` is `--full` or a prefix of it at least `min` letters long (git's parse-options; an ambiguous one git refuses). */
function prefixOf(arg: string, full: string, min: number): boolean {
  const name = arg.startsWith('--') ? (arg.slice(2).split('=')[0] ?? '') : '';
  return name.length >= min && full.startsWith(name);
}

/** Why a `git update-index` stages what no one named here, or null: paths from stdin, index lines, a variable or a glob. */
function updateIndexRefusal(args: readonly string[]): string | null {
  for (const arg of args) {
    if (prefixOf(arg, 'stdin', 2)) return `"git update-index ${arg}" stages paths no one named here`;
    if (prefixOf(arg, 'index-info', 3)) return `"git update-index ${arg}" stages entries no one named here`;
    if (/[$`*?[]/.test(arg)) return `"git update-index ... ${arg}" stages whatever a variable, substitution or glob holds`;
  }
  return null;
}

/** `git apply --cached`, `--index` or `--3way` writes a patch's paths into the index. */
function applyRefusal(args: readonly string[]): string | null {
  const found = args.find((arg) => prefixOf(arg, 'cached', 2) || prefixOf(arg, 'index', 3) || prefixOf(arg, '3way', 1) || (/^-[a-zA-Z]*3[a-zA-Z]*$/.test(arg) && !/[pC]/.test(arg)));
  return found === undefined ? null : `"git apply ${found}" stages a patch's paths, not files named by their path`;
}

/**
 * Why git's own options make the folder an add reads its paths from unknown: `--work-tree`, `--git-dir`, or a `-C` that
 * can't be read before it runs (a variable, a substitution, `(`, braces); null when none.
 */
function gitOptionsRefusal(words: readonly string[]): string | null {
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    if (!word.startsWith('-')) return null;
    if (word.startsWith('--work-tree') || word.startsWith('--git-dir')) return `"git ${word}" stages into a repo or folder no path here names`;
    if (word === '-C') {
      const dir = words[k + 1] ?? '';
      if (UNREADABLE.test(dir) || /^~|[(]/.test(dir)) return `"git -C ${dir}" names a folder that can't be read before it runs`;
      k++;
    } else if (word === '-c') k++;
  }
  return null;
}

export function check(input: HookInput): string | null {
  const cds = new CdTracker();
  let otherTree = false;
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind !== 'command') continue;
    const words = commandWords(cmd.words);
    const start = runsElsewhere(cmd, words) ? null : cds.at(cmd.nest ?? 0);
    const vars = assignedVars(cmd, words);
    cds.see(cmd, words, input.cwd ?? input.projectDir, vars);
    // GIT_WORK_TREE or GIT_DIR set by an assignment (a prefix, export, env, `$env:`, Set-Item Env:) in this call.
    if (vars.some((variable) => variable === 'GIT_WORK_TREE' || variable === 'GIT_DIR')) otherTree = true;
    const git = gitCall(words);
    if (git === null) continue;
    const fed = cmd.fed === true;
    const isAdd = git.args.some((arg) => prefixOf(arg, 'add', 1));
    const stages = git.sub === 'add' || git.sub === 'stage' || git.sub === 'commit' || (git.sub === 'update-index' && isAdd);
    // After a cd the folder a path starts from must be known, and with no repo folder known it can't be placed at all.
    if (stages && (start === null || (start !== undefined && input.projectDir === undefined && input.cwd === undefined))) {
      return refusal(HOOK, `"git ${git.sub ?? ''}" after a cd to a folder that can't be read before it runs`, WHY);
    }
    if (stages || git.sub === 'update-index') {
      if (otherTree) return refusal(HOOK, `"git ${git.sub ?? ''}" after GIT_WORK_TREE or GIT_DIR is set, so its paths can't be placed`, WHY);
      const options = gitOptionsRefusal(words);
      if (options !== null) return refusal(HOOK, options, WHY);
    }
    if (git.sub === 'update-index') {
      const loose = updateIndexRefusal(git.args);
      if (loose !== null) return refusal(HOOK, loose, WHY);
    }
    if (git.sub === 'apply') {
      const patch = applyRefusal(git.args);
      if (patch !== null) return refusal(HOOK, patch, WHY);
    }
    const folder = gitFolder(words, input, start ?? undefined);
    // `git update-index --add --cacheinfo <mode>,<object>,<path>`: its path is the last of the three.
    const kept =
      git.sub === 'add' || git.sub === 'stage'
        ? anyPrivate(pathWords(git.args), folder, input)
        : git.sub === 'update-index' && isAdd
          ? anyPrivate(pathWords(git.args).flatMap((word) => word.split(',')), folder, input)
          : git.sub === 'commit'
            ? anyPrivate(commitPaths(git.args), folder, input)
            : null;
    if (kept !== null) return refusal(HOOK, kept, PRIVATE_WHY);
    if (git.sub === 'add' || git.sub === 'stage' || git.sub === 'update-index') {
      // Brace words expand to several paths in Bash; PowerShell reads an unquoted `(` or `,` as more than the text.
      const quoted = argsQuoted(cmd, git.args);
      const odd = git.args.find((arg, k) => /\{.*\}/.test(arg) || pwshSplits(arg, cmd.mode, quoted[k] ?? false));
      if (odd !== undefined) return refusal(HOOK, `"git ${git.sub} ... ${odd}" stages paths that can't be read before it runs`, WHY);
    }
    const found = git.sub === 'add' || git.sub === 'stage' ? addRefusal(git.args, fed) : git.sub === 'commit' ? commitRefusal(git.args, fed) : null;
    if (found !== null) return refusal(HOOK, found, WHY);
  }
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
