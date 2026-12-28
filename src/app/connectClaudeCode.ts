import type { CommandShell } from './mcpHttp';

// Connect Claude Code (Kevin, Dec 8 and Dec 12): the one command that adds Storiiboard's MCP server to Claude Code for the
// open project, written as text for the person to paste. The app runs nothing: it only shows and copies it.
//
// This is a trust boundary. The command goes into a shell, and a project's name, or a folder above it, can come from
// someone else (a shared drive, an unzipped download). So a path goes into the command only when every character in it
// is on an allow-list of what can't mean anything to the shell it's written for; this file never lists what to refuse,
// so whatever no one thought of keeps the path out of the command. Such a path is offered as JSON for `.mcp.json`
// instead, where every character off the same list is written as an escape, so even that text, pasted into a shell by
// mistake, holds nothing a shell reads.
//
// src/app/mcpHttp.ts (Local HTTP's start command) keeps its own rules on purpose: the two are reviewed apart.

/** Longest path offered at all: far past any real one, and short enough that the window shows it whole. */
export const LONGEST_PATH = 1000;

/** Longest server name: Claude Code names a tool `mcp__<server>__<tool>`, and a tool's full name must fit in 64. */
export const LONGEST_SERVER_NAME = 33;

/**
 * What any path may hold, character by character: letters and their marks of any language (a Mac may store "é" as e
 * plus a combining mark), decimal digits of any script, the plain space U+0020, `. _ - ( )` and the straight apostrophe.
 * None of these means anything inside single quotes in PowerShell, zsh or bash, but the apostrophe, which `quoted`
 * escapes each shell's way. Separators come apart (SEPARATOR), as they differ by system.
 */
const PLAIN_CHARACTER = /^[\p{L}\p{M}\p{Nd} ._\-()']$/u;

/**
 * Characters that draw nothing. Some are letters or marks by Unicode's categories (U+034F, the variation selectors, the
 * Hangul fillers U+115F, U+1160, U+3164, U+FFA0), so PLAIN_CHARACTER alone would let them through unseen: what is seen
 * must be what runs.
 */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;

/**
 * Letters and marks that look like a quote, a pipe or an exclamation mark, and that Windows' old code pages turn into
 * one on the way to a program that isn't Unicode (checked on the 55 code pages Windows 11 has): the Spacing Modifier
 * Letters U+02B0 to U+02FF (ʺ, ʹ, ʼ), the combining double line U+030E, the click letters U+01C0 (ǀ) and U+01C3 (ǃ), and
 * the Greek numeral sign U+0374, which is ʹ once normalized. The accents a Mac stores apart (grave, acute, circumflex,
 * tilde, diaeresis) stay plain: ordinary names hold them, and both programs the command reaches, Claude Code and node,
 * read it as Unicode.
 */
const LOOKS_LIKE_A_SIGN = /[\u030E\u0374\u01C0\u01C3\u02B0-\u02FF]/u;

/** Each system's separators: `/` everywhere; Windows also takes `\` (and `:` after a drive letter, see plainPath). */
const SEPARATOR: Record<CommandShell, RegExp> = { powershell: /[\\/]/, posix: /\// };

/**
 * Absolute only: a relative path would mean something else wherever the command is pasted, and one starting with `-`
 * would read as an option. On a Mac (or Linux), `/…`. On Windows a drive and a separator (`C:\…`, `C:/…`), or a share
 * (`\\server\share\…`); never `\…` or `C:…`, which hang on the folder the shell is in.
 */
const ABSOLUTE: Record<CommandShell, RegExp> = {
  powershell: /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+\\.)/,
  posix: /^\//,
};

/** One character as each shell may have it in a path: plain, or a separator of that system. */
function plainCharacter(character: string, shell: CommandShell): boolean {
  if (INVISIBLE.test(character) || LOOKS_LIKE_A_SIGN.test(character)) return false;
  return PLAIN_CHARACTER.test(character) || SEPARATOR[shell].test(character);
}

/**
 * True only when the path can go into the command as it is: absolute, at most LONGEST_PATH characters, not ending in a
 * separator (on Windows a `\` before the closing quote would escape it on the way to node), and every character plain.
 * On Windows the one `:` allowed is the one right after a leading drive letter: anywhere else it names a stream, and
 * it is never needed.
 */
export function plainPath(path: string, shell: CommandShell): boolean {
  if (path.length === 0 || path.length > LONGEST_PATH) return false;
  if (!ABSOLUTE[shell].test(path)) return false;
  // By code point, not UTF-16 unit: a letter outside the BMP is one character, a lone surrogate is none of the plain ones.
  const characters = Array.from(path);
  const last = characters.at(-1) ?? '';
  if (SEPARATOR[shell].test(last)) return false;
  return characters.every((character, at) => {
    if (character === ':') return shell === 'powershell' && at === 1 && /^[A-Za-z]$/.test(characters[0] ?? '');
    return plainCharacter(character, shell);
  });
}

/** A project's path as the command takes it: plain, and the file a project is (`.sbd`, in any case). */
export const plainProjectPath = (path: string, shell: CommandShell): boolean => plainPath(path, shell) && /\.sbd$/i.test(path);

/**
 * A plain path as one word for the shell, in single quotes, never double: inside single quotes PowerShell, zsh and bash
 * read nothing but the closing quote. The apostrophe is that quote, so PowerShell's way doubles it, and zsh's and bash's
 * close the quote, add an escaped one and open again (`'\''`). Throws for a path that isn't plain: nothing else may
 * reach a command.
 */
export function quoted(path: string, shell: CommandShell): string {
  if (!plainPath(path, shell)) throw new Error('Only a plain path goes into a command.');
  return shell === 'powershell' ? `'${path.replaceAll("'", "''")}'` : `'${path.replaceAll("'", "'\\''")}'`;
}

/**
 * An apostrophe whose escape can end the quotes in a shell other than the one the command is written for: on a Mac any
 * of them (`'\''` read by PowerShell, which a Mac can run too), on Windows one right after a `\` (read by fish).
 */
const SPILLS_ELSEWHERE: Record<CommandShell, RegExp> = { powershell: /\\'/, posix: /'/ };

/**
 * True when the two paths can do nothing even pasted in the wrong shell, once or twice. Brackets are the one plain thing
 * that means something outside quotes: PowerShell and fish run what they hold. So a command never holds brackets and an
 * apostrophe that could leave them outside the quotes elsewhere, whichever of the two paths has which.
 */
function inertAnywhere(server: string, project: string, shell: CommandShell): boolean {
  const paths = `${server}\n${project}`;
  return !/[()]/.test(paths) || !SPILLS_ELSEWHERE[shell].test(paths);
}

/** FNV-1a, 32 bits, over UTF-8 bytes: only to tell projects apart, never a secret. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Longest slug: with `storiiboard-`, a hyphen and the 8 digits, LONGEST_SERVER_NAME. */
const LONGEST_SLUG = 12;

/**
 * The name Claude Code lists the server under: `storiiboard-` + a slug of the project's name + `-` + 8 hex digits. Only
 * a to z, 0 to 9 and hyphens, so the name is safe in a command without quotes and in every tool's full name. The slug
 * is the name's NFKD with its marks off ("Día" is "dia"), lower case, anything else a hyphen, at most 12 characters;
 * a name with no such letters has no slug. The digits differ for each project, so two projects of one name each get
 * their own server: they hash the project's id with its path (lower case on Windows, where case doesn't tell files
 * apart). The id is in it so the digits give nothing away about a path.
 */
export function serverName(projectName: string, projectId: string, path: string, shell: CommandShell): string {
  const slug = projectName
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, LONGEST_SLUG)
    .replace(/-+$/, '');
  const where = shell === 'powershell' ? path.toLowerCase() : path;
  const digits = fnv1a(`${projectId}\n${where}`).toString(16).padStart(8, '0');
  return slug === '' ? `storiiboard-${digits}` : `storiiboard-${slug}-${digits}`;
}

/** A server name as serverName makes them: checked again before it goes into a command, where it has no quotes. */
const SERVER_NAME = /^storiiboard-(?:[a-z0-9]+(?:-[a-z0-9]+)*-)?[0-9a-f]{8}$/;

/**
 * What may stand as itself in a JSON string here: the plain characters without the apostrophe, and `/` and `:`. Every
 * other one is written as `\uXXXX`, so no quote, `$`, backtick, `;`, `&`, `|`, `<`, `>`, `%`, `^`, `!`, line end or
 * invisible character is ever in the text as itself, and the text does nothing even pasted into a shell by mistake.
 */
const JSON_PLAIN = /^[\p{L}\p{M}\p{Nd} ._\-()/:]$/u;

/** A JSON string of `text`, by JSON_PLAIN: a backslash as `\\`, any other character off the list as its UTF-16 units. */
export function jsonString(text: string): string {
  let out = '"';
  for (const character of text) {
    if (character === '\\') out += '\\\\';
    else if (JSON_PLAIN.test(character) && !INVISIBLE.test(character) && !LOOKS_LIKE_A_SIGN.test(character)) out += character;
    else {
      for (let at = 0; at < character.length; at += 1) out += `\\u${character.charCodeAt(at).toString(16).toUpperCase().padStart(4, '0')}`;
    }
  }
  return `${out}"`;
}

/**
 * Where macOS runs a downloaded app it hasn't moved yet (Gatekeeper's App Translocation): a temporary place, gone when
 * the app quits, so a server path there would stop working.
 */
const moved = (server: string): boolean => server.split(/[\\/]/).some((folder) => folder.toLowerCase() === 'apptranslocation');

export type Connection =
  | { kind: 'command'; add: string; remove: string }
  | { kind: 'json'; json: string; remove: string }
  | { kind: 'none'; why: 'expands' | 'moved' };

/**
 * What the window offers for the server at `server` and the project at `project`, as `name`:
 * - none when either path holds `${`: Claude Code reads `${NAME}` in a server's arguments as an environment variable, in
 *   `.mcp.json` and in its own settings alike, so such a name could put one of the person's secrets where the server's
 *   answers name it;
 * - none when the server is in a place a Mac takes away (`AppTranslocation`);
 * - the command to paste, once, when both paths are plain, and inert in any shell (inertAnywhere);
 * - otherwise the same server as JSON for `.mcp.json`, written by jsonString.
 */
export function connection({ server, project, name, shell }: { server: string; project: string; name: string; shell: CommandShell }): Connection {
  if (!SERVER_NAME.test(name) || name.length > LONGEST_SERVER_NAME) throw new Error('A server name is only what serverName makes.');
  if (server.includes('${') || project.includes('${')) return { kind: 'none', why: 'expands' };
  if (shell === 'posix' && moved(server)) return { kind: 'none', why: 'moved' };
  if (plainPath(server, shell) && plainProjectPath(project, shell) && inertAnywhere(server, project, shell)) {
    return {
      kind: 'command',
      add: `claude mcp add --scope user ${name} -- node ${quoted(server, shell)} ${quoted(project, shell)}`,
      remove: `claude mcp remove --scope user ${name}`,
    };
  }
  const json = [
    '{',
    '  "mcpServers": {',
    `    "${name}": {`,
    '      "command": "node",',
    '      "args": [',
    `        ${jsonString(server)},`,
    `        ${jsonString(project)}`,
    '      ]',
    '    }',
    '  }',
    '}',
  ].join('\n');
  return { kind: 'json', json, remove: `claude mcp remove --scope project ${name}` };
}
