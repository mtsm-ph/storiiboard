// Guard hook (Dec 12): nothing fetched and run, nothing installed loose (CLAUDE.md: tools only from the repo's
// dependencies, nothing fetched through npx; Vitest through `npm test` or `npm run test:unit`; never Prettier; every
// dependency pinned; round 2: no update or audit fix, which move versions nobody named). Everyone, the main session
// included. Its one disk read is the listing of node_modules/.bin, from $CLAUDE_PROJECT_DIR or the call's folder. `node scripts/hooks/installs.ts` reads the call on stdin.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { assignedVars, baseName, commandWords, isEntry, parse, refusal, run, stringLiterals, type HookInput } from './shell.ts';

const HOOK = 'installs.ts';
const WHY = 'Run only tools already in the repo\'s dependencies and install only an exact version a brief names; if the work needs more, report the exact command.';

const binCache = new Map<string, Set<string>>();

/** The tools node_modules/.bin holds under `root`, by name (`vitest`, not `vitest.cmd`). */
export function repoBins(root: string): Set<string> {
  const cached = binCache.get(root);
  if (cached !== undefined) return cached;
  const names = new Set(readdirSync(join(root, 'node_modules', '.bin')).map((file) => file.toLowerCase().replace(/\.(cmd|ps1|exe)$/, '')));
  binCache.set(root, names);
  return names;
}

const FETCH_RE = /\b(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod|downloadstring)\b/i;
const PIPE_RUN_RE = /\|\s*(sudo\s+)?(sh|bash|zsh|dash|iex|invoke-expression|pwsh|powershell|python[0-9.]*|py|node|perl|ruby)(\.exe)?\b/i;
const FETCHERS = new Set(['curl', 'wget', 'iwr', 'invoke-webrequest', 'irm', 'invoke-restmethod']);

/**
 * True when a text runs a download as a script: piped into a shell or an interpreter, `iex (...)` or
 * `[scriptblock]::Create(...)` around one, or a shell reading `<(curl ...)`. Continued lines are joined first. Each test
 * finds its first anchor and searches only after it, so a long text stays linear.
 */
export function pipedDownload(text: string): boolean {
  const joined = text.replace(/\\\r?\n/g, ' ').replace(/`\r?\n/g, ' ').replace(/\r?\n[ \t]*\|/g, ' |');
  for (const line of joined.split(/\r\n|\r|\n/)) {
    const fetch = line.search(FETCH_RE);
    if (fetch >= 0 && pipesIntoRunner(line, fetch)) return true;
    const iex = line.search(/\b(iex|invoke-expression)\b/i);
    if (iex >= 0 && FETCH_RE.test(line.slice(iex))) return true;
    const block = line.toLowerCase().indexOf('[scriptblock]::create');
    if (block >= 0 && FETCH_RE.test(line.slice(block))) return true;
    const shell = line.search(/\b(sh|bash|zsh)\b/i);
    if (shell >= 0 && /(<\(|\$\(|`)\s*(curl|wget)\b/i.test(line.slice(shell))) return true;
  }
  return false;
}

/** After python: `-m json.tool` reads stdin as data. After node: `-e`/`-p` code is the script, stdin its data. */
const PYTHON_DATA = /\s+-m\s+json\.tool\b/y;
const NODE_DATA = /\s+(-e|-p|-pe|--eval|--print)(\s|=|$)/y;

/** True when a pipe after `from` hands the download to a program that runs it, not one that only reads it. */
function pipesIntoRunner(line: string, from: number): boolean {
  const pipes = new RegExp(PIPE_RUN_RE.source, 'gi');
  pipes.lastIndex = from;
  for (let match = pipes.exec(line); match !== null; match = pipes.exec(line)) {
    const runner = (match[2] ?? '').toLowerCase();
    const after = match.index + match[0].length;
    const data = /^(python[0-9.]*|py)$/.test(runner) ? PYTHON_DATA : runner === 'node' ? NODE_DATA : null;
    if (data === null) return true;
    data.lastIndex = after;
    if (!data.test(line)) return true;
  }
  return false;
}

/** A path's last part, lower case: what a later command would name the file by. */
function fileName(word: string): string {
  return (word.replace(/\\/g, '/').split('?')[0]?.split('/').pop() ?? '').toLowerCase();
}

/** The file a download command saves to (`-o`, `-O`, `-OutFile`, `> x`, wget's default), or null. */
export function savedFile(words: readonly string[], outputs: readonly string[] = []): string | null {
  const name = baseName(words[0]);
  if (!FETCHERS.has(name)) return null;
  // Redirections are taken out of the words by the reader and kept apart: `curl url > i.sh` saves i.sh.
  const redirected = outputs.find((target) => target !== '' && !/^\$null$/i.test(target) && target !== '/dev/null');
  if (redirected !== undefined) return fileName(redirected);
  const url = words.find((word) => /^https?:\/\//i.test(word));
  const fromUrl = url === undefined ? null : fileName(url);
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    const next = words[k + 1] ?? '';
    if (word === '>' || word === '1>' || word === '>>') return fileName(next);
    if (/^1?>>?[^>&]/.test(word)) return fileName(word.replace(/^1?>>?/, ''));
    if (name === 'curl') {
      if (word === '-o' || word === '--output' || /^-[a-zA-Z]*o$/.test(word)) return fileName(next);
      if (word.startsWith('--output=')) return fileName(word.slice('--output='.length));
      if (/^-[a-zA-Z]*o./.test(word) && !word.startsWith('--')) return fileName(word.slice(word.indexOf('o') + 1));
      if (word === '-O' || word === '--remote-name' || /^-[a-zA-Z]*O[a-zA-Z]*$/.test(word)) return fromUrl;
    }
    if (name === 'wget') {
      if (word === '-O' || word === '--output-document') return next === '-' ? null : fileName(next);
      if (word.startsWith('--output-document=')) return fileName(word.slice('--output-document='.length));
    }
    if ((name === 'iwr' || name === 'invoke-webrequest' || name === 'irm' || name === 'invoke-restmethod') && word.startsWith('-')) {
      const option = word.slice(1).toLowerCase().split(':')[0] ?? '';
      if (option.length >= 2 && 'outfile'.startsWith(option)) return fileName(word.includes(':') ? word.slice(word.indexOf(':') + 1) : next);
    }
  }
  return name === 'wget' ? fromUrl : null;
}

/** Programs that run a file named after them. */
const RUN_WITH = /^(sh|bash|zsh|dash|python[0-9.]*|py|node|perl|ruby|pwsh|powershell|cmd|start-process|start|saps|msiexec|source|iex|invoke-expression)$/;

/** True when the words run `file`: as the command itself, or handed to a program that runs it. */
function runsFile(words: readonly string[], file: string): boolean {
  if (file === '') return false;
  if (fileName(words[0] ?? '') === file) return true;
  // A program runs its first argument (`sh i.sh`, `powershell -File i.ps1`); later ones are its data (`node read.ts a.json`).
  const script = words.slice(1).find((word) => !word.startsWith('-') && !/^\/[A-Za-z?]{1,3}$/.test(word));
  return RUN_WITH.test(baseName(words[0])) && script !== undefined && fileName(script.replace(/^\(|\)$/g, '')) === file;
}

/** `pkg@1.2.3` or `@scope/pkg@1.2.3`: an exact version, nothing else. */
const EXACT_PACKAGE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@\d+\.\d+\.\d+(-[0-9a-z.-]+)?(\+[0-9a-z.-]+)?$/i;
const EXACT_CRATE_VERSION = /^=?\d+\.\d+\.\d+([-+][0-9a-z.-]+)?$/i;

/** What npx (or `npm exec`, `pnpm exec`, `bunx`) would run, or why it is refused. */
function execRefusal(runner: string, args: readonly string[], input: HookInput): string | null {
  let k = 0;
  for (; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--') {
      k++;
      break;
    }
    if (!arg.startsWith('-')) break;
    if (['--yes', '-y', '--package', '-p', '-c', '--call'].includes(arg) || arg.startsWith('--package=') || arg.startsWith('--call=')) {
      return `"${runner} ${arg}" fetches or runs what the repo doesn't hold`;
    }
  }
  const spec = args[k];
  if (spec === undefined) return null;
  const tool = spec.toLowerCase();
  if (/(^|\/)(vitest|prettier)(@|$)/.test(tool)) {
    return `"${runner} ${spec}": Vitest runs through npm test or npm run test:unit -- <paths>, and Prettier never runs`;
  }
  if (tool.startsWith('@') || tool.includes('@') || /[/\\:]/.test(tool)) return `"${runner} ${spec}" names a package to fetch`;
  const root = input.projectDir ?? input.cwd;
  if (root === undefined) throw new Error('no repo folder to read node_modules/.bin from');
  if (!repoBins(root).has(tool)) return `"${runner} ${spec}": ${spec} is not in the repo's node_modules/.bin`;
  if (tool === 'playwright' && args.slice(k + 1).some((word) => word === 'install' || word === 'install-deps')) {
    return `"${runner} playwright install" downloads browsers`;
  }
  return null;
}

/** npm's options that take a value, so the subcommand is found after them. */
const NPM_VALUES = new Set(['--prefix', '-C', '--audit-level', '-w', '--workspace', '--registry', '--cache', '--userconfig', '--tag', '--loglevel', '--omit', '--include']);

function positionals(args: readonly string[], values: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--') continue;
    if (arg.startsWith('-')) {
      if (values.has(arg)) k++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

function packagesRefusal(manager: string, specs: readonly string[]): string | null {
  const loose = specs.find((spec) => !EXACT_PACKAGE.test(spec));
  return loose === undefined ? null : `"${manager} ${loose}" is not an exact version (pkg@1.2.3)`;
}

const NPM_INSTALLS = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add']);
const CARGO_VALUES = new Set(['--version', '--vers', '--branch', '--tag', '--rev', '--root', '--index', '--registry', '--features', '-F', '--target', '--profile', '-j', '--jobs', '--manifest-path', '-p', '--package', '--rename', '--config', '-Z', '--target-dir', '--bin', '--example', '--git', '--path', '--color', '-C']);

/** pnpm's and yarn's options before the subcommand that take a value: npm's, and the folder and filter ones. */
const PNPM_VALUES = new Set([...[...NPM_VALUES].filter((option) => option !== '-w' && option !== '--workspace'), '--dir', '--filter', '-F', '--cwd']);

/** npm commands whose later words are a script's or a package's arguments, never npm subcommands. */
const NPM_PASS_ON = new Set(['run', 'run-script', 'rum', 'urn', 'exec', 'x']);

/**
 * npm's words that move versions nobody named: any positional before `--` (and before a `run <script>`) that is update or
 * one of its prefixes, or audit (or a prefix) with `fix` somewhere after it. Unknown options' values read as positionals,
 * so no `--opt value` pair can hide the subcommand.
 */
function npmMoves(args: readonly string[]): string | null {
  const end = args.indexOf('--');
  const words = positionals(end < 0 ? args : args.slice(0, end), NPM_VALUES);
  const cut = words.findIndex((word) => NPM_PASS_ON.has(word));
  const subs = cut < 0 ? words : words.slice(0, cut + 1);
  const update = subs.find((word) => NPM_UPDATES.has(word));
  if (update !== undefined) return `"npm ${update}" ${MOVES}`;
  const audit = subs.findIndex((word) => NPM_AUDITS.has(word));
  if (audit >= 0 && subs.slice(audit + 1).includes('fix')) return `"npm ${subs[audit] ?? 'audit'} fix" ${MOVES}`;
  return null;
}

/** A `--config` value before cargo's subcommand that defines an alias (`alias.b=...` or a `[alias]` table), or null. */
function cargoConfigAlias(args: readonly string[]): string | null {
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    const value = arg === '--config' ? (args[k + 1] ?? '') : arg.startsWith('--config=') ? arg.slice('--config='.length) : null;
    if (value !== null && /^\s*alias\.|\[alias\]/i.test(value)) return value;
  }
  return null;
}

/** cargo's own options before its subcommand that take the next word. */
const CARGO_TOP = new Set(['--config', '--color', '-Z', '--manifest-path', '-C']);

/** Where cargo's subcommand sits in its arguments, past a `+toolchain` and its own options, or -1. */
function cargoSub(args: readonly string[]): number {
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (CARGO_TOP.has(arg)) k++;
    else if (!arg.startsWith('-') && !arg.startsWith('+')) return k;
  }
  return -1;
}

function cargoRefusal(sub: string, args: readonly string[]): string | null {
  let version: string | null = null;
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '--git' || arg === '--path' || arg.startsWith('--git=') || arg.startsWith('--path=')) {
      return `"cargo ${sub} ${arg}" installs from somewhere other than an exact release`;
    }
    if (arg === '--version' || arg === '--vers') version = args[k + 1] ?? '';
    if (arg.startsWith('--version=') || arg.startsWith('--vers=')) version = arg.slice(arg.indexOf('=') + 1);
  }
  const crates = positionals(args, new Set(CARGO_VALUES));
  if (crates.length === 0) return `"cargo ${sub}" names no crate at an exact version`;
  const exact = version !== null && EXACT_CRATE_VERSION.test(version);
  const loose = crates.find((crate) => !exact && !EXACT_CRATE_VERSION.test(crate.split('@')[1] ?? ''));
  return loose === undefined ? null : `"cargo ${sub} ${loose}" without --version <exact> or @x.y.z`;
}

/** Updates and audit fixes move versions nobody named (round 2): what follows the command's words in a refusal. */
const MOVES = 'moves versions nobody named';

/** npm's update and its aliases (`up`, `upgrade`, the typo `udpate`) with the prefixes npm reads as them; pnpm's and yarn's. */
const NPM_UPDATES = new Set(['update', 'up', 'upd', 'upda', 'updat', 'upgrade', 'upg', 'upgr', 'upgra', 'upgrad', 'udpate', 'ud', 'udp', 'udpa', 'udpat']);
/** npm's audit and the prefixes it reads as audit. */
const NPM_AUDITS = new Set(['audit', 'au', 'aud', 'audi']);
const PNPM_UPDATES = new Set(['update', 'up', 'upgrade']);
const YARN_UPDATES = new Set(['upgrade', 'up', 'upgrade-interactive']);

/**
 * `cargo update` moves every crate in Cargo.lock unless it names exactly one crate (`-p` or `--package`, or the crate as
 * a word) and `--precise` an exact version; `--aggressive`, `--recursive` and `--workspace` move more than that one.
 */
function cargoUpdateRefusal(args: readonly string[]): string | null {
  const crates: string[] = [];
  let precise: string | null = null;
  for (let k = 0; k < args.length; k++) {
    const arg = args[k] ?? '';
    if (arg === '-p' || arg === '--package') {
      crates.push(args[k + 1] ?? '');
      k++;
    } else if (arg.startsWith('--package=')) crates.push(arg.slice('--package='.length));
    else if (/^-p./.test(arg)) crates.push(arg.slice(2));
    else if (arg === '--precise') {
      precise = args[k + 1] ?? '';
      k++;
    } else if (arg.startsWith('--precise=')) precise = arg.slice('--precise='.length);
    else if (['--aggressive', '--recursive', '--workspace', '-w'].includes(arg)) return `"cargo update ${arg}" ${MOVES}`;
    else if (arg.startsWith('-')) {
      if (CARGO_VALUES.has(arg)) k++;
    } else crates.push(arg);
  }
  if (crates.length !== 1) return `"cargo update" ${crates.length === 0 ? 'with no crate named' : 'naming more than one crate'} ${MOVES}`;
  if (precise === null || !EXACT_CRATE_VERSION.test(precise)) return `"cargo update -p ${crates[0] ?? ''}" without --precise <exact version> ${MOVES}`;
  return null;
}

const VITEST = '"Vitest runs through npm test or npm run test:unit -- <paths>"';

/** Vitest's own entry points, by file name, case as published. */
const VITEST_FILE = /^vitest(\.cmd|\.ps1|\.mjs)?$/;

/** node's options that take code rather than a script (`node -e "..."`): that code is read by `vitestInCode`. */
const NODE_EVAL = new Set(['-e', '--eval', '-p', '--print', '-pe', '-ep']);

/**
 * Vitest started past npm: a command named `vitest` (its bin, any folder; a quoted word without a folder is a word, not
 * a name, so prose in a heredoc passes), or node on a script in its package. The repo's own scripts/vitest.mjs passes.
 */
function vitestRefusal(words: readonly string[], quoted: boolean): string | null {
  const first = words[0] ?? '';
  const hasFolder = /[\\/]/.test(first);
  const last = first.split(/[\\/]/).pop() ?? '';
  if ((!quoted || hasFolder) && VITEST_FILE.test(last)) return `"${first}": ${VITEST}`;
  if (baseName(first) !== 'node') return null;
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    if (NODE_EVAL.has(word) || word.startsWith('--eval=') || word.startsWith('--print=')) return null;
    if (word.startsWith('-')) continue;
    const path = word.replace(/\\/g, '/').toLowerCase();
    if (path.includes('node_modules/vitest/') || path.includes('node_modules/.bin/vitest')) return `"node ${word}": ${VITEST}`;
    if (path.endsWith('vitest.mjs') && !/(^|\/)scripts\/vitest\.mjs$/.test(path)) return `"node ${word}": ${VITEST}`;
    return null;
  }
  return null;
}

/** A literal naming Vitest's package or a file in it (not its package.json, which only says its version). */
function vitestLiteral(literal: string): boolean {
  const path = literal.replace(/\\/g, '/');
  if (/(^|\/)vitest\/package\.json$/.test(path)) return false;
  return /(^|\/)vitest(\/|\.mjs$|\.cmd$|$)/.test(path);
}

/**
 * Code that starts Vitest: a spawn, exec, fork, import( or require( alongside a literal naming Vitest's package, its bin
 * or a file in it. Reading `vitest/package.json` passes.
 */
export function vitestInCode(code: string): boolean {
  if (!/\b(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|import|require)\s*\(/.test(code)) return false;
  return stringLiterals(code).some(vitestLiteral);
}

/** Installers refused whole: none of them is how this repo gets a tool. */
const WHOLE = new Map([
  ['winget', 'installs software on this computer'],
  ['choco', 'installs software on this computer'],
  ['scoop', 'installs software on this computer'],
  ['pnpx', 'fetches and runs a package'],
  ['uvx', 'fetches and runs a Python tool'],
  ['pipx', 'installs Python tools'],
  ['install-module', 'installs a PowerShell module'],
  ['install-package', 'installs a package'],
  ['install-psresource', 'installs a PowerShell module'],
  ['install-script', 'installs a PowerShell script'],
]);

function wordsRefusal(words: readonly string[], input: HookInput, quoted = false): string | null {
  const name = baseName(words[0]);
  const args = words.slice(1);
  const vitest = vitestRefusal(words, quoted);
  if (vitest !== null) return vitest;
  const whole = WHOLE.get(name);
  if (whole !== undefined) return `"${words[0] ?? name}" ${whole}`;
  if (name === 'npx') return execRefusal('npx', args, input);
  if (name === 'bunx') return execRefusal('bunx', args, input);
  if (name === 'playwright' && positionals(args, new Set()).some((word) => word === 'install' || word === 'install-deps')) {
    return '"playwright install" downloads browsers';
  }
  if (name === 'npm') {
    const [sub = '', ...rest] = positionals(args, NPM_VALUES);
    const after = args.slice(args.indexOf(sub) + 1);
    if (sub === 'exec' || sub === 'x') return execRefusal(`npm ${sub}`, after, input);
    if (sub === 'create' || sub === 'innit' || ((sub === 'init') && rest.length > 0)) return `"npm ${sub} ${rest.join(' ')}" fetches and runs a package`;
    const moves = npmMoves(args);
    if (moves !== null) return moves;
    if (NPM_INSTALLS.has(sub)) {
      const global = args.find((arg) => arg === '-g' || arg === '--global' || arg === '--location=global');
      if (global !== undefined) return `"npm ${sub} ${global}" installs on this computer, outside the repo`;
      return packagesRefusal(`npm ${sub}`, rest);
    }
    return null;
  }
  if (name === 'bun') {
    const [sub, ...rest] = positionals(args, new Set());
    if (sub === 'add' || sub === 'a') return '"bun add" installs a package';
    if ((sub === 'install' || sub === 'i') && rest.length > 0) return `"bun ${sub} ${rest.join(' ')}" installs a package`;
    return null;
  }
  if (name === 'gem' && positionals(args, new Set())[0] === 'install') return '"gem install" installs a Ruby gem';
  if (name === 'go') {
    const [sub] = positionals(args, new Set());
    if (sub === 'install' || sub === 'get') return `"go ${sub}" fetches and installs Go code`;
    return null;
  }
  if (name === 'dotnet') {
    const [sub, action] = positionals(args, new Set());
    if (sub === 'tool' && action === 'install') return '"dotnet tool install" installs a program';
    return null;
  }
  if (name === 'uv') {
    const [sub, action] = positionals(args, new Set());
    if ((sub === 'pip' || sub === 'tool') && action === 'install') return `"uv ${sub} install" installs Python packages`;
    return null;
  }
  if (name === 'pnpm' || name === 'yarn') {
    let [sub = '', ...rest] = positionals(args, PNPM_VALUES);
    // `yarn workspace <name> <command>` runs the command in that workspace.
    if (name === 'yarn' && sub === 'workspace') [sub = '', ...rest] = rest.slice(1);
    // `pnpm recursive <command>` (and `multi`, `m`) runs the command in every package.
    if (name === 'pnpm' && (sub === 'recursive' || sub === 'multi' || sub === 'm')) [sub = '', ...rest] = rest;
    if (sub === 'dlx') return `"${name} dlx" fetches and runs a package`;
    if (name === 'yarn' && sub === 'global') return '"yarn global" installs on this computer, outside the repo';
    if (sub === 'exec' && name === 'pnpm') return execRefusal('pnpm exec', args.slice(args.indexOf(sub) + 1), input);
    if ((name === 'pnpm' ? PNPM_UPDATES : YARN_UPDATES).has(sub)) return `"${name} ${sub}" ${MOVES}`;
    const auditFix = args.find((arg) => arg === '--fix' || arg.startsWith('--fix='));
    if (auditFix !== undefined && (sub === 'audit' || (name === 'yarn' && sub === 'npm' && rest[0] === 'audit'))) return `"${name} ${sub === 'npm' ? 'npm audit' : sub} ${auditFix}" ${MOVES}`;
    if (sub === 'add' || (name === 'pnpm' && (sub === 'install' || sub === 'i'))) return packagesRefusal(`${name} ${sub}`, rest);
    return null;
  }
  if (name === 'cargo') {
    const at = cargoSub(args);
    const sub = args[at] ?? '';
    const after = args.slice(at + 1);
    const alias = cargoConfigAlias(at < 0 ? args : args.slice(0, at));
    if (alias !== null) return `"cargo --config ${alias}" defines what a cargo word runs`;
    if (sub === 'binstall') return '"cargo binstall" downloads prebuilt programs';
    if (sub === 'install' || sub === 'add') return cargoRefusal(sub, after);
    if (sub === 'update') return cargoUpdateRefusal(after);
    if (sub === 'generate-lockfile') return `"cargo generate-lockfile" ${MOVES}`;
    return null;
  }
  if (/^pip[0-9.]*$/.test(name) && positionals(args, new Set()).includes('install')) return `"${words[0] ?? name} install" installs a Python package`;
  if (/^(python[0-9.]*|py)$/.test(name)) {
    const m = args.indexOf('-m');
    if (m >= 0 && args[m + 1] === 'pip' && args.slice(m + 2).includes('install')) return '"python -m pip install" installs a Python package';
    return null;
  }
  if (name === 'gh') {
    const [sub, action] = positionals(args, new Set(['-R', '--repo']));
    if ((sub === 'extension' || sub === 'ext' || sub === 'extensions') && action === 'install') return '"gh extension install" installs a program';
  }
  return null;
}

export function check(input: HookInput): string | null {
  const saved: string[] = [];
  let cargoAlias = false;
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind === 'command') {
      const words = commandWords(cmd.words);
      // A CARGO_ALIAS_<NAME> variable makes a cargo word run whatever it holds.
      if (assignedVars(cmd, words).some((variable) => variable.startsWith('CARGO_ALIAS_'))) cargoAlias = true;
      if (cargoAlias && baseName(words[0]) === 'cargo') return refusal(HOOK, 'it runs cargo after a CARGO_ALIAS_ variable is set, which changes what a cargo word runs', WHY);
      // commandWords only takes words off the front, so the name's quoting sits that many words in.
      const quoted = cmd.quoted?.[cmd.words.length - words.length] ?? false;
      const found = wordsRefusal(words, input, quoted);
      if (found !== null) return refusal(HOOK, found, WHY);
      const ran = saved.find((file) => runsFile(words, file));
      if (ran !== undefined) return refusal(HOOK, `it downloads "${ran}" and then runs it`, WHY);
      const file = savedFile(words, cmd.outputs);
      if (file !== null && file !== '') saved.push(file);
      continue;
    }
    if (cmd.kind === 'code' && vitestInCode(cmd.raw)) return refusal(HOOK, `its code starts Vitest: ${VITEST}`, WHY);
    if (pipedDownload(cmd.raw)) return refusal(HOOK, 'it runs a download as a script', WHY);
  }
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
