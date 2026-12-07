import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { functionAsValue, withoutComments } from './codeScan';

// The server's side of the trust boundary (7.5, Phase 7 decisions 1 and 2): its two packages pinned exactly, and no
// request ever made. Since 7.10 (decision 15) it can listen, on 127.0.0.1 only, from one module (src/http.ts). The app's side (nothing under src imports the SDK, zod or mcp/) runs in the app's own test run,
// scripts/mcpBoundary.test.ts, so it holds without mcp/node_modules (round 2).

const root = join(import.meta.dirname, '..', '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) out.push(path);
  }
  return out;
}

/** Every module a file names: import and export from, dynamic import, require. */
function imported(text: string): string[] {
  const names = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
  return names.filter((name) => name !== '');
}

/**
 * The SDK's parts the server may use: its stdio server, the call request's schema (round 2's own argument words), and
 * the web-standard Streamable HTTP transport for local HTTP (7.10; not the Node one, which brings @hono/node-server).
 */
const SDK_PARTS = [
  '@modelcontextprotocol/sdk/server/mcp.js',
  '@modelcontextprotocol/sdk/server/stdio.js',
  '@modelcontextprotocol/sdk/types.js',
  '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js',
];

/** The one module that may import node:http and node:crypto (7.10): it listens, and never asks. */
const LISTENER = join(root, 'mcp', 'src', 'http.ts');

describe('the MCP server’s boundary', () => {
  it('pins its two packages exactly, and needs Node 22.16 or later', () => {
    const server = JSON.parse(readFileSync(join(root, 'mcp', 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    // Pinned exactly, as every dependency is.
    expect(server.dependencies).toEqual({ '@modelcontextprotocol/sdk': '1.32.2', zod: '4.6.7' });
    // node:sqlite's setReturnArrays and columns came in 22.16.
    expect(server.engines).toEqual({ node: '>=22.16' });
  });

  it('listens only, on 127.0.0.1, and never makes a request: one module with node:http, and only the SDK’s stdio and HTTP server parts', () => {
    const files = [...sourceFiles(join(root, 'mcp', 'src')), ...sourceFiles(join(root, 'mcp', 'probe'))];
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain(LISTENER);
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      const where = relative(root, path);
      for (const name of imported(text)) {
        expect(name, where).not.toMatch(/^(node:)?(https|http2|net|tls|dgram|dns)$/);
        // Nothing that runs other code, in another thread, process or context, or reaches modules by name (round 3).
        expect(name, where).not.toMatch(/^(node:)?(worker_threads|vm|module|inspector|cluster|child_process)(\/.*)?$/);
        if (path !== LISTENER) expect(name, where).not.toMatch(/^(node:)?(http|crypto)$/);
        if (name.startsWith('@modelcontextprotocol/')) expect(SDK_PARTS, where).toContain(name);
      }
      expect(text, where).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/);
    }
    // The listener itself: a server made and listening on 127.0.0.1, and nothing that asks anything of anyone.
    const listener = readFileSync(LISTENER, 'utf8');
    expect(listener).toMatch(/\bcreateServer\s*\(/);
    expect(listener).toMatch(/\.listen\(\s*port\s*,\s*'127\.0\.0\.1'/);
    expect([...listener.matchAll(/\.listen\s*\(/g)]).toHaveLength(1);
    expect(listener).not.toMatch(/\brequest\s*\(|\bget\s*\(\s*['"`]?https?:|\bhttps?\.get\s*\(|\bfetch\s*\(|\bconnect\s*\(|new\s+Socket\b/);
  });

  it('can’t reach a module the imports don’t show (round 2): no getBuiltinModule, createRequire, process.binding or computed import', () => {
    const files = [...sourceFiles(join(root, 'mcp', 'src')), ...sourceFiles(join(root, 'mcp', 'probe'))];
    let literalImports = 0;
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      const where = relative(root, path);
      expect(text, where).not.toMatch(/getBuiltinModule|createRequire|process\s*\.\s*binding|process\s*\[|_linkedBinding/);
      // No code made from text at run time (round 3).
      expect(text, where).not.toMatch(/\beval\s*\(|new\s+Function|\bFunction\s*\(/);
      // Round 4: eval and Function reached any other way (held, passed, `globalThis.eval`, `Function.prototype`), a
      // native addon loaded, or a function's constructor called (`(() => 0).constructor('…')`, `fn.constructor(…)`).
      expect(text, where).not.toMatch(/\beval\b/);
      expect(functionAsValue(path, text), where).toEqual([]);
      expect(text, where).not.toMatch(/process\s*\.\s*dlopen/);
      expect(text, where).not.toMatch(/\.constructor\s*\(/);
      // A dynamic import names its module as one plain string literal, so the scan above sees it.
      for (const call of text.matchAll(/\bimport\s*\(/g)) {
        const rest = text.slice(call.index + call[0].length);
        expect(rest, where).toMatch(/^\s*(['"])[^'"`$\\]+\1\s*\)/);
        literalImports += 1;
      }
      // Round 4: the same, on the code with its comments left out, so a comment can't stand in for code or hide it.
      const code = withoutComments(path, text);
      for (const call of code.matchAll(/\bimport\s*\(/g)) {
        const rest = code.slice(call.index + call[0].length);
        expect(rest, where).toMatch(/^\s*(['"])[^'"`$\\]+\1\s*\)/);
      }
    }
    // The finders find what they look for.
    expect(functionAsValue('a.ts', 'const make = Function;')).toHaveLength(1);
    expect(functionAsValue('a.ts', 'run(Function.prototype);')).toHaveLength(1);
    expect(functionAsValue('a.ts', 'class X extends Function {}')).toHaveLength(1);
    expect(functionAsValue('a.ts', 'let f: Function; type G = Function | null; interface H extends Function {} x.Function();')).toEqual([]);
    expect(withoutComments('a.ts', "// import(name)\nconst a = 'http://x'; /* import(b) */ import('node:sqlite');")).not.toMatch(/import\(name\)|import\(b\)/);
    expect(withoutComments('a.ts', "const a = 'http://x'; import('node:sqlite');")).toMatch(/import\(['"]node:sqlite['"]\)/);
    // The probe's node:sqlite is one, so the check above has run.
    expect(literalImports).toBeGreaterThan(0);
  });

  it('takes only createServer, and types, from node:http in the listener (round 2)', () => {
    const listener = readFileSync(LISTENER, 'utf8');
    // A type-only import brings nothing at run time, so only the others are read.
    const statements = [...listener.matchAll(/^import\s+([^;]*?)\s+from\s+['"](?:node:)?http['"]/gm)].map((m) => m[1] ?? '').filter((clause) => !clause.startsWith('type '));
    expect(statements).toHaveLength(1);
    const clause = statements[0] ?? '';
    // Named only: no default, no namespace, so nothing else of node:http can be reached through it.
    expect(clause).toMatch(/^\{[^}]*\}$/);
    const values = clause
      .slice(1, -1)
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '' && !name.startsWith('type '));
    expect(values).toEqual(['createServer']);
    // And no other way in: require or a dynamic import of it.
    expect(listener).not.toMatch(/\brequire\s*\(|\bimport\s*\(/);
  });
});
