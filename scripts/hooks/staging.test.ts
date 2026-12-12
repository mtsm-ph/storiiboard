import { describe, expect, it } from 'vitest';
import { decide, type Tool } from './shell';
import { check } from './staging';

const call = (command: string, tool: Tool = 'Bash', subagent = false): string | null => check({ tool, command, subagent });

describe('staging.ts', () => {
  it.each([
    'git add -A',
    'git add --all',
    'git add --al',
    'git add .',
    'git add ./',
    'git add :/',
    'git add :/.',
    'git add *',
    'git stage -A',
    'git add -u',
    'git add --update',
    'git add -f src/a.ts',
    'git add --force test-results/x.log',
    'git add -vA',
    'git add -- .',
    'git -C C:/Users/robin/repo add -A',
    'git status && git add -A && git commit -m "x"',
    'git commit -a -m x',
    'git commit -am x',
    'git commit -va',
    'git commit --all -m x',
    'cmd /c "git add -A"',
    'bash -c "git add ."',
    'env A=1 git add -A',
    'timeout 5 git add .',
    'nice -n 5 git commit -a -m x',
    'time git add -A',
    'command git add --all',
  ])('refuses %s, in Bash and in PowerShell, main session and subagent', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      for (const subagent of [false, true]) {
        expect(call(command, tool, subagent), `${tool} ${String(subagent)}`).toMatch(/^Refused by scripts\/hooks\/staging\.ts: /);
      }
    }
  });

  it.each([
    'git add src/a.ts e2e/b.spec.ts',
    'git add -p src/x.ts',
    'git add -u src/x.ts',
    'git add -N src/new.ts',
    'git commit -F -',
    'git commit -m x',
    'git commit -m "add -A and . were refused"',
    'git commit --amend --no-edit',
    'git commit -m all',
    'git commit -F test-results/msg.txt',
    'git status',
    'git diff --cached',
    'npm run lint',
  ])('lets %s through, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool)).toBeNull();
  });

  it.each([
    'git add ..',
    'git add ../',
    'git add :!src/a.ts',
    'git add :^e2e',
    'git add ":(exclude)dist"',
    'git add ":(top)"',
    'git add "$(git ls-files -m)"',
    'git add *.ts',
    'git add "*"',
    'git add src/a.ts ..',
    'git ls-files -m | xargs git add',
    'git diff --name-only | xargs -0 git stage',
    'find src -name "*.ts" -exec git add {} +',
    'git commit -m x .',
    'git commit -m x -- .',
    'git commit -m x src/a.ts',
    'git commit -F - src/a.ts',
    'git commit --amend --no-edit src/a.ts',
    'git commit -m x --pathspec-from-file=list.txt',
  ])('round 1: refuses %s, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      expect(call(command, tool), tool).toMatch(/^Refused by scripts\/hooks\/staging\.ts: /);
    }
  });

  it.each([
    'git add src/a.ts',
    'git add src/*.ts',
    'git add ../harbor-lights/src/a.ts',
    'git commit -uall -m x',
    'git commit -uno -m x',
    'git commit -m x -uall',
    'git commit -S -m x',
    'git commit -m "commit -a and . paths"',
    'git commit -F test-results/msg.txt --cleanup strip',
    'git commit --author "Robin Example <robin@example.invalid>" -m x',
  ])('round 1: lets %s through, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
  });

  it.each([
    'git commit -q -F test-results/msg.txt 2>/dev/null',
    'git commit -m x 2>&1',
    'git commit -F - < test-results/msg.txt',
    'git commit -m x > test-results/commit.log',
    'git add src/a.ts 2>&1',
    'git add src/a.ts >> test-results/add.log',
  ])('round 2: a redirection is never a path: lets %s through, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
  });

  it.each(['git commit -m x . 2>&1', 'git add . > test-results/add.log', 'git add $(cat list.txt)', 'git add $(cat list.txt) 2>&1'])(
    'round 2: still refuses %s',
    (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).not.toBeNull();
    },
  );

  it.each([
    'git add -A>/dev/null',
    'git add $FILES',
    'git add "$f"',
    'git add src/$name.ts',
    'git add ${LIST}',
    'git add --pathspec-from-file=list.txt',
    'git add --pathspec-from-file list.txt',
  ])('round 3: refuses %s, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).not.toBeNull();
  });

  it('round 3: in Bash `*>` is a glob then a redirection, so `git add *>/dev/null` stages *', () => {
    expect(call('git add *>/dev/null')).toContain('stages everything');
  });

  it('round 3: in PowerShell `*>` is one redirection', () => {
    expect(call('git add src/a.ts *> $null', 'PowerShell')).toBeNull();
  });

  it('refuses `git add` with a backtick substitution in Bash', () => {
    expect(call('git add `git ls-files -m`')).not.toBeNull();
  });

  it('refuses a PowerShell script block and an encoded command that stage everything', () => {
    expect(call('& { git add -A }', 'PowerShell')).not.toBeNull();
    const encoded = Buffer.from('git add .', 'utf16le').toString('base64');
    expect(call(`powershell -EncodedCommand ${encoded}`)).not.toBeNull();
  });

  it('fails closed', () => {
    expect(decide('not json', check, 'staging.ts').code).toBe(2);
    expect(decide(JSON.stringify({ tool_name: 'Bash', tool_input: {} }), check, 'staging.ts').code).toBe(2);
    expect(decide(JSON.stringify({ tool_name: 'Bash', tool_input: { command: ['git'] } }), check, 'staging.ts').code).toBe(2);
    const bad = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'pwsh -EncodedCommand %%%' } });
    expect(decide(bad, check, 'staging.ts').code).toBe(2);
    expect(decide(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git add src/a.ts' } }), check, 'staging.ts')).toEqual({ code: 0, stderr: '' });
  });
});
