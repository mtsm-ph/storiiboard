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

  describe('never staged (Dec 12, second round)', () => {
    const REPO = 'C:/Users/robin/harbor-lights';
    const kept = /^Refused by scripts\/hooks\/staging\.ts: ".*" stays on this computer\. private\/, \.claude\/settings\.local\.json and \.env files are never staged/;
    const at = (command: string, cwd: string, tool: Tool = 'Bash'): string | null => check({ tool, command, subagent: false, cwd, projectDir: REPO });
    const refusedEverywhere = (command: string): void => {
      for (const tool of ['Bash', 'PowerShell'] as const) {
        for (const subagent of [false, true]) expect(call(command, tool, subagent), `${tool} ${String(subagent)}`).toMatch(kept);
        expect(at(command, REPO, tool), `${tool} in the repo`).toMatch(kept);
      }
    };

    it.each([
      'git add private/plan.md',
      'git add private',
      'git add private/',
      'git add ./private/plan.md',
      'git add "private/notes with spaces.md"',
      'git add PRIVATE/Plan.md',
      'git stage private/plan.md',
      'git add -- private/plan.md',
      'git add -N private/plan.md',
      'git add src/a.ts private/plan.md',
      'git add src/../private/plan.md',
    ])('refuses anything under private/: %s', (command) => { refusedEverywhere(command); });

    it.each(['git add "private/*.md"', 'git add private/**', 'git add "private/[a-z]*.md"', 'git add "pri?ate/x"'])('refuses a glob that starts in private/: %s', (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toMatch(kept);
    });

    it.each([
      'git add .claude/settings.local.json',
      'git add ./.claude/settings.local.json',
      'git add .claude',
      'git add .claude/',
      'git add ".claude/*.json"',
      'git add .Claude/Settings.Local.JSON',
    ])("refuses this computer's Claude settings: %s", (command) => { refusedEverywhere(command); });

    it.each(['git add .env', 'git add .env.local', 'git add mcp/.env', 'git add src/app/.env.production', 'git add ./.ENV', 'git add "mcp/.env*"', 'git add -- web/.env.test'])(
      'refuses a .env file in any folder: %s',
      (command) => { refusedEverywhere(command); },
    );

    it('reads backslashes as folders', () => {
      expect(call('git add private\\plan.md', 'PowerShell')).toMatch(kept);
      expect(call('git add .claude\\settings.local.json', 'PowerShell')).toMatch(kept);
      expect(call('git add mcp\\.env', 'PowerShell')).toMatch(kept);
      expect(call("git add 'private\\plan.md'")).toMatch(kept);
    });

    it('reads a path from the folder git runs in: the call\'s, then -C', () => {
      expect(at('git add plan.md', `${REPO}/private`)).toMatch(kept);
      expect(at('git add ../private/plan.md', `${REPO}/src`)).toMatch(kept);
      expect(at('git -C private add plan.md', REPO)).toMatch(kept);
      expect(at('git -C C:/Users/robin/harbor-lights/.claude add settings.local.json', `${REPO}/src`)).toMatch(kept);
      expect(at('git add C:/Users/robin/harbor-lights/private/plan.md', REPO)).toMatch(kept);
      expect(at('git add /c/Users/robin/harbor-lights/private/plan.md', REPO)).toMatch(kept);
      expect(at('git add plan.md', `${REPO}/docs`)).toBeNull();
      expect(at('git -C docs add plan.md', REPO)).toBeNull();
    });

    it.each(['git update-index --add private/plan.md', 'git update-index --add -- .env', 'git update-index --add --cacheinfo 100644,abc123,private/plan.md'])(
      'refuses git update-index --add: %s',
      (command) => { refusedEverywhere(command); },
    );

    it.each(['git commit -m x private/plan.md', 'git commit -m x -- .claude/settings.local.json', 'git commit -F test-results/msg.txt mcp/.env'])(
      'refuses a commit that names one: %s',
      (command) => { refusedEverywhere(command); },
    );

    it.each(['echo private/plan.md | xargs git add', 'xargs git add private/plan.md < list.txt', 'bash -c "git add private/plan.md"', 'env A=1 git add .env', 'git status && git add .claude/settings.local.json'])(
      'refuses it through a wrapper: %s',
      (command) => {
        expect(call(command)).not.toBeNull();
      },
    );

    it('names the path through xargs when it can see it', () => {
      expect(call('xargs git add private/plan.md < list.txt')).toMatch(kept);
    });

    it.each([
      'git add src/private.ts',
      'git add docs/private-notes.md',
      'git add src/privateFields.ts',
      'git add .claude/settings.json',
      'git add .claude/agents/builder.md',
      'git add src/env.ts',
      'git add docs/.envelope.md',
      'git add .environment',
      'git add src/*.ts',
      'git add "src/*"',
      'git commit -m "private/ and .env stay out"',
      'git commit -F test-results/msg.txt',
      'git update-index --refresh',
      'git update-index --chmod=+x scripts/a.sh',
      'git diff private/plan.md',
      'git check-ignore private/plan.md .env',
    ])('lets %s through', (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
    });
  });

  describe('never staged, break-it review (Dec 12)', () => {
    const REPO = 'C:/Users/robin/harbor-lights';
    const staging = /^Refused by scripts\/hooks\/staging\.ts: /;
    const kept = /stays on this computer/;
    const at = (command: string, cwd: string = REPO, tool: Tool = 'Bash'): string | null => check({ tool, command, subagent: false, cwd, projectDir: REPO });
    const refusedEverywhere = (command: string): void => {
      for (const tool of ['Bash', 'PowerShell'] as const) {
        expect(call(command, tool), tool).toMatch(staging);
        expect(at(command, REPO, tool), `${tool} in the repo`).toMatch(staging);
      }
    };

    it.each(['git update-index --ad private/plan.md', 'git update-index --a .env', 'git update-index --add .claude/settings.local.json'])(
      'B12: reads any prefix of --add: %s',
      (command) => {
        for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toMatch(kept);
      },
    );

    it.each([
      'git update-index --add --stdin',
      'git update-index --stdin',
      'git update-index --st',
      'git update-index --index-info',
      'git update-index --index-i',
      'git update-index --add "src/*.ts"',
      'git update-index --add "src/a?.ts"',
      'git update-index --cacheinfo 100644,abc123,"src/[ab].ts"',
      'git apply --cached test-results/p.diff',
      'git apply --index test-results/p.diff',
      'git apply --cach test-results/p.diff',
      'git apply --3way test-results/p.diff',
      'git apply -3 test-results/p.diff',
    ])('B12: refuses %s', (command) => {
      refusedEverywhere(command);
    });

    it.each(['git update-index --add $f', 'git update-index --cacheinfo 100644,$h,$f', 'git update-index --add "$(cat list.txt)"'])('B12: refuses a variable or substitution in %s', (command) => {
      expect(call(command)).toMatch(staging);
      expect(at(command)).toMatch(staging);
    });

    it('B12: refuses a backtick substitution in update-index in Bash', () => {
      expect(call('git update-index --add `cat list.txt`')).toMatch(staging);
    });

    it.each(['git apply --check test-results/p.diff', 'git apply -p1 test-results/p.diff', 'git apply --stat test-results/p.diff', 'git update-index --refresh', 'git update-index --add src/a.ts'])(
      'B12: lets %s through',
      (command) => {
        for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
      },
    );

    it.each(['git add C:/Users/robin/harbor-lights/private/plan.md', 'git add /c/Users/robin/harbor-lights/src/a.ts', 'git stage "C:\\Users\\robin\\elsewhere\\.env"', 'git update-index --add C:/Users/robin/x/a.ts'])(
      'F3: with no repo folder known, refuses a full path: %s',
      (command) => {
        for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toMatch(staging);
      },
    );

    it('F3: with the repo folder known, a full path inside it is read from the root', () => {
      expect(at('git add C:/Users/robin/harbor-lights/src/a.ts')).toBeNull();
      expect(at('git add C:/Users/robin/harbor-lights/private/a.md')).toMatch(kept);
    });

    it('B15: reads an add\'s paths from where a cd earlier in the call went', () => {
      expect(at('cd private && git add plan.md')).toMatch(kept);
      expect(at('cd /c/Users/robin/harbor-lights/.claude && git add settings.local.json', `${REPO}/src`)).toMatch(kept);
      expect(at('cd mcp; git add .env')).toMatch(kept);
      expect(at('Set-Location private; git add plan.md', REPO, 'PowerShell')).toMatch(kept);
      expect(at('cd docs && git add plan.md')).toBeNull();
      expect(at('(cd private && ls); git add plan.md')).toBeNull();
      expect(at('cd private && cd .. && git add src/a.ts')).toBeNull();
    });

    it.each(['cd $D && git add a.ts', 'cd && git add a.ts', 'cd - && git add a.ts', 'cd ~/x && git commit -m x a.ts', 'cd src; popd; git add a.ts'])(
      'B15: refuses an add after a cd that can\'t be read: %s',
      (command) => {
        expect(at(command)).toMatch(staging);
      },
    );

    it('B15: with no repo folder known, refuses an add after a cd', () => {
      expect(call('cd src && git add a.ts')).toMatch(staging);
      expect(call('cd C:/Users/robin/harbor-lights && git add src/a.ts')).toMatch(staging);
    });
  });

  describe('never staged, second break-it review (Dec 12)', () => {
    const REPO = 'C:/Users/robin/harbor-lights';
    const refusedBy = /^Refused by scripts\/hooks\/staging\.ts: /;
    const at = (command: string, tool: Tool = 'Bash'): string | null => check({ tool, command, subagent: false, cwd: REPO, projectDir: REPO });

    it.each(["git update-index --add ('private/plan.md')", "git add ('src/a.ts')", 'git add (Get-ChildItem private)', 'git add src/a.ts,private/plan.md', 'git update-index --add src/a.ts,.env'])(
      'H1, H2: in PowerShell an unquoted "(" or "," is more than a path: %s',
      (command) => {
        expect(at(command, 'PowerShell')).toMatch(refusedBy);
      },
    );

    it('H1, H2: quoted, or in Bash, the same characters are part of a path', () => {
      expect(at("git add 'src/a,b.ts'", 'PowerShell')).toBeNull();
      expect(at('git add src/a,b.ts')).toBeNull();
    });

    it.each([
      'eval true; git add src/a.ts',
      'env -C private git add plan.md',
      'pushd -n private; git add plan.md',
      'CDPATH=/c/Users/robin; git add src/a.ts',
      'git --work-tree=C:/Users/robin/other add a.ts',
      'git --work-tree C:/Users/robin/other add a.ts',
      'git --git-dir=C:/Users/robin/other/.git add a.ts',
      'GIT_WORK_TREE=C:/Users/robin/other git add a.ts',
      'export GIT_WORK_TREE=C:/Users/robin/other; git add a.ts',
      'GIT_DIR=C:/Users/robin/other/.git git update-index --add a.ts',
      'git -C $D add a.ts',
      'git -C "$(pwd)" add a.ts',
      'git add {src,private}/plan.md',
      'git update-index --add {a,b}.ts',
      'git stage src/{a,b}.ts',
    ])('M1, M4: refuses %s', (command) => {
      expect(at(command)).toMatch(refusedBy);
    });

    it.each(["iex 'cd private'; git add plan.md", '(cd private); git add plan.md', "$env:GIT_WORK_TREE = 'C:/Users/robin/other'; git add a.ts", 'git -C (Get-Location) add a.ts'])(
      'M1, M4: refuses the PowerShell %s',
      (command) => {
        expect(at(command, 'PowerShell')).toMatch(refusedBy);
      },
    );

    it.each(['git add src/a.ts && git commit -m x', 'git -C docs add a.md', 'grep -rn GIT_WORK_TREE= docs; git add src/a.ts', 'cd docs && git add a.md'])('M1, M4: lets %s through', (command) => {
      expect(at(command)).toBeNull();
    });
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
