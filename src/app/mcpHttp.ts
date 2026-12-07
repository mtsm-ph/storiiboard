import { invoke } from '@tauri-apps/api/core';
import { fileMode } from './fileAccess';

// Local HTTP for the MCP server (7.10, Phase 7 decision 15): this computer's switch, never the project's. On makes a
// token here, shows it once and forgets it: only its SHA-256 goes to Rust, which keeps it with the port in
// `mcp-http.json` in the app's data folder (src-tauri/src/mcp_http.rs), where the server (mcp/src/http.ts) checks every
// request against it. Off clears it, so the token stops working; on again makes a new one. The app never starts the
// server.

export const LOWEST_PORT = 1024;
export const HIGHEST_PORT = 65535;
/**
 * The range a port is picked from (round 3): above the ports other tools usually take, and below every system's
 * dynamic (ephemeral) range, so an outgoing connection is never handed it: Linux's starts at 32768, Windows' and a
 * Mac's at 49152. Fresh each time, never a fixed default, so something that took a known port can't sit waiting for
 * the token. Windows may still reserve a block anywhere (Hyper-V, WSL): the app tries the port before writing it, and
 * the server says what to do when listen is refused.
 */
export const RANDOM_PORTS = { lowest: 20000, highest: 32767 } as const;

/** A port picked at random from RANDOM_PORTS, evenly (a draw past the last whole run of the range is drawn again). */
export function randomPort(): number {
  const span = RANDOM_PORTS.highest - RANDOM_PORTS.lowest + 1;
  const limit = Math.floor(0x1_0000_0000 / span) * span;
  const draw = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(draw);
    const value = draw[0] ?? 0;
    if (value < limit) return RANDOM_PORTS.lowest + (value % span);
  }
}

/**
 * Which shell the start command is written for: on Windows, PowerShell and Command Prompt alike; elsewhere a POSIX shell
 * (sh, bash, zsh), fish or pwsh.
 */
export type CommandShell = 'powershell' | 'posix';

export const commandShellFor = (userAgent: string): CommandShell => (/Windows/i.test(userAgent) ? 'powershell' : 'posix');

/**
 * The characters a path may hold to be shown in the command (round 3): an allow-list, never a list of what to refuse,
 * so whatever no one thought of shows the placeholder. Letters and digits of any script, space, `. _ - , + ( ) [ ] @ =
 * ~`, and the system's separators: on Windows `\`, `:` and `/` (Windows takes `/` as a separator too, and the memory
 * build's paths use it); elsewhere `/`. Not one of them means anything inside the quotes used below: none of
 * `& ^ % ! " $` or a backtick, which cmd and PowerShell read inside double quotes, and none of `' \ $` or a backtick,
 * which sh, bash, zsh, fish and pwsh read inside single quotes. Combining marks (`\p{M}`) count with the letters: a Mac
 * may store "é" as e plus a mark, and no shell gives a mark any meaning. Control, format, bidi and zero-width characters
 * are neither letters, marks nor digits, so what is seen is what runs.
 */
const SAFE_PATH = {
  powershell: /^[\p{L}\p{M}\p{N} ._\-,+()[\]@=~\\:/]+$/u,
  posix: /^[\p{L}\p{M}\p{N} ._\-,+()[\]@=~/]+$/u,
} as const satisfies Record<CommandShell, RegExp>;

/**
 * Characters that draw nothing (round 4): some of them are letters or marks by Unicode's categories (U+034F, the
 * variation selectors, the Mongolian and Khmer ones, the Hangul fillers U+115F, U+1160, U+3164, U+FFA0), so SAFE_PATH
 * alone would let them through unseen. A path holding any shows the placeholder.
 */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;

/** The quotes the path is shown in: double on Windows (cmd has no single quotes), single elsewhere. */
const QUOTE: Record<CommandShell, string> = { powershell: '"', posix: "'" };

/**
 * A path as one quoted word for the shell, or null when a character in it isn't in SAFE_PATH. On Windows a path ending in
 * `\` is refused too: before the closing quote it would read as an escaped quote on the way to node.
 */
export function quotedPath(path: string, shell: CommandShell): string | null {
  if (path === '' || !SAFE_PATH[shell].test(path) || INVISIBLE.test(path)) return null;
  if (shell === 'powershell' && path.endsWith('\\')) return null;
  return `${QUOTE[shell]}${path}${QUOTE[shell]}`;
}

/**
 * The command that starts the server for a project: a command, not words to translate. With no project, or a path that
 * can't be shown safely, the placeholder (`unsafe` says which, so Settings can say why). The placeholder is the app's
 * own words, so it is quoted as it is.
 */
export function startCommand(path: string | null, placeholder: string, shell: CommandShell): { command: string; unsafe: boolean } {
  const quoted = path === null ? null : quotedPath(path, shell);
  const word = quoted ?? `${QUOTE[shell]}${placeholder}${QUOTE[shell]}`;
  return { command: `node mcp/dist/server.js --http ${word}`, unsafe: path !== null && quoted === null };
}

/** The switch as Settings shows it: never the hash. */
export interface McpHttpState {
  on: boolean;
  port: number | null;
}

/** What setting the switch writes: on with a port and the token's hash, or off. */
export type McpHttpChange = { on: true; port: number; tokenSha256: string } | { on: false };

export interface McpHttpStore {
  read(): Promise<McpHttpState>;
  write(change: McpHttpChange): Promise<McpHttpState>;
}

const stateOf = (value: unknown): McpHttpState => {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const port = typeof v.port === 'number' && Number.isInteger(v.port) ? v.port : null;
  return v.on === true && port !== null ? { on: true, port } : { on: false, port: null };
};

export const tauriMcpHttp: McpHttpStore = {
  read: async () => stateOf(await invoke<unknown>('mcp_http_read')),
  write: async (change) =>
    stateOf(
      change.on
        ? await invoke<unknown>('mcp_http_write', { on: true, port: change.port, tokenSha256: change.tokenSha256 })
        : await invoke<unknown>('mcp_http_write', { on: false }),
    ),
};

/** The memory build's stand-in (the end-to-end tests): the same file, in localStorage, as Recent is kept there. */
export const MEMORY_KEY = 'storiiboard.app-data.mcp-http.json';

const memoryMcpHttp: McpHttpStore = {
  read: () => {
    try {
      const file = JSON.parse(globalThis.localStorage.getItem(MEMORY_KEY) ?? 'null') as unknown;
      return Promise.resolve(stateOf(file));
    } catch {
      return Promise.resolve({ on: false, port: null });
    }
  },
  write: (change) => {
    const file = change.on ? { on: true, port: change.port, token_sha256: change.tokenSha256 } : { on: false };
    globalThis.localStorage.setItem(MEMORY_KEY, JSON.stringify(file));
    return Promise.resolve(stateOf(file));
  },
};

/** This build's switch: the desktop app's file, the memory build's stand-in, or none in a plain browser. */
export const mcpHttp: McpHttpStore | null = fileMode === 'desktop' ? tauriMcpHttp : fileMode === 'memory' ? memoryMcpHttp : null;

/** A new token: 32 random bytes as base64url (43 characters), the form mcp/src/http.ts reads. */
export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** The token's SHA-256 as lowercase hex, of its text as UTF-8: what the server hashes from the request. */
export async function tokenHash(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const portAllowed = (port: number): boolean => Number.isInteger(port) && port >= LOWEST_PORT && port <= HIGHEST_PORT;

/** Switches on with a new token: writes only its hash, and hands the token back to be shown once. */
export async function switchOn(store: McpHttpStore, port: number): Promise<{ token: string; state: McpHttpState }> {
  const token = newToken();
  const state = await store.write({ on: true, port, tokenSha256: await tokenHash(token) });
  return { token, state };
}

/**
 * Rust's refusal when the port can't be had on 127.0.0.1 right now (round 3): it binds the port briefly before writing
 * on, and says this, word for word (src-tauri/src/mcp_http.rs's PORT_IN_USE), when it can't.
 */
export const PORT_IN_USE = 'mcp-http: the port is in use';

/** How many random ports are tried before saying they were all in use. */
export const PORT_TRIES = 5;

export const isPortInUse = (error: unknown): boolean => error === PORT_IN_USE || (error instanceof Error && error.message === PORT_IN_USE);

/**
 * Thrown by switchOnFree when the port (a typed one, or every random one tried) is in use. `typed` (round 4): the
 * person chose it, so switching on again would try the same port; the words say to choose another instead.
 */
export class PortInUse extends Error {
  constructor(
    readonly port: number,
    readonly typed = false,
  ) {
    super(PORT_IN_USE);
  }
}

/** The words for a PortInUse: a typed port asks for another; a random one may simply be drawn again. */
export const portInUseKey = (error: PortInUse): 'assistant.http.portInUseTyped' | 'assistant.http.portInUse' =>
  error.typed ? 'assistant.http.portInUseTyped' : 'assistant.http.portInUse';

/**
 * switchOn at a port that's free: a port picked at random is drawn again when it's in use, up to PORT_TRIES in all; a
 * typed one (`retry` false) is the person's choice, so its being in use is said (PortInUse) rather than changed.
 */
export async function switchOnFree(
  store: McpHttpStore,
  port: number,
  retry: boolean,
  draw: () => number = randomPort,
): Promise<{ token: string; state: McpHttpState }> {
  let trying = port;
  for (let tried = 1; ; tried += 1) {
    try {
      return await switchOn(store, trying);
    } catch (error) {
      if (!isPortInUse(error)) throw error;
      if (!retry || tried >= PORT_TRIES) throw new PortInUse(trying, !retry);
      trying = draw();
    }
  }
}

/** Switches off: the token stops working at the server's next request. */
export function switchOff(store: McpHttpStore): Promise<McpHttpState> {
  return store.write({ on: false });
}
