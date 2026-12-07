import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, setLocale, t } from '../core/i18n';
import {
  commandShellFor,
  isPortInUse,
  newToken,
  PORT_IN_USE,
  PORT_TRIES,
  portAllowed,
  PortInUse,
  portInUseKey,
  quotedPath,
  RANDOM_PORTS,
  randomPort,
  startCommand,
  switchOff,
  switchOn,
  switchOnFree,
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
    expect(port).toBeGreaterThanOrEqual(20000);
    for (const port of [0, 80, 1023, 65536, 47821.5, Number.NaN]) expect(portAllowed(port), String(port)).toBe(false);
  });

  it('picks a fresh port from 20000 to 32767, below every system’s dynamic range, never a fixed default (round 3)', () => {
    expect(RANDOM_PORTS).toEqual({ lowest: 20000, highest: 32767 });
    // Linux's dynamic range starts at 32768, Windows' and a Mac's at 49152.
    expect(RANDOM_PORTS.highest).toBeLessThan(32768);
    const ports = Array.from({ length: 200 }, () => randomPort());
    for (const port of ports) {
      expect(Number.isInteger(port), String(port)).toBe(true);
      expect(port, String(port)).toBeGreaterThanOrEqual(20000);
      expect(port, String(port)).toBeLessThanOrEqual(32767);
    }
    // 200 draws from 12 768 ports: all alike would mean it isn't random.
    expect(new Set(ports).size).toBeGreaterThan(150);
  });

  it('draws another random port when the one picked is in use, and says so for a typed one (round 3)', async () => {
    // A store whose ports in `taken` are in use, as Rust refuses them.
    const taken = new Set([21000, 22000, 23000, 24000, 25000, 26000]);
    const tried: number[] = [];
    const { store: inner, writes } = fakeStore();
    const store: McpHttpStore = {
      read: () => inner.read(),
      write: (change) => {
        if (change.on) {
          tried.push(change.port);
          if (taken.has(change.port)) return Promise.reject(new Error(PORT_IN_USE));
        }
        return inner.write(change);
      },
    };
    const draws = (ports: number[]) => () => ports.shift() ?? 0;
    // Picked at random: two in use, the third free.
    const made = await switchOnFree(store, 21000, true, draws([22000, 31000, 32000]));
    expect(tried).toEqual([21000, 22000, 31000]);
    expect(made.state).toEqual({ on: true, port: 31000 });
    expect(writes).toEqual([{ on: true, port: 31000, tokenSha256: await tokenHash(made.token) }]);
    // Typed: tried once, never changed, and said to be in use.
    tried.length = 0;
    const typed = await switchOnFree(store, 23000, false, draws([31000])).then(
      () => null,
      (error: unknown) => error,
    );
    expect(typed).toBeInstanceOf(PortInUse);
    expect((typed as PortInUse).port).toBe(23000);
    expect(tried).toEqual([23000]);
    // Every random one in use: PORT_TRIES in all, then said.
    tried.length = 0;
    const all = await switchOnFree(store, 22000, true, draws([23000, 24000, 25000, 26000, 31000])).then(
      () => null,
      (error: unknown) => error,
    );
    expect(PORT_TRIES).toBe(5);
    expect(all).toBeInstanceOf(PortInUse);
    expect(tried).toEqual([22000, 23000, 24000, 25000, 26000]);
    // Any other refusal is passed on as it is, never retried; Tauri's rejection is the bare string.
    expect(isPortInUse(PORT_IN_USE)).toBe(true);
    expect(isPortInUse(new Error(PORT_IN_USE))).toBe(true);
    expect(isPortInUse('The port must be from 1024 to 65535.')).toBe(false);
    const broken: McpHttpStore = { read: () => inner.read(), write: () => Promise.reject(new Error('disk full')) };
    await expect(switchOnFree(broken, 21000, true, draws([31000]))).rejects.toThrow('disk full');
    // Its words, in English and Spanish.
    expect(t('assistant.http.portInUse', { port: '23000' })).toBe('Port 23000 is in use on this computer. Type another port, or switch Local HTTP on again to try a new one.');
    setLocale('es');
    expect(t('assistant.http.portInUse', { port: '23000' })).toContain('El puerto 23000 está en uso');
  });

  it('says to choose another port when a typed one is in use, and to switch on again when a random one is (round 4)', async () => {
    const store: McpHttpStore = {
      read: () => Promise.resolve({ on: false, port: null }),
      write: (change) => (change.on ? Promise.reject(new Error(PORT_IN_USE)) : Promise.resolve({ on: false, port: null })),
    };
    const caught = (work: Promise<unknown>) =>
      work.then(
        () => null,
        (error: unknown) => error,
      );
    const typed = await caught(switchOnFree(store, 23000, false, () => 31000));
    const random = await caught(switchOnFree(store, 21000, true, () => 31000));
    expect(typed).toBeInstanceOf(PortInUse);
    expect(random).toBeInstanceOf(PortInUse);
    expect((typed as PortInUse).typed).toBe(true);
    expect((random as PortInUse).typed).toBe(false);
    expect(portInUseKey(typed as PortInUse)).toBe('assistant.http.portInUseTyped');
    expect(portInUseKey(random as PortInUse)).toBe('assistant.http.portInUse');
    expect(t(portInUseKey(typed as PortInUse), { port: '23000' })).toBe(
      'Port 23000 is in use on this computer: choose another port. If Storiiboard’s own server is still running there, stop it first.',
    );
    expect(t(portInUseKey(typed as PortInUse), { port: '23000' })).not.toContain('switch Local HTTP on again');
    expect(t(portInUseKey(random as PortInUse), { port: '31000' })).toContain('switch Local HTTP on again to try a new one');
    setLocale('es');
    expect(t(portInUseKey(typed as PortInUse), { port: '23000' })).toBe(
      'El puerto 23000 está en uso en esta computadora: elige otro puerto. Si el propio servidor de Storiiboard sigue en marcha ahí, detenlo primero.',
    );
    expect(t(portInUseKey(random as PortInUse), { port: '31000' })).toContain('vuelve a activar HTTP local para probar uno nuevo');
  });

  it('shows the switch, off, with its line and the port, in English and Spanish', () => {
    const { store } = fakeStore();
    const html = renderToString(createElement(LocalHttpPanel, { store })).replaceAll('<!-- -->', '');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain(t('assistant.http.switch'));
    expect(html).toContain('127.0.0.1');
    // The port field holds a port picked at random, from 20000 to 32767.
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

  it('shows nothing on Windows a shell could read as code: each of these is left out (round 3’s allow-list)', () => {
    const at = (name: string) => quotedPath(`C:/Users/robin/Shoots/${name}`, 'powershell');
    expect(at('Harbor $(Write-Output PWNED).sbd')).toBeNull();
    expect(at('Harbor `whoami`.sbd')).toBeNull();
    expect(at('Harbor %PATH%.sbd')).toBeNull();
    expect(at('Robin’s Harbor.sbd')).toBeNull();
    expect(at("Robin's Harbor.sbd")).toBeNull();
    expect(at("'; Write-Output PWNED; '.sbd")).toBeNull();
    expect(at("a'b‘c’d‚e‛f.sbd")).toBeNull();
    // A double quote can't be in a Windows file name, and a newline ends the command: the placeholder instead.
    expect(at('Harbor ".sbd')).toBeNull();
    expect(at('Harbor\nWrite-Output PWNED.sbd')).toBeNull();
  });

  it('shows nothing on a Mac a shell could read as code: each of these is left out (round 3’s allow-list)', () => {
    const at = (name: string) => quotedPath(`/Users/robin/Shoots/${name}`, 'posix');
    expect(at('Harbor $(echo PWNED).sbd')).toBeNull();
    expect(at('Harbor `whoami`.sbd')).toBeNull();
    expect(at('Harbor %PATH% $HOME.sbd')).toBeNull();
    expect(at("Robin's Harbor.sbd")).toBeNull();
    expect(at('Harbor "Lights".sbd')).toBeNull();
    for (const name of ['Harbor\n.sbd', 'Harbor\r.sbd', 'Harbor\u0007.sbd', 'Harbor\u2028.sbd', 'Harbor\u202e.sbd']) expect(at(name), JSON.stringify(name)).toBeNull();
  });

  it('shows the placeholder, and says why, for a path it can’t carry', () => {
    expect(startCommand('/Users/robin/Shoots/Harbor $(echo PWNED).sbd', 'path/to/project.sbd', 'posix')).toEqual({
      command: `node mcp/dist/server.js --http 'path/to/project.sbd'`,
      unsafe: true,
    });
    expect(startCommand('C:/Users/robin/Harbor\n.sbd', 'path/to/project.sbd', 'powershell')).toEqual({ command: `node mcp/dist/server.js --http "path/to/project.sbd"`, unsafe: true });
    expect(startCommand(null, 'ruta/al/proyecto.sbd', 'posix')).toEqual({ command: `node mcp/dist/server.js --http 'ruta/al/proyecto.sbd'`, unsafe: false });
  });
});

describe('the start command shows a path only when every character is in its safe set (7.10 round 3)', () => {
  // Each of these could run something in cmd, PowerShell or a POSIX shell, or show one thing and run another.
  const HOSTILE = [
    'Harbor & calc & rem .sbd',
    '%PATH%',
    '!x!',
    '^',
    "X\\';open -a Calculator;\\'.sbd",
    "a'$(calc)'.sbd",
    'Harbor\u200dLights.sbd',
    'Harbor\u061cLights.sbd',
    '\ufeffHarbor.sbd',
    'Harbor;calc.sbd',
    'Harbor|calc.sbd',
    'Harbor<in>.sbd',
    'Harbor*?.sbd',
    'Harbor#1.sbd',
    'Harbor\u200bLights.sbd',
    'Harbor\u2066.sbd',
    'Harbor\u00ad.sbd',
    // Round 4: invisible, yet a mark (U+034F, U+FE0F) or a letter (U+3164) by category.
    'Harbor\u034fLights.sbd',
    'Harbor\ufe0f.sbd',
    'Harbor\u3164Lights.sbd',
  ];

  it('shows the placeholder for every one, on Windows and on a Mac', () => {
    for (const name of HOSTILE) {
      const windows = startCommand(`C:\\Users\\robin\\Shoots\\${name}`, 'path/to/project.sbd', 'powershell');
      expect(windows, JSON.stringify(name)).toEqual({ command: `node mcp/dist/server.js --http "path/to/project.sbd"`, unsafe: true });
      const mac = startCommand(`/Users/robin/Shoots/${name}`, 'path/to/project.sbd', 'posix');
      expect(mac, JSON.stringify(name)).toEqual({ command: `node mcp/dist/server.js --http 'path/to/project.sbd'`, unsafe: true });
    }
  });

  it('shows an ordinary path, with spaces, accents, brackets and a hyphen, in double quotes on Windows and single elsewhere', () => {
    const name = 'Rodaje del Puerto (Día 2) [v3] - Ñandú, Café+Té @ 9=1 ~ copia_2.sbd';
    expect(startCommand(`C:\\Users\\robin\\Shoots\\${name}`, 'path/to/project.sbd', 'powershell')).toEqual({
      command: `node mcp/dist/server.js --http "C:\\Users\\robin\\Shoots\\${name}"`,
      unsafe: false,
    });
    expect(startCommand(`/Users/robin/Shoots/${name}`, 'path/to/project.sbd', 'posix')).toEqual({
      command: `node mcp/dist/server.js --http '/Users/robin/Shoots/${name}'`,
      unsafe: false,
    });
    // Letters and digits of any script.
    expect(quotedPath('/Users/robin/撮影/ハーバー 2.sbd', 'posix')).toBe(`'/Users/robin/撮影/ハーバー 2.sbd'`);
    // A Mac may store "é" as e plus a combining mark (NFD): still an ordinary name.
    const decomposed = '/Users/robin/Shoots/Café.sbd';
    expect(quotedPath(decomposed, 'posix')).toBe(`'${decomposed}'`);
    expect(quotedPath(decomposed.normalize('NFC'), 'posix')).toBe(`'${decomposed.normalize('NFC')}'`);
  });

  it('still shows an NFD accented name once invisible characters are refused (round 4)', () => {
    const nfd = '/Users/robin/Shoots/Café Niño.sbd'.normalize('NFD');
    expect(nfd).toContain('e\u0301');
    expect(quotedPath(nfd, 'posix')).toBe(`'${nfd}'`);
    const windows = 'C:\\Users\\robin\\Shoots\\Café Niño.sbd'.normalize('NFD');
    expect(quotedPath(windows, 'powershell')).toBe(`"${windows}"`);
  });

  it('takes each system’s separators only: `\\` and `:` on Windows, never on a Mac; and no `\\` before the closing quote', () => {
    expect(quotedPath('C:\\Users\\robin\\Harbor.sbd', 'posix')).toBeNull();
    expect(quotedPath('/Users/robin/Harbor:Lights.sbd', 'posix')).toBeNull();
    expect(quotedPath('C:\\Users\\robin\\Harbor.sbd', 'powershell')).toBe(`"C:\\Users\\robin\\Harbor.sbd"`);
    // Before the closing quote, a `\` would escape it on the way to node.
    expect(quotedPath('C:\\Users\\robin\\', 'powershell')).toBeNull();
  });

  it('keeps “for PowerShell” on Windows, saying it works in Command Prompt too, in English and Spanish', () => {
    expect(t('assistant.http.commandPowerShell')).toBe('Command to start the server, for PowerShell (it works in Command Prompt too)');
    setLocale('es');
    expect(t('assistant.http.commandPowerShell')).toBe('Comando para iniciar el servidor, para PowerShell (también funciona en el Símbolo del sistema)');
  });
});
