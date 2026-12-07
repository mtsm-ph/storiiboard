import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, setLocale, t } from '../core/i18n';
import {
  commandShellFor,
  newToken,
  portAllowed,
  quotedPath,
  RANDOM_PORTS,
  randomPort,
  startCommand,
  switchOff,
  switchOn,
  tokenHash,
  type McpHttpChange,
  type McpHttpState,
  type McpHttpStore,
} from './mcpHttp';
import { LocalHttpPanel } from './preferences/LocalHttpPanel';

// Settings → AI assistant → Local HTTP (7.10): on makes a token and writes only its hash, off clears, and a new token
// changes the hash. The server (mcp/src/http.ts) hashes the token's text the same way: SHA-256 of its UTF-8, in hex.

/** A store that keeps every write, as Rust's file would hold it. */
function fakeStore() {
  const writes: McpHttpChange[] = [];
  let state: McpHttpState = { on: false, port: null };
  const store: McpHttpStore = {
    read: () => Promise.resolve(state),
    write: (change) => {
      writes.push(change);
      state = change.on ? { on: true, port: change.port } : { on: false, port: null };
      return Promise.resolve(state);
    },
  };
  return { store, writes };
}

const start = getLocale();
afterEach(() => {
  setLocale(start);
});

describe('the Local HTTP switch (7.10)', () => {
  it('makes a 32-byte base64url token, new each time', () => {
    const a = newToken();
    const b = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  it('hashes the token as the server does', async () => {
    const token = newToken();
    expect(await tokenHash(token)).toBe(createHash('sha256').update(token, 'utf8').digest('hex'));
  });

  it('on writes the port and the hash, never the token, and hands the token back once', async () => {
    const { store, writes } = fakeStore();
    const port = randomPort();
    const { token, state } = await switchOn(store, port);
    expect(state).toEqual({ on: true, port });
    expect(writes).toEqual([{ on: true, port, tokenSha256: await tokenHash(token) }]);
    expect(JSON.stringify(writes)).not.toContain(token);
  });

  it('off clears it, and a new token (off, then on) writes another hash', async () => {
    const { store, writes } = fakeStore();
    const first = await switchOn(store, 47900);
    expect(await switchOff(store)).toEqual({ on: false, port: null });
    const second = await switchOn(store, 47900);
    expect(writes.map((w) => w.on)).toEqual([true, false, true]);
    expect(writes[1]).toEqual({ on: false });
    const [one, , two] = writes;
    expect(one?.on === true && two?.on === true && one.tokenSha256 !== two.tokenSha256).toBe(true);
    expect(second.token).not.toBe(first.token);
  });

  it('takes a port from 1024 to 65535 only', () => {
    const port = randomPort();
    expect(portAllowed(port)).toBe(true);
    expect(port).toBeGreaterThanOrEqual(40000);
    for (const port of [0, 80, 1023, 65536, 47821.5, Number.NaN]) expect(portAllowed(port), String(port)).toBe(false);
  });

  it('picks a fresh port from 40000 to 59999, never a fixed default (round 2)', () => {
    expect(RANDOM_PORTS).toEqual({ lowest: 40000, highest: 59999 });
    const ports = Array.from({ length: 200 }, () => randomPort());
    for (const port of ports) {
      expect(Number.isInteger(port), String(port)).toBe(true);
      expect(port, String(port)).toBeGreaterThanOrEqual(40000);
      expect(port, String(port)).toBeLessThanOrEqual(59999);
    }
    // 200 draws from 20 000 ports: all alike would mean it isn't random.
    expect(new Set(ports).size).toBeGreaterThan(150);
  });

  it('shows the switch, off, with its line and the port, in English and Spanish', () => {
    const { store } = fakeStore();
    const html = renderToString(createElement(LocalHttpPanel, { store })).replaceAll('<!-- -->', '');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain(t('assistant.http.switch'));
    expect(html).toContain('127.0.0.1');
    // The port field holds a port picked at random, from 40000 to 59999.
    const shown = Number(/value="(\d+)"/.exec(html)?.[1]);
    expect(shown).toBeGreaterThanOrEqual(RANDOM_PORTS.lowest);
    expect(shown).toBeLessThanOrEqual(RANDOM_PORTS.highest);
    setLocale('es');
    expect(renderToString(createElement(LocalHttpPanel, { store }))).toContain('HTTP local');
  });

  it('says it is set in the desktop app where there is no store', () => {
    expect(renderToString(createElement(LocalHttpPanel, { store: null }))).toContain(t('assistant.http.unavailable'));
  });
});

describe('the start command can’t run what a path hides (7.10 round 2)', () => {
  it('writes it for PowerShell on Windows and a POSIX shell elsewhere', () => {
    expect(commandShellFor('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120')).toBe('powershell');
    expect(commandShellFor('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')).toBe('posix');
    expect(commandShellFor('Mozilla/5.0 (X11; Linux x86_64)')).toBe('posix');
  });

  it('quotes a path in PowerShell’s single quotes, a quote doubled, so nothing in it runs', () => {
    const at = (name: string) => quotedPath(`C:/Users/robin/Shoots/${name}`, 'powershell');
    expect(at('Harbor $(Write-Output PWNED).sbd')).toBe(`'C:/Users/robin/Shoots/Harbor $(Write-Output PWNED).sbd'`);
    expect(at('Harbor `whoami`.sbd')).toBe(`'C:/Users/robin/Shoots/Harbor \`whoami\`.sbd'`);
    expect(at('Harbor %PATH%.sbd')).toBe(`'C:/Users/robin/Shoots/Harbor %PATH%.sbd'`);
    expect(at('Robin’s Harbor.sbd')).toBe(`'C:/Users/robin/Shoots/Robin’’s Harbor.sbd'`);
    expect(at("Robin's Harbor.sbd")).toBe(`'C:/Users/robin/Shoots/Robin''s Harbor.sbd'`);
    expect(at("'; Write-Output PWNED; '.sbd")).toBe(`'C:/Users/robin/Shoots/''; Write-Output PWNED; ''.sbd'`);
    // Inside, every quote is doubled, so the string can only end at the last character.
    const quoted = at("a'b‘c’d‚e‛f.sbd") ?? '';
    expect(quoted.slice(1, -1).replace(/(['‘’‚‛])\1/g, '')).not.toMatch(/['‘’‚‛]/);
    // A double quote can't be in a Windows file name, and a newline ends the command: the placeholder instead.
    expect(at('Harbor ".sbd')).toBeNull();
    expect(at('Harbor\nWrite-Output PWNED.sbd')).toBeNull();
  });

  it('quotes a path in POSIX single quotes on a Mac, an apostrophe closed, escaped and reopened', () => {
    const at = (name: string) => quotedPath(`/Users/robin/Shoots/${name}`, 'posix');
    expect(at('Harbor $(echo PWNED).sbd')).toBe(`'/Users/robin/Shoots/Harbor $(echo PWNED).sbd'`);
    expect(at('Harbor `whoami`.sbd')).toBe(`'/Users/robin/Shoots/Harbor \`whoami\`.sbd'`);
    expect(at('Harbor %PATH% $HOME.sbd')).toBe(`'/Users/robin/Shoots/Harbor %PATH% $HOME.sbd'`);
    expect(at("Robin's Harbor.sbd")).toBe(`'/Users/robin/Shoots/Robin'\\''s Harbor.sbd'`);
    expect(at('Harbor "Lights".sbd')).toBe(`'/Users/robin/Shoots/Harbor "Lights".sbd'`);
    for (const name of ['Harbor\n.sbd', 'Harbor\r.sbd', 'Harbor\u0007.sbd', 'Harbor\u2028.sbd', 'Harbor\u202e.sbd']) expect(at(name), JSON.stringify(name)).toBeNull();
  });

  it('shows the placeholder, and says why, for a path it can’t carry', () => {
    expect(startCommand('/Users/robin/Shoots/Harbor $(echo PWNED).sbd', 'path/to/project.sbd', 'posix')).toEqual({
      command: `node mcp/dist/server.js --http '/Users/robin/Shoots/Harbor $(echo PWNED).sbd'`,
      unsafe: false,
    });
    expect(startCommand('C:/Users/robin/Harbor\n.sbd', 'path/to/project.sbd', 'powershell')).toEqual({ command: `node mcp/dist/server.js --http 'path/to/project.sbd'`, unsafe: true });
    expect(startCommand(null, 'ruta/al/proyecto.sbd', 'posix')).toEqual({ command: `node mcp/dist/server.js --http 'ruta/al/proyecto.sbd'`, unsafe: false });
  });
});
