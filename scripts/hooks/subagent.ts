// Guard hook (Dec 12): a subagent (the builder, the reviewer) runs git only to read, never gh or a nested `claude`, and
// never regenerates screenshot baselines; the main session does all of git (CLAUDE.md, Workflow). An allow list: a git
// subcommand not on it is refused, `xargs git …` and `find -exec git …` included. The main session's calls always pass.
// `node scripts/hooks/subagent.ts` reads the call on stdin.

// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { baseName, commandWords, gitCall, isEntry, parse, refusal, run, type HookInput } from './shell.ts';

const HOOK = 'subagent.ts';
const BASELINES = 'Never regenerate screenshot baselines; the main session does.';

/** What a subagent may run git for: reading. */
export const GIT_READS = new Set(['status', 'diff', 'log', 'show', 'blame', 'ls-files', 'grep', 'rev-parse', 'merge-base', 'cat-file']);

/** Programs through which `--update-snapshots` reaches Playwright. */
const NODE_RUNNERS = new Set(['node', 'npm', 'npx', 'pnpm', 'yarn', 'bunx', 'pnpx', 'playwright']);

/** True when the words run Playwright's tests: `playwright test` (however started) or `npm run e2e` and the like. */
function playwrightRun(words: readonly string[]): boolean {
  const names = words.map((word) => baseName(word));
  const at = names.findIndex((name) => name === 'playwright' || name === 'cli.js');
  if (at >= 0 && names.slice(at + 1).includes('test')) return true;
  if (names[0] !== 'npm' && names[0] !== 'pnpm' && names[0] !== 'yarn') return false;
  // `npm run --silent -w app e2e`: the script is the first word after `run` that isn't one of npm's own options.
  let k = names.findIndex((name, index) => index > 0 && RUN_WORDS.has(name));
  if (k < 0) {
    if (names[0] !== 'yarn') return false;
    k = 0;
  }
  for (k++; k < names.length; k++) {
    const name = names[k] ?? '';
    if (name === '--') continue;
    if (!name.startsWith('-')) return PLAYWRIGHT_SCRIPT.test(name);
    if (RUN_VALUES.has(name)) k++;
  }
  return false;
}

/** npm's words for running a script (`npm rum` and `npm urn` are its own aliases). */
const RUN_WORDS = new Set(['run', 'run-script', 'rum', 'urn']);
/** npm's options for `run` that take a value. */
const RUN_VALUES = new Set(['-w', '--workspace', '--prefix', '--script-shell', '-c', '--filter', '--dir']);
/** The repo's Playwright scripts: e2e, e2e:smoke, test:e2e. */
const PLAYWRIGHT_SCRIPT = /^(test:)?e2e(:|$)/;

/**
 * True when `gh` is a word of the raw text outside single quotes (Dec 18, second review): the shared reader doesn't see
 * gh behind every runner (`stdbuf -oL gh pr list`), and a subagent runs no gh at all, so the text itself is read.
 */
function rawGh(raw: string): boolean {
  const outside = raw.replace(/'[^']*'/g, ' ');
  return /(^|[\s;&|()<>`"{}=$/\\])gh(\.exe)?(?=$|[\s;&|()<>`"{}])/i.test(outside);
}

export function check(input: HookInput): string | null {
  if (!input.subagent) return null;
  if (rawGh(input.command)) return refusal(HOOK, 'a subagent runs no gh command', "GitHub is the main session's; report what you need.");
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind !== 'command') continue;
    const words = commandWords(cmd.words);
    const name = baseName(words[0]);
    const update = words.some((word) => word.startsWith('--update-snapshot'));
    if (update && (NODE_RUNNERS.has(name) || playwrightRun(words))) {
      return refusal(HOOK, 'it regenerates screenshot baselines (--update-snapshots)', BASELINES);
    }
    if (playwrightRun(words) && words.includes('-u')) return refusal(HOOK, 'it regenerates screenshot baselines (playwright test -u)', BASELINES);
    if (name === 'gh') return refusal(HOOK, 'a subagent runs no gh command', "GitHub is the main session's; report what you need.");
    if (name === 'claude') return refusal(HOOK, 'a subagent starts no nested claude session', 'Its calls would carry no subagent mark; report what you need.');
    const git = gitCall(words);
    if (git === null) continue;
    if (git.config) return refusal(HOOK, '"git -c key=value" sets configuration for the call', 'A subagent runs git only to read, without -c.');
    if (git.sub !== null && !GIT_READS.has(git.sub)) {
      return refusal(HOOK, `"git ${git.sub}" is not one of the reads a subagent may run (${[...GIT_READS].join(', ')})`, 'The main session does all of git; report what you need.');
    }
  }
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
