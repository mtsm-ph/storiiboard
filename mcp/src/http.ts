import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

// Local HTTP (7.10, Phase 7 decision 15): the same server and tools as stdio, for an assistant on this computer that
// connects by URL instead of starting the server itself. The one module in mcp/src that may import node:http and
// node:crypto (mcp/test/boundary.test.ts): it listens, on 127.0.0.1 only, and never makes a request.
//
// The switch is the app's (Settings → AI assistant), in `mcp-http.json` in the app's data folder (src-tauri/src/
// mcp_http.rs): on, with the port and the SHA-256 of a token the page showed once; the token itself is stored nowhere.
// Every request, before anything of MCP is read, reads that file again and is refused unless it comes from this
// computer, names 127.0.0.1 at our port as its Host (a page that rebinds a DNS name to 127.0.0.1 can't; `localhost` is
// refused too, since a client that resolves it to ::1 could reach something else listening there), carries no Origin
// at all (an assistant's app sends none; any web page's request does), and its bearer token hashes to the file's hash,
// while the file still says on; the switch is read once more after the body, just before MCP sees it (round 2), and
// again after the tool has run, before its answer is written (round 3). A
// refusal is a short fixed text, never anything of the request, and nothing is logged that holds a token or a path.

/** The app's bundle identifier (src-tauri/tauri.conf.json): Tauri names the app's data folder by it. */
export const APP_IDENTIFIER = 'app.storiiboard.desktop';
/** The switch's file in that folder, as src-tauri/src/mcp_http.rs names it. */
export const SETTINGS_FILE = 'mcp-http.json';
/** The most a request's body may be, as the SDK's transport bounds it (4 MiB); a call's arguments are bounded far lower. */
const MAX_BODY = 4 * 1024 * 1024;
/** Sessions kept at once: past this, the oldest is closed. An assistant keeps one; a few restarts leave a few behind. */
const MAX_SESSIONS = 8;
/**
 * node:http's limits (round 2): an assistant keeps one or two connections, so 32 at once is plenty, and a client that
 * trickles its headers or its body can't hold one open for long.
 */
export const LIMITS = { maxConnections: 32, headersTimeout: 10_000, requestTimeout: 30_000 } as const;

/**
 * Tauri's app data folder on this system (dirs::data_dir and the identifier): Windows' roaming AppData, a Mac's
 * Application Support, XDG's data home elsewhere. Null when the environment doesn't say, and then `--settings` names
 * the file. Read from the environment only, so the server never reads more of this computer than it needs.
 */
export function appDataFolder(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string | null {
  const absolute = (value: string | undefined) => (value !== undefined && value !== '' && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) ? value : null);
  if (platform === 'win32') {
    const roaming = absolute(env.APPDATA) ?? (absolute(env.USERPROFILE) === null ? null : join(env.USERPROFILE ?? '', 'AppData', 'Roaming'));
    return roaming === null ? null : join(roaming, APP_IDENTIFIER);
  }
  const home = absolute(env.HOME);
  if (platform === 'darwin') return home === null ? null : join(home, 'Library', 'Application Support', APP_IDENTIFIER);
  const data = absolute(env.XDG_DATA_HOME) ?? (home === null ? null : join(home, '.local', 'share'));
  return data === null ? null : join(data, APP_IDENTIFIER);
}

/** The switch as the server reads it: on with its port and hash, or off (missing, unreadable or any other shape). */
export type Switch = { on: true; port: number; hash: Buffer } | { on: false };

const OFF: Switch = { on: false };

/** The most the switch's file may be: the app writes about 120 bytes. */
const MAX_SWITCH = 4096;

/**
 * Reads the switch's file; anything but the shape the app writes reads as off. `strict` (a `--settings` file on macOS
 * and Linux, round 3) reads it through readSettingsStrict on every request, so a file swapped for a link, or made
 * writable by others after the server started, reads as off from then on.
 */
export function readSwitch(path: string, strict = false): Switch {
  let text: string;
  if (strict) {
    const read = readSettingsStrict(path);
    if ('refused' in read) return OFF;
    text = read.text;
  } else {
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return OFF;
    }
  }
  if (text.length > MAX_SWITCH) return OFF;
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return OFF;
  }
  if (typeof file !== 'object' || file === null || Array.isArray(file)) return OFF;
  const { on, port, token_sha256: hash } = file as Record<string, unknown>;
  if (on !== true || typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) return OFF;
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return OFF;
  return { on: true, port, hash: Buffer.from(hash, 'hex') };
}

/** Whether a connection's remote address is this computer's own 127.0.0.1, as Node gives it (plain or IPv4-mapped). */
export const fromLoopback = (address: string | undefined): boolean => address === '127.0.0.1' || address === '::ffff:127.0.0.1';

/**
 * Whether a Host header names this server: 127.0.0.1 at its port, and nothing else (DNS rebinding). Not `localhost`
 * (round 2): the one address Settings shows is 127.0.0.1, so a client is never sent to a name that may resolve to ::1.
 */
export const hostAllowed = (host: string | undefined, port: number): boolean => host === `127.0.0.1:${String(port)}`;

/** Whether an Authorization header's bearer token hashes to the file's hash, compared in constant time. */
export function tokenMatches(authorization: string | undefined, hash: Buffer): boolean {
  const token = /^Bearer ([A-Za-z0-9_-]{16,256})$/.exec(authorization ?? '')?.[1];
  if (token === undefined) return false;
  const given = createHash('sha256').update(token, 'utf8').digest();
  return given.length === hash.length && timingSafeEqual(given, hash);
}

/** A refusal: its status and a short fixed body, the same whatever the request held. */
export interface Refusal {
  status: 400 | 401 | 403 | 503;
  body: string;
}

const REFUSED = {
  address: { status: 403, body: 'Refused: only this computer may connect.\n' },
  host: { status: 403, body: 'Refused: the Host must be 127.0.0.1 at this port.\n' },
  origin: { status: 403, body: 'Refused: requests from web pages are not accepted.\n' },
  off: { status: 503, body: 'Local HTTP is off in Storiiboard’s Settings → AI assistant.\n' },
  token: { status: 401, body: 'Refused: the token is missing or not the one Settings showed.\n' },
  target: { status: 400, body: 'Refused: the request must name a path on this server.\n' },
} as const satisfies Record<string, Refusal>;

type Checked = { refused: Refusal } | { refused: null; hash: Buffer };

/** The checks behind `refusal`, handing back the hash the token matched so the switch can be read again later. */
function check(request: { address: string | undefined; headers: IncomingMessage['headers'] }, port: number, settings: string, strict: boolean): Checked {
  if (!fromLoopback(request.address)) return { refused: REFUSED.address };
  if (!hostAllowed(request.headers.host, port)) return { refused: REFUSED.host };
  // Present at all, whatever it says ("null" included): a native assistant sends none.
  if (request.headers.origin !== undefined) return { refused: REFUSED.origin };
  const now = readSwitch(settings, strict);
  // Switched off, or on at another port than the one listened on: this server is no longer the one switched on.
  if (!now.on || now.port !== port) return { refused: REFUSED.off };
  const authorization = request.headers.authorization;
  if (!tokenMatches(typeof authorization === 'string' ? authorization : undefined, now.hash)) return { refused: REFUSED.token };
  return { refused: null, hash: now.hash };
}

/**
 * Every check a request passes before MCP sees it, in order: where it comes from, its Host, no Origin, the switch on
 * at this port, then its token. Null when it may go on.
 */
export function refusal(request: { address: string | undefined; headers: IncomingMessage['headers'] }, port: number, settings: string, strict = false): Refusal | null {
  return check(request, port, settings, strict).refused;
}

/**
 * Whether the switch still says what it said when the request's token was checked: on, at this port, with the same
 * hash. Read once more after a body that may have taken its time (round 2), and again after the tool has run, just
 * before its answer is written (round 3), so off means off mid-request and for the answer too.
 */
export function stillOn(settings: string, port: number, hash: Buffer, strict = false): boolean {
  const now = readSwitch(settings, strict);
  return now.on && now.port === port && now.hash.equals(hash);
}

/**
 * The request's URL on this server, or null when its target isn't a path here (round 2): absolute-form
 * (`http://elsewhere/…`), `*`, or a path that a URL parser would read as another host (`//host`, `/\host`).
 */
export function targetUrl(target: string | undefined, port: number): URL | null {
  if (target === undefined || !target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) return null;
  const base = `http://127.0.0.1:${String(port)}`;
  let url: URL;
  try {
    url = new URL(target, base);
  } catch {
    return null;
  }
  return url.origin === base ? url : null;
}

/**
 * Whether a `--settings` file may be trusted (round 2; on macOS and Linux, as ssh judges its own files): owned by the
 * one running the server and writable by no one else, so another account can't switch Local HTTP on with its own
 * token's hash. Null when it may be read, else the reason, in words with no path. On Windows a file's owner and access
 * list aren't in what node:fs's stat gives (its mode bits are made up from the read-only flag), so there is nothing
 * honest to check there; `--settings` is a test-only override (docs/MCP.md), and the app's own file sits in the
 * person's own AppData.
 */
export function settingsFileRefusal(
  stat: { uid: number; mode: number } | null,
  platform: string = process.platform,
  uid: number | undefined = process.getuid?.(),
): string | null {
  if (platform === 'win32') return null;
  if (stat === null) return null; // A missing file reads as off: the server then says it won't start.
  if (uid !== undefined && stat.uid !== uid) return 'The --settings file belongs to another user: it is not read.';
  if ((stat.mode & 0o022) !== 0) return 'The --settings file can be changed by other users: it is not read (chmod go-w).';
  return null;
}

/** settingsFileRefusal for a path on this computer. */
export function settingsFileRefused(path: string): string | null {
  let stat: { uid: number; mode: number } | null;
  try {
    stat = statSync(path);
  } catch {
    stat = null;
  }
  return settingsFileRefusal(stat);
}

const SETTINGS_WORDS = {
  missing: "The --settings file doesn't exist: switch Local HTTP on in Settings, or name the file Storiiboard wrote.",
  link: 'The --settings file is a link: it is not read. Name the file itself.',
  notFile: 'The --settings file is not a plain file: it is not read.',
  unreadable: "The --settings file can't be read.",
  tooLarge: 'The --settings file is larger than Storiiboard writes it: it is not read.',
} as const;

/**
 * A `--settings` file read as ssh reads its own (round 3; macOS and Linux): opened without following a link
 * (O_NOFOLLOW) and without waiting on a pipe (O_NONBLOCK), judged by the open handle's own owner and mode (fstat), and
 * read from that same handle, so nothing can be swapped in between the check and the read. Read on every request, so a
 * file made writable by others after the server started is refused from then on. Words with no path.
 */
export function readSettingsStrict(path: string, platform: string = process.platform, uid: number | undefined = process.getuid?.()): { text: string } | { refused: string } {
  let fd: number;
  try {
    // Called on macOS and Linux only (main says why), where both flags are defined.
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    fd = openSync(path, flags);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    return { refused: code === 'ENOENT' ? SETTINGS_WORDS.missing : code === 'ELOOP' || code === 'EMLINK' ? SETTINGS_WORDS.link : SETTINGS_WORDS.unreadable };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { refused: SETTINGS_WORDS.notFile };
    const refused = settingsFileRefusal(stat, platform, uid);
    if (refused !== null) return { refused };
    // One byte past the limit is enough to know it is too large.
    const bytes = Buffer.alloc(MAX_SWITCH + 1);
    let size = 0;
    for (;;) {
      const got = readSync(fd, bytes, size, bytes.length - size, null);
      if (got === 0) break;
      size += got;
      if (size > MAX_SWITCH) return { refused: SETTINGS_WORDS.tooLarge };
    }
    return { text: bytes.subarray(0, size).toString('utf8') };
  } catch {
    return { refused: SETTINGS_WORDS.unreadable };
  } finally {
    closeSync(fd);
  }
}

function send(response: ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  response.end(body);
}

/** The request's body, at most MAX_BODY bytes; null when it is larger. */
async function body(request: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

/** A node:http request as the web Request the SDK's transport reads. */
function webRequest(request: IncomingMessage, url: URL, bytes: Buffer | undefined): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  const init: RequestInit = { method: request.method ?? 'GET', headers };
  if (bytes !== undefined) init.body = new Uint8Array(bytes);
  return new Request(url, init);
}

/** The transport's web Response written back through node:http, its body as it comes. */
async function writeBack(answer: Response, response: ServerResponse): Promise<void> {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  answer.headers.forEach((value, name) => {
    headers[name] = value;
  });
  response.writeHead(answer.status, headers);
  if (answer.body === null) {
    response.end();
    return;
  }
  const reader = answer.body.getReader();
  response.on('close', () => {
    void reader.cancel().catch(() => undefined);
  });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    response.write(value);
  }
  response.end();
}

/** What a session's server is to this module: something to close. */
interface Closable {
  close(): Promise<void>;
}

interface Session {
  transport: WebStandardStreamableHTTPServerTransport;
  server: Closable;
}

export interface HttpOptions {
  /** A new server with the tools on a session's transport (server.ts's serveOn for the projects given). */
  serve: (transport: WebStandardStreamableHTTPServerTransport) => Promise<Closable>;
  /** The switch's file. */
  settings: string;
  /** Read through readSettingsStrict on every request: a `--settings` file on macOS and Linux (round 3). */
  strictSettings?: boolean;
  /** Where the server says it is listening, or why it won't start: words with no token and no path. */
  log?: (line: string) => void;
}

/** Thrown when the switch isn't on: the server doesn't start. */
export class HttpRefused extends Error {}

/**
 * Starts the server on 127.0.0.1 at the switch's port, or refuses (HttpRefused) when the switch is off. Resolves once
 * it is listening, with node:http's server to close.
 */
export async function startHttp(options: HttpOptions): Promise<Server> {
  const strict = options.strictSettings === true;
  const now = readSwitch(options.settings, strict);
  if (!now.on) throw new HttpRefused('Local HTTP is off: switch it on in Storiiboard’s Settings → AI assistant, then start the server again.');
  const port = now.port;
  const sessions = new Map<string, Session>();

  const closeSession = (id: string) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    void session.server.close().catch(() => undefined);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const checked = check({ address: request.socket.remoteAddress, headers: request.headers }, port, options.settings, strict);
    if (checked.refused) {
      // Nothing of the request is read further: its body is left unread, and the connection closes after the answer.
      const refused = checked.refused;
      send(response, refused.status, refused.body, refused.status === 401 ? { 'WWW-Authenticate': 'Bearer', Connection: 'close' } : { Connection: 'close' });
      return;
    }
    const url = targetUrl(request.url, port);
    if (url === null) {
      send(response, REFUSED.target.status, REFUSED.target.body, { Connection: 'close' });
      return;
    }
    // POST carries the calls and DELETE ends a session; no standing stream is offered (GET), as the transport allows.
    if (request.method !== 'POST' && request.method !== 'DELETE') {
      send(response, 405, 'Only POST and DELETE.\n', { Allow: 'POST, DELETE' });
      return;
    }
    const bytes = request.method === 'POST' ? await body(request) : undefined;
    if (bytes === null) {
      send(response, 413, 'The request is too large.\n', { Connection: 'close' });
      return;
    }
    const id = request.headers['mcp-session-id'];
    let session = typeof id === 'string' ? sessions.get(id) : undefined;
    if (typeof id === 'string' && session === undefined) {
      send(response, 404, 'No such session: start again.\n');
      return;
    }
    const isNew = session === undefined;
    if (session === undefined) {
      // The session is kept once the transport says it began, which is while it answers, after serve has resolved.
      const made: { session?: Session } = {};
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (sessionId) => {
          if (made.session) sessions.set(sessionId, made.session);
          while (sessions.size > MAX_SESSIONS) closeSession(sessions.keys().next().value ?? sessionId);
        },
        onsessionclosed: (sessionId) => {
          closeSession(sessionId);
        },
      });
      made.session = { transport, server: await options.serve(transport) };
      session = made.session;
    }
    // The body may have come slowly: switched off (or a new token made) meanwhile means this request isn't answered.
    if (!stillOn(options.settings, port, checked.hash, strict)) {
      if (isNew) void session.server.close().catch(() => undefined);
      send(response, REFUSED.off.status, REFUSED.off.body, { Connection: 'close' });
      return;
    }
    const answer = await session.transport.handleRequest(webRequest(request, url, bytes));
    // A first request that started no session (anything but initialize) leaves nothing behind.
    if (session.transport.sessionId === undefined) void session.server.close().catch(() => undefined);
    // A tool may take its time too (round 3): switched off (or a new token made) while it ran, its answer isn't sent.
    if (!stillOn(options.settings, port, checked.hash, strict)) {
      void answer.body?.cancel().catch(() => undefined);
      if (isNew) {
        // An initialize begins its session while it answers (round 4): with the answer dropped, no client ever learns
        // the id, so the session is taken out of the map too, never left holding one of MAX_SESSIONS' places.
        const begun = session.transport.sessionId;
        if (begun !== undefined && sessions.get(begun) === session) sessions.delete(begun);
        void session.server.close().catch(() => undefined);
      }
      send(response, REFUSED.off.status, REFUSED.off.body, { Connection: 'close' });
      return;
    }
    await writeBack(answer, response);
  };

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      // Said plainly, never with the error's own words (they could name a path).
      if (!response.headersSent) send(response, 500, 'The request couldn’t be answered.\n');
      else response.destroy();
    });
  });
  server.maxConnections = LIMITS.maxConnections;
  server.headersTimeout = LIMITS.headersTimeout;
  server.requestTimeout = LIMITS.requestTimeout;
  server.on('close', () => {
    for (const id of [...sessions.keys()]) closeSession(id);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // 127.0.0.1 itself, never 0.0.0.0, :: or a name to resolve.
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  options.log?.(`Storiiboard's MCP server is listening on http://127.0.0.1:${String(port)}/mcp`);
  return server;
}

/** The command line: `--http` and `--settings <path>`, and the project files. */
export interface Started {
  http: boolean;
  settings: string | null;
  projects: string[];
}

export function parseArgs(argv: readonly string[]): Started {
  const started: Started = { http: false, settings: null, projects: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--http') started.http = true;
    else if (arg === '--settings') {
      started.settings = argv[i + 1] ?? '';
      i += 1;
    } else started.projects.push(arg);
  }
  return started;
}
