import { createHash, randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ASSISTANT_TOOLS } from '../../src/core/model/assistantTools';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { appDataFolder, fromLoopback, hostAllowed, HttpRefused, parseArgs, readSwitch, refusal, startHttp, tokenMatches } from '../src/http';
import { serveOn } from '../src/server';
import { CONTACTS, writeHarborLights } from './fixture';

// Local HTTP (7.10, Phase 7 decision 15): a real node:http server on 127.0.0.1, its switch in a temp settings file as the
// app writes it (src-tauri/src/mcp_http.rs), the fixture project, and the SDK's own HTTP client. Every refusal, the same
// tools as stdio, and the token in nothing the server says or logs. Made-up paths and people only.

const folder = makeTestFolder();
const project = folder.path('Harbor Lights.sbd');
const settings = folder.path('mcp-http.json');

/** A token as Settings makes one: 32 random bytes, base64url. */
const newToken = () => randomBytes(32).toString('base64url');
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function switchOn(port: number, token: string): void {
  writeFileSync(settings, JSON.stringify({ on: true, port, token_sha256: sha256(token) }));
}

/** A port nobody is listening on right now: one the system hands out, let go of again. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => { resolve(); }));
  return port;
}

interface Raw {
  status: number;
  body: string;
  headers: IncomingHttpHeaders;
}

/** A request as anything on this computer could send it, every header as given (a browser's Origin, a rebound Host). */
function raw(port: number, headers: Record<string, string>, body = '{}', method = 'POST'): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const asked = request({ host: '127.0.0.1', port, method, path: '/mcp', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } }, (answer) => {
      let text = '';
      answer.setEncoding('utf8');
      answer.on('data', (chunk: string) => (text += chunk));
      answer.on('end', () => {
        resolve({ status: answer.statusCode ?? 0, body: text, headers: answer.headers });
      });
    });
    asked.on('error', reject);
    asked.end(body);
  });
}

const INITIALIZE = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '0' } } });

let port: number;
let token: string;
let server: Server | null = null;
const logged: string[] = [];

async function start(): Promise<Server> {
  server = await startHttp({ serve: (transport) => serveOn([project], transport), settings, log: (line) => logged.push(line) });
  return server;
}

async function connect(withToken: string): Promise<Client> {
  const c = new Client({ name: 'storiiboard-http-test', version: '0.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${String(port)}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${withToken}` } } }));
  return c;
}

beforeAll(async () => {
  await writeHarborLights(project);
});

beforeEach(async () => {
  port = await freePort();
  token = newToken();
  switchOn(port, token);
  logged.length = 0;
});

afterEach(async () => {
  const s = server;
  server = null;
  if (s) await new Promise<void>((resolve) => s.close(() => { resolve(); }));
});

afterAll(() => {
  folder.remove();
});

describe('local HTTP (7.10)', () => {
  it('listens on 127.0.0.1 only, at the switch’s port', async () => {
    const s = await start();
    expect(s.address()).toEqual({ address: '127.0.0.1', family: 'IPv4', port });
    expect(logged).toEqual([`Storiiboard's MCP server is listening on http://127.0.0.1:${String(port)}/mcp`]);
  });

  it('won’t start while the switch is off or its file is missing', async () => {
    writeFileSync(settings, JSON.stringify({ on: false }));
    await expect(start()).rejects.toBeInstanceOf(HttpRefused);
    rmSync(settings);
    await expect(start()).rejects.toBeInstanceOf(HttpRefused);
  });

  it('lists the same tools as stdio and calls one, with the token', async () => {
    await start();
    const c = await connect(token);
    try {
      const { tools } = await c.listTools();
      // The one list stdio's server registers too (server.test.ts checks stdio against it).
      expect(tools.map((t) => t.name).sort()).toEqual(ASSISTANT_TOOLS.map((t) => t.name).sort());
      const result = await c.callTool({ name: 'project_summary', arguments: {} });
      const text = (result.content as { text?: string }[]).map((part) => part.text ?? '').join('');
      expect(result.isError).not.toBe(true);
      expect(JSON.parse(text)).toMatchObject({ project: { title: 'Harbor Lights' } });
      // No contact detail, as over stdio, and nothing of the token in what it said.
      for (const value of Object.values(CONTACTS)) expect(text).not.toContain(String(value));
      expect(text).not.toContain(token);
    } finally {
      await c.close();
    }
  });

  it('refuses any Origin at all, a web page’s or the app’s own, with 403', async () => {
    await start();
    for (const origin of ['https://evil.example', 'http://127.0.0.1:' + String(port), 'null', 'tauri://localhost']) {
      const answer = await raw(port, { Origin: origin, Authorization: `Bearer ${token}` }, INITIALIZE);
      expect(answer.status, origin).toBe(403);
      expect(answer.body).toBe('Refused: requests from web pages are not accepted.\n');
    }
  });

  it('refuses a missing or wrong token with 401, and the old token after a new one', async () => {
    await start();
    const missing = await raw(port, {}, INITIALIZE);
    expect(missing.status).toBe(401);
    expect(missing.headers['www-authenticate']).toBe('Bearer');
    expect((await raw(port, { Authorization: `Bearer ${newToken()}` }, INITIALIZE)).status).toBe(401);
    expect((await raw(port, { Authorization: token }, INITIALIZE)).status).toBe(401);
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(200);
    // Off and on again in Settings: a new token, and the old one stops working at once.
    const old = token;
    token = newToken();
    switchOn(port, token);
    const answer = await raw(port, { Authorization: `Bearer ${old}` }, INITIALIZE);
    expect(answer.status).toBe(401);
    expect(answer.body).toBe('Refused: the token is missing or not the one Settings showed.\n');
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(200);
  });

  it('refuses a Host other than 127.0.0.1 or localhost at its port with 403 (DNS rebinding)', async () => {
    await start();
    for (const host of ['evil.example', `evil.example:${String(port)}`, '127.0.0.1', `127.0.0.1:${String(port + 1)}`, `[::1]:${String(port)}`, `0.0.0.0:${String(port)}`]) {
      const answer = await raw(port, { Host: host, Authorization: `Bearer ${token}` }, INITIALIZE);
      expect(answer.status, host).toBe(403);
      expect(answer.body).toBe('Refused: the Host must be 127.0.0.1 or localhost at this port.\n');
    }
    expect((await raw(port, { Host: `localhost:${String(port)}`, Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(200);
  });

  it('refuses every request with 503 once the switch is off or its file is gone, before reading the token', async () => {
    await start();
    writeFileSync(settings, JSON.stringify({ on: false }));
    const off = await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE);
    expect(off.status).toBe(503);
    expect(off.body).toBe('Local HTTP is off in Storiiboard’s Settings → AI assistant.\n');
    rmSync(settings);
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(503);
    // On again, at another port than the one listened on: still off for this server.
    switchOn(port + 1, token);
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(503);
  });

  it('never echoes the request, and logs nothing but where it listens', async () => {
    await start();
    const asked = `Bearer ${token}x`;
    const answers = [
      await raw(port, { Authorization: asked, Origin: 'https://evil.example/' + token }, INITIALIZE),
      await raw(port, { Authorization: asked }, INITIALIZE),
      await raw(port, { Authorization: asked, Host: `${token}.example` }, INITIALIZE),
    ];
    for (const answer of answers) {
      expect(answer.body).not.toContain(token);
      expect(JSON.stringify(answer.headers)).not.toContain(token);
    }
    expect(logged.join('\n')).not.toContain(token);
    expect(logged.join('\n')).not.toContain(folder.dir);
  });

  it('offers no standing stream: GET is 405 after the checks', async () => {
    await start();
    expect((await raw(port, {}, '', 'GET')).status).toBe(401);
    const answer = await raw(port, { Authorization: `Bearer ${token}` }, '', 'GET');
    expect(answer.status).toBe(405);
    expect(answer.headers.allow).toBe('POST, DELETE');
  });
});

describe('local HTTP’s checks, each on its own', () => {
  it('takes only 127.0.0.1 as where a request comes from', () => {
    expect(fromLoopback('127.0.0.1')).toBe(true);
    expect(fromLoopback('::ffff:127.0.0.1')).toBe(true);
    for (const address of ['192.168.1.20', '::ffff:192.168.1.20', '10.0.0.5', '127.0.0.2', '::1', '', undefined]) expect(fromLoopback(address), String(address)).toBe(false);
    // As a whole request: a correct one from another machine's address is refused before anything else is read.
    const headers = { host: '127.0.0.1:47821', authorization: 'Bearer x' };
    expect(refusal({ address: '192.168.1.20', headers }, 47821, settings)).toMatchObject({ status: 403 });
  });

  it('reads the Host, the token and the file exactly', () => {
    expect(hostAllowed('127.0.0.1:47821', 47821)).toBe(true);
    expect(hostAllowed('LOCALHOST:47821', 47821)).toBe(true);
    expect(hostAllowed('localhost', 47821)).toBe(false);
    expect(hostAllowed(undefined, 47821)).toBe(false);
    const t = newToken();
    const hash = Buffer.from(sha256(t), 'hex');
    expect(tokenMatches(`Bearer ${t}`, hash)).toBe(true);
    expect(tokenMatches(`bearer ${t}`, hash)).toBe(false);
    expect(tokenMatches(`Bearer ${t} `, hash)).toBe(false);
    expect(tokenMatches(undefined, hash)).toBe(false);
    const file = folder.path('switch.json');
    for (const text of ['', 'not json', '[]', '{"on":true}', '{"on":true,"port":47821,"token_sha256":"AB"}', `{"on":"true","port":47821,"token_sha256":"${'a'.repeat(64)}"}`, `{"on":true,"port":80,"token_sha256":"${'a'.repeat(64)}"}`]) {
      writeFileSync(file, text);
      expect(readSwitch(file), text).toEqual({ on: false });
    }
    writeFileSync(file, JSON.stringify({ on: true, port: 47821, token_sha256: 'a'.repeat(64) }));
    expect(readSwitch(file)).toEqual({ on: true, port: 47821, hash: Buffer.from('a'.repeat(64), 'hex') });
  });

  it('finds the app’s data folder as Tauri names it, or says it can’t', () => {
    expect(appDataFolder('win32', { APPDATA: 'C:\\Users\\robin\\AppData\\Roaming' })).toMatch(/^C:[\\/]Users[\\/]robin[\\/]AppData[\\/]Roaming[\\/]app\.storiiboard\.desktop$/);
    expect(appDataFolder('darwin', { HOME: '/Users/robin' })?.split('\\').join('/')).toBe('/Users/robin/Library/Application Support/app.storiiboard.desktop');
    expect(appDataFolder('linux', { HOME: '/home/robin' })?.split('\\').join('/')).toBe('/home/robin/.local/share/app.storiiboard.desktop');
    expect(appDataFolder('linux', { HOME: '/home/robin', XDG_DATA_HOME: '/data/robin' })?.split('\\').join('/')).toBe('/data/robin/app.storiiboard.desktop');
    expect(appDataFolder('darwin', {})).toBeNull();
    expect(appDataFolder('linux', { HOME: 'relative' })).toBeNull();
  });

  it('reads --http and --settings from the command line, the rest as projects', () => {
    expect(parseArgs(['--http', '/Users/robin/Shoots/Harbor Lights.sbd'])).toEqual({ http: true, settings: null, projects: ['/Users/robin/Shoots/Harbor Lights.sbd'] });
    expect(parseArgs(['a.sbd', '--settings', '/tmp/mcp-http.json', '--http', 'b.sbd'])).toEqual({ http: true, settings: '/tmp/mcp-http.json', projects: ['a.sbd', 'b.sbd'] });
    expect(parseArgs(['a.sbd'])).toEqual({ http: false, settings: null, projects: ['a.sbd'] });
  });
});
