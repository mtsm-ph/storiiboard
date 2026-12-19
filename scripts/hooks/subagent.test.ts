import { describe, expect, it } from 'vitest';
import { decide, type Tool } from './shell';
import { check } from './subagent';

const call = (command: string, tool: Tool = 'Bash', subagent = true): string | null => check({ tool, command, subagent });

describe('subagent.ts', () => {
  it.each([
    'git commit -m x',
    'git add src/a.ts',
    'git push',
    'git checkout -b feat/x',
    'git switch main',
    'git stash',
    'git fetch',
    'git pull',
    'git branch --show-current',
    'git config user.name',
    'git -c core.pager=cat log',
    'git -C C:/Users/robin/repo commit -m x',
    'git status && git commit -m x',
    'gh pr list',
    'gh api repos/o/r/pulls',
    'npx playwright test --update-snapshots',
    'npx playwright test e2e/board.spec.ts -u',
    'npm run e2e -- -u',
    'npm run e2e -- --update-snapshots=all',
    'cmd /c "git commit -m x"',
    'echo $(git push)',
    'timeout 60 git push',
    'env A=1 gh pr list',
    'nice git commit -m x',
    'time git add src/a.ts',
    'command git checkout main',
    'timeout 600 npx playwright test -u',
  ])('refuses %s from a subagent, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      expect(call(command, tool), tool).toMatch(/^Refused by scripts\/hooks\/subagent\.ts: /);
    }
  });

  it.each([
    'git status',
    'git diff --cached',
    'git log --oneline -5',
    'git show HEAD:src/a.ts',
    'git blame src/a.ts',
    'git ls-files src',
    'git grep -n rmSync',
    'git rev-parse HEAD',
    'git merge-base HEAD origin/main',
    'git cat-file -p HEAD',
    'git -C C:/Users/robin/repo --no-pager log -1',
    'git --version',
    'npm run lint',
    'npx playwright test e2e/board.spec.ts --project=chromium',
    'git diff -u src/a.ts',
  ])('lets %s through from a subagent, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool)).toBeNull();
  });

  it.each([
    'npx playwright test --update-snapshots=changed',
    'node node_modules/@playwright/test/cli.js test -u',
    'npm run test:e2e -- -u',
    'pnpm run e2e -u',
    'node scripts/run.ts --update-snapshots',
    'claude -p "git push"',
    'claude',
    "bash <<< 'git push origin HEAD'",
    'git ls-files | xargs git add',
    'find . -name "*.ts" -exec git add {} +',
    "ls | xargs sh -c 'git commit -m x'",
  ])('round 1: refuses %s from a subagent', (command) => {
    expect(call(command, 'Bash')).toMatch(/^Refused by scripts\/hooks\/subagent\.ts: /);
  });

  it.each(['grep -rn update-snapshots e2e', 'grep -rn -- --update-snapshots e2e', 'ls -u e2e', 'git ls-files | xargs git blame', 'command -v claude'])(
    'round 1: lets %s through from a subagent, in Bash and in PowerShell',
    (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
    },
  );

  it.each([
    'npm run --silent e2e -- -u',
    'npm run -s e2e -- -u',
    'npm run --if-present e2e -- -u',
    'npm run -w app e2e -- -u',
    'npm run-script e2e:smoke -- -u',
    'pnpm run --silent e2e -u',
    'yarn run e2e -u',
    'yarn e2e -u',
    'git>/dev/null push',
  ])('round 3: refuses %s from a subagent, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toMatch(/^Refused by scripts\/hooks\/subagent\.ts: /);
  });

  it.each(['git diff>test-results/x.diff', 'git log --oneline 2>&1 > test-results/log.txt', 'npm run --silent lint -- -u', 'npm run -w app build'])(
    'round 3: lets %s through from a subagent, in Bash and in PowerShell',
    (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
    },
  );

  // Dec 18: deletes.ts lets the main session open and merge a PR through gh api; a subagent's gh stays refused.
  it.each([
    'gh api -X POST repos/harbor/lights/pulls -f base=v2 -f head=feat/x -f title=x -F body=@test-results/pr.md',
    "gh api -X POST 'repos/{owner}/{repo}/pulls' -f base=v2 -f head=feat/x",
    'gh api -X PUT repos/harbor/lights/pulls/7/merge -f merge_method=merge -f sha=0123456789abcdef0123456789abcdef01234567',
    "gh api --method PUT 'repos/{owner}/{repo}/pulls/7/merge' -f merge_method=merge -f sha=0123456789abcdef0123456789abcdef01234567",
  ])('refuses opening or merging a PR through gh api from a subagent, in Bash and in PowerShell: %s', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      expect(call(command, tool), tool).toMatch(/^Refused by scripts\/hooks\/subagent\.ts: a subagent runs no gh command/);
    }
  });

  // Dec 18, second review: the reader doesn't see gh behind every runner, so a subagent's raw text is read for it.
  it.each([
    '>| test-results/o.json gh api -X PUT repos/{owner}/{repo}/pulls/7/merge -f merge_method=squash',
    'stdbuf -oL gh pr list',
    'nohup gh pr list',
    'x=$(gh pr list)',
    'C:/tools/gh.exe pr list',
  ])('refuses gh as any word outside single quotes from a subagent, in Bash and in PowerShell: %s', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      expect(call(command, tool), tool).toMatch(/^Refused by scripts\/hooks\/subagent\.ts: a subagent runs no gh command/);
    }
  });

  // Dec 19, third round: the raw text is read through its quotes, and a glob or brace word that may be gh counts.
  it.each([
    'echo "it\'s"; stdbuf -oL gh pr list # don\'t',
    'stdbuf -oL "g"h pr list',
    "g''h pr list",
    'g\\h pr list',
    '/usr/bin/g[h] pr list',
    'g? pr list',
    '/usr/bin/g* pr list',
    '{g,x}h pr list',
    'C:\\tools\\gh.exe pr list',
    'echo "x $(gh pr list)"',
  ])('refuses gh read through quotes, escapes and globs from a subagent, in Bash and in PowerShell: %s', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      expect(call(command, tool), tool).toMatch(/^Refused by scripts\/hooks\/subagent\.ts: a subagent runs no gh command/);
    }
  });

  it('refuses gh behind a PowerShell backtick escape from a subagent', () => {
    expect(call('g`h pr list', 'PowerShell')).toMatch(/^Refused by scripts\/hooks\/subagent\.ts: a subagent runs no gh command/);
  });

  it.each(["git log --grep='gh api'", 'git log --oneline -- scripts/hooks/ghost.ts scripts/hooks/*.ts', "git grep -n 'ghost' -- '*.ts'", 'git log --grep=gh-pages # notes'])(
    'round 3 (Dec 19): lets quoted text, another word and a glob without gh through from a subagent: %s',
    (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
    },
  );

  it.each(["grep -rn 'gh api' scripts/hooks", 'git log --oneline -- scripts/hooks/ghost.ts', 'git log --grep=ghp'])(
    'lets gh through from a subagent when it is quoted text or part of another word: %s',
    (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
    },
  );

  it('lets the main session through, whatever it runs', () => {
    for (const command of ['git commit -m x', 'gh pr merge 12', 'git push', 'npx playwright test -u']) {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool, false)).toBeNull();
    }
  });

  it('fails closed', () => {
    const sub = (command: unknown): string => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, agent_type: 'builder' });
    expect(decide('not json', check, 'subagent.ts').code).toBe(2);
    expect(decide(JSON.stringify({ tool_name: 'Bash', tool_input: {}, agent_type: 'builder' }), check, 'subagent.ts').code).toBe(2);
    expect(decide(sub(42), check, 'subagent.ts').code).toBe(2);
    expect(decide(sub('powershell -EncodedCommand ***'), check, 'subagent.ts').code).toBe(2);
    expect(decide(sub('git status'), check, 'subagent.ts')).toEqual({ code: 0, stderr: '' });
  });
});
