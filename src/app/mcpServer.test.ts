import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Where the MCP server the app ships is (Connect Claude Code): the desktop app asks Rust (mcp_server_path, no
// arguments), the memory build answers a made-up installed path for its system or what a test put in, and a plain
// browser has none.

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock('@tauri-apps/api/core', () => tauri);

const { MEMORY_KEY, MEMORY_PATHS, mcpServerPath, mcpServerPathFor, memoryMcpServerPath, tauriMcpServerPath } = await import('./mcpServer');

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

/** A Storage in memory, as the webview's localStorage. */
function memoryStorage(): Storage {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    clear: () => {
      kept.clear();
    },
    getItem: (key) => kept.get(key) ?? null,
    key: (index) => [...kept.keys()][index] ?? null,
    removeItem: (key) => {
      kept.delete(key);
    },
    setItem: (key, value) => {
      kept.set(key, value);
    },
  };
}

beforeEach(() => {
  tauri.invoke.mockReset();
  vi.stubGlobal('localStorage', memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('where the MCP server is', () => {
  it('in the desktop app, asks Rust by the command’s name with no arguments, and hands its text back as it came', async () => {
    tauri.invoke.mockResolvedValueOnce('C:\\Program Files\\Storiiboard\\mcp\\server.mjs');
    const ask = mcpServerPathFor('desktop');
    expect(ask).toBe(tauriMcpServerPath);
    await expect(ask?.()).resolves.toBe('C:\\Program Files\\Storiiboard\\mcp\\server.mjs');
    expect(tauri.invoke.mock.calls).toEqual([['mcp_server_path']]);
  });

  it('in the desktop app, passes Rust’s line on a missing server on', async () => {
    const missing = 'The assistant\'s server isn\'t in this copy of Storiiboard. Reinstalling Storiiboard puts it back.';
    tauri.invoke.mockRejectedValueOnce(missing);
    await expect(tauriMcpServerPath()).rejects.toBe(missing);
  });

  it('in the memory build, answers an installed app’s made-up place on each system, and asks Rust nothing', async () => {
    await expect(memoryMcpServerPath(WINDOWS)).resolves.toBe('C:/Program Files/Storiiboard/mcp/server.mjs');
    await expect(memoryMcpServerPath(MAC)).resolves.toBe('/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs');
    expect(MEMORY_PATHS).toEqual({ powershell: 'C:/Program Files/Storiiboard/mcp/server.mjs', posix: '/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs' });
    expect(mcpServerPathFor('memory')).not.toBeNull();
    expect(tauri.invoke).not.toHaveBeenCalled();
  });

  it('in the memory build, answers what a test put in localStorage, on any system', async () => {
    localStorage.setItem(MEMORY_KEY, '/home/robin/Harbor Lights/mcp/server.mjs');
    expect(MEMORY_KEY).toBe('storiiboard.app-data.mcp-server-path');
    await expect(memoryMcpServerPath(WINDOWS)).resolves.toBe('/home/robin/Harbor Lights/mcp/server.mjs');
    await expect(mcpServerPathFor('memory')?.()).resolves.toBe('/home/robin/Harbor Lights/mcp/server.mjs');
  });

  it('has none in a plain browser, which this test is', () => {
    expect(mcpServerPathFor('none')).toBeNull();
    expect(mcpServerPath).toBeNull();
  });
});
