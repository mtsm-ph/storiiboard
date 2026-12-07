import { invoke } from '@tauri-apps/api/core';
import { fileMode } from './fileAccess';

// Local HTTP for the MCP server (7.10, Phase 7 decision 15): this computer's switch, never the project's. On makes a
// token here, shows it once and forgets it: only its SHA-256 goes to Rust, which keeps it with the port in
// `mcp-http.json` in the app's data folder (src-tauri/src/mcp_http.rs), where the server (mcp/src/http.ts) checks every
// request against it. Off clears it, so the token stops working; on again makes a new one. The app never starts the
// server.

/** The port offered first (mcp/src/http.ts's DEFAULT_PORT): high enough to be free on most computers. */
export const DEFAULT_PORT = 47821;
export const LOWEST_PORT = 1024;
export const HIGHEST_PORT = 65535;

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
