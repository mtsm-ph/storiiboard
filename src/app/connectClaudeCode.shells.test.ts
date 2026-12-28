import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connection, serverName, type Connection } from './connectClaudeCode';
import type { CommandShell } from './mcpHttp';

// Connect Claude Code's command in real shells: that each hands Claude Code an ordinary name exactly, and that whatever
// the window offers for a hostile one makes nothing, in the shell it is written for and in every other one here. The PR
// checks run it on Linux (bash, PowerShell 7); a checkpoint's installer jobs on a Mac (its own bash and zsh, and zsh with
// RC_QUOTES) and on Windows (Windows PowerShell 5.1, PowerShell 7, Command Prompt, Git Bash). On Windows it runs on GitHub
// only: no test starts PowerShell on someone's own computer. fish is on none of those computers: its reading is worked
// out in connectClaudeCode.test.ts. Made-up people and projects only.

const WINDOWS = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const ON_GITHUB = process.env.CI === 'true';
/** Real shells start slowly, PowerShell most of all. */
const SLOW = 120_000;

const STYLES = ['powershell', 'posix'] as const satisfies readonly CommandShell[];
const HOME: Record<CommandShell, string> = { powershell: 'C:\\Users\\robin\\Shoots', posix: '/Users/robin/Shoots' };
const SERVER: Record<CommandShell, string> = {
  powershell: 'C:\\Program Files\\Storiiboard\\mcp\\server.mjs',
  posix: '/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs',
};
/** The app in a folder whose name has an apostrophe, then one with brackets too. */
const ODD_SERVERS: Record<CommandShell, readonly string[]> = {
  powershell: ["C:\\Robin's Apps\\mcp\\server.mjs", "C:\\'Apps (2)'\\mcp\\server.mjs"],
  posix: ["/Users/robin/Robin's Apps/mcp/server.mjs", "/Users/robin/'Apps (2)'/mcp/server.mjs"],
};
const SEP: Record<CommandShell, string> = { powershell: '\\', posix: '/' };
const ID = '3f0c9a52-7d4e-4b1a-9c2e-5a6b7c8d9e0f';

const nameFor = (style: CommandShell, project: string) => serverName('Harbor Lights', ID, project, style);
const connect = (style: CommandShell, project: string, server: string): Connection =>
  connection({ server, project, name: nameFor(style, project), shell: style });

interface Shell {
  name: string;
  program: string;
  /** How it is given its texts (see `paste`). */
  reads: 'sh' | 'ps1' | 'cmd';
  /** What it is started with, before its texts. */
  options?: readonly string[];
  /** The command written for it, when there is one. */
  style: CommandShell | null;
  /** A text that does make the file `pwned` in this shell. */
  makes: string;
}

/** The Mac's quoting read by PowerShell: the brackets stand outside its quotes, and it runs them. */
const BRACKETS_OUTSIDE = "claude '/x'\\''(touch pwned)'\\''y.sbd'";

const PATH = Object.entries(process.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';

/** The shells on this computer; on Windows only on GitHub. */
function shellsHere(): Shell[] {
  if (WINDOWS && !ON_GITHUB) return [];
  const onPath = (file: string) =>
    PATH.split(delimiter)
      .map((folder) => join(folder, file))
      .find((found) => existsSync(found)) ?? '';
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  // Git's bash by its place: `bash` on the path can be WSL's.
  const gitBash = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe');
  // A Mac's own, by their place: Terminal opens /bin/zsh, and /bin/bash is the old 3.2; the path can hold a newer one.
  const bash = MAC ? '/bin/bash' : onPath('bash');
  const zsh = MAC ? '/bin/zsh' : onPath('zsh');
  const all: Shell[] = WINDOWS
    ? [
        { name: 'powershell', program: join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), reads: 'ps1', style: 'powershell', makes: BRACKETS_OUTSIDE },
        { name: 'pwsh', program: onPath('pwsh.exe'), reads: 'ps1', style: 'powershell', makes: BRACKETS_OUTSIDE },
        { name: 'cmd', program: join(system, 'cmd.exe'), reads: 'cmd', style: null, makes: 'claude x & touch pwned' },
        { name: 'git-bash', program: gitBash, reads: 'sh', style: null, makes: 'claude "$(touch pwned)"' },
      ]
    : [
        { name: 'bash', program: bash, reads: 'sh', style: 'posix', makes: 'claude "$(touch pwned)"' },
        { name: 'zsh', program: zsh, reads: 'sh', style: 'posix', makes: 'claude "$(touch pwned)"' },
        // Some people set RC_QUOTES: two apostrophes inside single quotes are then one, and don't end them.
        { name: 'zsh-rcquotes', program: zsh, options: ['-o', 'rcquotes'], reads: 'sh', style: 'posix', makes: 'claude "$(touch pwned)"' },
        { name: 'pwsh', program: onPath('pwsh'), reads: 'ps1', style: 'powershell', makes: BRACKETS_OUTSIDE },
      ];
  return all.filter((shell) => shell.program !== '' && existsSync(shell.program));
}
const HERE = shellsHere();

/** Each folder under $1 holds `text`, evaluated in its own `here`; a text's own error ends only that text. */
const SH_DRIVER = `for folder in "$1"/*/; do
  ( cd "\${folder}here" && eval "$(<../text)" ) </dev/null >/dev/null 2>&1
done`;
const PS1_DRIVER = `param([string]$Root)
foreach ($folder in Get-ChildItem -LiteralPath $Root -Directory) {
  Set-Location -LiteralPath (Join-Path $folder.FullName 'here')
  $text = [System.IO.File]::ReadAllText((Join-Path $folder.FullName 'text'))
  Invoke-Expression $text *> $null
}
`;

/** A program that writes the arguments it got to args.json, after what it is told to put first. */
const writesArgs = (first = '') => `require('node:fs').writeFileSync('args.json', JSON.stringify([${first}...process.argv.slice(2)]));\n`;

let temp = '';
/** A folder to put first on the path, with a `claude` that does nothing (and a `touch` on Windows, which has none). */
let quiet = '';
/** One with a `claude` that writes its arguments, for each way Claude Code is installed. */
const writers: { how: string; bin: string; mcpJs?: string }[] = [];

function executable(file: string, text: string) {
  writeFileSync(file, text);
  chmodSync(file, 0o755);
}
function folder(name: string) {
  const made = join(temp, name);
  mkdirSync(made);
  return made;
}

beforeAll(() => {
  if (HERE.length === 0) return;
  temp = mkdtempSync(join(tmpdir(), 'connect-claude-'));
  writeFileSync(join(temp, 'driver.ps1'), PS1_DRIVER);
  quiet = folder('quiet');
  executable(join(quiet, 'claude'), '#!/bin/sh\nexit 0\n');
  if (!WINDOWS) {
    const bin = folder('script');
    executable(join(bin, 'claude'), `#!/usr/bin/env node\n${writesArgs()}`);
    writers.push({ how: 'a script', bin });
    return;
  }
  writeFileSync(join(quiet, 'claude.cmd'), '@exit /b 0\r\n');
  writeFileSync(join(quiet, 'touch.cmd'), '@type nul > "%~1"\r\n');
  // Claude Code's own installer puts an .exe on the path: here node under that name, so `claude mcp …` starts the
  // `mcp.js` of the folder it runs in.
  const exe = folder('exe');
  copyFileSync(process.execPath, join(exe, 'claude.exe'));
  writers.push({ how: 'an .exe', bin: exe, mcpJs: writesArgs("'mcp', ") });
  // npm puts a .cmd and a .ps1; PowerShell takes the second when scripts are allowed.
  for (const [how, file, text] of [
    ['npm’s .cmd', 'claude.cmd', '@node "%~dp0claude.js" %*\r\n'],
    ['npm’s .ps1', 'claude.ps1', '& node "$PSScriptRoot/claude.js" $args\r\nexit $LASTEXITCODE\r\n'],
  ] as const) {
    const bin = folder(file.replace('.', '-'));
    writeFileSync(join(bin, 'claude.js'), writesArgs());
    writeFileSync(join(bin, file), text);
    writers.push({ how, bin });
  }
}, SLOW);

afterAll(() => {
  if (temp !== '') rmSync(temp, { recursive: true, force: true });
}, SLOW);

/**
 * Runs each text as if pasted in the shell, each in an empty folder of its own (or one holding `mcpJs` as mcp.js), with
 * `bin` first on the path. Gives back the folders, in order.
 */
function paste(shell: Shell, bin: string, texts: readonly string[], mcpJs?: string): string[] {
  const root = mkdtempSync(join(temp, `${shell.name}-`));
  const folders = texts.map((text, at) => {
    const own = join(root, String(at).padStart(4, '0'));
    mkdirSync(join(own, 'here'), { recursive: true });
    writeFileSync(join(own, 'text'), text);
    if (mcpJs !== undefined) writeFileSync(join(own, 'here', 'mcp.js'), mcpJs);
    return join(own, 'here');
  });
  // Upper case: of two spellings of one variable, node gives Windows the first in order.
  const env = { ...process.env, PATH: `${bin}${delimiter}${PATH}` };
  if (shell.reads === 'cmd') {
    for (const [at, cwd] of folders.entries()) {
      const typed = (texts[at] ?? '').replaceAll('\n', '\r\n');
      spawnSync(shell.program, ['/d', '/q'], { cwd, env, input: `${typed}\r\nexit\r\n` });
    }
  } else if (shell.reads === 'ps1') {
    spawnSync(shell.program, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(temp, 'driver.ps1'), root], { env });
  } else {
    spawnSync(shell.program, [...(shell.options ?? []), '-c', SH_DRIVER, 'driver', root.replaceAll('\\', '/')], { env });
  }
  return folders;
}

/** The arguments the stand-in wrote in a folder. */
function argsIn(own: string): string[] {
  const file = join(own, 'args.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as string[]) : ['claude was not started'];
}

it.runIf(ON_GITHUB)('every shell this system should have is here', () => {
  const should: Partial<Record<NodeJS.Platform, string[]>> = {
    linux: ['bash', 'pwsh'],
    darwin: ['bash', 'zsh', 'zsh-rcquotes'],
    win32: ['powershell', 'pwsh', 'cmd', 'git-bash'],
  };
  expect(HERE.map((shell) => shell.name)).toEqual(expect.arrayContaining(should[process.platform] ?? []));
});

/** Each would make the file `pwned` if a shell read it as code; the last ones hold plain characters alone. */
const MAKES_A_FILE = [
  '$(touch pwned)',
  '`touch pwned`',
  '"; touch pwned; "',
  "'; touch pwned; '",
  '\u2019; touch pwned; \u2018',
  ' & touch pwned & ',
  ' | touch pwned | ',
  '\ntouch pwned\n',
  '\rtouch pwned\r',
  '(touch pwned)',
  "'(touch pwned)'",
  "'s (touch pwned)",
  " ' (touch pwned) ' ",
  "' touch pwned '",
];

describe.each(HERE)('$name', (shell) => {
  it('makes nothing of what is offered for a hostile name, for a Mac or for Windows, once or twice', () => {
    const texts: string[] = [];
    for (const style of STYLES) {
      for (const server of [SERVER[style], ...ODD_SERVERS[style]]) {
        for (const name of MAKES_A_FILE) {
          for (const end of [`Harbor${name}.sbd`, `${name}${SEP[style]}Harbor.sbd`]) {
            const project = `${HOME[style]}${SEP[style]}${end}`;
            const offer = connect(style, project, server);
            if (offer.kind === 'none') throw new Error(`nothing offered for ${project}`);
            const whole = offer.kind === 'command' ? offer.add : offer.json;
            // Twice: a second paste closes a quote the first may leave open. A driver reads a text's commands one after
            // the other, so twice holds once; PowerShell's reads the whole text first, so once is a text of its own.
            texts.push(`${whole}\n${whole}`);
            if (shell.reads === 'ps1') texts.push(whole);
            // The JSON's two lines that hold a path, each alone.
            if (offer.kind === 'json') texts.push(...offer.json.split('\n').filter((line) => line.includes('.')));
          }
        }
      }
    }
    // Last, a text that does make the file: so every text before it was read, and a file made would be seen.
    const folders = paste(shell, quiet, [...texts, shell.makes]);
    expect(readdirSync(folders.at(-1) ?? '')).toEqual(['pwned']);
    expect(texts.filter((_, at) => readdirSync(folders[at] ?? '').length > 0)).toEqual([]);
  }, SLOW);

  const style = shell.style;
  if (style === null) return;
  it('hands Claude Code every plain path exactly, to add it and to remove it', () => {
    const at = (name: string) => `${HOME[style]}${SEP[style]}${name}`;
    const plain = [
      'Harbor Lights.sbd',
      'Harbor.sbd',
      "Robin's Harbor.sbd",
      "Harbor''Lights.sbd",
      "'Harbor Lights'.sbd",
      'Rodaje del Puerto (Día 2).sbd',
      'Harbor(2).sbd',
      'Café Niño.sbd'.normalize('NFD'),
      '撮影.sbd',
      'تصوير الميناء.sbd',
    ].map((name) => ({ project: at(name), server: SERVER[style] }));
    plain.push({ project: at('Harbor Lights.sbd'), server: ODD_SERVERS[style][0] ?? '' });
    if (style === 'powershell') plain.push({ project: '\\\\studio\\shoots\\Harbor Lights.sbd', server: SERVER.powershell });
    const wanted = plain.flatMap(({ project, server }) => {
      const offer = connect(style, project, server);
      if (offer.kind !== 'command') throw new Error(`no command for ${project}`);
      const name = nameFor(style, project);
      return [
        { text: offer.add, args: ['mcp', 'add', '--scope', 'user', name, '--', 'node', server, project] },
        { text: offer.remove, args: ['mcp', 'remove', '--scope', 'user', name] },
      ];
    });
    for (const { how, bin, mcpJs } of writers) {
      const folders = paste(
        shell,
        bin,
        wanted.map(({ text }) => text),
        mcpJs,
      );
      // PowerShell takes the `--` for itself on the way to a .ps1; Claude Code reads the same without it, as no argument
      // after it starts with a dash.
      const given = (args: readonly string[]) => (how === 'npm’s .ps1' ? args.filter((arg) => arg !== '--') : args);
      expect(folders.map((own) => given(argsIn(own))), how).toEqual(wanted.map(({ args }) => given(args)));
    }
  }, SLOW);
});
