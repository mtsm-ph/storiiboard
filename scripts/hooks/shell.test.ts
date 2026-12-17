import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOOKS } from './replay';
import { ansiC, assignedVars, commandWords, decide, gitCall, MAX_BYTES, parse, readInput, segments, stringLiterals, UNREADABLE, type HookInput } from './shell';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

const encode = (text: string): string => Buffer.from(text, 'utf16le').toString('base64');

describe('readInput', () => {
  it('reads the tool, the command and who made the call', () => {
    const main = readInput(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, hook_event_name: 'PreToolUse', cwd: 'C:/Users/robin/repo' }));
    expect(main).toEqual({ tool: 'Bash', command: 'ls', subagent: false, cwd: 'C:/Users/robin/repo' });
    const byType = readInput(JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: 'ls' }, agent_type: 'builder' }));
    expect(byType.subagent).toBe(true);
    const byId = readInput(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: '' }));
    expect(byId.subagent).toBe(true);
  });

  it.each([
    ['not json', 'not json'],
    ['an array', '[]'],
    ['no command', JSON.stringify({ tool_name: 'Bash', tool_input: {} })],
    ['a number for a command', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 5 } })],
    ['no tool_input', JSON.stringify({ tool_name: 'Bash' })],
    ['another tool', JSON.stringify({ tool_name: 'Write', tool_input: { command: 'ls' } })],
    ['no tool', JSON.stringify({ tool_input: { command: 'ls' } })],
  ])('throws for %s', (_name, text) => {
    expect(() => readInput(text)).toThrow();
  });
});

describe('decide', () => {
  const never = (): string | null => null;
  const always = (): string | null => 'no';
  const call = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } });

  it('passes with exit 0 and nothing on stderr, refuses with exit 2 and the reason', () => {
    expect(decide(call, never, 'x.ts')).toEqual({ code: 0, stderr: '' });
    expect(decide(call, always, 'x.ts')).toEqual({ code: 2, stderr: 'no' });
  });

  it('refuses whatever it cannot read, and a check that throws', () => {
    expect(decide('not json', never, 'x.ts').code).toBe(2);
    expect(decide('not json', never, 'x.ts').stderr).toContain('scripts/hooks/x.ts');
    const throws = (): string | null => {
      throw new Error('boom');
    };
    expect(decide(call, throws, 'x.ts').code).toBe(2);
  });

  it('hands the check the repo folder it is given', () => {
    let seen: HookInput | null = null;
    decide(call, (input) => ((seen = input), null), 'x.ts', 'C:/Users/robin/repo');
    expect(seen).toMatchObject({ projectDir: 'C:/Users/robin/repo' });
  });
});

describe('segments', () => {
  it('splits on ; && || | & and newlines outside quotes', () => {
    expect(segments('a 1; b 2 && c "3 && 4" || d | e & f\ng')).toEqual(['a 1', 'b 2', 'c "3 && 4"', 'd', 'e', 'f', 'g']);
    expect(segments("echo 'x; y' 2>&1 | tee out.txt")).toEqual(["echo 'x; y' 2>&1", 'tee out.txt']);
  });

  it('reads cmd /c, bash -c and sh -c inside', () => {
    expect(segments('cmd /c "rd /s /q build && echo ok"')).toContain('rd /s /q build');
    expect(segments("bash -lc 'git status; rm -r dist'")).toContain('rm -r dist');
    expect(segments('sh -c "a | b"')).toEqual(expect.arrayContaining(['a', 'b']));
  });

  it('reads powershell -Command and -EncodedCommand inside', () => {
    expect(segments('powershell -NoProfile -Command "Get-Item x; Remove-Item y"')).toContain('Remove-Item y');
    expect(segments(`pwsh -EncodedCommand ${encode('Remove-Item C:/Users/robin/x')}`)).toContain('Remove-Item C:/Users/robin/x');
    expect(() => segments('pwsh -EncodedCommand not-base64!')).toThrow();
    expect(() => segments(`powershell -e ${Buffer.from('abc').toString('base64')}`)).toThrow();
  });

  it('reads $(...), backticks and & { ... } inside', () => {
    expect(segments('echo $(rm -r x)')).toContain('rm -r x');
    expect(segments('echo "a $(git push) b"')).toContain('git push');
    expect(segments('echo `git push`')).toContain('git push');
    expect(segments('& { Remove-Item x }', 'PowerShell')).toContain('Remove-Item x');
    expect(segments('Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'PowerShell')).toContain('Remove-Item $_');
  });

  it('keeps node -e and python -c code whole, and reads the strings in it', () => {
    const parsed = parse("node -e \"require('fs').rmSync('dist', { recursive: true })\"", 'Bash');
    expect(parsed.find((cmd) => cmd.kind === 'code')?.raw).toBe("require('fs').rmSync('dist', { recursive: true })");
    expect(segments("node -e \"require('child_process').execSync('rm -rf x')\"")).toContain('rm -rf x');
    expect(parse('python3 -c "import shutil; shutil.rmtree(\'x\')"', 'Bash').some((cmd) => cmd.kind === 'code' && cmd.raw.includes('shutil.rmtree'))).toBe(true);
  });

  it('keeps heredoc and here-string bodies as text and reads their lines', () => {
    const bash = "cat <<'EOF' > notes.txt\nit's fine\nrm -rf x\nEOF\necho done";
    expect(segments(bash)).toEqual(expect.arrayContaining(['rm -rf x', 'echo done', "it's fine\nrm -rf x"]));
    const pwsh = "$s = @'\nRemove-Item x\n'@\nWrite-Output $s";
    expect(segments(pwsh, 'PowerShell')).toEqual(expect.arrayContaining(['Remove-Item x', 'Write-Output $s']));
  });

  it('keeps ${...} inside double quotes as part of the word', () => {
    expect(segments('echo "${HOME}"')).toEqual(['echo "${HOME}"']);
    expect(segments('echo "a ${X[0]} b"')).toEqual(['echo "a ${X[0]} b"']);
    const parsed = parse('npx tsc --noEmit 2>&1 | head -40; echo "exit ${PIPESTATUS[0]}"', 'Bash');
    expect(parsed.filter((cmd) => cmd.kind === 'command').map((cmd) => cmd.words)).toEqual([
      ['npx', 'tsc', '--noEmit'],
      ['head', '-40'],
      ['echo', 'exit ${PIPESTATUS[0]}'],
    ]);
  });

  it('skips a comment, apostrophes and all', () => {
    expect(segments("ls # don't\ngit push")).toEqual(['ls', 'git push']);
  });

  it('refuses commands nested too deep to read', () => {
    let command = 'ls';
    for (let k = 0; k < 20; k++) command = `bash -c ${JSON.stringify(command)}`;
    expect(() => segments(command)).toThrow();
  });
});

describe('segments, round 1', () => {
  it('reads a Bash here-string (<<<) as text and as commands, not as an argument', () => {
    const parsed = parse("bash <<< 'git push origin HEAD'", 'Bash');
    expect(parsed.find((cmd) => cmd.kind === 'command')?.words).toEqual(['bash']);
    expect(segments("bash <<< 'git push origin HEAD'")).toContain('git push origin HEAD');
    expect(parse('python3 <<< "import shutil; shutil.rmtree(\'dist\')"', 'Bash').some((cmd) => cmd.kind === 'code' && cmd.raw.includes('rmtree'))).toBe(true);
    expect(segments('cat <<< "$(rm -rf dist)"')).toContain('rm -rf dist');
  });

  it('splits on a lone \\r in both shells', () => {
    expect(segments('ls\rgit push')).toEqual(['ls', 'git push']);
    expect(segments('ls\rgit push', 'PowerShell')).toEqual(['ls', 'git push']);
    expect(segments('ls # note\rgit push')).toEqual(['ls', 'git push']);
  });

  it('reads PowerShell (...) and @(...) contents as commands, the word kept whole', () => {
    expect(segments('(Remove-Item a).Count', 'PowerShell')).toEqual(expect.arrayContaining(['Remove-Item a', '(Remove-Item a).Count']));
    expect(segments('$x = @(Remove-Item a)', 'PowerShell')).toContain('Remove-Item a');
    expect(parse('$f.Delete()', 'PowerShell').find((cmd) => cmd.kind === 'command')?.words).toEqual(['$f.Delete()']);
  });

  it('unwraps eval, iex, wsl, Start-Process, & $env:ComSpec and pwsh -cwa', () => {
    expect(segments('eval "rm -rf dist"')).toContain('rm -rf dist');
    expect(segments("iex 'Remove-Item dist'", 'PowerShell')).toContain('Remove-Item dist');
    expect(segments('Invoke-Expression -Command "git push"', 'PowerShell')).toContain('git push');
    expect(segments('wsl -d Ubuntu -- rm -rf /mnt/c/x')).toContain('rm -rf /mnt/c/x');
    expect(segments('wsl rm -rf x')).toContain('rm -rf x');
    expect(segments("Start-Process cmd -ArgumentList '/c','rd /s /q build'", 'PowerShell')).toContain('rd /s /q build');
    expect(segments("& $env:ComSpec /c 'rd /s /q build'", 'PowerShell')).toContain('rd /s /q build');
    expect(segments('pwsh -cwa "Remove-Item $args" dist')).toContain('Remove-Item $args dist');
  });

  it('reads what xargs and find -exec run as commands of their own, marked as fed', () => {
    const fromXargs = parse("ls | xargs -0 sh -c 'git push'", 'Bash');
    expect(fromXargs.find((cmd) => cmd.fed === true)?.words).toEqual(['sh', '-c', 'git push']);
    expect(segments("ls | xargs -0 sh -c 'git push'")).toContain('git push');
    expect(segments("find . -name x -exec sh -c 'rm -rf \"$1\"' _ {} \\;")).toContain('rm -rf "$1"');
  });

  it('reads text echo, printf or Write-Output pipe into node, python or a shell as code', () => {
    const node = parse("echo \"require('fs').rmSync('dist')\" | node", 'Bash');
    expect(node.some((cmd) => cmd.kind === 'code' && cmd.raw.includes('rmSync'))).toBe(true);
    expect(segments("printf 'ls\\ngit push\\n' | bash")).toContain('git push');
    expect(segments("Write-Output 'Remove-Item dist' | pwsh", 'PowerShell')).toContain('Remove-Item dist');
    expect(parse('echo hello | grep h', 'Bash').some((cmd) => cmd.kind === 'code')).toBe(false);
  });

  it('splits cmd switches glued to a name', () => {
    expect(parse('cmd /c rd/s/q build', 'Bash').find((cmd) => cmd.mode === 'cmd' && cmd.kind === 'command')?.words).toEqual(['rd', '/s', '/q', 'build']);
  });

  it('refuses a command over 256 KB as too long to check, and reads up to it', () => {
    expect(() => parse('x'.repeat(MAX_BYTES + 1), 'Bash')).toThrow(/too long/);
    expect(() => readInput(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'x'.repeat(MAX_BYTES + 1) } }))).toThrow(/too long/);
    expect(decide(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'é'.repeat(MAX_BYTES / 2 + 1) } }), () => null, 'x.ts').stderr).toContain('too long');
    expect(() => parse('x'.repeat(MAX_BYTES - 1), 'Bash')).not.toThrow();
  });

  it('reads string literals in one linear pass', () => {
    expect(stringLiterals("a('x y', \"z\") `q`")).toEqual(['x y', 'z', 'q']);
    expect(stringLiterals("it's fine\n'next line'")).toEqual(['next line']);
  });
});

describe('redirections, round 2', () => {
  const words = (command: string, tool: 'Bash' | 'PowerShell' = 'Bash'): string[][] =>
    parse(command, tool)
      .filter((cmd) => cmd.kind === 'command')
      .map((cmd) => cmd.words);

  it.each([
    'git checkout feat/x 2>&1',
    'git checkout feat/x 2> /dev/null',
    'git checkout feat/x >out.txt',
    'git checkout feat/x > out.txt',
    'git checkout feat/x >> out.txt',
    'git checkout feat/x &> out.txt',
    'git checkout feat/x 1>&2',
    'git checkout feat/x < in.txt',
    'git checkout feat/x <in.txt',
    'git checkout feat/x 2>>log.txt',
  ])('takes the redirection out of %s in Bash', (command) => {
    expect(words(command)).toEqual([['git', 'checkout', 'feat/x']]);
  });

  it.each(['git checkout feat/x 2>$null', 'git checkout feat/x *> $null', 'git checkout feat/x *>&1', 'git checkout feat/x > out.txt'])(
    'takes the redirection out of %s in PowerShell',
    (command) => {
      expect(words(command, 'PowerShell')).toEqual([['git', 'checkout', 'feat/x']]);
    },
  );

  it('keeps a quoted > or < as a word, and keeps where output goes', () => {
    expect(words('echo ">" "<x>"')).toEqual([['echo', '>', '<x>']]);
    expect(parse('curl https://example.invalid/a > a.sh 2>&1', 'Bash').find((cmd) => cmd.kind === 'command')?.outputs).toEqual(['a.sh']);
  });

  it.each([
    ['rm>x -rf dist', 'Bash', ['rm', '-rf', 'dist']],
    ['git>/dev/null push', 'Bash', ['git', 'push']],
    ['git add -A>/dev/null', 'Bash', ['git', 'add', '-A']],
    ['git diff>test-results/x.diff', 'Bash', ['git', 'diff']],
    ['ls 2>&1>out.txt', 'Bash', ['ls']],
    ['ls &>out.txt', 'Bash', ['ls']],
    ['ls 2>>log.txt', 'Bash', ['ls']],
    ['ls 1>&2', 'Bash', ['ls']],
    ['git add *>/dev/null', 'Bash', ['git', 'add', '*']],
    ['git add src/a.ts *>$null', 'PowerShell', ['git', 'add', 'src/a.ts']],
    ['git add src/a.ts 2>$null', 'PowerShell', ['git', 'add', 'src/a.ts']],
  ])('round 3: ends the word at > or <: %s', (command, tool, expected) => {
    expect(parse(command, tool as 'Bash' | 'PowerShell').find((cmd) => cmd.kind === 'command')?.words).toEqual(expected);
  });

  it('round 3: reads PowerShell Unicode spaces and curly quotes', () => {
    const words = (command: string): string[] | undefined => parse(command, 'PowerShell').find((cmd) => cmd.kind === 'command')?.words;
    expect(words('Remove-Item dist')).toEqual(['Remove-Item', 'dist']);
    expect(words('Write-Output ‘a b’ “c d” „e f”')).toEqual(['Write-Output', 'a b', 'c d', 'e f']);
    // Bash keeps them as they are.
    expect(parse('echo  x', 'Bash').find((cmd) => cmd.kind === 'command')?.words).toEqual(['echo', ' x']);
  });

  it('marks which words began quoted', () => {
    expect(parse('"vitest" run x', 'Bash').find((cmd) => cmd.kind === 'command')?.quoted).toEqual([true, false, false]);
  });
});

describe('every hook on large, hostile input', () => {
  const hostile = [
    "'".repeat(MAX_BYTES - 10),
    '"'.repeat(MAX_BYTES - 10),
    'curl '.repeat(Math.floor((MAX_BYTES - 10) / 5)),
    `node -e "${'Path('.repeat(Math.floor((MAX_BYTES - 20) / 5))}"`,
    `iex ${'a '.repeat(Math.floor((MAX_BYTES - 10) / 2))}`,
    '|'.repeat(MAX_BYTES - 10),
    `${'('.repeat(20)}ls`,
    `cat <<'EOF'\n${'x\n'.repeat(Math.floor((MAX_BYTES - 40) / 2))}EOF`,
  ];
  // Each hook is its own process with a 10 s limit: one check on 256 KB must take well under a second.
  it.each(hostile.map((command, index) => [index, command] as const))('each hook answers case %i within a second, in both shells', (_index, command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      for (const [name, check] of HOOKS) {
        const started = performance.now();
        try {
          check({ tool, command, subagent: true, cwd: 'C:/Users/robin/harbor-lights', projectDir: REPO });
        } catch {
          // A throw is a refusal: what matters here is that it comes quickly.
        }
        expect(performance.now() - started, `${name} ${tool}`).toBeLessThan(1000);
      }
    }
  });
});

describe('commandWords and gitCall', () => {
  it('leaves command -v and command -V alone: a lookup runs nothing', () => {
    expect(commandWords(['command', '-v', 'rm'])).toEqual(['command', '-v', 'rm']);
    expect(commandWords(['command', '-V', 'git'])).toEqual(['command', '-V', 'git']);
  });

  it('takes prefixes off the front', () => {
    expect(commandWords(['FOO=1', 'env', 'BAR=2', 'rm', 'x'])).toEqual(['rm', 'x']);
    expect(commandWords(['do', 'sudo', 'rm', 'x'])).toEqual(['rm', 'x']);
    expect(commandWords(['$r', '=', 'Remove-Item', 'x'])).toEqual(['Remove-Item', 'x']);
  });

  it.each([
    [['timeout', '600', 'npx', 'tsc'], ['npx', 'tsc']],
    [['timeout', '-s', 'KILL', '-k', '5', '10s', 'rm', 'x'], ['rm', 'x']],
    [['timeout', '--preserve-status', '1.5', 'git', 'add', '-A'], ['git', 'add', '-A']],
    [['env', 'A=1', 'git', 'add', '-A'], ['git', 'add', '-A']],
    [['env', '-u', 'HOME', 'A=1', 'rm', 'x'], ['rm', 'x']],
    [['nice', '-n', '5', 'rm', 'x'], ['rm', 'x']],
    [['nice', '-5', 'rm', 'x'], ['rm', 'x']],
    [['time', '-p', 'rm', 'x'], ['rm', 'x']],
    [['command', 'rm', 'x'], ['rm', 'x']],
    [['command', '-p', 'rm', 'x'], ['rm', 'x']],
    [['time', 'timeout', '5', 'nice', 'env', 'A=1', 'command', 'rm', 'x'], ['rm', 'x']],
  ])('reads past runners: %j', (words, expected) => {
    expect(commandWords(words)).toEqual(expected);
  });

  it.each([
    [['X+=1', 'rm', '-rf', '../x'], ['rm', '-rf', '../x']],
    [['X[0]=1', 'rm', '-rf', '../x'], ['rm', '-rf', '../x']],
    [['X[0]+=1', 'git', 'push', '--force', 'origin', 'v2'], ['git', 'push', '--force', 'origin', 'v2']],
    [['X+=1', 'git', 'add', '-A'], ['git', 'add', '-A']],
    [['A=1', 'X+=1', 'gh', 'api', '-X', 'PUT'], ['gh', 'api', '-X', 'PUT']],
    [['X+=1', 'ls'], ['ls']],
    [['PATH+=:/opt/bin', 'git', 'status'], ['git', 'status']],
  ])('takes an assignment of any form off the front (T7): %j', (words, expected) => {
    expect(commandWords(words)).toEqual(expected);
  });

  it.each([
    ['X+=1 git add -A', 'X'],
    ['X[0]=1 rm x', 'X'],
    ['export GH_HOST+=example.invalid', 'GH_HOST'],
  ])('reads an assignment of any form as one (T7): %s', (command, name) => {
    const [cmd] = parse(command, 'Bash').filter((c) => c.kind === 'command');
    expect(cmd === undefined ? [] : assignedVars(cmd)).toContain(name);
  });

  it.each([["$env:GH_HOST+='example.invalid'", 'GH_HOST'], ["$env:GH_HOST += 'example.invalid'", 'GH_HOST']])(
    'reads PowerShell\'s $env:X+= as an assignment (T7): %s',
    (command, name) => {
      const [cmd] = parse(command, 'PowerShell').filter((c) => c.kind === 'command');
      expect(cmd === undefined ? [] : assignedVars(cmd)).toContain(name);
    },
  );

  it('reads past git options to the subcommand', () => {
    expect(gitCall(['git', '-C', 'C:/Users/robin/repo', '--no-pager', 'log', '-1'])).toEqual({ sub: 'log', args: ['-1'], config: false });
    expect(gitCall(['git', '-c', 'core.pager=cat', 'log'])).toEqual({ sub: 'log', args: [], config: true });
    expect(gitCall(['C:/Program Files/Git/bin/git.exe', 'status'])?.sub).toBe('status');
    expect(gitCall(['gitk'])).toBeNull();
  });
});

describe("Bash $'...' and PowerShell `u{...} (T6)", () => {
  const words = (command: string, tool: 'Bash' | 'PowerShell' = 'Bash'): string[][] =>
    parse(command, tool).filter((cmd) => cmd.kind === 'command').map((cmd) => cmd.words);

  it.each([
    [String.raw`a\x2fb`, 'a/b'],
    [String.raw`a\x3fb`, 'a?b'],
    [String.raw`\x6dutation`, 'mutation'],
    [String.raw`a\057b`, 'a/b'],
    [String.raw`a\57b`, 'a/b'],
    [String.raw`\u006d\U0000006d`, 'mm'],
    [String.raw`a\nb\tc\rd\ve\ff\ag\bh\ei\Ej`, 'a\nb\tc\rd\ve\ff\x07g\bh\x1bi\x1bj'],
    [String.raw`\cA\c?`, '\x01\x7f'],
    [String.raw`a\\b\'c\"d\?e`, 'a\\b\'c"d?e'],
    [String.raw`a\qb\xg\u`, 'a\\qb\\xg\\u'],
    [String.raw`a\x00b`, 'a'],
    [String.raw`a\0b`, 'a'],
    [String.raw`\c\\x41`, '\x1cx41'],
  ])("reads $'%s' as Bash makes it", (body, expected) => {
    expect(ansiC(body)).toBe(expected);
    expect(words(`echo $'${body}'`)).toEqual([['echo', expected]]);
  });

  it("finds the end of $'...' past an escaped quote", () => {
    expect(words(String.raw`echo $'it\'s' done`)).toEqual([['echo', "it's", 'done']]);
  });

  it('keeps PowerShell 7\'s `u{...} in double quotes as written, unreadable', () => {
    const [word] = (words('echo "mu`u{74}ation"', 'PowerShell')[0] ?? []).slice(1);
    expect(word).toBe('mu`u{74}ation');
    expect(UNREADABLE.test(word ?? '')).toBe(true);
  });

  it('keeps an unquoted `u as written, unreadable (the reader splits a bare word at its brace)', () => {
    const [word] = (words('echo mu`u{74}ation', 'PowerShell')[0] ?? []).slice(1);
    expect(UNREADABLE.test(word ?? '')).toBe(true);
  });

  it.each([
    "echo $'a\\nb'",
    "printf $'a\\tb\\n'",
    "printf '%s\\n' $'line one\\nline two'",
    "git commit -m $'line one\\nline two'",
  ])("no hook refuses an everyday $'...': %s", (command) => {
    for (const [name, check] of HOOKS) {
      expect(check({ tool: 'Bash', command, subagent: false, cwd: 'C:/Users/robin/harbor-lights', projectDir: REPO }), name).toBeNull();
    }
  });
});

describe('.claude/settings.json', () => {
  const settings = JSON.parse(readFileSync(new URL('../../.claude/settings.json', import.meta.url), 'utf8')) as {
    permissions: { deny: string[]; blockWritesOutsideWorkingDirectories: boolean };
    hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string; timeout: number }[] }[] };
  };

  it('registers the five hooks on Bash and PowerShell, 10 s each', () => {
    const entry = settings.hooks.PreToolUse.find((item) => item.matcher === 'Bash|PowerShell');
    expect(entry?.hooks.map((hook) => hook.command)).toEqual(
      ['staging', 'subagent', 'deletes', 'installs', 'merge'].map((name) => `node "$CLAUDE_PROJECT_DIR/scripts/hooks/${name}.ts" || exit 2`),
    );
    for (const hook of entry?.hooks ?? []) expect(hook).toMatchObject({ type: 'command', timeout: 10 });
  });

  it('denies every twin, the agents and Workflow', () => {
    const bash = ['rm *', 'rm', 'rmdir *', 'unlink *', 'shred *', 'truncate *', '*Clear-Content*', '*Clear-RecycleBin*', 'find * -delete*', 'find * -exec rm*', 'xargs rm*', 'del *', 'git clean*', 'git worktree *', 'cmd *rmdir*', 'cmd *rd *', 'cmd *del *', 'cmd *erase *', '*mklink*', 'ln *', '*New-Item*Junction*', '*New-Item*SymbolicLink*', '*New-Item*HardLink*', '*IO.File]::Delete*', '*IO.Directory]::Delete*', '*rimraf*'];
    const pwsh = ['rm *', 'Remove-Item *', 'Remove-Item', 'rmdir *', 'rd *', 'unlink *', 'shred *', 'truncate *', 'Clear-Content *', 'Clear-RecycleBin *', '*find * -delete*', '*find * -exec rm*', 'xargs rm*', 'del *', 'erase *', 'ri *', 'git clean*', 'git worktree *', 'cmd *rmdir*', 'cmd *rd *', 'cmd *del *', 'cmd *erase *', '*mklink*', 'ln *', 'New-Item *Junction*', 'New-Item *SymbolicLink*', 'New-Item *HardLink*', '*IO.File]::Delete*', '*IO.Directory]::Delete*', '*rimraf*'];
    const others = ['Agent(general-purpose)', 'Agent(claude)', 'Agent(fork)', 'Agent(Explore)', 'Agent(Plan)', 'Agent(statusline-setup)', 'Workflow'];
    const expected = [...bash.map((rule) => `Bash(${rule})`), ...pwsh.map((rule) => `PowerShell(${rule})`), ...others];
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(expected));
    expect(settings.permissions.blockWritesOutsideWorkingDirectories).toBe(true);
  });
});
