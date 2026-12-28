import { invoke } from '@tauri-apps/api/core';
import { fileMode, type FileMode } from './fileAccess';
import { commandShellFor } from './mcpHttp';

// The MCP server the app ships (Connect Claude Code): one file among the installed app's resources, which the person's
// own Node starts. The page only asks Rust where it is (src-tauri/src/mcp_server.rs) and gets the path as text; nothing
// here starts, opens or reads it.

/** The memory build's stand-in (the end-to-end tests): what a test put here, kept as Recent is. */
export const MEMORY_KEY = 'storiiboard.app-data.mcp-server-path';

/** Where the memory build says the server is when no test said: an installed app's place on each system, made up. */
export const MEMORY_PATHS = {
  powershell: 'C:/Program Files/Storiiboard/mcp/server.mjs',
  posix: '/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs',
} as const;

/** The desktop app's answer: the server's full path, or Rust's line on why it isn't there. */
export const tauriMcpServerPath = (): Promise<string> => invoke<string>('mcp_server_path');

/** The memory build's answer, for the system `userAgent` names. */
export function memoryMcpServerPath(userAgent: string = globalThis.navigator.userAgent): Promise<string> {
  return Promise.resolve(globalThis.localStorage.getItem(MEMORY_KEY) ?? MEMORY_PATHS[commandShellFor(userAgent)]);
}

/** Which builds have the server: the desktop app and the memory build; a plain browser has none (null). */
export function mcpServerPathFor(mode: FileMode): (() => Promise<string>) | null {
  return mode === 'desktop' ? tauriMcpServerPath : mode === 'memory' ? () => memoryMcpServerPath() : null;
}

/** This build's: where the server is, or null when this build has none. */
export const mcpServerPath = mcpServerPathFor(fileMode);
