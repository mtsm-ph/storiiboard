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
 * The range a port is picked from (round 2): above the ports other tools usually take, below the systems' ephemeral
 * ones. Fresh each time, never a fixed default, so something that took a known port can't sit waiting for the token.
 */
export const RANDOM_PORTS = { lowest: 40000, highest: 59999 } as const;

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

/** Which shell the start command is written for: PowerShell on Windows, a POSIX shell (zsh, bash) elsewhere. */
export type CommandShell = 'powershell' | 'posix';

export const commandShellFor = (userAgent: string): CommandShell => (/Windows/i.test(userAgent) ? 'powershell' : 'posix');

/**
 * Code points no single-quoted path is shown with (round 2): control characters (a newline would end the command where
 * it's pasted), the marks that reorder text on screen and the Unicode line and paragraph separators, so what is seen
 * is what runs. Written as numbers: a regular expression of them would be unreadable, and a source file can't hold some.
 */
const UNSHOWABLE: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x200e, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

// By code point, on purpose: a mark is a code point whatever it sits in, and quotes are single code points.
const unshowable = (path: string): boolean =>
  Array.from(path).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return UNSHOWABLE.some(([low, high]) => code >= low && code <= high);
  });

/** PowerShell reads its curly single quotes as single quotes too, so each is doubled like `'`. */
const POWERSHELL_QUOTES = new Set([0x27, 0x2018, 0x2019, 0x201a, 0x201b].map((code) => String.fromCodePoint(code)));

/**
 * A path as one single-quoted word for the shell, or null when it can't be carried safely: inside single quotes
 * nothing runs (`$(…)`, backticks, `%VAR%`, `$VAR`). PowerShell doubles a quote; POSIX ends the quote, adds `\'` and
 * opens it again. On Windows a `"` can't be in a file name and would be mangled on the way to node, so it is refused.
 */
export function quotedPath(path: string, shell: CommandShell): string | null {
  if (path === '' || unshowable(path)) return null;
  if (shell === 'powershell') {
    if (path.includes('"')) return null;
    return `'${Array.from(path).map((char) => (POWERSHELL_QUOTES.has(char) ? char + char : char)).join('')}'`;
  }
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command that starts the server for a project: a command, not words to translate. With no project, or a path that
 * can't be quoted safely, the placeholder (`unsafe` says which, so Settings can say why).
 */
export function startCommand(path: string | null, placeholder: string, shell: CommandShell): { command: string; unsafe: boolean } {
  const quoted = path === null ? null : quotedPath(path, shell);
  const word = quoted ?? quotedPath(placeholder, shell) ?? `'path/to/project.sbd'`;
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

/** Switches off: the token stops working at the server's next request. */
export function switchOff(store: McpHttpStore): Promise<McpHttpState> {
  return store.write({ on: false });
}
