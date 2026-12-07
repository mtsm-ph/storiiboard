import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request, Server, type IncomingHttpHeaders } from 'node:http';
import { Socket, type AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { ASSISTANT_TOOLS } from '../../src/core/model/assistantTools';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import {
  appDataFolder,
  fromLoopback,
  hostAllowed,
  HttpRefused,
  LIMITS,
  parseArgs,
  readSettingsStrict,
  readSwitch,
  refusal,
  settingsFileRefusal,
  settingsFileRefused,
  startHttp,
  stillOn,
  targetUrl,
  tokenMatches,
} from '../src/http';
import { main, serveOn, startFailure } from '../src/server';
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
function raw(port: number, headers: Record<string, string>, body = '{}', method = 'POST', path = '/mcp'): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const asked = request({ host: '127.0.0.1', port, method, path, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } }, (answer) => {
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

/**
 * A POST whose body comes in two parts: the headers and the first half, then, once the server has checked them and is
 * reading the body, `meanwhile` (the switch changed in Settings), then the rest. Fired from the server's own 'request'
 * event (round 3), never a timer: its handler has run the checks synchronously and is waiting on the body by then, so
 * the change always lands between the checks and the body's end, and only the re-check after the body can catch it.
 */
function slow(port: number, headers: Record<string, string>, body: string, meanwhile: () => void): Promise<Raw> {
  const listening = server;
  if (listening === null) return Promise.reject(new Error('slow() needs the server started'));
  return new Promise((resolve, reject) => {
    const asked = request(
      { host: '127.0.0.1', port, method: 'POST', path: '/mcp', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': String(Buffer.byteLength(body)), ...headers } },
      (answer) => {
        let text = '';
        answer.setEncoding('utf8');
        answer.on('data', (chunk: string) => (text += chunk));
        answer.on('end', () => {
          resolve({ status: answer.statusCode ?? 0, body: text, headers: answer.headers });
        });
      },
    );
    asked.on('error', reject);
    const half = Math.floor(body.length / 2);
    listening.once('request', () => {
      setImmediate(() => {
        meanwhile();
        asked.end(body.slice(half));
      });
    });
    asked.write(body.slice(0, half));
  });
}

/** A promise and the function that settles it, made before it is waited on. */
function deferred(): { promise: Promise<void>; settle: () => void } {
  let settle: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

/** main run with its stderr kept: what it said, and the exit code it set (restored after). */
async function runMain(argv: string[]): Promise<{ said: string[]; code: typeof process.exitCode }> {
  const said: string[] = [];
  const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said.push(String(chunk));
    return true;
  });
  const before = process.exitCode;
  try {
    await main(argv);
    return { said, code: process.exitCode };
  } finally {
    write.mockRestore();
    process.exitCode = before;
  }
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

/**
 * The server listens and never asks (round 2): every socket connect and every fetch while a test runs is seen, and one
 * whose stack passes through the server's code (mcp/src, or the SDK's server side) is the server asking. The test's own
 * client (node:http's request, the SDK's client) asks from the test's frames, so it is counted but never the server's.
 */
const SERVER_SIDE = /[\\/]mcp[\\/]src[\\/]|[\\/]@modelcontextprotocol[\\/]sdk[\\/]dist[\\/][^\\/]+[\\/]server[\\/]/;
const asked = { connect: 0, fetch: 0, byServer: [] as string[] };
let spies: MockInstance[] = [];

function note(kind: 'connect' | 'fetch'): void {
  asked[kind] += 1;
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 100;
  const stack = new Error().stack ?? '';
  Error.stackTraceLimit = limit;
  if (SERVER_SIDE.test(stack)) asked.byServer.push(`${kind}: ${stack}`);
}

beforeEach(async () => {
  port = await freePort();
  token = newToken();
  switchOn(port, token);
  logged.length = 0;
  asked.connect = 0;
  asked.fetch = 0;
  asked.byServer = [];
  // Held to be called with the socket as `this`, below.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const realConnect = Socket.prototype.connect;
  const realFetch = globalThis.fetch;
  spies = [
    vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (this: Socket, ...args: unknown[]) {
      note('connect');
      return (realConnect as (...a: unknown[]) => Socket).apply(this, args);
    }),
    vi.spyOn(globalThis, 'fetch').mockImplementation((...args: Parameters<typeof fetch>) => {
      note('fetch');
      return realFetch(...args);
    }),
  ];
});

afterEach(async () => {
  // The server closes first (round 3), so anything it does while closing is still seen by the spies.
  const s = server;
  server = null;
  if (s) await new Promise<void>((resolve) => s.close(() => { resolve(); }));
  for (const spy of spies) spy.mockRestore();
  spies = [];
  // Whatever the test did, the server made no connection and no fetch of its own.
  expect(asked.byServer).toEqual([]);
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
    // The spies saw the test's own client connect and fetch, and nothing of the server's (round 2).
    expect(asked.connect).toBeGreaterThan(0);
    expect(asked.fetch).toBeGreaterThan(0);
    expect(asked.byServer).toEqual([]);
    expect(SERVER_SIDE.test('    at handle (file:///C:/Users/robin/storiiboard/mcp/src/http.ts:250:7)')).toBe(true);
    expect(SERVER_SIDE.test('    at x (/home/robin/storiiboard/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js:1:1)')).toBe(true);
    expect(SERVER_SIDE.test('    at x (/home/robin/storiiboard/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js:1:1)')).toBe(false);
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

  it('refuses a Host other than 127.0.0.1 at its port with 403 (DNS rebinding), localhost included (round 2)', async () => {
    await start();
    for (const host of [
      'evil.example',
      `evil.example:${String(port)}`,
      '127.0.0.1',
      `127.0.0.1:${String(port + 1)}`,
      `[::1]:${String(port)}`,
      `0.0.0.0:${String(port)}`,
      `localhost:${String(port)}`,
      `LOCALHOST:${String(port)}`,
    ]) {
      const answer = await raw(port, { Host: host, Authorization: `Bearer ${token}` }, INITIALIZE);
      expect(answer.status, host).toBe(403);
      expect(answer.body).toBe('Refused: the Host must be 127.0.0.1 at this port.\n');
    }
    expect((await raw(port, { Host: `127.0.0.1:${String(port)}`, Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(200);
  });

  it('refuses a request whose target isn’t a path here with a fixed 400, after the checks (round 2)', async () => {
    await start();
    for (const target of [`http://127.0.0.1:${String(port)}/mcp`, 'http://evil.example/mcp', '//evil.example/mcp', '/\\evil.example/mcp', '*']) {
      const answer = await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE, 'POST', target);
      expect(answer.status, target).toBe(400);
      expect(answer.body, target).toBe('Refused: the request must name a path on this server.\n');
    }
    // A bare word isn't a request target at all: node:http's parser answers 400 itself before the server sees it.
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE, 'POST', 'mcp')).status).toBe(400);
    // Without the token, the token's refusal comes first, as for every request.
    expect((await raw(port, {}, INITIALIZE, 'POST', 'http://evil.example/mcp')).status).toBe(401);
    expect(targetUrl('/mcp?x=1', port)?.href).toBe(`http://127.0.0.1:${String(port)}/mcp?x=1`);
    for (const target of [undefined, '', 'mcp', '*', '//evil.example', '/\\evil.example', 'http://127.0.0.1/mcp']) expect(targetUrl(target, port), String(target)).toBeNull();
  });

  it('refuses with 503 when switched off or given a new token while the body was still coming (round 2)', async () => {
    await start();
    const changes = [
      () => {
        writeFileSync(settings, JSON.stringify({ on: false }));
      },
      () => {
        switchOn(port, newToken());
      },
    ];
    for (const change of changes) {
      switchOn(port, token);
      const { status, body } = await slow(port, { Authorization: `Bearer ${token}` }, INITIALIZE, change);
      expect(status).toBe(503);
      expect(body).toBe('Local HTTP is off in Storiiboard’s Settings → AI assistant.\n');
    }
    // Left on throughout, the same slow request is answered.
    switchOn(port, token);
    expect((await slow(port, { Authorization: `Bearer ${token}` }, INITIALIZE, () => undefined)).status).toBe(200);
  });

  it('refuses with 503, and sends nothing of the answer, when switched off while a tool was running (round 3)', async () => {
    // The seam: the server's own `serve` option, given a server whose one tool waits until the test lets it go.
    const calls: { entered: ReturnType<typeof deferred>; gate: ReturnType<typeof deferred> }[] = [];
    const next = () => {
      const call = { entered: deferred(), gate: deferred() };
      calls.push(call);
      return call;
    };
    server = await startHttp({
      settings,
      serve: async (transport) => {
        const held = new McpServer({ name: 'holding', version: '0.0.0' });
        held.registerTool('hold', { description: 'Waits for the test.' }, async () => {
          const call = calls.shift();
          call?.entered.settle();
          await call?.gate.promise;
          return { content: [{ type: 'text', text: 'the held answer' }] };
        });
        await held.connect(transport);
        return held;
      },
    });
    const c = await connect(token);
    try {
      // On throughout: answered.
      const kept = next();
      const answered = c.callTool({ name: 'hold', arguments: {} });
      await kept.entered.promise;
      kept.gate.settle();
      expect(JSON.stringify((await answered).content)).toContain('the held answer');
      // Switched off while the tool ran: the answer it made isn't sent.
      const cut = next();
      const refused = c.callTool({ name: 'hold', arguments: {} });
      await cut.entered.promise;
      writeFileSync(settings, JSON.stringify({ on: false }));
      cut.gate.settle();
      // The SDK's client error carries the status as its code, and the body's words in its message.
      const error = await refused.then(
        () => null,
        (e: unknown) => ({ code: (e as { code?: unknown }).code, message: e instanceof Error ? e.message : String(e) }),
      );
      expect(error?.code).toBe(503);
      expect(error?.message).toContain('Local HTTP is off in Storiiboard’s Settings → AI assistant.');
      expect(error?.message).not.toContain('the held answer');
    } finally {
      await c.close();
    }
  });

  it('drops a new session as well as its answer when switched off while initialize ran (round 4)', async () => {
    const made: { sessionId?: string | undefined; closed: number }[] = [];
    server = await startHttp({
      settings,
      serve: async (transport) => {
        const seen: { sessionId?: string | undefined; closed: number } = { closed: 0 };
        made.push(seen);
        // The seam: switched off in Settings once the transport has answered, so the session has begun (its id
        // given) but the re-check after the answer drops it.
        const real = transport.handleRequest.bind(transport);
        transport.handleRequest = async (...args: Parameters<typeof real>) => {
          const answer = await real(...args);
          seen.sessionId = transport.sessionId;
          writeFileSync(settings, JSON.stringify({ on: false }));
          return answer;
        };
        const inner = await serveOn([project], transport);
        return {
          close: async () => {
            seen.closed += 1;
            await inner.close();
          },
        };
      },
    });
    const dropped = await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE);
    expect(dropped.status).toBe(503);
    expect(dropped.body).toBe('Local HTTP is off in Storiiboard’s Settings → AI assistant.\n');
    expect(dropped.headers['mcp-session-id']).toBeUndefined();
    const [first] = made;
    expect(typeof first?.sessionId).toBe('string');
    expect(first?.closed).toBe(1);
    // On again with the same token: the dropped session's id is no session here.
    switchOn(port, token);
    const after = await raw(port, { Authorization: `Bearer ${token}`, 'mcp-session-id': first?.sessionId ?? '' }, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    expect(after.status).toBe(404);
    expect(after.body).toBe('No such session: start again.\n');
  });

  it('sets node:http’s limits: 32 connections, 10 s for the headers, 30 s for the request (round 2)', async () => {
    const s = await start();
    expect(LIMITS).toEqual({ maxConnections: 32, headersTimeout: 10_000, requestTimeout: 30_000 });
    expect(s.maxConnections).toBe(32);
    expect(s.headersTimeout).toBe(10_000);
    expect(s.requestTimeout).toBe(30_000);
  });

  it('says what to do when something else holds the port, and exits non-zero (round 2)', async () => {
    // The person's own file, whatever this machine's umask (main checks a --settings file on macOS and Linux).
    chmodSync(settings, 0o600);
    const squatter = createServer();
    await new Promise<void>((resolve) => squatter.listen(port, '127.0.0.1', resolve));
    const said: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      said.push(String(chunk));
      return true;
    });
    const before = process.exitCode;
    try {
      await main(['--http', '--settings', settings, project]);
      expect(said).toEqual(['Something else is using this port. Make a new token in Settings (it picks a new port), then start the server again.\n']);
      expect(process.exitCode).toBe(1);
    } finally {
      write.mockRestore();
      process.exitCode = before;
      await new Promise<void>((resolve) => squatter.close(() => { resolve(); }));
    }
  });

  it('says the same, and exits 1, when the port is in a block Windows reserves (EACCES, round 3)', async () => {
    chmodSync(settings, 0o600);
    // listen fails as Windows fails it for a port in an excluded range: an 'error' event with EACCES.
    const listen = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server) {
      process.nextTick(() => this.emit('error', Object.assign(new Error('listen EACCES: permission denied'), { code: 'EACCES' })));
      return this;
    } as Server['listen']);
    try {
      const { said, code } = await runMain(['--http', '--settings', settings, project]);
      expect(said).toEqual(['Something else is using this port. Make a new token in Settings (it picks a new port), then start the server again.\n']);
      expect(code).toBe(1);
    } finally {
      listen.mockRestore();
    }
    // Both codes, and nothing else, are a port it can't have.
    const failed = (code: string) => Object.assign(new Error(`listen ${code} C:/Users/robin/secret`), { code });
    expect(startFailure(failed('EADDRINUSE'))).toBe(startFailure(failed('EACCES')));
    expect(startFailure(failed('EACCES'))).toContain('Make a new token in Settings (it picks a new port)');
    expect(startFailure(failed('EPERM'))).toBe("Local HTTP couldn't start: see Settings → AI assistant.");
    expect(startFailure(new HttpRefused('off'))).toBe('off');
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
    // Not localhost, whatever its case (round 2): a client may resolve it to ::1, where something else could listen.
    expect(hostAllowed('LOCALHOST:47821', 47821)).toBe(false);
    expect(hostAllowed('localhost:47821', 47821)).toBe(false);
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
    // Read again before MCP sees a request (round 2): on, at this port, with the same hash.
    const a = Buffer.from('a'.repeat(64), 'hex');
    expect(stillOn(file, 47821, a)).toBe(true);
    expect(stillOn(file, 47822, a)).toBe(false);
    expect(stillOn(file, 47821, Buffer.from('b'.repeat(64), 'hex'))).toBe(false);
    writeFileSync(file, JSON.stringify({ on: false }));
    expect(stillOn(file, 47821, a)).toBe(false);
  });

  it('reads a --settings file on macOS and Linux only when it is the person’s own and no one else can change it (round 2)', () => {
    expect(settingsFileRefusal({ uid: 501, mode: 0o100600 }, 'darwin', 501)).toBeNull();
    expect(settingsFileRefusal({ uid: 501, mode: 0o100644 }, 'linux', 501)).toBeNull();
    expect(settingsFileRefusal({ uid: 502, mode: 0o100600 }, 'darwin', 501)).toBe('The --settings file belongs to another user: it is not read.');
    expect(settingsFileRefusal({ uid: 501, mode: 0o100664 }, 'linux', 501)).toBe('The --settings file can be changed by other users: it is not read (chmod go-w).');
    expect(settingsFileRefusal({ uid: 501, mode: 0o100602 }, 'darwin', 501)).toBe('The --settings file can be changed by other users: it is not read (chmod go-w).');
    // Windows' stat has no owner and made-up mode bits: nothing honest to check (http.ts says why).
    expect(settingsFileRefusal({ uid: 0, mode: 0o100666 }, 'win32', undefined)).toBeNull();
  });

  // POSIX only: Windows has no group and other write bits for chmod to set (settingsFileRefusal's comment says why).
  it.skipIf(process.platform === 'win32')('refuses a real --settings file others can write, and the server won’t start from it (round 2)', async () => {
    const file = folder.path('shared-mcp-http.json');
    writeFileSync(file, JSON.stringify({ on: true, port, token_sha256: sha256(token) }));
    chmodSync(file, 0o600);
    expect(settingsFileRefused(file)).toBeNull();
    chmodSync(file, 0o666);
    expect(settingsFileRefused(file)).toBe('The --settings file can be changed by other users: it is not read (chmod go-w).');
    const said: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      said.push(String(chunk));
      return true;
    });
    const before = process.exitCode;
    try {
      await main(['--http', '--settings', file, project]);
      expect(said).toEqual(['The --settings file can be changed by other users: it is not read (chmod go-w).\n']);
      expect(process.exitCode).toBe(2);
    } finally {
      write.mockRestore();
      process.exitCode = before;
    }
  });

  // POSIX only: O_NOFOLLOW, fstat's owner and mode, and chmod's group bits are what this reads, and Windows has none of
  // them (settingsFileRefusal's comment says why; main reads a --settings file this way on macOS and Linux only).
  it.skipIf(process.platform === 'win32')('refuses a --settings file that is a link, or missing, at start-up and on every read (round 3)', async () => {
    chmodSync(settings, 0o600);
    const link = folder.path('linked-mcp-http.json');
    rmSync(link, { force: true });
    symlinkSync(settings, link);
    const isLink = 'The --settings file is a link: it is not read. Name the file itself.';
    expect(readSettingsStrict(link)).toEqual({ refused: isLink });
    expect(readSwitch(link, true)).toEqual({ on: false });
    expect(readSwitch(settings, true)).toEqual({ on: true, port, hash: Buffer.from(sha256(token), 'hex') });
    expect(await runMain(['--http', '--settings', link, project])).toEqual({ said: [`${isLink}\n`], code: 2 });
    const missing = folder.path('no-such-mcp-http.json');
    expect(await runMain(['--http', '--settings', missing, project])).toEqual({
      said: ["The --settings file doesn't exist: switch Local HTTP on in Settings, or name the file Storiiboard wrote.\n"],
      code: 2,
    });
    // Started from the file itself, which is then swapped for a link to a file with the same switch: refused.
    server = await startHttp({ serve: (transport) => serveOn([project], transport), settings, strictSettings: true });
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(200);
    const other = folder.path('other-mcp-http.json');
    writeFileSync(other, JSON.stringify({ on: true, port, token_sha256: sha256(token) }));
    chmodSync(other, 0o600);
    rmSync(settings);
    symlinkSync(other, settings);
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(503);
    rmSync(settings);
  });

  it.skipIf(process.platform === 'win32')('refuses every request once the --settings file is made group-writable after start (round 3)', async () => {
    chmodSync(settings, 0o600);
    server = await startHttp({ serve: (transport) => serveOn([project], transport), settings, strictSettings: true });
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(200);
    chmodSync(settings, 0o660);
    const answer = await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE);
    expect(answer.status).toBe(503);
    expect(answer.body).toBe('Local HTTP is off in Storiiboard’s Settings → AI assistant.\n');
    // The person's own again: answered.
    chmodSync(settings, 0o600);
    expect((await raw(port, { Authorization: `Bearer ${token}` }, INITIALIZE)).status).toBe(200);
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
