import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, setLocale, t } from '../core/i18n';
import { DEFAULT_PORT, newToken, portAllowed, switchOff, switchOn, tokenHash, type McpHttpChange, type McpHttpState, type McpHttpStore } from './mcpHttp';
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
    const { token, state } = await switchOn(store, DEFAULT_PORT);
    expect(state).toEqual({ on: true, port: DEFAULT_PORT });
    expect(writes).toEqual([{ on: true, port: DEFAULT_PORT, tokenSha256: await tokenHash(token) }]);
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
    expect(portAllowed(DEFAULT_PORT)).toBe(true);
    expect(DEFAULT_PORT).toBeGreaterThan(40000);
    for (const port of [0, 80, 1023, 65536, 47821.5, Number.NaN]) expect(portAllowed(port), String(port)).toBe(false);
  });

  it('shows the switch, off, with its line and the port, in English and Spanish', () => {
    const { store } = fakeStore();
    const html = renderToString(createElement(LocalHttpPanel, { store })).replaceAll('<!-- -->', '');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain(t('assistant.http.switch'));
    expect(html).toContain('127.0.0.1');
    expect(html).toContain(`value="${String(DEFAULT_PORT)}"`);
    setLocale('es');
    expect(renderToString(createElement(LocalHttpPanel, { store }))).toContain('HTTP local');
  });

  it('says it is set in the desktop app where there is no store', () => {
    expect(renderToString(createElement(LocalHttpPanel, { store: null }))).toContain(t('assistant.http.unavailable'));
  });
});
