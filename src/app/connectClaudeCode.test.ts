import { describe, expect, it } from 'vitest';
import { ASSISTANT_TOOLS } from '../core/model/assistantTools';
import { connection, jsonString, LONGEST_PATH, plainPath, plainProjectPath, quoted, serverName, type Connection } from './connectClaudeCode';
import type { CommandShell } from './mcpHttp';

// Connect Claude Code's command (a trust boundary): a path goes into the command only when every character in it is on
// the allow-list; anything else is offered as JSON whose strings hold none of those characters as themselves. What real
// shells make of it is in connectClaudeCode.shells.test.ts. Made-up people and projects only.

const SHELLS = ['powershell', 'posix'] as const satisfies readonly CommandShell[];

/** Where a project and the server sit on each system, made up. */
const HOME: Record<CommandShell, string> = { powershell: 'C:\\Users\\robin\\Shoots', posix: '/Users/robin/Shoots' };
const SERVER: Record<CommandShell, string> = {
  powershell: 'C:\\Program Files\\Storiiboard\\mcp\\server.mjs',
  posix: '/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs',
};
const SEP: Record<CommandShell, string> = { powershell: '\\', posix: '/' };
const ID = '3f0c9a52-7d4e-4b1a-9c2e-5a6b7c8d9e0f';

const projectAt = (shell: CommandShell, name: string) => `${HOME[shell]}${SEP[shell]}${name}`;
const nameFor = (shell: CommandShell, project: string) => serverName('Harbor Lights', ID, project, shell);
const connect = (shell: CommandShell, project: string, server = SERVER[shell]): Connection =>
  connection({ server, project, name: nameFor(shell, project), shell });

/**
 * Each of these could run something in PowerShell, zsh or bash, end the command, or show one thing and run another.
 * `bad`: what must never stand in the JSON's strings as itself.
 */
const HOSTILE: readonly { text: string; bad: readonly string[] }[] = [
  ...['"', '“', '”', '„', '‟', '″', '＂', '‘', '’', '‚', '‛', '′', '＇', '«'].map((q) => ({ text: q, bad: [q] })),
  { text: '$', bad: ['$'] },
  { text: '$(touch pwned)', bad: ['$'] },
  { text: '$env:X', bad: ['$'] },
  { text: '`', bad: ['`'] },
  ...[';', '&', '|', '<', '>', '^', '!', '#', '*', '?', '~', '=', '@', ',', '[', ']', '{', '}', '+'].map((c) => ({ text: c, bad: [c] })),
  { text: '%PATH%', bad: ['%'] },
  ...['\t', '\r', '\n', '\u0000', '\u0085', '\u00a0', '\u2028'].map((c) => ({ text: c, bad: [c] })),
  // A bidi mark, a zero-width space, a variation selector, and two Hangul fillers: letters that draw nothing.
  ...['\u202e', '\u200b', '\ufe0f', '\u115f', '\u3164'].map((c) => ({ text: c, bad: [c] })),
  // Letters and marks that Windows' old code pages turn into `"`, `'`, `|` and `!`, and one that normalizes to such.
  ...['\u02ba', '\u030e', '\u02bc', '\u01c0', '\u01c3', '\u0374'].map((c) => ({ text: c, bad: [c] })),
];

/** A JSON string literal's body with its escapes (`\\`, `\uXXXX`) taken out: what stands in it as itself. */
const asItself = (literal: string) => literal.replace(/\\(?:\\|u[0-9A-F]{4})/g, '');
const ONLY_PLAIN = /^[\p{L}\p{M}\p{Nd} ._\-()/:]*$/u;

/** The JSON's two path literals, as written, and its paths read back. */
function jsonParts(json: string, name: string) {
  const match = /"args": \[\n {8}"([^"\n]*)",\n {8}"([^"\n]*)"\n {6}\]/.exec(json);
  const parsed = JSON.parse(json) as { mcpServers: Record<string, { command: string; args: string[] }> };
  return { literals: match ? [match[1] ?? '', match[2] ?? ''] : null, server: parsed.mcpServers[name] };
}

function expectJson(result: Connection, server: string, project: string, name: string, bad: readonly string[], label: string) {
  expect(result.kind, label).toBe('json');
  if (result.kind !== 'json') return;
  expect(result.remove, label).toBe(`claude mcp remove --scope project ${name}`);
  const { literals, server: entry } = jsonParts(result.json, name);
  expect(entry, label).toEqual({ command: 'node', args: [server, project] });
  expect(literals, label).not.toBeNull();
  for (const literal of literals ?? []) {
    const plain = asItself(literal);
    expect(ONLY_PLAIN.test(plain), `${label}: ${literal}`).toBe(true);
    expect(/\p{Default_Ignorable_Code_Point}|[\u030E\u0374\u01C0\u01C3\u02B0-\u02FF]/u.test(plain), `${label}: ${literal}`).toBe(false);
    for (const character of bad) expect(plain.includes(character), `${label}: ${JSON.stringify(character)}`).toBe(false);
  }
  // The whole text: nothing a shell reads, but JSON's own quotes, brackets, braces, commas and line ends.
  const outside = result.json.replace(/"[^"\n]*"/g, '');
  expect(outside.replace(/[\s{}[\]:,]/g, ''), label).toBe('');
}

describe('a path any shell could read as code gets no command, only JSON', () => {
  for (const shell of SHELLS) {
    for (const { text, bad } of HOSTILE) {
      const label = `${shell} ${JSON.stringify(text)}`;
      it(`${label}: in the project's name, a folder above it and the server's path`, () => {
        const inName = projectAt(shell, `Harbor${text}Lights.sbd`);
        expectJson(connect(shell, inName), SERVER[shell], inName, nameFor(shell, inName), bad, `${label} name`);
        const inFolder = projectAt(shell, `Day${text}2${SEP[shell]}Harbor Lights.sbd`);
        expectJson(connect(shell, inFolder), SERVER[shell], inFolder, nameFor(shell, inFolder), bad, `${label} folder`);
        const project = projectAt(shell, 'Harbor Lights.sbd');
        const server = SERVER[shell].replace('Storiiboard', `Storiiboard${text}`);
        expectJson(connect(shell, project, server), server, project, nameFor(shell, project), bad, `${label} server`);
        expect(plainPath(inName, shell)).toBe(false);
        expect(plainPath(server, shell)).toBe(false);
        expect(() => quoted(inName, shell)).toThrow();
      });
    }
  }

  it('a backslash on a Mac, a second `:` on Windows, and a relative path starting with `-`', () => {
    const mac = '/Users/robin/Shoots/Harbor\\Lights.sbd';
    expectJson(connect('posix', mac), SERVER.posix, mac, nameFor('posix', mac), ['\\'], 'mac backslash');
    for (const windows of ['C:\\Users\\robin\\Harbor:Lights.sbd', 'C:\\Users\\robin\\Harbor.sbd:stream', 'C::\\Harbor.sbd']) {
      expectJson(connect('powershell', windows), SERVER.powershell, windows, nameFor('powershell', windows), [], windows);
    }
    for (const shell of SHELLS) {
      for (const relative of ['-rf/Harbor.sbd', '--help.sbd', 'Harbor.sbd', `.${SEP[shell]}Harbor.sbd`]) {
        expect(plainPath(relative, shell), relative).toBe(false);
        expectJson(connect(shell, relative), SERVER[shell], relative, nameFor(shell, relative), [], relative);
      }
    }
  });

  it('nor a Windows path that hangs on the folder the shell is in, a path ending in a separator, or one too long', () => {
    for (const path of ['\\Users\\robin\\Harbor.sbd', 'C:Harbor.sbd', '/Users/robin/Harbor.sbd', '\\\\studio', '\\\\studio\\shoots']) {
      expect(plainPath(path, 'powershell'), path).toBe(false);
    }
    expect(plainPath('C:\\Users\\robin\\', 'powershell')).toBe(false);
    expect(plainPath('C:/Users/robin/', 'powershell')).toBe(false);
    expect(plainPath('/Users/robin/', 'posix')).toBe(false);
    const long = `/Users/robin/${'a'.repeat(LONGEST_PATH)}.sbd`;
    expect(plainPath(long, 'posix')).toBe(false);
    expect(plainPath(long.slice(0, LONGEST_PATH), 'posix')).toBe(true);
    // A project is a .sbd, in any case.
    expect(plainProjectPath('/Users/robin/Harbor Lights.SBD', 'posix')).toBe(true);
    expect(plainProjectPath('/Users/robin/Harbor Lights.sbd.txt', 'posix')).toBe(false);
    expect(connect('posix', '/Users/robin/Harbor Lights').kind).toBe('json');
  });
});

describe('an apostrophe goes in each shell’s way', () => {
  const NAMES = ["Robin's Harbor.sbd", "Harbor''Lights.sbd", "'Harbor Lights'.sbd"];

  it('PowerShell doubles it', () => {
    for (const name of NAMES) {
      const project = projectAt('powershell', name);
      const result = connect('powershell', project);
      expect(result).toEqual({
        kind: 'command',
        add: `claude mcp add --scope user ${nameFor('powershell', project)} -- node 'C:\\Program Files\\Storiiboard\\mcp\\server.mjs' '${project.replaceAll("'", "''")}'`,
        remove: `claude mcp remove --scope user ${nameFor('powershell', project)}`,
      });
    }
    expect(quoted("C:\\Robin's", 'powershell')).toBe("'C:\\Robin''s'");
    expect(quoted("C:\\a''b", 'powershell')).toBe("'C:\\a''''b'");
    expect(quoted("C:\\'a'", 'powershell')).toBe("'C:\\''a'''");
  });

  it('zsh and bash close the quote, escape it and open again', () => {
    for (const name of NAMES) {
      const project = projectAt('posix', name);
      const result = connect('posix', project);
      expect(result.kind).toBe('command');
      if (result.kind === 'command') expect(result.add.endsWith(` '${project.replaceAll("'", "'\\''")}'`)).toBe(true);
    }
    expect(quoted("/Robin's", 'posix')).toBe("'/Robin'\\''s'");
    expect(quoted("/a''b", 'posix')).toBe("'/a'\\'''\\''b'");
    expect(quoted("/'a'", 'posix')).toBe("'/'\\''a'\\'''");
  });

  it('an apostrophe in the server’s path too', () => {
    const server = "/Users/robin/Robin's Apps/Storiiboard.app/Contents/Resources/mcp/server.mjs";
    const project = projectAt('posix', 'Harbor Lights.sbd');
    const result = connect('posix', project, server);
    expect(result.kind === 'command' && result.add).toBe(
      `claude mcp add --scope user ${nameFor('posix', project)} -- node '/Users/robin/Robin'\\''s Apps/Storiiboard.app/Contents/Resources/mcp/server.mjs' '/Users/robin/Shoots/Harbor Lights.sbd'`,
    );
  });
});

describe('brackets with an apostrophe that could leave them outside the quotes in another shell: JSON', () => {
  const PLAIN_SERVER = SERVER;

  it('on a Mac, any apostrophe, in either path', () => {
    for (const name of ["Robin's Harbor (Day 2).sbd", "x'(touch pwned)'y.sbd", "(2) Robin's.sbd"]) {
      const project = projectAt('posix', name);
      expectJson(connect('posix', project), PLAIN_SERVER.posix, project, nameFor('posix', project), ["'"], name);
    }
    const project = projectAt('posix', 'Harbor (2).sbd');
    const server = "/Users/robin/Robin's Apps/Storiiboard.app/Contents/Resources/mcp/server.mjs";
    expectJson(connect('posix', project, server), server, project, nameFor('posix', project), ["'"], 'apostrophe in the server’s path');
    const bracketed = '/Applications/Storiiboard (2).app/Contents/Resources/mcp/server.mjs';
    expect(connect('posix', projectAt('posix', "Robin's Harbor.sbd"), bracketed).kind).toBe('json');
    // Either alone is a command.
    expect(connect('posix', project).kind).toBe('command');
    expect(connect('posix', projectAt('posix', "Robin's Harbor.sbd")).kind).toBe('command');
  });

  it('on Windows, only one right after a backslash', () => {
    for (const path of ["C:\\Shoots\\'Harbor (2)'.sbd", "C:\\'Robin' (2)\\Harbor.sbd"]) {
      expectJson(connect('powershell', path), PLAIN_SERVER.powershell, path, nameFor('powershell', path), ["'"], path);
    }
    for (const path of ["C:\\Shoots\\Robin's Harbor (Day 2).sbd", "C:\\Shoots\\'Harbor'.sbd", 'C:\\Shoots\\Harbor (2).sbd']) {
      expect(connect('powershell', path).kind, path).toBe('command');
    }
  });
});

/**
 * What stands outside the quotes when fish reads a text, by its own rules: in single quotes `\'` and `\\` are escapes,
 * as in no other shell here, and outside them a `\` takes the next character as it is. fish isn't on GitHub's computers,
 * so its reading is worked out; the other shells are tried themselves (connectClaudeCode.shells.test.ts).
 */
function outsideInFish(text: string): string {
  let outside = '';
  let inside = false;
  for (let at = 0; at < text.length; at += 1) {
    const character = text.charAt(at);
    if (inside) {
      if (character === '\\' && ["'", '\\'].includes(text.charAt(at + 1))) at += 1;
      else if (character === "'") inside = false;
    } else if (character === '\\') at += 1;
    else if (character === "'") inside = true;
    else outside += character;
  }
  return outside;
}

/** Every name of one to five of these pieces, in every order. */
function namesOf(pieces: readonly string[], longest: number): string[] {
  let names = [''];
  const all: string[] = [];
  for (let length = 1; length <= longest; length += 1) {
    names = names.flatMap((name) => pieces.map((piece) => name + piece));
    all.push(...names);
  }
  return all;
}

it('fish, which runs what brackets outside quotes hold, finds none there in any command, pasted once or twice', () => {
  // What the rule is for: Windows' quoting with an apostrophe right after a backslash, and a Mac's in PowerShell's place.
  expect(outsideInFish("claude 'C:\\Shoots\\''(touch pwned)''.sbd'")).toContain('(touch pwned)');
  let commands = 0;
  for (const shell of SHELLS) {
    for (const name of namesOf(["'", '(y)', 'x', ' '], 5)) {
      for (const project of [projectAt(shell, `${name}.sbd`), projectAt(shell, `${name}${SEP[shell]}Harbor.sbd`)]) {
        const offer = connect(shell, project);
        if (offer.kind !== 'command') continue;
        commands += 1;
        for (const text of [offer.add, `${offer.add}\n${offer.add}`, offer.add + offer.add]) {
          if (/[()]/.test(outsideInFish(text))) throw new Error(`outside the quotes in fish: ${text}`);
        }
      }
    }
  }
  expect(commands).toBeGreaterThan(1000);
});

/** Names people give projects: each one a command, quoted as it is. */
const ORDINARY = [
  'Harbor Lights.sbd',
  'Rodaje del Puerto (Día 2).sbd',
  'Café Niño.sbd'.normalize('NFC'),
  'Café Niño.sbd'.normalize('NFD'),
  '撮影 ハーバー 2.sbd',
  'تصوير الميناء.sbd',
  'शूटिंग दिवस.sbd',
  'Day ٣ and २.sbd',
  'harbor_lights-v2.final.sbd',
];

describe('an ordinary name is a command', () => {
  for (const shell of SHELLS) {
    it(`${shell}: spaces, brackets, accents NFC and NFD, Japanese, Arabic, Hindi, other digits`, () => {
      for (const name of ORDINARY) {
        const project = projectAt(shell, name);
        expect(connect(shell, project), JSON.stringify(name)).toEqual({
          kind: 'command',
          add: `claude mcp add --scope user ${nameFor(shell, project)} -- node '${SERVER[shell]}' '${project}'`,
          remove: `claude mcp remove --scope user ${nameFor(shell, project)}`,
        });
      }
    });
  }

  it('a share and forward slashes on Windows', () => {
    for (const project of ['\\\\studio\\shoots\\Harbor Lights.sbd', 'C:/Users/robin/Shoots/Harbor Lights.sbd', 'd:\\Harbor.sbd']) {
      const result = connect('powershell', project);
      expect(result.kind === 'command' && result.add, project).toBe(
        `claude mcp add --scope user ${nameFor('powershell', project)} -- node 'C:\\Program Files\\Storiiboard\\mcp\\server.mjs' '${project}'`,
      );
    }
    expect(connect('powershell', 'C:/Users/robin/Harbor.sbd', 'C:/Program Files/Storiiboard/mcp/server.mjs').kind).toBe('command');
  });
});

describe('what Claude Code would expand, or a Mac takes away, gets nothing', () => {
  it('`${` in either path: none; `$` alone: JSON', () => {
    for (const shell of SHELLS) {
      const project = projectAt(shell, 'Harbor ${HOME} Lights.sbd');
      expect(connect(shell, project)).toEqual({ kind: 'none', why: 'expands' });
      const folder = projectAt(shell, `\${API_KEY}${SEP[shell]}Harbor.sbd`);
      expect(connect(shell, folder)).toEqual({ kind: 'none', why: 'expands' });
      const plain = projectAt(shell, 'Harbor.sbd');
      expect(connect(shell, plain, SERVER[shell].replace('Storiiboard', 'Storiiboard${X}'))).toEqual({ kind: 'none', why: 'expands' });
      const dollar = projectAt(shell, 'Harbor $HOME Lights.sbd');
      expect(connect(shell, dollar).kind).toBe('json');
      expect(connect(shell, projectAt(shell, 'Harbor $ {HOME}.sbd')).kind).toBe('json');
    }
  });

  it('`AppTranslocation`: none', () => {
    const server = '/private/var/folders/ab/xyz/T/AppTranslocation/0A1B2C3D-4E5F/d/Storiiboard.app/Contents/Resources/mcp/server.mjs';
    expect(connect('posix', projectAt('posix', 'Harbor.sbd'), server)).toEqual({ kind: 'none', why: 'moved' });
    // Only a folder of that name: a project called so is no matter.
    expect(connect('posix', projectAt('posix', 'AppTranslocation.sbd')).kind).toBe('command');
  });

  it('takes only a name serverName makes', () => {
    const project = projectAt('posix', 'Harbor.sbd');
    for (const name of ['claude; rm', 'storiiboard-Harbor-0000000a', 'storiiboard-harbor', '', `storiiboard-${'a'.repeat(30)}-00000000`]) {
      expect(() => connection({ server: SERVER.posix, project, name, shell: 'posix' }), name).toThrow();
    }
  });
});

describe('the server’s name', () => {
  const NAMES = [...HOSTILE.map((h) => `Harbor${h.text}Lights`), ...ORDINARY, '', '   ', '---', '$(touch pwned)', 'İstanbul ß Æ ﬁ', '撮影'];

  it('is only a to z, 0 to 9 and hyphens, never over 33, the same twice', () => {
    for (const shell of SHELLS) {
      for (const name of NAMES) {
        const made = serverName(name, ID, projectAt(shell, `${name}.sbd`), shell);
        expect(made, JSON.stringify(name)).toMatch(/^storiiboard-(?:[a-z0-9]+(?:-[a-z0-9]+)*-)?[0-9a-f]{8}$/);
        expect(made.length, JSON.stringify(name)).toBeLessThanOrEqual(33);
        expect(serverName(name, ID, projectAt(shell, `${name}.sbd`), shell)).toBe(made);
      }
    }
    expect(serverName('Rodaje del Puerto (Día 2)', ID, '/x.sbd', 'posix')).toMatch(/^storiiboard-rodaje-del-p-[0-9a-f]{8}$/);
    expect(serverName('Harbor Lights', ID, '/x.sbd', 'posix')).toMatch(/^storiiboard-harbor-light-[0-9a-f]{8}$/);
    // Cut at 12, then no hyphen at the end.
    expect(serverName('Harbor Light s', ID, '/x.sbd', 'posix')).toMatch(/^storiiboard-harbor-light-[0-9a-f]{8}$/);
    expect(serverName('Harbor Ligh t', ID, '/x.sbd', 'posix')).toMatch(/^storiiboard-harbor-ligh-[0-9a-f]{8}$/);
    // Nothing left: no slug, one hyphen.
    expect(serverName('撮影', ID, '/x.sbd', 'posix')).toMatch(/^storiiboard-[0-9a-f]{8}$/);
    expect(serverName('Ça va', ID, '/x.sbd', 'posix')).toMatch(/^storiiboard-ca-va-[0-9a-f]{8}$/);
  });

  it('differs for one name in two folders, two ids at one path, and two long names alike at the start', () => {
    const a = serverName('Harbor Lights', ID, '/Users/robin/A/Harbor Lights.sbd', 'posix');
    const b = serverName('Harbor Lights', ID, '/Users/robin/B/Harbor Lights.sbd', 'posix');
    expect(a).not.toBe(b);
    const other = '9b2e7c41-0d3f-4a5b-8c6d-7e8f9a0b1c2d';
    expect(serverName('Harbor Lights', other, '/Users/robin/A/Harbor Lights.sbd', 'posix')).not.toBe(a);
    const long1 = serverName('Harbor Lights Day One', ID, '/Users/robin/Harbor Lights Day One.sbd', 'posix');
    const long2 = serverName('Harbor Lights Day Two', ID, '/Users/robin/Harbor Lights Day Two.sbd', 'posix');
    expect(long1).not.toBe(long2);
    // Case doesn't tell files apart on Windows.
    expect(serverName('Harbor', ID, 'C:\\Users\\Robin\\Harbor.sbd', 'powershell')).toBe(serverName('Harbor', ID, 'c:\\users\\robin\\HARBOR.sbd', 'powershell'));
  });

  it('keeps every tool’s full name within 64', () => {
    const longest = serverName('Harbor Lights at the Pier', ID, '/x.sbd', 'posix');
    expect(longest.length).toBe(33);
    for (const tool of ASSISTANT_TOOLS) expect(`mcp__${longest}__${tool.name}`.length, tool.name).toBeLessThanOrEqual(64);
  });

  it('writes JSON strings with escapes for all but the plain characters', () => {
    expect(jsonString('C:\\a b/c:(d)')).toBe('"C:\\\\a b/c:(d)"');
    expect(jsonString("it's $x")).toBe('"it\\u0027s \\u0024x"');
    expect(jsonString('\u{1F3AC}')).toBe('"\\uD83C\\uDFAC"');
    expect(JSON.parse(jsonString('a\u2028b"c\\'))).toBe('a\u2028b"c\\');
  });
});
