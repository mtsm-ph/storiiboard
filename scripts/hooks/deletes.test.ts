import { describe, expect, it } from 'vitest';
import { check, GH_API_WRITES, insideRepo, resolvePath } from './deletes';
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

  describe("GitHub's side (Dec 12, second round)", () => {
    // `.git/HEAD` read through the seam: the checkout on `branch`, or unreadable.
    const head = (branch: string | null) => (path: string): string => {
      if (branch !== null && path === `${REPO}/.git/config`) return '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://example.invalid/harbor.git\n';
      if (branch === null || path !== `${REPO}/.git/HEAD`) throw new Error(`no ${path}`);
      return `ref: refs/heads/${branch}\n`;
    };
    const on = (command: string, branch: string | null, tool: Tool = 'Bash', subagent = false): string | null =>
      check({ tool, command, subagent, cwd: REPO, projectDir: REPO, exists: () => false, readText: head(branch) });
    const github = /^Refused by scripts\/hooks\/deletes\.ts: .*GitHub's branches, history and settings change only by Kevin's hand or by a PR merge/;
    const refusedEverywhere = (command: string, branch: string | null = 'feat/x'): void => {
      for (const tool of ['Bash', 'PowerShell'] as const) {
        for (const subagent of [false, true]) expect(on(command, branch, tool, subagent), `${tool} ${String(subagent)}`).toMatch(github);
      }
    };
    const passes = (command: string, branch: string | null = 'feat/x'): void => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(on(command, branch, tool), tool).toBeNull();
    };

    it.each(['git push origin --delete feat/x', 'git push --delete origin feat/x', 'git push --del origin feat/x', 'git push -d origin feat/x', 'git push -ud origin feat/x', 'git push -qd origin feat/x'])(
      'refuses a push that deletes a branch: %s',
      (command) => { refusedEverywhere(command); },
    );

    it.each(['git push origin :feat/x', 'git push origin :refs/heads/feat/x'])('refuses a refspec starting with ":" (a delete): %s', (command) => { refusedEverywhere(command); });

    it.each([
      'git push --force origin feat/x',
      'git push --for origin feat/x',
      'git push -f origin feat/x',
      'git push -qf origin feat/x',
      'git push -uf origin feat/x',
      'git push --force-with-lease origin feat/x',
      'git push --force-with-lease=feat/x:abc123 origin feat/x',
      'git push --force-if-includes origin feat/x',
      'git push origin +feat/x',
      'git push origin +HEAD:refs/heads/checkpoint/x',
    ])('refuses a forced push: %s', (command) => { refusedEverywhere(command); });

    it.each(['git push --mirror origin', 'git push --prune origin', 'git push --all origin', 'git push --branches origin'])(
      'refuses a push of more than the branches named: %s',
      (command) => { refusedEverywhere(command); },
    );

    it.each([
      'git push origin v2',
      'git push origin main',
      'git push origin HEAD:v2',
      'git push origin x:refs/heads/main',
      'git push origin refs/heads/v2',
      'git push origin HEAD:V2',
      'git push origin feat/x:Main',
      'git push -u origin feat/y v2',
      'git push origin -- v2',
    ])('refuses a push to v2 or main: %s', (command) => { refusedEverywhere(command); });

    it.each(['git push', 'git push origin', 'git push -u origin', 'git push origin HEAD', 'git -C C:/Users/robin/harbor-lights push'])(
      'refuses a push that names no branch on v2 or main: %s',
      (command) => {
        refusedEverywhere(command, 'v2');
        refusedEverywhere(command, 'main');
        passes(command, 'feat/x');
      },
    );

    it('refuses a push that names no branch when .git/HEAD cannot be read', () => {
      expect(on('git push', null)).toMatch(/current branch can't be read/);
      expect(on('git push origin', null)).toMatch(github);
      expect(check({ tool: 'Bash', command: 'git push', subagent: false })).toMatch(github);
      expect(on('git --git-dir=C:/Users/robin/other/.git push', 'feat/x')).toMatch(github);
    });

    it('lets a push that names no branch through on a detached HEAD', () => {
      const detached = check({ tool: 'Bash', command: 'git push', subagent: false, cwd: REPO, projectDir: REPO, exists: () => false, readText: () => `${'a'.repeat(40)}\n` });
      expect(detached).toBeNull();
    });

    it.each([
      'git push origin v2:checkpoint/dec12-a',
      'git push origin origin/v2:refs/heads/checkpoint/x',
      'git push -u origin feat/x',
      'git push origin HEAD:feat/x',
      'git push -q -u origin checkpoint/dec12-b 2>&1',
      'git push origin feat/v2-notes',
      'git push origin main-notes',
      'git push --dry-run origin feat/x',
    ])('still lets %s through', (command) => {
      passes(command);
      passes(command, 'v2');
    });

    it('lets a push that names no branch through on a feature branch', () => {
      passes('git push');
      passes('git push origin');
      passes('git push -u origin');
    });

    it.each([
      'gh repo delete harbor/lights --yes',
      'gh release delete v1.0',
      'gh release delete-asset v1.0 a.zip',
      'gh run delete 123',
      'gh cache delete --all',
      'gh label delete bug',
      'gh secret delete TOKEN',
      'gh variable delete NAME',
      'gh ruleset delete 5',
      'gh codespace delete -c x',
      'gh -R harbor/lights release delete v1.0',
      'gh release --repo harbor/lights delete v1.0',
      'gh future-thing delete-everything',
    ])('refuses a gh subcommand that deletes: %s', (command) => { refusedEverywhere(command); });

    it('reads gh subcommand words only up to the first option', () => {
      passes('gh pr comment 5 --body "delete this line"');
      passes('gh issue create --title delete --body x');
      passes('gh pr view 5 --json title');
    });

    it.each([
      'gh api -X DELETE repos/harbor/lights/git/refs/heads/feat/x',
      'gh api -XDELETE repos/harbor/lights/git/refs/heads/feat/x',
      'gh api -X=DELETE repos/harbor/lights/git/refs/heads/feat/x',
      'gh api --method DELETE repos/harbor/lights/git/refs/heads/feat/x',
      'gh api --method=DELETE repos/harbor/lights/git/refs/heads/feat/x',
      'gh api repos/harbor/lights/git/refs/heads/feat/x -X delete',
      'gh api --method Delete repos/harbor/lights/branches/x',
    ])('refuses gh api with the DELETE method: %s', (command) => { refusedEverywhere(command); });

    it.each(['gh api repos/harbor/lights/pulls', 'gh api -X GET repos/harbor/lights/pulls', 'gh api repos/harbor/lights/branches/delete-me'])(
      'lets gh api %s through',
      (command) => { passes(command); },
    );

    it.each([
      'gh pr merge 12 --delete-branch',
      'gh pr merge 12 --merge --delete-branch',
      'gh pr merge 12 --delete-branch=true',
      'gh pr merge 12 -d',
      'gh pr merge 12 -md',
      'gh pr merge 12 -sd',
      'gh pr close 12 --delete-branch',
      'gh pr close 12 -d',
      'gh pr merge 12 --admin',
      'gh pr merge 12 --merge --admin',
    ])('refuses a PR merge or close that deletes the branch or goes past its rules: %s', (command) => { refusedEverywhere(command); });

    it.each(['gh pr merge 12 --merge', 'gh pr merge 12 -m', 'gh pr merge 12 --squash --subject "x"', 'gh pr close 12', 'gh pr close 12 --comment "superseded"', 'gh pr create --base v2 --title x --body-file test-results/b.md'])(
      'still lets %s through',
      (command) => { passes(command); },
    );

    it.each(['gh repo edit --visibility private', 'gh repo archive harbor/lights', 'gh repo rename lights', 'gh repo edit harbor/lights --description x'])(
      "refuses a change to the repo's settings: %s",
      (command) => { refusedEverywhere(command); },
    );

    it.each(['gh repo view', 'gh repo clone harbor/lights test-results/clone', 'gh run view 5 --log-failed', 'gh pr checks 12'])('lets %s through', (command) => { passes(command); });

    it.each([
      'echo feat/x | xargs git push origin --delete',
      'find . -name x -exec git push origin :feat/x ;',
      'env GIT_TRACE=1 git push -f origin feat/x',
      'bash -c "git push origin v2"',
      'cmd /c "gh repo delete harbor/lights --yes"',
      'git status && git push --force origin feat/x',
      'git fetch; (git push origin HEAD:main)',
      'echo $(gh release delete v1)',
      'timeout 60 gh pr merge 12 -d',
    ])('refuses it through a wrapper: %s', (command) => {
      expect(on(command, 'feat/x', 'Bash')).toMatch(github);
    });

    it.each(['powershell -Command "git push origin v2"', '& { gh pr merge 12 --admin }', 'git status; gh api -X DELETE repos/harbor/lights/x'])(
      'refuses it through a PowerShell wrapper: %s',
      (command) => {
        expect(on(command, 'feat/x', 'PowerShell')).toMatch(github);
      },
    );

    it('lets a commit message that names a forced push through', () => {
      passes('git commit -m "never git push --force to v2; gh repo delete is refused"');
    });

    describe('gh api writes (Kevin, Dec 13): refused unless on the short allow list', () => {
      const ALLOWED = [
        'repos/harbor/lights/actions/runs/123/rerun',
        'repos/harbor/lights/actions/runs/123/rerun-failed-jobs',
        'repos/harbor/lights/actions/jobs/456/rerun',
        'repos/harbor/lights/actions/runs/123/cancel',
        'repos/harbor/lights/issues/3/comments',
      ];

      it.each([
        'gh api -X POST repos/harbor/lights/actions/permissions -F enabled=true',
        'gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'gh api --method PATCH repos/harbor/lights/actions/permissions -F enabled=true',
        'gh api -X POST repos/harbor/lights/rulesets --input test-results/rules.json',
        'gh api -X PUT repos/harbor/lights/rulesets/7 -f name=x',
        'gh api -X PUT repos/harbor/lights/pulls/3/merge',
        'gh api --method=PUT repos/harbor/lights/pulls/3/merge -f merge_method=squash',
        'gh api repos/harbor/lights/issues -f title=x',
        'gh api --method POST repos/harbor/lights/issues -f title=x',
        'gh api -X POST repos/harbor/lights/labels -f name=x',
        'gh api -X PATCH repos/harbor/lights/labels/bug -f color=fff',
        'gh api -X PUT repos/harbor/lights/actions/secrets/TOKEN -f encrypted_value=x',
        'gh api -X PUT repos/harbor/lights/branches/v2/protection --input test-results/p.json',
        'gh api repos/harbor/lights/branches/v2/protection --input test-results/p.json',
        'gh api repos/harbor/lights/labels -F name=1',
        'gh api repos/harbor/lights/labels -Fname=1',
        'gh api -X POST -X GET repos/harbor/lights/pulls',
        'gh api -X POST',
        'gh api -X POST repos/harbor/lights/issues/3/comments repos/harbor/lights/labels',
      ])('refuses a write that is not on the list: %s', (command) => { refusedEverywhere(command); });

      it.each(ALLOWED.flatMap((path) => ['PUT', 'PATCH', 'DELETE'].map((method) => `gh api -X ${method} ${path}`)))(
        'refuses an allowed path with another method: %s',
        (command) => { refusedEverywhere(command); },
      );

      it.each([
        'gh api -X POST repos/harbor/lights/actions/runs/123/rerun/extra',
        'gh api -X POST repos/harbor/lights/actions/runs/123/rerun/x/..',
        'gh api -X POST repos/../lights/actions/runs/123/rerun',
        'gh api -X POST repos/harbor/../actions/runs/123/rerun',
        'gh api -X POST repos/harbor/lights/actions/runs/../runs/123/rerun',
        'gh api -X POST repos/harbor%2Flights/x/actions/runs/123/rerun',
        'gh api -X POST repos/harbor/lights/actions/runs/123%2Frerun',
        'gh api -X POST repos/harbor/lights/actions/runs/abc/rerun',
        'gh api -X POST repos/harbor/lights/actions/runs/12a/cancel',
        'gh api -X POST repos/harbor/lights/issues/$ID/comments',
        'gh api -X POST repos/harbor/lights/issues/%ID%/comments',
        'gh api -X POST repos/$OWNER/lights/actions/runs/123/rerun',
        'gh api -X POST https://example.invalid/repos/harbor/lights/issues/3/comments',
        'gh api -X POST //repos/harbor/lights/issues/3/comments',
        'gh api -X POST repos/harbor/lights/issues/3/comments/7',
        'gh api -X POST repos/harbor/lights/pulls/3/comments',
      ])('refuses an allowed path bent out of shape: %s', (command) => { refusedEverywhere(command); });

      it.each([
        "gh api graphql -f query='mutation { addComment(input: {subjectId: \"x\", body: \"y\"}) { clientMutationId } }'",
        "gh api graphql -f query='MUTATION { addComment(input: {}) { clientMutationId } }'",
        "gh api graphql -F query='mutation { addLabelsToLabelable(input: {}) { clientMutationId } }'",
        "gh api graphql -X GET -f query='mutation { addStar(input: {}) { clientMutationId } }'",
        "gh api graphql -f query='mutation($id: ID!) { closePullRequest(input: {pullRequestId: $id}) { clientMutationId } }' -F id=x",
        "gh api /graphql -f query='Mutation{ addStar(input: {}) { clientMutationId } }'",
        'gh api graphql -F query=@test-results/q.graphql',
        'gh api graphql --field query=@test-results/q.graphql',
        'gh api graphql --field=query=@test-results/q.graphql',
        'gh api graphql -Fquery=@test-results/q.graphql',
        'gh api graphql --input test-results/q.json',
        'gh api graphql --input=test-results/q.json',
        'gh api graphql -f query="$Q"',
        'gh api graphql -f query="$(cat test-results/q.graphql)"',
        'gh api $E -f query=x',
        'gh api $E -X GET -f query=mutation',
      ])('refuses a GraphQL call that writes or can\'t be read first: %s', (command) => { refusedEverywhere(command); });

      it('refuses a GraphQL query held in a Bash substitution', () => {
        expect(on('gh api graphql -f query=`cat test-results/q.graphql`', 'feat/x', 'Bash')).toMatch(github);
      });

      it.each([
        'gh api repos/harbor/lights/pulls',
        'gh api -X GET repos/harbor/lights/pulls -f per_page=100',
        'gh api --method HEAD repos/harbor/lights/pulls',
        'gh api --method=head repos/harbor/lights/pulls',
        "gh api graphql -f query='query { viewer { login } }'",
        "gh api graphql -X POST -f query='query { viewer { login } }'",
        "gh api graphql -f query='{ viewer { login } }'",
        "gh api graphql -f 'query=query($owner: String!) { repository(owner: $owner, name: \"lights\") { id } }' -f owner=harbor",
        'gh api -X GET repos/harbor/lights/issues -f q=mutation',
        "gh api repos/harbor/lights/issues/3/comments --jq '.[].body'",
      ])('lets a read through: %s', (command) => { passes(command); });

      // PowerShell reads an unquoted `(` or `{` as code, so these two forms are Bash's; quoted, they pass in both.
      it('lets a GraphQL query with its own $variables through in Bash single quotes', () => {
        expect(on("gh api graphql -f query='query($owner: String!) { repository(owner: $owner, name: \"lights\") { id } }' -f owner=harbor", 'feat/x', 'Bash')).toBeNull();
      });

      it.each(ALLOWED.map((path) => `gh api -X POST ${path.replace('harbor/lights', '{owner}/{repo}')}`))('lets %s through in Bash', (command) => {
        expect(on(command, 'feat/x', 'Bash')).toBeNull();
      });

      it.each(
        ALLOWED.flatMap((path) => [
          `gh api -X POST ${path}`,
          `gh api --method=POST ${path}`,
          `gh api --method post ${path} -f body=x`,
          `gh api ${path} -f body=x`,
          `gh api ${path} -F enable_debug_logging=true`,
          `gh api -X POST '${path.replace('harbor/lights', '{owner}/{repo}')}'`,
          `gh api -X POST ${path.replace('harbor/lights', ':owner/:repo')}`,
          `gh api -X POST /${path}`,
          `gh api -X POST https://api.github.com/${path}`,
          `gh api -X POST ${path}/`,
          `gh api -X POST ${path}?per_page=1`,
        ]),
      )('lets an allowed write through: %s', (command) => { passes(command); });

      it('names the endpoint, the method and the allow list', () => {
        const said = on('gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true', 'feat/x');
        expect(said).toContain('repos/harbor/lights/actions/permissions');
        expect(said).toContain('PUT');
        expect(said).toContain("isn't on this hook's short allow list");
        expect(said).toContain('give Kevin the exact command');
      });

      it('keeps the allow list to the five POSTs, plus opening and merging a PR (Dec 18)', () => {
        expect(GH_API_WRITES).toEqual([
          { path: 'repos/OWNER/REPO/actions/runs/ID/rerun', method: 'POST' },
          { path: 'repos/OWNER/REPO/actions/runs/ID/rerun-failed-jobs', method: 'POST' },
          { path: 'repos/OWNER/REPO/actions/jobs/ID/rerun', method: 'POST' },
          { path: 'repos/OWNER/REPO/actions/runs/ID/cancel', method: 'POST' },
          { path: 'repos/OWNER/REPO/issues/ID/comments', method: 'POST' },
          {
            path: 'repos/OWNER/REPO/pulls',
            method: 'POST',
            fields: { required: { base: /^v2$/ }, others: ['title', 'body', 'head', 'draft'], files: ['title', 'body'], typed: { draft: ['true', 'false'] } },
            mainOnly: true,
          },
          {
            path: 'repos/OWNER/REPO/pulls/ID/merge',
            method: 'PUT',
            fields: { required: { merge_method: /^merge$/, sha: /^[0-9a-fA-F]{40}$/ }, others: ['commit_title', 'commit_message'], files: ['commit_title', 'commit_message'], typed: {} },
            mainOnly: true,
          },
        ]);
      });

      it.each(
        ['X-HTTP-Method-Override: DELETE', 'x-method-override:PUT', 'X-METHOD-OVERRIDE: PATCH', ' x-http-method-override : DELETE'].flatMap((header) => [
          `gh api -H "${header}" repos/harbor/lights/pulls`,
          `gh api -H"${header}" repos/harbor/lights/pulls`,
          `gh api "--header=${header}" repos/harbor/lights/pulls`,
          `gh api --header "${header}" repos/harbor/lights/pulls`,
          `gh api -iH "${header}" repos/harbor/lights/pulls`,
          `gh api -X POST repos/harbor/lights/issues/3/comments -f body=x -H "${header}"`,
          `gh api graphql -H "${header}" -f query='{ viewer { login } }'`,
        ]),
      )('refuses a method override header on any gh api call: %s', (command) => { refusedEverywhere(command); });

      it('refuses a header whose name can\'t be read before it runs', () => {
        expect(on('gh api -H "$H" repos/harbor/lights/pulls', 'feat/x', 'Bash')).toMatch(github);
      });

      it.each(["gh api -H 'Accept: application/vnd.github+json' repos/harbor/lights/pulls", "gh api -X POST repos/harbor/lights/issues/3/comments -f body=x -H 'Accept: application/json'"])(
        'lets an ordinary header through: %s',
        (command) => { passes(command); },
      );

      it.each([
        'gh api --hostname example.invalid -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'gh api --hostname=example.invalid -X POST repos/harbor/lights/actions/runs/123/cancel',
        'gh api -X POST repos/harbor/lights/actions/runs/123/rerun --hostname github.example.invalid',
        'gh api --hostname github.com --hostname example.invalid -X POST repos/harbor/lights/actions/runs/123/rerun',
      ])('refuses a write to a host other than github.com: %s', (command) => { refusedEverywhere(command); });

      it.each([
        'gh api --hostname github.com -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'gh api --hostname=GitHub.com -X POST repos/harbor/lights/actions/runs/123/cancel',
        'gh api --hostname example.invalid repos/harbor/lights/pulls',
      ])('lets github.com\'s writes and any host\'s reads through: %s', (command) => { passes(command); });

      it.each([
        "gh api -X POST 'repos/harbor/lights/issues/3/comments#x' -f body=x",
        "gh api -X POST 'repos/harbor/lights/actions/runs/123/rerun?a=1#/../../merges'",
        "gh api -X POST 'https://api.github.com/repos/harbor/lights/actions/runs/123/cancel#'",
      ])('refuses an allowed write whose endpoint has a fragment: %s', (command) => { refusedEverywhere(command); });

      it.each([
        "sh -c 'gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true'",
        "bash -c 'gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true'",
        'env X=1 gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'X=1 gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        '"gh" "api" -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'gh api \\\n  -X PUT repos/harbor/lights/actions/permissions \\\n  -F enabled=true',
        'cat test-results/b.json | gh api repos/harbor/lights/labels --input -',
      ])('refuses a write through a wrapper in Bash: %s', (command) => {
        expect(on(command, 'feat/x', 'Bash')).toMatch(github);
      });

      it.each([
        'gh.exe api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'GH api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'GH.EXE api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'C:/tools/gh.exe api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'cat test-results/b.json | gh api -X POST repos/harbor/lights/labels --input -',
      ])('refuses a write through another spelling of gh: %s', (command) => { refusedEverywhere(command); });

      // T6, the break-it review: a method that is another option's value, Bash's $'...' escapes, an option before api, GH_HOST.
      it.each([
        ...['--template', '--preview', '--jq', '--input', '--cache', '--hostname'].map(
          (option) => `gh api repos/harbor/lights/labels -f name=x ${option} --method=GET`,
        ),
        'gh api repos/harbor/lights/labels -f name=x --template -XGET',
        'gh -i repos/harbor/lights/labels api -f name=x',
        'gh --preview x api repos/harbor/lights/labels -f name=x',
        'gh --paginate repos/harbor/lights/labels api -f name=x',
        'gh --silent repos/harbor/lights/labels api -f name=x',
        'gh --verbose repos/harbor/lights/labels api -f name=x',
        'gh -i repos/harbor/lights/labels api -X PUT',
      ])('refuses a write gh reads differently (T6): %s', (command) => { refusedEverywhere(command); });

      it.each([
        "gh api -X POST $'repos/harbor\\x2flights\\x2flabels\\x3f/q/issues/3/comments' -f name=x",
        "gh api -X POST $'repos/harbor/lights/labels\\x3f/issues/3/comments' -f name=x",
        "gh api graphql -f query=$'\\x6dutation { addStar(input: {}) { clientMutationId } }'",
        "gh api graphql -f query=$'\\155utation { addStar(input: {}) { clientMutationId } }'",
        "git push origin $'--forc\\x65'",
        'GH_HOST=example.invalid gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'env GH_HOST=example.invalid gh api -X POST repos/harbor/lights/actions/runs/123/cancel',
        'export GH_HOST=example.invalid; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'export GH_HOST=$H; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
      ])('refuses in Bash (T6): %s', (command) => {
        expect(on(command, 'feat/x', 'Bash')).toMatch(github);
      });

      it.each([
        "$env:GH_HOST='example.invalid'; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x",
        "$env:GH_HOST = 'example.invalid'; gh api -X POST repos/harbor/lights/actions/runs/123/rerun",
        'gh api graphql -f "query=`u{6d}utation { addStar(input: {}) { clientMutationId } }"',
      ])('refuses in PowerShell (T6): %s', (command) => {
        expect(on(command, 'feat/x', 'PowerShell')).toMatch(github);
      });

      it.each([
        "gh api repos/x/y/pulls --template '{{.}}'",
        'gh api -i repos/x/y/pulls',
        'gh api rate_limit --jq .rate',
        'gh -i rate_limit api',
        'gh api repos/harbor/lights/pulls --template --method=GET',
        'GH_HOST=github.com gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'GH_HOST=example.invalid gh api repos/harbor/lights/pulls',
      ])('lets an everyday call through (T6): %s', (command) => { passes(command); });

      it.each(["gh api -X POST $'repos/harbor/lights/issues/3/comments' -f body=$'line one\\nline two'", "export GH_HOST='github.com'; gh api -X POST repos/harbor/lights/actions/runs/123/cancel"])(
        'lets an allowed write through in Bash (T6): %s',
        (command) => { expect(on(command, 'feat/x', 'Bash')).toBeNull(); },
      );

      // T7, round 2: `-t=` takes `=` as its value, never the next word; `X+=1` and `X[0]=1` before a command; every GH_HOST.
      it.each([
        ...['-t=', '-p=', '-q=', '-H='].map((option) => `gh api ${option} --method=PUT repos/harbor/lights/pulls/3/merge`),
        'gh api -t= -X PUT repos/harbor/lights/pulls/3/merge',
        'gh api -q= -X PUT repos/harbor/lights/actions/workflows/7/disable',
        'gh api -X= repos/harbor/lights/pulls',
        'gh api repos/harbor/lights/labels --jq -XPUT',
      ])('refuses a write a short option\'s value hid (T7): %s', (command) => { refusedEverywhere(command); });

      it.each([
        'X+=1 gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'X[0]=1 gh api -X PUT repos/harbor/lights/actions/permissions -F enabled=true',
        'X+=1 git push --force origin v2',
        'X[0]+=1 git push --force origin v2',
        'GH_HOST+=example.invalid gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'GH_HOST+=github.com gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'GH_HOST=github.com GH_HOST=example.invalid gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'env GH_HOST=github.com GH_HOST=example.invalid gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'export GH_HOST=github.com GH_HOST=example.invalid; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
        'export GH_HOST+=example.invalid; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x',
      ])('refuses in Bash (T7): %s', (command) => {
        expect(on(command, 'feat/x', 'Bash')).toMatch(github);
      });

      it.each([
        "$env:GH_HOST+='example.invalid'; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x",
        "$env:GH_HOST += 'example.invalid'; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x",
        "$env:GH_HOST='github.com'; $env:GH_HOST='example.invalid'; gh api -X POST repos/harbor/lights/issues/3/comments -f body=x",
      ])('refuses in PowerShell (T7): %s', (command) => {
        expect(on(command, 'feat/x', 'PowerShell')).toMatch(github);
      });

      it.each(['gh api -t= rate_limit', 'gh api -q=.rate rate_limit', 'gh api -X=GET repos/harbor/lights/pulls'])(
        'lets an everyday call through (T7): %s',
        (command) => { passes(command); },
      );

      it.each(['X+=1 ls', 'PATH+=:/opt/bin git status', 'GH_HOST=github.com GH_HOST=github.com gh api -X POST repos/harbor/lights/actions/runs/123/cancel'])(
        'lets an assignment before an everyday command through in Bash (T7): %s',
        (command) => { expect(on(command, 'feat/x', 'Bash')).toBeNull(); },
      );

      it.each(['X+=1 rm -rf ../x', 'X[0]=1 rm -rf ../x', 'X[1]+=a rm -rf ../x'])('refuses a delete behind an assignment (T7): %s', (command) => {
        expect(call(command)).toMatch(/^Refused by scripts\/hooks\/deletes\.ts: .*rm/);
      });

      it('lets a gh call whose subcommand is not api through when a value says api', () => {
        passes('gh pr comment 5 --body api');
      });
    });

    describe('gh api writes (Kevin, Dec 18): opening a PR against v2 and merging one at a full sha, main session only', () => {
      const SHA = '0123456789abcdef0123456789abcdef01234567';
      const OPEN = 'repos/harbor/lights/pulls';
      const MERGE = 'repos/harbor/lights/pulls/7/merge';
      const OPENS = `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -f title=x`;
      const MERGES = `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA}`;
      // Third round (Dec 19): opening or merging runs in Bash only; PowerShell is refused, whatever the call.
      const bashOnly = 'opening or merging a PR through gh api runs in Bash only';
      const passesInBash = (command: string): void => {
        expect(on(command, 'feat/x', 'Bash'), 'Bash').toBeNull();
        expect(on(command, 'feat/x', 'PowerShell'), 'PowerShell').toContain(bashOnly);
      };

      it.each([
        `gh api ${OPEN} -f base=v2 -f head=feat/x -f title=x`,
        OPENS,
        `gh api --method POST ${OPEN} -f base=v2 -f head=feat/x`,
        `gh api --method=post ${OPEN} -f base=v2`,
        `gh api -X POST ${OPEN.replace('harbor/lights', ':owner/:repo')} -f base=v2 -f head=feat/x -f title=x`,
        `gh api -X POST /${OPEN} -f base=v2 -f head=feat/x`,
        `gh api -X POST https://api.github.com/${OPEN} -f base=v2`,
        `gh api -X POST ${OPEN}/ -f base=v2`,
        `gh api -X POST ${OPEN} --raw-field base=v2 --raw-field head=feat/x`,
        `gh api -X POST ${OPEN} --raw-field=base=v2 -fhead=feat/x`,
        `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -F title=@test-results/title.txt -F body=@test-results/pr.md`,
        `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -f 'title=Harbor Lights' -f 'body=Two lines, plain'`,
        `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -F draft=true`,
        `gh api -X POST ${OPEN} -f base=v2 -F draft=false --field body=@test-results/pr.md`,
        `gh api -X POST ${OPEN} -f base=v2 -H 'Accept: application/vnd.github+json'`,
        MERGES,
        `gh api --method PUT ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api --method=PUT ${MERGE} --raw-field merge_method=merge --raw-field sha=${SHA.toUpperCase()}`,
        `gh api -X PUT ${MERGE.replace('harbor/lights', ':owner/:repo')} -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT /${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} -f commit_title='Merge 7' -F commit_message=@test-results/m.txt`,
        `gh api -X PUT ${MERGE} -f sha=${SHA} -f merge_method=merge -F commit_title=@test-results/t.txt`,
      ])('lets it through from the main session: %s', (command) => { passesInBash(command); });

      // Second break-it review (Dec 18): opening or merging runs alone on its line, even after a cd to the root.
      it('refuses opening a PR after a cd to the repo\'s root, as not alone on its line', () => {
        const command = `cd C:/Users/robin/harbor-lights; gh api -X POST ${OPEN} -f base=v2 -F body=@test-results/pr.md`;
        expect(on(command, 'feat/x', 'Bash'), 'Bash').toContain('opening or merging a PR through gh api runs alone on its line: it holds ";"');
        expect(on(command, 'feat/x', 'PowerShell'), 'PowerShell').toContain(bashOnly);
      });

      // PowerShell reads an unquoted `{` as a script block, so gh's `{owner}/{repo}` unquoted is Bash's form.
      it.each([
        'gh api repos/{owner}/{repo}/pulls -f base=v2 -f head=feat/x -f title=x -F body=@test-results/pr.md',
        'gh api -X POST repos/{owner}/{repo}/pulls -f base=v2 -f head=feat/x',
        `gh api -X PUT repos/{owner}/{repo}/pulls/7/merge -f merge_method=merge -f sha=${SHA}`,
      ])('lets Kevin\'s own spelling through in Bash: %s', (command) => {
        expect(on(command, 'feat/x', 'Bash')).toBeNull();
      });

      it.each(["gh api -X POST 'repos/{owner}/{repo}/pulls' -f base=v2", `gh api -X PUT 'repos/{owner}/{repo}/pulls/7/merge' -f merge_method=merge -f sha=${SHA}`])(
        'lets the quoted placeholders through: %s',
        (command) => { passesInBash(command); },
      );

      it.each([
        `${OPENS} -F body=@-`,
        `${OPENS} -F body=@/tmp/x`,
        `${OPENS} -F body=@C:/x`,
        `${OPENS} -F body=@C:x`,
        `${OPENS} -F body=@~/x`,
        `${OPENS} -F body=@private/x.md`,
        `${OPENS} -F body=@.env`,
        `${OPENS} -F body=@docs/x.md`,
        `${OPENS} -F body=@.claude/settings.local.json`,
        `${OPENS} -F body=@./test-results/pr.md`,
        `${OPENS} -F body=@test-results/../private/x.md`,
        `${OPENS} -F 'body=@test-results\\..\\private\\x.md'`,
        `${OPENS} -F body=@test-results/a/../../.env`,
        `${OPENS} -F body=@`,
        `gh api -X POST ${OPEN} -f base=v2 -F title=@private/x.md`,
        `gh api -X POST ${OPEN} -f base=v2 -F body=@test-results/pr.md -F body=@private/x.md`,
        `gh api -X POST ${OPEN} -f base=v2 -F head=@test-results/h.txt`,
        `${MERGES} -F commit_message=@private/x.md`,
        `${MERGES} -F commit_title=@-`,
        `${MERGES} -F commit_message=@test-results/../.env`,
        `cd docs; ${OPENS} -F body=@test-results/pr.md`,
        `cd test-results; ${OPENS} -F body=@test-results/pr.md`,
        `cd ..; ${OPENS} -F body=@test-results/pr.md`,
        `cd C:/Users/robin/elsewhere; ${OPENS} -F body=@test-results/pr.md`,
        `cd docs; ${MERGES} -F commit_message=@test-results/m.txt`,
      ])('refuses a title or body file from anywhere but test-results/ at the repo\'s root: %s', (command) => { refusedEverywhere(command); });

      it.each([
        `${OPENS} -F body=@$F`,
        `${OPENS} -F body=@test-results/$F`,
        `${OPENS} -F "body=@$(echo test-results/pr.md)"`,
        `${OPENS} -F body=@\`echo test-results/pr.md\``,
        `pushd -1; ${OPENS} -F body=@test-results/pr.md`,
        `cd "$D"; ${OPENS} -F body=@test-results/pr.md`,
        `env -C docs ${OPENS} -F body=@test-results/pr.md`,
      ])('refuses a title or body file whose path or folder the shell fills in, in Bash: %s', (command) => {
        expect(on(command, 'feat/x', 'Bash')).toMatch(github);
      });

      it.each([`${OPENS} -F body=@$env:F`, `${OPENS} -F "body=@$($env:F)"`, `cd $env:D; ${OPENS} -F body=@test-results/pr.md`])(
        'refuses a title or body file whose path or folder the shell fills in, in PowerShell: %s',
        (command) => { expect(on(command, 'feat/x', 'PowerShell')).toMatch(github); },
      );

      it('refuses a title or body file when the call starts outside the repo\'s root', () => {
        const from = (cwd: string): string | null =>
          check({ tool: 'Bash', command: `${OPENS} -F body=@test-results/pr.md`, subagent: false, cwd, projectDir: REPO, exists: () => false });
        expect(from(`${REPO}/docs`)).toMatch(github);
        expect(from(REPO)).toBeNull();
      });

      it.each([
        `gh api -X POST ${OPEN} -f head=feat/x -f title=x`,
        `gh api ${OPEN} -f head=feat/x`,
        `gh api -X POST ${OPEN} -f base=main -f head=feat/x`,
        `gh api -X POST ${OPEN} -f base=V2`,
        `gh api -X POST ${OPEN} -f base=v2x`,
        `gh api -X POST ${OPEN} -f 'base=v2 '`,
        `gh api -X POST ${OPEN} -f base=refs/heads/v2`,
        `gh api -X POST ${OPEN} -f base=v2 -f base=v2`,
        `gh api -X POST ${OPEN} -f base=v2 -f base=main`,
        `gh api -X POST ${OPEN} -f base=v2 --raw-field base=main`,
        `gh api -X POST ${OPEN} -F base=@test-results/base.txt`,
        `gh api -X POST ${OPEN} -F base=v2`,
        `gh api -X POST ${OPEN} --field base=v2`,
        `gh api -X POST ${OPEN} -f base`,
        `gh api -X POST ${OPEN} -f base=v2 --input test-results/pr.json`,
        `gh api -X POST ${OPEN} -f base=v2 --input=test-results/pr.json`,
        `gh api -X POST ${OPEN} --input test-results/pr.json`,
        `gh api -X PATCH ${OPEN} -f base=v2`,
        `gh api -X PUT ${OPEN} -f base=v2`,
        `gh api -X POST -X GET ${OPEN} -f base=v2`,
        `gh api -X POST repos/harbor/lights/pulls/7 -f base=v2`,
        `gh api -X PATCH repos/harbor/lights/pulls/7 -f base=main`,
        `gh api -X POST '${OPEN}?base=main' -f base=v2`,
        `gh api -X POST '${OPEN}?base=v2' -f head=feat/x`,
        `gh api -X POST ${OPEN} -f base=v2 -f maintainer_can_modify=true`,
        `gh api -X POST ${OPEN} -f base=v2 -f head_repo=harbor/lights`,
        `gh api -X POST ${OPEN} -f base=v2 -F issue=3`,
        `gh api -X POST ${OPEN} -f base=v2 -f 'base[ref]=main'`,
        `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -f head=feat/y`,
        `gh api -X POST ${OPEN} -f base=v2 -F title=hello`,
        `gh api -X POST ${OPEN} -f base=v2 -F draft=1`,
        `gh api -X POST ${OPEN} -f base=v2 -F draft=@test-results/d.txt`,
        `gh api -X POST ${OPEN} -f base=v2 -f title='50% done'`,
        `gh api -X POST ${OPEN} -f base=v2 --jq -XPUT`,
        `gh api -X POST ${OPEN} -f base=v2 -H 'X-HTTP-Method-Override: PATCH'`,
        `gh api --hostname example.invalid -X POST ${OPEN} -f base=v2`,
        `gh api -X POST '${OPEN}#x' -f base=v2`,
        `gh api -X POST ${OPEN} repos/harbor/lights/issues -f base=v2`,
        `gh api -X POST repos/harbor/lights/pulls/7/comments -f base=v2`,
      ])('refuses opening a PR the hook can\'t read as one against v2: %s', (command) => { refusedEverywhere(command); });

      it.each([
        `gh api -X POST ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PATCH ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT -X POST ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA.slice(0, 7)}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA}0`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA.slice(0, 39)}g`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=HEAD`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -F sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=squash -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=rebase -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f merge_method=squash -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -F merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} --input test-results/m.json`,
        `gh api -X PUT ${MERGE} --input test-results/m.json`,
        `gh api -X PUT '${MERGE}?merge_method=squash' -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} -f delete_branch=true`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} -F commit_title=x`,
        `gh api -X PUT repos/harbor/lights/pulls/7/update-branch -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT repos/harbor/lights/pulls/7/update-branch -f expected_head_sha=${SHA}`,
        `gh api -X POST repos/harbor/lights/pulls/7/requested_reviewers -f reviewers=x`,
        `gh api -X PUT repos/harbor/lights/pulls/7/requested_reviewers -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT repos/harbor/lights/pulls/abc/merge -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT repos/harbor/lights/pulls/7/merge/x -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} -H 'X-HTTP-Method-Override: POST'`,
        `gh api --hostname example.invalid -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT '${MERGE}#x' -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} --template -XPOST`,
        `gh api -X PUT repos/harbor/lights/rulesets/7 -f merge_method=merge -f sha=${SHA}`,
      ])('refuses merging a PR the hook can\'t read as a merge commit at a full sha: %s', (command) => { refusedEverywhere(command); });

      it.each([
        `gh api -X POST ${OPEN} -f base=$B`,
        `gh api -X POST ${OPEN} -f "base=$B"`,
        `gh api -X POST ${OPEN} -f base=v$X`,
        `gh api -X POST ${OPEN} -f base=$(echo v2)`,
        `gh api -X POST ${OPEN} -f base=v2 -f "title=$(cat private/x.md)"`,
        `gh api -X POST ${OPEN} -f base=v2 -f body="$BODY"`,
        `gh api -X POST ${OPEN} -f base=v2 -f "$F=main"`,
        `gh api -X $M ${OPEN} -f base=v2`,
        `GH_HOST=example.invalid gh api -X POST ${OPEN} -f base=v2`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=$SHA`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=$(git rev-parse HEAD)`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f "sha=\`git rev-parse HEAD\`"`,
        `gh api -X PUT ${MERGE} -f merge_method=$M -f sha=${SHA}`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA} -f commit_message="$(cat .env)"`,
        `gh api -X $M ${MERGE} -f merge_method=merge -f sha=${SHA}`,
        `GH_HOST=example.invalid gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA}`,
      ])('refuses a field, method or host the shell fills in, in Bash: %s', (command) => {
        expect(on(command, 'feat/x', 'Bash')).toMatch(github);
      });

      it.each([
        `gh api -X POST ${OPEN} -f base=$env:B`,
        `gh api -X POST ${OPEN} -f "base=$env:B"`,
        `gh api -X POST ${OPEN} -f base=v2 -f "body=$(Get-Content private/x.md)"`,
        `gh api -X POST ${OPEN} -f base=v2,main`,
        `gh api -X POST ${OPEN} -f base=(echo v2)`,
        `gh api -X PUT ${MERGE} -f merge_method=merge -f sha=$env:SHA`,
        `gh api -X PUT ${MERGE} -f merge_method=merge,squash -f sha=${SHA}`,
        `$env:GH_HOST='example.invalid'; gh api -X PUT ${MERGE} -f merge_method=merge -f sha=${SHA}`,
      ])('refuses a field, a split or a host PowerShell fills in: %s', (command) => {
        expect(on(command, 'feat/x', 'PowerShell')).toMatch(github);
      });

      it.each([OPENS, MERGES, `${OPENS} -F body=@test-results/pr.md`])('refuses both from a subagent, by this hook too: %s', (command) => {
        for (const tool of ['Bash', 'PowerShell'] as const) {
          expect(on(command, 'feat/x', tool, true), tool).toMatch(/from a subagent: only the main session opens or merges a PR/);
        }
      });

      it('names the rule that refused it', () => {
        expect(on(`gh api -X POST ${OPEN} -f base=main`, 'feat/x')).toContain('base must be v2');
        expect(on(`gh api -X PUT ${MERGE} -f merge_method=merge`, 'feat/x')).toContain('no sha field the hook can read');
        expect(on(`gh api -X PUT ${MERGE} -f merge_method=merge -f sha=abc`, 'feat/x')).toContain('a full commit id (40 hex digits)');
        expect(on(`gh api -X PUT ${MERGE} -f merge_method=squash -f sha=${SHA}`, 'feat/x')).toContain('merge_method must be merge');
        expect(on(`${OPENS} -F body=@private/x.md`, 'feat/x')).toContain('a path outside test-results/');
        expect(on(`${OPENS} -F body=@-`, 'feat/x')).toContain('standard input');
        expect(on(`${OPENS} -f issue=3`, 'feat/x')).toContain('"issue", which isn\'t one this write may carry');
        expect(on(`${OPENS} -f base=v2`, 'feat/x')).toContain('"base" twice');
        expect(on(`${OPENS} --input test-results/pr.json`, 'feat/x')).toContain('--input');
        expect(on(`gh api -X POST '${OPEN}?base=main' -f base=v2`, 'feat/x')).toContain('query string');
        expect(on(`cd docs; ${OPENS} -F body=@test-results/pr.md`, 'feat/x')).toContain('other than the repo\'s root');
        expect(on(`gh api -X POST ${MERGE} -f merge_method=merge -f sha=${SHA}`, 'feat/x')).toContain("isn't on this hook's short allow list");
        expect(on(MERGES, 'feat/x')).toBeNull();
      });

      it('leaves gh pr merge to its own rules', () => {
        passes('gh pr merge 7 --merge');
        refusedEverywhere('gh pr merge 7 --admin');
        refusedEverywhere('gh pr merge 7 --merge -d');
      });

      describe('break-it review (Dec 18): words the hook never read', () => {
        const BODY = '-F body=@test-results/pr.md';
        const both = (command: string, tool: Tool): string | null => on(command, 'feat/x', tool);

        // 1. Option values ghApiParts skips: Bash's splitting, brace expansion and PowerShell arrays make them flags.
        it.each([
          `J='. -Fbody=@.env'; ${OPENS} --jq $J`,
          `${OPENS} --jq {.,-Fbody=@.env}`,
          `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x --cache {1s,--input=test-results/p.json}`,
          `${MERGES} --template {x,--input=test-results/m.json}`,
          `A='x -Fbody=@.env'; gh api -X POST ${OPEN} -f base=v2 -H Accept:$A`,
          `${OPENS} -f body={a,-Fx=@.env}`,
          `${OPENS} -f body=what?`,
          `${OPENS} -f body=x*`,
          `${OPENS} -H Accept:[ab]`,
        ])('refuses an option value or word Bash splits, expands or globs: %s', (command) => {
          expect(both(command, 'Bash')).toMatch(github);
        });

        it('refuses a PowerShell array handed to --jq', () => {
          expect(both(`$J = '.', '-Fbody=@.env'; gh api -X POST ${OPEN} -f base=v2 -f head=feat/x --jq $J`, 'PowerShell')).toMatch(github);
        });

        it.each([
          `${OPENS} --jq .number`,
          `${OPENS} --jq=.number`,
          `${OPENS} -q .number`,
          `${OPENS} -q.number`,
          `${OPENS} -q=.number`,
          `${OPENS} -iq .number`,
          `${OPENS} --template x`,
          `${OPENS} --template=x`,
          `${OPENS} -t x`,
          `${OPENS} -tx`,
          `${OPENS} --preview nebula`,
          `${OPENS} -p nebula`,
          `${OPENS} -pnebula`,
          `${OPENS} --cache 1h`,
          `${OPENS} --cache=1h`,
          `${MERGES} --jq .sha`,
          `${MERGES} -q .sha`,
          `${MERGES} -t x`,
          `${MERGES} --preview=nebula`,
          `${MERGES} --cache=1h`,
        ])('refuses an output option on opening or merging, in every spelling: %s', (command) => { refusedEverywhere(command); });

        it('names the output and unreadable-word rules', () => {
          expect(both(`${OPENS} --jq .number`, 'Bash')).toContain("--jq, an option whose value the hook doesn't read");
          expect(both(`${OPENS} -H Accept:$A`, 'Bash')).toContain("a word that can't be read before it runs");
          expect(both(`${OPENS} -f body=x*`, 'Bash')).toContain('a word Bash may expand to file names');
        });

        // Second break-it review (Dec 18): every word plain, quoted or not.
        it.each([`${OPENS} -f 'body=what? *[x]'`, `${OPENS} -f "body=what?"`])('refuses a quoted glob character in Bash: %s', (command) => {
          expect(both(command, 'Bash')).toMatch(github);
          expect(both(command, 'Bash')).toContain('which a shell or gh may read as more than its text');
        });

        // 2. Arguments xargs adds.
        it.each([
          `echo -Fbody=@.env | xargs ${OPENS}`,
          `echo .env | xargs -I test-results/pr.md gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -F body=@test-results/pr.md`,
          `echo --input=test-results/m.json | xargs ${MERGES}`,
        ])('refuses opening or merging run by xargs: %s', (command) => { refusedEverywhere(command); });

        it('names the xargs rule', () => {
          expect(both(`echo -Fbody=@.env | xargs ${OPENS}`, 'Bash')).toContain('through xargs or find -exec');
        });

        // 3. PowerShell's stop-parsing and Windows re-splitting.
        it('refuses PowerShell\'s --% on opening a PR', () => {
          const command = `gh api --% -X POST ${OPEN} -f title=T\`" -f base=v2 -f draft=\`" -f 'body=B -f base=main -f head=feat/x -f body=Z'`;
          expect(both(command, 'PowerShell')).toMatch(github);
          expect(both(command, 'PowerShell')).toContain('"--%"');
        });

        it('refuses --% on any gh call', () => {
          refusedEverywhere('gh pr list --% x');
          expect(both('gh pr list --% x', 'PowerShell')).toContain('"--%"');
        });

        it('refuses a field value holding a double quote', () => {
          const command = `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -f 'body=x" -f base=main -f "z=y'`;
          refusedEverywhere(command);
          expect(both(command, 'PowerShell')).toContain('a value with a double quote');
        });

        it('refuses opening or merging under cmd', () => {
          expect(both(`cmd /c ${OPENS}`, 'Bash')).toMatch(github);
          expect(both(`cmd /c ${OPENS}`, 'Bash')).toContain('under cmd');
          expect(both(`cmd /c ${MERGES}`, 'Bash')).toMatch(github);
        });

        // 4. The folder a title or body file is read from.
        it.each([
          `sudo -D docs ${OPENS} ${BODY}`,
          `sudo -Ddocs ${OPENS} ${BODY}`,
          `sudo --chdir=docs ${OPENS} ${BODY}`,
          `sudo --chdir docs ${OPENS} ${BODY}`,
          `find private -name x -execdir ${OPENS} ${BODY} \\;`,
          `find private -name x -okdir ${OPENS} ${BODY} \\;`,
          `f() { cd docs; }; f; ${OPENS} ${BODY}`,
          `f () { :; }; ${OPENS} ${BODY}`,
          `function f { cd docs; }; f; ${OPENS} ${BODY}`,
          `(cd docs; ${OPENS} ${BODY})`,
          `$(cd docs; ${OPENS} ${BODY})`,
          `pushd docs; ${OPENS} ${BODY}`,
          `{ cd docs; }; ${OPENS} ${BODY}`,
          `if true; then cd docs; fi; ${OPENS} ${BODY}`,
          `sudo -D docs ${MERGES} -F commit_message=@test-results/m.txt`,
        ])('refuses a title or body file when the folder gh runs in isn\'t known, in Bash: %s', (command) => {
          expect(both(command, 'Bash')).toMatch(github);
        });

        it.each([
          `Start-Process gh -ArgumentList 'api -X POST ${OPEN} -f base=v2 ${BODY}' -WorkingDirectory docs`,
          `function f { cd docs }; f; ${OPENS} ${BODY}`,
          `filter f { cd docs }; f; ${OPENS} ${BODY}`,
        ])('refuses a title or body file when the folder gh runs in isn\'t known, in PowerShell: %s', (command) => {
          expect(both(command, 'PowerShell')).toMatch(github);
        });

        it('names the folder rule after a function or sudo -D', () => {
          expect(both(`f() { cd docs; }; f; ${OPENS} ${BODY}`, 'Bash')).toContain('other than the repo\'s root');
          expect(both(`sudo -D docs ${OPENS} ${BODY}`, 'Bash')).toContain('other than the repo\'s root');
        });

        it('refuses opening a PR after a function is defined, as not alone on its line', () => {
          expect(both(`f() { :; }; ${OPENS}`, 'Bash')).toContain('opening or merging a PR through gh api runs alone on its line: it holds "("');
        });

        // 5. Inherited names.
        it.each([
          `${OPENS} -f constructor=x`,
          `${OPENS} -f toString=x`,
          `${OPENS} -f __proto__=x`,
          `${OPENS} -F constructor=@test-results/x`,
          `${MERGES} -f constructor=x`,
          `${MERGES} -f toString=x`,
          `${MERGES} -f __proto__=x`,
          `${MERGES} -F constructor=@test-results/x`,
        ])('refuses a field name every object inherits, as one this write may not carry: %s', (command) => {
          for (const tool of ['Bash', 'PowerShell'] as const) expect(both(command, tool), tool).toContain("which isn't one this write may carry");
        });
      });

      describe('second break-it review (Dec 18): opening or merging stands alone, plain, with gh api\'s known options', () => {
        const alone = 'runs alone on its line';
        const KEVIN_OPEN = "gh api -X POST repos/{owner}/{repo}/pulls -f base=v2 -f head=feat/x -f 'title=Backups: the conversion' -F body=@test-results/pr.md";
        const KEVIN_MERGE = `gh api -X PUT repos/{owner}/{repo}/pulls/7/merge -f merge_method=merge -f sha=${SHA}`;

        // Rule 1: the raw text is one simple command, `gh api ...`, and nothing else.
        it.each([
          `${OPENS} >| test-results/o.json -F base=main`,
          `${OPENS} >&test-results/o.json -F base=main`,
          `gh api -X POST ${OPEN} -f base=v2 -f head=feat/x -f title=x<(:) -F base=main`,
          `${MERGES} -f commit_title=x<(:) -F merge_method=squash`,
          `${OPENS}\r-F base=main`,
          `X=1 ${OPENS}`,
          `stdbuf -oL ${OPENS}`,
          `stdbuf -oL ${MERGES}`,
          `cd test-results; ${OPENS}`,
          `${OPENS} && echo ok`,
          `${OPENS} | cat`,
          `${MERGES} | cat`,
        ])('refuses opening or merging with anything else on the line: %s', (command) => {
          refusedEverywhere(command);
          expect(on(command, 'feat/x', 'Bash')).toContain(alone);
        });

        // Rule 2: the hook input's own cwd is where gh reads a title or body file.
        it('reads a title or body file only when the hook\'s cwd is the repo\'s root', () => {
          const from = (cwd: string, tool: Tool): string | null =>
            check({ tool, command: KEVIN_OPEN.replace('repos/{owner}/{repo}/pulls', OPEN), subagent: false, cwd, projectDir: REPO, exists: () => false });
          for (const tool of ['Bash', 'PowerShell'] as const) {
            expect(from(`${REPO}/docs`, tool), tool).toMatch(github);
            expect(from('C:/Users/robin/elsewhere', tool), tool).toMatch(github);
          }
          expect(from(REPO, 'Bash'), 'Bash').toBeNull();
          expect(from(REPO, 'PowerShell'), 'PowerShell').toContain(bashOnly);
        });

        // Rule 3: every word plain, quoted or not.
        it('refuses PowerShell splatting', () => {
          expect(on(`$p = 'a: b','-F','base=main'; ${OPENS} -H @p`, 'feat/x', 'PowerShell')).toMatch(github);
          expect(on(`${OPENS} -H @p`, 'feat/x', 'PowerShell')).toMatch(github);
          expect(on(`${OPENS} -H @p`, 'feat/x', 'Bash')).toContain(alone);
        });

        it.each([
          `${OPENS} -H {Accept: a} -F base=main`,
          `${OPENS} -H 'Accept: x" -F base=main -f "z=y'`,
          `gh api -X POST ${OPEN} -f base=v2 -f 'title=a b\\' -f 'body=x -F base=main -f z=y'`,
          `${OPENS} "-"*`,
          `${OPENS} -f 'body=what? *[x]'`,
          `${OPENS} -f 'body=50 {x}'`,
          `${OPENS} -f 'body=a@b'`,
          `${OPENS} -F 'body=@test-results/a@b.md'`,
          `${MERGES} -f 'commit_title=a\\'`,
          `${MERGES} -f 'commit_message=x?'`,
        ])('refuses a word that isn\'t plain text, quoted or not: %s', (command) => { refusedEverywhere(command); });

        it.each([
          `${OPENS} -f 'body=a\u2019 -f base=main'`,
          `${OPENS} -f 'body=a\nb'`,
          `${OPENS}\u00a0-f body=x`,
          `${OPENS} #-f body=x`,
        ])('refuses a curly quote, a line break, an odd space or a comment: %j', (command) => { refusedEverywhere(command); });

        // Rule 4: only gh api's known options.
        it.each([
          `${OPENS} --paginate`,
          `${OPENS} --input test-results/pr.json`,
          `${OPENS} --jq .`,
          `${OPENS} -p x`,
          `${OPENS} --slurp`,
          `${OPENS} --silent=x`,
          `${OPENS} -iX POST`,
          `${MERGES} --paginate`,
          `${MERGES} -- x`,
        ])('refuses an option gh api\'s known few don\'t include: %s', (command) => { refusedEverywhere(command); });

        it.each([
          `${OPENS} --silent`,
          `${OPENS} -i`,
          `${OPENS} --include`,
          `${OPENS} --verbose`,
          `${OPENS} --hostname github.com`,
          `${OPENS} -H 'Accept: application/vnd.github+json'`,
          `${MERGES} --header 'Accept: application/vnd.github+json'`,
        ])('lets the known options through: %s', (command) => { passesInBash(command); });

        it('lets Kevin\'s two calls through from the repo\'s root, in both shells', () => {
          for (const command of [KEVIN_OPEN, KEVIN_MERGE]) expect(on(command, 'feat/x', 'Bash'), command).toBeNull();
          // PowerShell reads an unquoted `{` as a script block (the reader refuses it, as before): there the placeholders are quoted.
          // Third round (Dec 19): and PowerShell is refused, Bash only.
          passesInBash(KEVIN_OPEN.replace('repos/{owner}/{repo}/pulls', "'repos/{owner}/{repo}/pulls'"));
          passesInBash(KEVIN_MERGE.replace('repos/{owner}/{repo}/pulls/7/merge', "'repos/{owner}/{repo}/pulls/7/merge'"));
        });

        it('keeps a read of the same endpoints as it was', () => {
          passes("gh api repos/{owner}/{repo}/pulls --jq '.[].number'".replace('repos/{owner}/{repo}/pulls', OPEN));
          expect(on(`stdbuf -oL gh api ${OPEN} --jq .`, 'feat/x', 'Bash')).toBeNull();
          expect(on(`gh api -X GET ${MERGE} | cat`, 'feat/x', 'Bash')).toBeNull();
        });

        it('names the rule', () => {
          expect(on(`stdbuf -oL ${OPENS}`, 'feat/x', 'Bash')).toContain('opening or merging a PR through gh api runs alone on its line: it must start "gh api"');
          expect(on(`${OPENS} --paginate`, 'feat/x', 'Bash')).toContain('"--paginate" isn\'t one of the options it may carry');
          expect(on(`${OPENS} -f 'body=x?'`, 'feat/x', 'Bash')).toContain('holds "?"');
        });
      });

      describe('third round (Dec 19): Bash only, ASCII only, quotes that end a word, the raw text read through quotes', () => {
        // Item 1: PowerShell splits words where the hook can't follow, and this project's sessions don't run it.
        it.each([OPENS, MERGES, `${OPENS} -F body=@test-results/pr.md`, `gh api -X POST '${OPEN}' -f base=v2`])(
          'refuses opening or merging in PowerShell, Bash only: %s',
          (command) => {
            expect(on(command, 'feat/x', 'PowerShell')).toContain(bashOnly);
            expect(on(command, 'feat/x', 'Bash')).toBeNull();
          },
        );

        it.each([
          `${OPENS} -f 'title=x'-fbase=main`,
          `${OPENS} -f body=a\u200b-fbase=main`,
          `${OPENS} -f body=a\u0085-fbase=main`,
          `& gh api -X PUT ${MERGE} -f merge_method=squash`,
          `pwsh -c 'gh api -X PUT ${MERGE} -f merge_method=squash'`,
        ])('refuses PowerShell\'s own word splits: %j', (command) => {
          expect(on(command, 'feat/x', 'PowerShell')).toMatch(github);
        });

        // Item 2: only printable ASCII, a space and a tab; a single-quoted span opens at a word's start or right after
        // `name=`, closes before a space, a tab or the end, and is never empty; no `~`.
        it.each([
          `${OPENS} -f body=a\u0085b`,
          `${OPENS} -f 'body=a\u0085b'`,
          `${OPENS} -f body=a\u200bb`,
          `${OPENS} -f 'body=a\u200bb'`,
          `${OPENS} -f 'body=a\u00a0b'`,
          `${OPENS} -f body=caf\u00e9`,
          `${OPENS} -f 'body=caf\u00e9'`,
          `${OPENS} -f 'body=a\u0007b'`,
          `${OPENS} -f 'title=x'-fbase=main`,
          `${OPENS} -f 'body=x'y`,
          `${OPENS} -f 'body=x''y'`,
          `${OPENS} -f b'ody=x'`,
          `${OPENS} --raw-field='body=x'`,
          `${OPENS} -f ''`,
          `${OPENS} -f body=''`,
          `${OPENS} ''`,
          `${OPENS} -f body=~/x`,
          `${OPENS} -f 'body=~x'`,
          `${MERGES} -f commit_title='x'-fmerge_method=squash`,
        ])('refuses anything but plain ASCII and whole quoted words: %j', (command) => { refusedEverywhere(command); });

        it('names what it saw', () => {
          expect(on(`${OPENS} -f 'body=a\u0085b'`, 'feat/x', 'Bash')).toContain('a character other than printable ASCII, a space or a tab');
          expect(on(`${OPENS} -f 'body=x'-fbase=main`, 'feat/x', 'Bash')).toContain('a single quote that closes inside a word');
          expect(on(`${OPENS} -f b'ody=x'`, 'feat/x', 'Bash')).toContain('a single quote that opens inside a word');
          expect(on(`${OPENS} -f body=''`, 'feat/x', 'Bash')).toContain('an empty single-quoted span');
          expect(on(`${OPENS} -f body=~/x`, 'feat/x', 'Bash')).toContain('a "~"');
        });

        it.each([`${OPENS} -f 'body=a\tb'`, `${MERGES} -f commit_title='Merge 7'`, `${OPENS}\t-f 'body=x'`])(
          'lets a quoted word, a field\'s quoted value and a tab through in Bash: %j',
          (command) => { expect(on(command, 'feat/x', 'Bash')).toBeNull(); },
        );

        // Item 3: the raw-text trigger reads through quotes, `#`, any owner/repo segments and a `$`, backtick or `%`.
        it.each([
          `stdbuf -oL "g"h api -X PUT ${MERGE} -f merge_method=squash`,
          `stdbuf -oL g''h api -X PUT ${MERGE} -f merge_method=squash`,
          `stdbuf -oL g\\h api -X PUT ${MERGE} -f merge_method=squash`,
          `stdbuf -oL gh a''pi -X PUT ${MERGE} -f merge_method=squash`,
          `stdbuf -oL gh api -X PUT repos/harbor/lights/pul''ls/7/merge -f merge_method=squash`,
          `stdbuf -oL gh api --met''hod PUT ${MERGE}`,
          `stdbuf -oL gh api -X PUT ${MERGE}#x -f merge_method=squash`,
          `stdbuf -oL gh api -X PUT "repos/$R/pulls/7/merge" -f merge_method=squash`,
          `stdbuf -oL gh api -X PUT repos/{owner}/{repo}/PULLS/7/merge -f merge_method=squash`,
          `stdbuf -oL gh api $X ${MERGE}`,
          `stdbuf -oL gh api ${MERGE} %X%`,
          'stdbuf -oL C:\\tools\\gh.exe api -X PUT repos/harbor/lights/pulls/7/merge -f merge_method=squash',
          `gh api -iX PUT ${MERGE} -f merge_method=squash`,
        ])('refuses opening or merging the reader may miss, read through quotes: %s', (command) => {
          const said = on(command, 'feat/x', 'Bash');
          expect(said).toMatch(github);
        });

        it('names the stand-alone rule for a call behind a runner, read through quotes', () => {
          expect(on(`stdbuf -oL "g"h api -X PUT ${MERGE} -f merge_method=squash`, 'feat/x', 'Bash')).toContain('runs alone on its line');
          expect(on(`stdbuf -oL gh api -X PUT repos/harbor/lights/pul''ls/7/merge -f merge_method=squash`, 'feat/x', 'Bash')).toContain('runs alone on its line');
          expect(on(`stdbuf -oL gh api -X PUT "repos/$R/pulls/7/merge" -f merge_method=squash`, 'feat/x', 'Bash')).toContain('runs alone on its line');
        });

        // Item 4: a body or title file only when the hook was given the project folder and the cwd is exactly it.
        it('reads a title or body file only with a project folder, the cwd exactly it', () => {
          const from = (cwd: string, projectDir: string | undefined): string | null =>
            check({ tool: 'Bash', command: `${OPENS} -F body=@test-results/pr.md`, subagent: false, cwd, ...(projectDir === undefined ? {} : { projectDir }), exists: () => false });
          expect(from(REPO, undefined)).toMatch(github);
          expect(from(REPO, undefined)).toContain('no project folder');
          expect(from(REPO, '')).toMatch(github);
          expect(from('/home/robin/Harbor-Lights', '/home/robin/harbor-lights')).toMatch(github);
          expect(from('/home/robin/harbor-lights', '/home/robin/harbor-lights')).toBeNull();
          expect(from('/home/robin/harbor-lights/', '/home/robin/harbor-lights')).toBeNull();
          expect(from('c:\\users\\robin\\Harbor-Lights', REPO)).toBeNull();
          expect(from('c:/users/robin/harbor-lights', REPO)).toBeNull();
          // A call with no file needs no project folder.
          expect(check({ tool: 'Bash', command: MERGES, subagent: false, cwd: REPO, exists: () => false })).toBeNull();
        });

        // Item 5: a comment whose text names a pulls endpoint is one of the five older writes, as on v2.
        it.each([
          "gh api -X POST repos/harbor/lights/issues/7/comments -f 'body=see repos/{owner}/{repo}/pulls'",
          "gh api -X POST repos/harbor/lights/issues/7/comments -f 'body=merged with gh api -X PUT repos/{owner}/{repo}/pulls/7/merge'",
        ])('leaves a comment that names a pulls endpoint as it was: %s', (command) => { passes(command); });
      });
    });
  });

  describe("GitHub's side, break-it review (Dec 12)", () => {
    const FEATURE = 'ref: refs/heads/feat/x\n';
    interface Disk {
      head?: string;
      config?: string | null;
      exists?: (path: string) => boolean;
      tool?: Tool;
      cwd?: string;
    }
    // `.git/HEAD` and `.git/config` through the seams; a null config can't be read.
    const run = (command: string, disk: Disk = {}): string | null =>
      check({
        tool: disk.tool ?? 'Bash',
        command,
        subagent: false,
        cwd: disk.cwd ?? REPO,
        projectDir: REPO,
        exists: disk.exists ?? (() => false),
        readText: (path: string): string => {
          if (path === `${REPO}/.git/HEAD`) return disk.head ?? FEATURE;
          if (path === `${REPO}/.git/config` && disk.config !== null) return disk.config ?? '[core]\n\tbare = false\n';
          throw new Error(`no ${path}`);
        },
      });
    const github = /^Refused by scripts\/hooks\/deletes\.ts: .*GitHub's branches, history and settings change only by Kevin's hand or by a PR merge/;
    const refused = (command: string, disk: Disk = {}): void => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(run(command, { ...disk, tool }), tool).toMatch(github);
    };
    const passes = (command: string, disk: Disk = {}): void => {
      for (const tool of ['Bash', 'PowerShell'] as const) expect(run(command, { ...disk, tool }), tool).toBeNull();
    };

    it.each(['git push origin HEAD:heads/main', 'git push origin x:heads/v2', 'git push origin heads/v2', 'git push origin feat/x:refs/HEADS/main'])(
      'B1: reads a destination past an optional refs/ then heads/: %s',
      (command) => {
        refused(command);
      },
    );

    it.each([
      'gh pr --admin=true merge 12',
      'gh -Rharbor/lights pr merge 12 --admin',
      'gh repo --yes=true delete x',
      'gh -R=harbor/lights repo delete x',
      'gh --repo=harbor/lights pr merge 12 -d',
      'gh pr merge 12 -d=true',
      'gh pr merge 12 -md=true',
      'gh pr merge 12 --delete-branch=false',
      'gh pr close --admin 12',
      'gh pr close 12 --delete-branch=true',
    ])('B2: reads gh past options that carry their value, and refuses --admin, --delete-branch and -d anywhere: %s', (command) => {
      refused(command);
    });

    it.each(['gh -Rharbor/lights pr merge 12 --merge', 'gh pr merge 12 --merge --subject=x', 'gh --repo=harbor/lights pr view 12'])('B2: still lets %s through', (command) => {
      passes(command);
    });

    it.each(['gh pr merge 12 -sd=1', 'git push -qf=1 origin feat/x', 'git push -ud=1 origin feat/x'])('B3: reads a cluster up to its first "=": %s', (command) => {
      refused(command);
    });

    it.each([
      'gh api -iXDELETE repos/harbor/lights/git/refs/heads/x',
      'gh api -iX DELETE repos/harbor/lights/git/refs/heads/x',
      'gh api -X GET -X DELETE repos/harbor/lights/git/refs/heads/x',
      'gh api --method GET --method=DELETE repos/harbor/lights/git/refs/heads/x',
      'gh api -X=delete repos/harbor/lights/git/refs/heads/x',
    ])('B4: every gh api method counts, X in a cluster too: %s', (command) => {
      refused(command);
    });

    it.each(['gh api -i repos/harbor/lights/pulls', 'gh api -f body=-XDELETE repos/harbor/lights/issues/3/comments', 'gh api -X HEAD -X GET repos/harbor/lights/pulls'])(
      'B4: lets %s through',
      (command) => {
        passes(command);
      },
    );

    it.each(['git push -4f origin feat/x', 'git push -f6 origin feat/x', 'git push -4d origin feat/x', 'git push -6uf origin feat/x'])(
      'B5: a push cluster with digits still forces or deletes: %s',
      (command) => {
        refused(command);
      },
    );

    it('B5: lets git push -4 through', () => {
      passes('git push -4 origin feat/x');
    });

    it.each(['git push origin "refs/heads/*:refs/heads/*"', 'git push origin "feat/*"', "git push origin 'refs/heads/*:refs/heads/checkpoint/*'"])(
      'B6: refuses a refspec with "*": %s',
      (command) => {
        refused(command);
      },
    );

    it.each([
      'git push origin $c:refs/heads/checkpoint/x',
      'git push origin "${BRANCH}"',
      'git push origin %BRANCH%',
      'git push origin HEAD@{u}',
      'git push --repo=$R feat/x',
      'git push -o $OPT origin feat/x',
      'git push $REMOTE feat/x',
      'gh api -X $M repos/harbor/lights/pulls',
      'gh api --method=%M% repos/harbor/lights/pulls',
    ])('B7: refuses a refspec, option or method that can\'t be read before it runs: %s', (command) => {
      refused(command);
    });

    it('B7: refuses a backtick substitution in a Bash refspec', () => {
      expect(run('git push origin `cat test-results/branch.txt`')).toMatch(github);
    });

    it('B7: lets a refspec with a written-out commit through', () => {
      passes('git push origin 1a2b3c4d:refs/heads/checkpoint/dec12-c');
    });

    it.each([
      'git -c alias.st=status st',
      'git -c help.autocorrect=1 psuh',
      'git -c remote.origin.push=refs/heads/feat/x:refs/heads/v2 push',
      'git -c push.default=matching push',
      'git -c remote.origin.url=https://example.invalid/x.git push origin feat/x',
      'git -c Remote.Origin.PushURL=https://example.invalid/x.git push origin feat/x',
      'git -c remote.origin.mirror=true push',
      'git -calias.p=push p',
      'git --config-env=alias.x=SOME_ENV status',
      'git --config-env alias.x=SOME_ENV status',
      'git -c $KEY=1 status',
      'git config alias.p push',
      'git config --global alias.p "push --force"',
      'git config set push.default matching',
      'git config --add remote.origin.push refs/heads/feat/x:refs/heads/v2',
      'git config remote.origin.mirror true',
      'git config --unset remote.origin.url',
      'git config unset alias.p',
      'git config --remove-section alias',
      'git config rename-section remote.origin remote.other',
      'git config --file .git/config remote.origin.pushurl https://example.invalid/x.git',
      'git remote add --mirror=push backup https://example.invalid/x.git',
      'git remote add --mirror backup https://example.invalid/x.git',
      'git remote set-url origin https://example.invalid/x.git',
    ])('B8: refuses a git setting that changes what a push or an alias does: %s', (command) => {
      refused(command);
    });

    it.each([
      'git config --get remote.origin.url',
      'git config --list',
      'git config -l',
      'git config --get-regexp alias',
      'git config remote.origin.url',
      'git config get push.default',
      'git -c core.quotepath=off status',
      'git config user.name "Robin Example"',
      'git remote add upstream https://example.invalid/x.git',
      'git remote -v',
      'grep -c "alias.p" docs/a.md',
    ])('B8: lets %s through', (command) => {
      passes(command);
    });

    it.each([
      '[remote "origin"]\n\turl = https://example.invalid/x.git\n\tpush = refs/heads/feat/x:refs/heads/v2\n',
      '[remote "origin"]\n\tmirror = true\n',
      '[remote "backup"]\n\tmirror\n',
      '[push]\n\tdefault = matching\n',
      '[push]\n\tdefault = upstream\n',
      '[push] default = tracking\n',
      '[include]\n\tpath = other.config\n',
      '[includeIf "gitdir:C:/Users/robin/"]\n\tpath = other.config\n',
    ])('B8: a push that names no branch reads .git/config and refuses %j', (config) => {
      refused('git push', { config });
      refused('git push origin', { config });
      refused('git push origin feat/x', { config });
      passes('git push origin feat/x:feat/x', { config });
    });

    it('B8: a push that names no branch refuses when .git/config can\'t be read', () => {
      refused('git push', { config: null });
    });

    it.each(['[push]\n\tdefault = simple\n', '[push]\n\tdefault = current\n', '[remote "origin"]\n\turl = https://example.invalid/x.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'])(
      'B8: lets a push that names no branch through with %j',
      (config) => {
        passes('git push', { config });
      },
    );

    it.each([
      'gh repo sync --force',
      'gh repo sync harbor/lights -f',
      'gh repo sync --force=true',
      'gh secret remove TOKEN',
      'gh variable remove NAME',
      'gh project item-delete 1 --id x',
      'gh project field-delete --id x',
      'gh repo unarchive harbor/lights',
      'gh release create v1.0',
      'gh workflow disable ci.yml',
    ])('B10: refuses %s', (command) => {
      refused(command);
    });

    it.each(['gh repo sync', 'gh secret list', 'gh release list', 'gh workflow view ci.yml', 'gh workflow run ci.yml'])('B10: lets %s through', (command) => {
      passes(command);
    });

    it.each(['git send-pack origin feat/x', 'git subtree push --prefix=docs origin feat/x', 'git subtree --prefix=docs push origin feat/x'])('B13: refuses %s', (command) => {
      refused(command);
    });

    it('B13: lets git subtree split through', () => {
      passes('git subtree split --prefix=docs');
    });

    it.each(['git push origin head', 'git push origin Head', 'git push origin HEAD:Head'])('B14: reads HEAD case-insensitively: %s', (command) => {
      refused(command, { head: 'ref: refs/heads/v2\n' });
      refused(command, { head: 'ref: refs/heads/main\n' });
      passes(command);
    });

    it.each(['gh alias set co "pr checkout"', 'gh alias import aliases.yml'])('B17: refuses %s', (command) => {
      refused(command);
    });

    it('B17: lets gh alias list through', () => {
      passes('gh alias list');
    });

    it('F1: a reftable repo, or a HEAD naming .invalid, refuses a push that names no branch', () => {
      refused('git push', { head: 'ref: refs/heads/.invalid\n' });
      refused('git push origin HEAD', { head: 'ref: refs/heads/.invalid\n' });
      refused('git push', { exists: (path) => path === `${REPO}/.git/reftable` });
      passes('git push origin feat/x', { exists: (path) => path === `${REPO}/.git/reftable` });
    });

    it.each([
      'GIT_DIR=C:/Users/robin/other/.git git push origin feat/x',
      'export GIT_WORK_TREE=C:/Users/robin/other; git push origin feat/x',
      'env GIT_DIR=C:/Users/robin/other/.git git push origin feat/x',
      'cd C:/Users/robin/other && git push origin feat/x',
      'cd src && git push origin feat/x',
      'cd $R && git push',
      'cd && git push origin feat/x',
      'cd - && git push origin feat/x',
      'cd src; popd; git push origin feat/x',
    ])('F2: refuses a push after GIT_DIR, GIT_WORK_TREE or a cd away from the repo\'s root: %s', (command) => {
      expect(run(command)).toMatch(github);
    });

    it('F2: reads $env:GIT_DIR and Set-Location in PowerShell', () => {
      expect(run('$env:GIT_DIR = "C:/Users/robin/other/.git"; git push origin feat/x', { tool: 'PowerShell' })).toMatch(github);
      expect(run('Set-Location C:/Users/robin/other; git push origin feat/x', { tool: 'PowerShell' })).toMatch(github);
      expect(run('Set-Location C:/Users/robin/harbor-lights; git push origin feat/x', { tool: 'PowerShell' })).toBeNull();
    });

    it.each([
      'cd /c/Users/robin/harbor-lights && git push',
      'cd C:/Users/robin/harbor-lights && git push origin feat/x',
      'cd "C:\\Users\\robin\\harbor-lights" && git push -u origin feat/x',
      '(cd mcp && npm test); git push origin feat/x',
      'cd src && cd .. && git push origin feat/x',
      'echo $(cd mcp && pwd); git push origin feat/x',
    ])('F2: lets a push from the repo\'s root through on a feature branch: %s', (command) => {
      expect(run(command)).toBeNull();
    });

    it('F2: a cd to the repo\'s root still reads HEAD: on v2 a push that names no branch is refused', () => {
      expect(run('cd /c/Users/robin/harbor-lights && git push', { head: 'ref: refs/heads/v2\n' })).toMatch(github);
    });

    it('F2: a cd from a subfolder back to the root counts as the root', () => {
      expect(run('cd .. && git push origin feat/x', { cwd: `${REPO}/src` })).toBeNull();
    });
  });

  describe("GitHub's side, second break-it review (Dec 12)", () => {
    interface Disk {
      head?: string;
      config?: string;
      tool?: Tool;
      cwd?: string;
    }
    const run = (command: string, disk: Disk = {}): string | null =>
      check({
        tool: disk.tool ?? 'Bash',
        command,
        subagent: false,
        cwd: disk.cwd ?? REPO,
        projectDir: REPO,
        exists: () => false,
        readText: (path: string): string => {
          if (path === `${REPO}/.git/HEAD`) return disk.head ?? 'ref: refs/heads/feat/x\n';
          if (path === `${REPO}/.git/config`) return disk.config ?? '[core]\n\tbare = false\n';
          throw new Error(`no ${path}`);
        },
      });
    const refusedBy = /^Refused by scripts\/hooks\/deletes\.ts: /;
    const pwsh = (command: string, disk: Disk = {}): string | null => run(command, { ...disk, tool: 'PowerShell' });

    it.each(['git push origin ("v2")', 'gh pr merge 340 (\'--admin\')', 'git push origin (Get-Content test-results/b.txt)', 'cd (Get-Location); git push origin feat/x'])(
      'H1: in PowerShell a word holding "(" can\'t be read: %s',
      (command) => {
        expect(pwsh(command)).toMatch(refusedBy);
      },
    );

    it.each(['git push origin feat/x,v2', 'gh pr merge 340 --merge,--admin', 'gh api -X GET,DELETE repos/harbor/lights/x'])('H2: in PowerShell an unquoted "," splits a word: %s', (command) => {
      expect(pwsh(command)).toMatch(refusedBy);
    });

    it('H1, H2: quoted words stay words in PowerShell', () => {
      expect(pwsh("git push origin 'feat/x'")).toBeNull();
      expect(pwsh('gh pr view 340 --json "title,body"')).toBeNull();
      expect(pwsh("gh pr create --title '(draft) notes' --body x")).toBeNull();
    });

    it.each(['cmd /c "(git push --force origin feat/x)"', 'cmd /c "(rd /s /q src)"', 'cmd /c "(echo a) & (git push origin v2)"'])('H3: cmd\'s parentheses are not part of a word: %s', (command) => {
      expect(run(command)).toMatch(refusedBy);
    });

    it.each(['gh pr --admin 340 merge', 'gh repo --yes harbor/lights delete', 'gh -X DELETE api repos/harbor/lights/x', 'gh --method DELETE api repos/harbor/lights/x', 'gh release --yes delete v1.0', 'gh pr --delete-branch close 340'])(
      'H4: finds gh\'s subcommand among all its words: %s',
      (command) => {
        expect(run(command)).toMatch(refusedBy);
        expect(pwsh(command)).toMatch(refusedBy);
      },
    );

    it.each(['gh pr view 340', 'gh pr create', 'gh run watch 1 --exit-status', 'gh pr update-branch 339', 'gh issue create --title delete --body x', 'gh pr view 340 --json title --jq .title'])(
      'H4: lets %s through',
      (command) => {
        expect(run(command)).toBeNull();
        expect(pwsh(command)).toBeNull();
      },
    );

    it.each([
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st GIT_CONFIG_VALUE_0=push git st',
      "export GIT_CONFIG_PARAMETERS=\"'alias.st=push'\"; git st",
      'env GIT_CONFIG_GLOBAL=test-results/x.cfg git status',
      'GIT_CONFIG_SYSTEM=test-results/x.cfg git push origin feat/x',
      'GIT_CONFIG=test-results/x.cfg git push origin feat/x',
    ])('H5: refuses git after a GIT_CONFIG variable is set: %s', (command) => {
      expect(run(command)).toMatch(refusedBy);
    });

    it.each([
      '$env:GIT_CONFIG_COUNT = 1; git status',
      "${env:GIT_CONFIG_SYSTEM} = 'x.cfg'; git status",
      'Set-Item Env:GIT_CONFIG_GLOBAL x.cfg; git status',
      "${env:GIT_DIR} = 'C:/Users/robin/other/.git'; git push origin feat/x",
      'Set-Item Env:GIT_DIR C:/Users/robin/other/.git; git push origin feat/x',
      'Set-Item -Path Env:GIT_WORK_TREE -Value C:/Users/robin/other; git push origin feat/x',
      "[Environment]::SetEnvironmentVariable('GIT_DIR', 'x'); git push origin feat/x",
    ])('H5: reads the PowerShell spellings of an assignment: %s', (command) => {
      expect(pwsh(command)).toMatch(refusedBy);
    });

    it.each(['git push origin HEAD', 'git push origin feat/x', 'git push origin feat/y:feat/y feat/x'])(
      'H6: a push without src:dst reads .git/config: %s',
      (command) => {
        expect(run(command, { config: '[remote "origin"]\n\tpush = refs/heads/feat/x:refs/heads/v2\n' })).toMatch(refusedBy);
        expect(run(command, { config: '[push]\n\tdefault = upstream\n' })).toMatch(refusedBy);
        expect(run(command)).toBeNull();
      },
    );

    it.each([
      'echo x > .git/config',
      'echo x >> .GIT/hooks/pre-push',
      'printf x | tee .git/config',
      'printf x | tee -a test-results/a.txt .git/info/exclude',
      "sed -i 's/a/b/' .git/config",
      'sed -i.bak -e s/a/b/ .git/config',
      'cp test-results/a.cfg .git/config',
      'mv test-results/a.cfg .git/hooks/pre-push',
      'cd .git && echo x > config',
      'echo x > C:/Users/robin/harbor-lights/.git/HEAD',
    ])('H6: refuses a shell write into .git/: %s', (command) => {
      expect(run(command)).toMatch(refusedBy);
    });

    it.each([
      'Add-Content .git/config x',
      'Set-Content -Path .git\\HEAD -Value x',
      "'x' | Out-File .git/config",
      'Copy-Item test-results/a.cfg -Destination .git/config',
      'echo x > .git\\config',
    ])('H6: refuses a PowerShell write into .git/: %s', (command) => {
      expect(pwsh(command)).toMatch(refusedBy);
    });

    it.each([
      'echo x > test-results/a.txt',
      "sed -i 's/.git/x/' docs/a.md",
      'cat .git/config',
      'cp .git/config test-results/config.txt',
      'git status > test-results/s.txt',
      'Set-Content -Path test-results/a.txt -Value .git/config',
    ])('H6: lets %s through', (command) => {
      expect(run(command, { tool: command.startsWith('Set-') ? 'PowerShell' : 'Bash' })).toBeNull();
    });

    it('M2: a push that reads HEAD or the config is refused from a folder other than the repo\'s root', () => {
      const src = `${REPO}/src`;
      expect(run('git push origin feat/x', { cwd: src })).toMatch(refusedBy);
      expect(run('git push', { cwd: src })).toMatch(refusedBy);
      expect(run('git push origin HEAD', { cwd: src })).toMatch(refusedBy);
      expect(run('git push origin HEAD:feat/x', { cwd: src })).toBeNull();
      expect(run('git push origin feat/x:feat/x', { cwd: src })).toBeNull();
      expect(run('git -C .. push origin feat/x', { cwd: src })).toBeNull();
      expect(run('git -C src push origin feat/x')).toMatch(refusedBy);
    });

    it.each(['git subtree -P docs push origin feat/x', 'git subtree --prefix docs push origin feat/x', 'git subtree -P docs -m x push origin feat/x'])('M5: finds subtree push past -P and --prefix: %s', (command) => {
      expect(run(command)).toMatch(refusedBy);
    });

    it('M5: lets git subtree -P docs split through', () => {
      expect(run('git subtree -P docs split')).toBeNull();
    });

    it.each([
      'git -c core.pager=x log',
      'git -c core.editor=x commit',
      'git -c core.sshCommand=x fetch',
      'git -c credential.helper=x fetch',
      'git -c core.hooksPath=x commit',
      'git -c sequence.editor=x rebase',
      'git -c diff.external=x diff',
      'git -c core.fsmonitor=x status',
      'git -c gpg.program=x log',
      'git -c core.askPass=x fetch',
      'git -c pager.log=x log',
      'git -c filter.lfs.clean=x add src/a.ts',
      'git config core.editor vim',
      'git config --global credential.helper store',
      'git config credential.https://example.invalid.helper x',
      'git config filter.lfs.clean x',
      'git config pager.log false',
      'git config --remove-section filter.lfs',
    ])('M6: refuses a setting that runs a program: %s', (command) => {
      expect(run(command)).toMatch(refusedBy);
    });

    it.each(['git config --get core.editor', 'git -c core.quotepath=off status', 'git config core.autocrlf false'])('M6: lets %s through', (command) => {
      expect(run(command)).toBeNull();
    });

    it.each([
      'gh api repos/harbor/lights/merges -f base=v2 -f head=feat/x',
      'gh api -X POST repos/harbor/lights/merges',
      'gh api repos/harbor/lights/git/refs/heads/v2 -X PATCH -f sha=abc',
      'gh api repos/harbor/lights/git/refs --input test-results/ref.json',
      'gh api repos/harbor/lights/git/refs --raw-field ref=refs/heads/x',
      "gh api graphql -f query='mutation { deleteRef(input: {refId: \"x\"}) { clientMutationId } }'",
      "gh api graphql -f query='mutation { mergeBranch(input: {}) { clientMutationId } }'",
      "gh api graphql -f query='mutation { updateRefs(input: {}) { clientMutationId } }'",
      "gh api graphql -f query='mutation { deleterepository(input: {}) { clientMutationId } }'",
    ])('M8: refuses a gh api call that merges, moves refs or deletes the repo: %s', (command) => {
      expect(run(command)).toMatch(refusedBy);
    });

    it.each([
      'gh api repos/harbor/lights/rulesets',
      'gh api repos/harbor/lights/git/refs/heads/v2',
      'gh api -X GET repos/harbor/lights/git/refs -f per_page=100',
      "gh api graphql -f query='query { viewer { login } }'",
    ])('M8: lets %s through', (command) => {
      expect(run(command)).toBeNull();
    });

    it.each([
      'eval "cd src"; git push origin feat/x',
      'eval true; git push origin feat/x',
      'env -C src git push origin feat/x',
      'pushd -n src; git push origin feat/x',
      'pushd +1; git push origin feat/x',
      'CDPATH=/c/Users/robin cd harbor-lights; git push origin feat/x',
      'export CDPATH=/c/Users/robin; git push origin feat/x',
    ])('M1, M4: a push after a folder change the hook can\'t follow is refused: %s', (command) => {
      expect(run(command)).toMatch(refusedBy);
    });

    it.each(["iex 'cd src'; git push origin feat/x", '(cd src); git push origin feat/x', '$(Set-Location src); git push origin feat/x'])(
      'M1, M4: in PowerShell too: %s',
      (command) => {
        expect(pwsh(command)).toMatch(refusedBy);
      },
    );

    it('M1, M4: cmd\'s cd /d X goes to X', () => {
      expect(run('cmd /c "cd /d C:\\Users\\robin\\harbor-lights && git push origin feat/x"')).toBeNull();
      expect(run('cmd /c "cd /d C:\\Users\\robin\\other && git push origin feat/x"')).toMatch(refusedBy);
    });

    it.each(['grep -rn GIT_DIR= docs; git push origin feat/x', 'echo GIT_DIR=x; git push origin feat/x', 'grep GIT_CONFIG_COUNT docs; git status', 'echo CDPATH=x; git push origin feat/x'])(
      'L2: a word that only names a variable is not an assignment: %s',
      (command) => {
        expect(run(command)).toBeNull();
      },
    );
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
