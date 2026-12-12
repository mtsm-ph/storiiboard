import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOOKS, replay } from './replay';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

describe('replay', () => {
  it('runs every hook on every call and lists what each refused', () => {
    const long = `git add -A ${'src/a.ts '.repeat(40)}`;
    const text = [
      { tool: 'Bash', sub: false, agentType: '', command: 'git status' },
      { tool: 'Bash', sub: true, agentType: 'builder', command: 'git commit -m x' },
      { tool: 'PowerShell', sub: false, agentType: '', command: 'Remove-Item C:/Users/robin/harbor-lights/dist' },
      { tool: 'Bash', sub: false, agentType: '', command: long },
      { tool: 'Bash', sub: true, agentType: 'builder', command: 'gh pr merge 3\ngit push' },
    ]
      .map((line) => JSON.stringify(line))
      .concat(['not json', '', JSON.stringify({ tool: 'Write', command: 'x' })])
      .join('\n');
    // The repo's own .git through the seams: on GitHub the checkout is a detached merge commit with its own config.
    const disk = {
      readText: (path: string): string => {
        if (/[\\/]\.git[\\/]HEAD$/.test(path)) return 'ref: refs/heads/feat/x\n';
        if (/[\\/]\.git[\\/]config$/.test(path)) return '';
        throw new Error(`no ${path}`);
      },
      exists: (): boolean => false,
    };
    const lines = replay(text, REPO, disk).split('\n');
    expect(lines[0]).toBe('5 calls read, 2 lines unreadable');
    expect(lines).toContain('staging.ts: 1 refused');
    expect(lines).toContain('subagent.ts: 2 refused');
    expect(lines).toContain('  git commit -m x');
    expect(lines).toContain('  gh pr merge 3\\ngit push');
    expect(lines).toContain('deletes.ts: 1 refused');
    expect(lines).toContain('installs.ts: 0 refused');
    expect(lines).toContain('merge.ts: 1 refused');
    const cut = lines.find((line) => line.startsWith('  git add -A'));
    expect(cut?.length).toBe(202);
    expect(cut?.endsWith('…')).toBe(true);
  });

  it('lists the five hooks', () => {
    expect(HOOKS.map(([name]) => name)).toEqual(['staging.ts', 'subagent.ts', 'deletes.ts', 'installs.ts', 'merge.ts']);
  });
});
