import { describe, expect, it } from 'vitest';
import { check, insideRepo, resolvePath } from './deletes';
import { decide, type Tool } from './shell';

// Every check here reads the disk through a seam (`exists`): nothing named in these tests is looked for on the disk.
const REPO = 'C:/Users/robin/harbor-lights';
const call = (command: string, tool: Tool = 'Bash', subagent = false): string | null =>
  check({ tool, command, subagent, cwd: REPO, projectDir: REPO, exists: () => false });

const encode = (text: string): string => Buffer.from(text, 'utf16le').toString('base64');

describe('deletes.ts', () => {
  // Each one: the command, and the word the refusal must name.
  const both: [string, string][] = [
    ['rm -rf dist', 'rm'],
    ['rm', 'rm'],
    ['rmdir build', 'rmdir'],
    ['unlink a.txt', 'unlink'],
    ['shred -u a.txt', 'shred'],
    ['truncate -s 0 a.log', 'truncate'],
    ['rimraf dist', 'rimraf'],
    ['npm exec rimraf dist', 'rimraf'],
    ['del /q a.txt', 'del'],
    ['erase a.txt', 'erase'],
    ['rd /s /q build', 'rd'],
    ['ri a.txt', 'ri'],
    ['Remove-Item -Recurse -Force dist', 'Remove-Item'],
    ['Clear-Content a.log', 'Clear-Content'],
    ['Clear-RecycleBin -Force', 'Clear-RecycleBin'],
    ['find . -name "*.tmp" -delete', 'find -delete'],
    ['xargs rm < list.txt', 'rm'],
    ['xargs -0 -n 1 rm -f', 'rm'],
    ['ls | xargs -I {} rm {}', 'rm'],
    ['git clean -fdx', 'git clean'],
    ['git worktree add ../other', 'git worktree'],
    ['git reset --hard HEAD~1', 'git reset --hard'],
    ['git restore src/a.ts', 'git restore'],
    ['git restore --staged src/a.ts', 'git restore'],
    ['git checkout -- src/a.ts', 'git checkout --'],
    ['git checkout .', 'git checkout .'],
    ['git stash drop', 'git stash drop'],
    ['git stash clear', 'git stash clear'],
    ['git branch -D feat/x', 'git branch -D'],
    ['git rm src/a.ts', 'git rm'],
    ['git rm --cached src/a.ts', 'git rm'],
    ['git -C C:/Users/robin/harbor-lights clean -n', 'git clean'],
    ['robocopy a b /MIR', 'robocopy /MIR'],
    ['robocopy a b /purge', 'robocopy /purge'],
    ['mklink /J link target', 'mklink'],
    ['cmd /c mklink /D a b', 'mklink'],
    ['ln -s a b', 'ln'],
    ['New-Item -ItemType Junction -Path a -Target b', 'Junction'],
    ['New-Item -it symboliclink -Path a -Value b', 'symboliclink'],
    ['New-Item -Type HardLink a -Value b', 'HardLink'],
    ['ni a -ItemType:Junction -Value b', 'Junction'],
    ['mv a.txt C:/Users/robin/elsewhere/', 'mv'],
    ['mv a.txt ../outside.txt', 'mv'],
    ['mv a.txt ~/a.txt', 'mv'],
    ['Move-Item a.txt -Destination C:/Users/robin/a.txt', 'Move-Item'],
    ['mi a.txt ../a.txt', 'mi'],
    ['cmd /c "rd /s /q build"', 'rd'],
    ['cmd /c "del /q a.txt && echo ok"', 'del'],
    ['bash -c "rm -rf dist"', 'rm'],
    ['sh -c \'find . -exec rm {} +\'', 'rm'],
    ['echo $(rm a)', 'rm'],
    ['ls; rm a', 'rm'],
    ['cd src && rm a.ts', 'rm'],
    ['FOO=1 rm a', 'rm'],
    ['timeout 5 rm -rf x', 'rm'],
    ['env A=1 rm x', 'rm'],
    ['nice -n 5 rm x', 'rm'],
    ['time rm x', 'rm'],
    ['command rm x', 'rm'],
    ['timeout 60 git clean -fdx', 'git clean'],
    [`powershell -EncodedCommand ${encode('Remove-Item C:/Users/robin/x')}`, 'Remove-Item'],
    ['powershell -NoProfile -Command "Remove-Item x"', 'Remove-Item'],
    ['[IO.File]::Delete("a.txt")', 'IO.File]::Delete'],
    ['[System.IO.Directory]::Delete("dist", $true)', 'IO.File]::Delete'],
    ['[system.io.file]::delete("a.txt")', 'IO.File]::Delete'],
    ["node -e \"require('fs').rmSync('dist', { recursive: true })\"", 'rmSync'],
    ["node -e \"require('fs').rmdirSync('dist')\"", 'rmdirSync'],
    ["node -e \"require('fs').unlinkSync('a')\"", 'unlinkSync'],
    ["node --eval \"const fs = require('fs'); fs.rm('a', () => {})\"", 'fs.rm('],
    ["node -e \"fs.unlink('a', () => {})\"", 'fs.rm('],
    ["node -e \"import('fs/promises').then((fsPromises) => fsPromises.rm('a'))\"", 'fsPromises.rm'],
    ["node -e \"require('fs').symlinkSync('a', 'b')\"", 'fs.symlink'],
    ["node -e \"require('fs').rm('a', () => {})\"", 'fs.rm('],
    ["node -p \"require('child_process').execSync('rm -rf x')\"", 'rm'],
    ["python -c \"import os; os.remove('a')\"", 'os.remove'],
    ["python3 -c \"import os; os.unlink('a')\"", 'os.remove'],
    ["py -c \"import os; os.rmdir('a')\"", 'os.remove'],
    ["python -c \"import shutil; shutil.rmtree('a')\"", 'shutil.rmtree'],
    ["python -c \"from pathlib import Path; Path('a').unlink()\"", 'Path(...).unlink'],
    ["python -c \"import os; os.symlink('a', 'b')\"", 'os.symlink'],
  ];

  it.each(both)('refuses %s and names %s, in Bash and in PowerShell, main session and subagent', (command, word) => {
    for (const tool of ['Bash', 'PowerShell'] as const) {
      for (const subagent of [false, true]) {
        const reason = call(command, tool, subagent);
        expect(reason, `${tool} ${String(subagent)}`).toMatch(/^Refused by scripts\/hooks\/deletes\.ts: /);
        expect(reason?.toLowerCase(), tool).toContain(word.toLowerCase().replace('io.file]::delete', '::delete'));
      }
    }
  });

  it.each([
    ['mv -t /c/Users/robin a.txt', 'mv'],
    ["node - <<'EOF'\nconst fs = require('fs');\nfs.rmSync('dist', { recursive: true });\nEOF", 'rmSync'],
    ["python3 - <<'EOF'\nimport shutil\nshutil.rmtree('dist')\nEOF", 'shutil.rmtree'],
  ])('refuses the Bash %s', (command, word) => {
    expect(call(command, 'Bash')).toContain(word);
  });

  it.each([
    ['move a.txt ..\\..\\a.txt', 'move'],
    ['(Get-Item a.txt).Delete()', '.Delete('],
    ['Get-ChildItem *.tmp | Remove-Item', 'Remove-Item'],
    ['Get-ChildItem | ForEach-Object { $_.Delete() }', '.Delete('],
    ['& { Remove-Item a }', 'Remove-Item'],
    ['$f = Get-Item a; $f.delete()', '.Delete('],
    ["$s = @'\nRemove-Item a\n'@", 'Remove-Item'],
    ['mv a.txt C:\\Users\\robin\\elsewhere\\a.txt', 'mv'],
  ])('refuses the PowerShell %s', (command, word) => {
    expect(call(command, 'PowerShell')).toContain(word);
  });

  it.each([
    'git commit -m "remove rm, rmdir and rimraf; rmSync is gone"',
    'git commit --message="drop mklink and Remove-Item"',
    'git commit -am "x"',
    'grep -r rm src',
    'grep -rn "rm -rf" docs',
    'echo "remove"',
    'echo "rm is refused"',
    'npm run lint',
    'cat src/rmx.ts docs/format.md',
    'ls src/rmx.ts',
    'git status',
    'git checkout -b feat/x',
    'git checkout main',
    'git stash list',
    'git branch -d feat/x',
    'git reset --soft HEAD~1',
    'mv src/a.ts src/b.ts',
    'mv a.txt ./test-results/a.txt',
    'Move-Item src/a.ts -Destination src/b.ts',
    'robocopy a b /E',
    'New-Item -ItemType Directory test-results/x',
    "node -e \"console.log(require('fs').readdirSync('.'))\"",
    'python -c "print(1)"',
    'find . -name "*.ts"',
  ])('lets %s through, in Bash and in PowerShell', (command) => {
    for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
  });

  describe('round 1', () => {
    it.each([
      // Here-strings, eval, piped text, wrappers.
      ['cat <<< "$(rm -rf dist)"', 'rm'],
      ['eval "rm -rf dist"', 'rm'],
      ["echo \"require('fs').rmSync('dist')\" | node", 'rmSync'],
      ["printf 'import os\\nos.remove(\"a\")' | python3", 'os.remove'],
      ["ls | xargs sh -c 'rm -rf x'", 'rm'],
      ["find . -exec bash -c 'rm \"$0\"' {} \\;", 'rm'],
      ['wsl rm -rf /mnt/c/Users/robin/x', 'rm'],
      ['ls\rrm -rf dist', 'rm'],
      // Discards.
      ['git checkout -f', 'git checkout -f'],
      ['git checkout --force main', 'git checkout -f'],
      ['git checkout --forc main', 'git checkout -f'],
      ['git checkout HEAD~1 src/a.ts', 'git checkout'],
      ['git checkout main src/a.ts', 'git checkout'],
      ['git switch --discard-changes main', 'git switch --discard-changes'],
      ['git switch --disc main', 'git switch --discard-changes'],
      ['git switch -f main', 'git switch --force'],
      ['git switch --force main', 'git switch --force'],
      ['git branch -df feat/x', 'git branch -D'],
      ['git branch --delete --force feat/x', 'git branch -D'],
      ['git branch -d -f feat/x', 'git branch -D'],
      ['git branch --delete -f feat/x', 'git branch -D'],
      ['git branch --del --for feat/x', 'git branch -D'],
      ['git reset --har HEAD~1', 'git reset --hard'],
      // More deletes, moves and links.
      ['robocopy a b /MOVE', 'robocopy /MOVE'],
      ['robocopy a b *.log /mov', 'robocopy /mov'],
      ['fsutil hardlink create a b', 'fsutil hardlink'],
      ['cp -s a b', 'cp -s'],
      ['cp -l a b', 'cp -l'],
      ['cp -al a b', 'cp -al'],
      ['cp --link a b', 'cp --link'],
      ['cp --symbolic-link a b', 'cp --symbolic-link'],
      ['Copy-Item -s a b', 'Copy-Item -s'],
      ['[IO.Directory]::CreateSymbolicLink("a", "b")', 'CreateSymbolicLink'],
      ['[System.IO.File]::CreateHardLink("a", "b")', 'CreateSymbolicLink'],
      ["node -e \"require('fs').linkSync('a', 'b')\"", 'linkSync'],
      ["node -e \"const fs = require('fs'); fs.link('a', 'b', () => {})\"", 'fs.link('],
      ["python -c \"import os; os.link('a', 'b')\"", 'os.link'],
      ["node -e \"const { symlinkSync } = require('fs'); symlinkSync('a', 'b')\"", 'fs.symlink'],
      ['cmd /c rd/s/q build', 'rd'],
      ['cmd /c "del/q a.txt"', 'del'],
      // A move after a change of folder.
      ['cd src && mv a.ts b.ts', 'relative destination after a change of folder'],
      ['pushd src; mv a.ts ../../b.ts', 'mv'],
    ])('refuses %s, in Bash and in PowerShell', (command, word) => {
      for (const tool of ['Bash', 'PowerShell'] as const) {
        const reason = call(command, tool);
        expect(reason, tool).toMatch(/^Refused by scripts\/hooks\/deletes\.ts: /);
        expect(reason?.toLowerCase(), tool).toContain(word.toLowerCase());
      }
    });

    it.each([
      ['python3 <<< "import shutil; shutil.rmtree(\'dist\')"', 'shutil.rmtree'],
      ["bash <<< 'rm -rf dist'", 'rm'],
      ["node <<< \"require('fs').rmSync('dist')\"", 'rmSync'],
    ])('refuses the Bash here-string %s', (command, word) => {
      expect(call(command, 'Bash')).toContain(word);
    });

    it.each([
      ["Start-Process cmd -ArgumentList '/c','rd /s /q build'", 'rd'],
      ["& $env:ComSpec /c 'rd /s /q build'", 'rd'],
      ["iex 'Remove-Item dist'", 'Remove-Item'],
      ["Write-Output 'Remove-Item dist' | pwsh", 'Remove-Item'],
      ['(Remove-Item dist)', 'Remove-Item'],
      ['$x = @(Remove-Item dist)', 'Remove-Item'],
      ['Set-Location src; Move-Item a.ts b.ts', 'Move-Item'],
      ['sl src; mi a.ts -Destination b.ts', 'mi'],
      ['Move-Item -Destination C:/Users/robin/elsewhere -Path a.ts', 'Move-Item'],
      ['Move-Item -Path a.ts C:/Users/robin/elsewhere', 'Move-Item'],
      ['Move-Item -LiteralPath a.ts -Force C:/Users/robin/elsewhere', 'Move-Item'],
      ['pwsh -CommandWithArgs "Remove-Item $args" dist', 'Remove-Item'],
      ['ls\rRemove-Item dist', 'Remove-Item'],
    ])('refuses the PowerShell %s', (command, word) => {
      expect(call(command, 'PowerShell')).toContain(word);
    });

    it.each([
      'git checkout main',
      'git checkout -',
      'git checkout -b feat/x origin/main',
      'git checkout -B feat/x',
      'git switch main',
      'git switch -c feat/x',
      'git branch -d feat/x',
      'git branch -f feat/x main',
      'git reset --soft HEAD~1',
      'robocopy a b /E /XO',
      'cp -r src test-results/copy',
      'cp a.txt b.txt',
      'Copy-Item -LiteralPath a.txt -Destination b.txt',
      'fsutil fsinfo drives',
      'cd src && ls',
      `cd src && mv a.ts ${REPO}/src/b.ts`,
      'Move-Item -Path a.ts -Destination src/b.ts',
      'Move-Item -Path a.ts src/b.ts',
      'echo hello | node',
      "echo 'console.log(1)' | node",
      'command -v rm',
      'eval "ls -la"',
    ])('lets %s through, in Bash and in PowerShell', (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
    });
  });

  describe('round 2: a redirection is never an argument', () => {
    it.each([
      'git checkout feat/x 2>&1',
      'git checkout origin/v2 2>&1',
      'git checkout feat/x 2> /dev/null',
      'git checkout -b feat/x origin/v2 > test-results/out.txt',
      'git switch main 2>&1',
      'mv src/a.ts src/b.ts 2>&1',
      'mv src/a.ts src/b.ts > test-results/mv.log',
      'cp a.txt b.txt 2>&1',
      'robocopy a b /E > test-results/robocopy.log',
    ])('lets %s through, in Bash and in PowerShell', (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool), tool).toBeNull();
    });

    it.each(['git checkout feat/x 2>$null', 'git checkout feat/x *> $null', 'Move-Item src/a.ts src/b.ts *>&1'])('lets the PowerShell %s through', (command) => {
      expect(call(command, 'PowerShell')).toBeNull();
    });

    it.each([
      ['git checkout HEAD~1 src/a.ts 2>&1', 'git checkout'],
      ['rm -rf dist 2>/dev/null', 'rm'],
      ['cd src && mv a.ts b.ts 2>&1', 'relative destination after a change of folder'],
      ['mv a.ts C:/Users/robin/elsewhere/ 2>&1', 'mv'],
    ])('still refuses %s', (command, word) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(call(command, tool)?.toLowerCase(), tool).toContain(word.toLowerCase());
    });
  });

  describe('round 3', () => {
    // The paths that exist in a made-up repo: the seam the hook reads instead of the disk.
    const present = new Set([`${REPO}/docs`, `${REPO}/src/app`, `${REPO}/README`]);
    const withDisk = (command: string, tool: Tool = 'Bash'): string | null =>
      check({ tool, command, subagent: false, cwd: REPO, projectDir: REPO, exists: (path) => present.has(path) });

    it.each([
      ['git checkout docs', 'is a path'],
      ['git checkout src/app', 'is a path'],
      ['git checkout README', 'is a path'],
      ['git checkout src/a.ts', 'is a path'],
      ['git checkout package.json', 'is a path'],
      ['git checkout .', 'git checkout .'],
      ['git checkout ./', 'git checkout ./'],
      ['git checkout :/', 'git checkout :/'],
      ['git checkout --ours src/a.ts', 'git checkout --ours'],
      ['git checkout --theirs .', 'git checkout --theirs'],
      ['git checkout -p', 'git checkout -p'],
      ['git checkout --patch main', 'git checkout --patch'],
      ['git checkout --pathspec-from-file=list.txt', 'git checkout --pathspec-from-file'],
      ['git checkout --fo main', 'git checkout -f'],
      ['git reset --ha HEAD~1', 'git reset --hard'],
      ['git switch --di main', 'git switch --discard-changes'],
      ['git branch --de --for x', 'git branch -D'],
    ])('refuses %s, in Bash and in PowerShell', (command, word) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(withDisk(command, tool)?.toLowerCase(), tool).toContain(word.toLowerCase());
    });

    it.each(['git checkout docs/dec09-pause', 'git checkout feat/x', 'git checkout -b feat/y origin/v2', 'git checkout release/1.2', 'git checkout -', 'git reset --so HEAD~1', 'git branch --co x y'])(
      'lets %s through when no such path exists, in Bash and in PowerShell',
      (command) => {
        for (const tool of ['Bash', 'PowerShell'] as const) expect(withDisk(command, tool), tool).toBeNull();
      },
    );

    it.each([
      ['rm>x -rf dist', 'rm'],
      ['git reset --hard>/dev/null', 'git reset --hard'],
      ['git checkout -f>/dev/null main', 'git checkout -f'],
      ['cmd /c "rd>nul /s /q build"', 'rd'],
      ['rd>nul /s /q build', 'rd'],
    ])('reads a redirection glued to a word: refuses %s, in Bash and in PowerShell', (command, word) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(withDisk(command, tool)?.toLowerCase(), tool).toContain(word.toLowerCase());
    });

    it.each([
      ['Remove-Item dist', 'Remove-Item'],
      ['Remove-Item -Recurse dist', 'Remove-Item'],
      ['powershell -Command “Remove-Item dist”', 'Remove-Item'],
      ['iex ‘Remove-Item dist’', 'Remove-Item'],
      ['git clean -fdx', 'git clean'],
    ])('reads PowerShell Unicode spaces and curly quotes: refuses %j', (command, word) => {
      expect(withDisk(command, 'PowerShell')).toContain(word);
    });

    it.each([
      ['perl -e "unlink \'a.txt\'"', 'unlink'],
      ['perl -e \'unlink $f\'', 'unlink'],
      ['perl -MFile::Path -e "rmtree(\'dist\')"', 'rmtree'],
      ['perl -e "symlink(\'a\', \'b\')"', 'symlink'],
      ['perl -e "link(\'a\', \'b\')"', 'link'],
      ['perl -E "system(\'rm\', \'-rf\', \'dist\')"', 'system(rm)'],
      ['perl -ne "system(\'rm -rf dist\')"', 'rm'],
      ['ruby -e "File.delete(\'a.txt\')"', 'File.delete'],
      ['ruby -e "require \'fileutils\'; FileUtils.rm_rf(\'dist\')"', 'FileUtils.rm'],
      ['ruby -e "File.symlink(\'a\', \'b\')"', 'symlink'],
    ])('reads perl and ruby code: refuses %s, in Bash and in PowerShell', (command, word) => {
      // In PowerShell a `.delete(` in the command's own words is caught first, by the `.Delete(` rule.
      for (const tool of ['Bash', 'PowerShell'] as const) expect(withDisk(command, tool)?.toLowerCase(), tool).toContain(word.toLowerCase().replace('file.delete', 'delete'));
    });

    it.each(['perl -e "print 1"', "ruby -e 'puts File.read(\"a.txt\")'", 'perl -ne "print if /link/"'])('lets the code %s through', (command) => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(withDisk(command, tool), tool).toBeNull();
    });
  });

  it('refuses a move it cannot place without a repo folder', () => {
    expect(check({ tool: 'Bash', command: 'mv a b', subagent: false })).not.toBeNull();
  });

  it('resolves paths the way Git Bash and Windows spell them', () => {
    expect(resolvePath('/c/Users/robin/x', REPO)).toBe('C:/Users/robin/x');
    expect(resolvePath('src\\..\\..\\x', REPO)).toBe('C:/Users/robin/x');
    expect(insideRepo('c:/users/robin/harbor-lights/src', REPO, REPO)).toBe(true);
    expect(insideRepo('C:/Users/robin/harbor-lights-old/a', REPO, REPO)).toBe(false);
    expect(insideRepo('.', REPO, `${REPO}/src`)).toBe(true);
    expect(insideRepo('..', REPO, REPO)).toBe(false);
  });

  it('fails closed', () => {
    const json = (command: unknown): string => JSON.stringify({ tool_name: 'PowerShell', tool_input: { command } });
    expect(decide('not json', check, 'deletes.ts').code).toBe(2);
    expect(decide(JSON.stringify({ tool_name: 'PowerShell', tool_input: {} }), check, 'deletes.ts').code).toBe(2);
    expect(decide(json(null), check, 'deletes.ts').code).toBe(2);
    expect(decide(json('pwsh -ec @@@@'), check, 'deletes.ts').code).toBe(2);
    expect(decide(json('rm a'), check, 'deletes.ts', REPO).code).toBe(2);
    expect(decide(json('ls'), check, 'deletes.ts', REPO)).toEqual({ code: 0, stderr: '' });
  });
});
