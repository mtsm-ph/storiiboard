// Replays past shell calls through every guard hook, to see what the hooks would have refused (Dec 12).
//
//   node scripts/hooks/replay.ts <file.jsonl>
//
// Each line is `{ "tool": "Bash" | "PowerShell", "sub": boolean, "agentType": string, "command": string }`. It prints,
// per hook, how many calls it refused and each one on a line (cut to 200 characters). It writes nothing.

import { readFileSync } from 'node:fs';
// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { check as deletes } from './deletes.ts';
// @ts-expect-error -- as above.
import { check as installs } from './installs.ts';
// @ts-expect-error -- as above.
import { check as merge } from './merge.ts';
// @ts-expect-error -- as above.
import { isEntry, type Check, type HookInput } from './shell.ts';
// @ts-expect-error -- as above.
import { check as staging } from './staging.ts';
// @ts-expect-error -- as above.
import { check as subagent } from './subagent.ts';

export const HOOKS: readonly [string, Check][] = [
  ['staging.ts', staging],
  ['subagent.ts', subagent],
  ['deletes.ts', deletes],
  ['installs.ts', installs],
  ['merge.ts', merge],
];

const MAX = 200;

function oneLine(command: string): string {
  const flat = command.replace(/\r?\n/g, '\\n');
  return flat.length > MAX ? `${flat.slice(0, MAX - 1)}…` : flat;
}

/**
 * The report for a JSONL text of calls, read against the repo at `projectDir`. `disk` stands in for the repo's files
 * (`.git/HEAD`, `.git/config`), as HookInput's seams do: tests pass it so the answer never depends on the checkout's
 * own git state; the command line reads the real disk.
 */
export function replay(text: string, projectDir: string, disk: Pick<HookInput, 'readText' | 'exists'> = {}): string {
  const refused = new Map<string, string[]>(HOOKS.map(([name]) => [name, []]));
  let unreadable = 0;
  let calls = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    let input: HookInput;
    try {
      const data = JSON.parse(line) as { tool?: unknown; sub?: unknown; command?: unknown };
      if ((data.tool !== 'Bash' && data.tool !== 'PowerShell') || typeof data.command !== 'string') throw new Error('not a call');
      input = { tool: data.tool, command: data.command, subagent: data.sub === true, cwd: projectDir, projectDir, ...disk };
    } catch {
      unreadable++;
      continue;
    }
    calls++;
    for (const [name, check] of HOOKS) {
      let reason: string | null;
      try {
        reason = check(input);
      } catch {
        reason = 'error';
      }
      if (reason !== null) refused.get(name)?.push(oneLine(input.command));
    }
  }
  const out = [`${String(calls)} calls read${unreadable > 0 ? `, ${String(unreadable)} lines unreadable` : ''}`];
  for (const [name, commands] of refused) {
    out.push(`${name}: ${String(commands.length)} refused`);
    for (const command of commands) out.push(`  ${command}`);
  }
  return out.join('\n');
}

if (isEntry(import.meta.url)) {
  const file = process.argv[2];
  if (file === undefined) {
    process.stderr.write('Usage: node scripts/hooks/replay.ts <file.jsonl>\n');
    process.exit(1);
  }
  process.stdout.write(`${replay(readFileSync(file, 'utf8'), process.env['CLAUDE_PROJECT_DIR'] ?? process.cwd())}\n`);
}
