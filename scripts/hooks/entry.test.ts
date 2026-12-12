import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// A hook started through a path spelled another way must still run its check: never exit 0 without it.
const HOOKS_DIR = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]+$/, '');
const call = (command: string): string => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, agent_type: 'builder' });

function spellings(file: string): string[] {
  const plain = `${HOOKS_DIR}/${file}`;
  const out = [plain, `${HOOKS_DIR}/../hooks/${file}`, `${HOOKS_DIR}/./${file}`];
  // A lowercase and an uppercase drive letter, where there is one.
  if (/^[a-zA-Z]:/.test(plain)) out.push(plain.charAt(0).toLowerCase() + plain.slice(1), plain.charAt(0).toUpperCase() + plain.slice(1));
  return out;
}

const cases: [string, string, string][] = [
  ['staging.ts', 'git add -A', 'git add src/a.ts'],
  ['subagent.ts', 'git commit -m x', 'git status'],
  ['deletes.ts', 'rm -rf dist', 'ls src'],
  ['merge.ts', 'git push', 'git log -1'],
];

describe('a hook started as node <path>', () => {
  it.each(cases)('%s exits 2 for a refusal and 0 for a pass, however its path is spelled', (file, refused, passed) => {
    for (const path of spellings(file)) {
      const refuse = spawnSync(process.execPath, [path], { input: call(refused), encoding: 'utf8' });
      expect(refuse.status, path).toBe(2);
      expect(refuse.stderr, path).toContain(`scripts/hooks/${file}`);
      const pass = spawnSync(process.execPath, [path], { input: call(passed), encoding: 'utf8' });
      expect(pass.status, path).toBe(0);
      expect(pass.stderr, path).toBe('');
    }
  });

  it('exits 2 for input it cannot read', () => {
    const result = spawnSync(process.execPath, [`${HOOKS_DIR}/../hooks/installs.ts`], { input: 'not json', encoding: 'utf8' });
    expect(result.status).toBe(2);
  });
});
