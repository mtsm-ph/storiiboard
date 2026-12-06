import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Why this test exists (Kevin, Dec 6): osv-scanner.toml lets cross-spawn's Windows injection advisories through on the
// word that the server never starts a process: cross-spawn is used only by the SDK's client transport, which the server
// doesn't import. This walks every import the server's own code reaches (its files, the app code they share, and the
// SDK's files they name), and fails if any of them reaches node:child_process, cross-spawn or the SDK's client/, so the
// reason stays true. The tests themselves use the SDK's client to drive the server; they are not walked.

const MCP = resolve(import.meta.dirname, '..');
const SRC = join(MCP, 'src');
const SDK = join(MCP, 'node_modules', '@modelcontextprotocol', 'sdk');
const SDK_ESM = join(SDK, 'dist', 'esm');

const FORBIDDEN = (spec: string): boolean =>
  spec === 'child_process' ||
  spec === 'node:child_process' ||
  spec === 'cross-spawn' ||
  spec.startsWith('@modelcontextprotocol/sdk/client');

/** Every module specifier in a file: static and dynamic imports, re-exports, side-effect imports and require calls. */
const specifiers = (text: string): string[] => {
  const found: string[] = [];
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])([^'"]+)\1/g)) {
    if (m[2] !== undefined) found.push(m[2]);
  }
  return found;
};

/** A relative specifier as a file on disk: as written, or with a TypeScript or JavaScript ending, or as a folder's index. */
const resolveFile = (from: string, spec: string): string | null => {
  const base = resolve(dirname(from), spec);
  const tries = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, join(base, 'index.ts'), join(base, 'index.js')];
  if (base.endsWith('.js')) tries.unshift(`${base.slice(0, -3)}.ts`);
  return tries.find((p) => existsSync(p) && !readdirSafe(p)) ?? null;
};

const readdirSafe = (p: string): boolean => {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
};

interface Exported {
  import?: string;
}

/** An SDK subpath (`@modelcontextprotocol/sdk/server/stdio.js`) as its ESM file, through the package's exports map. */
const sdkFile = (spec: string): string | null => {
  const key = `./${spec.slice('@modelcontextprotocol/sdk/'.length)}`;
  const exportsMap = (JSON.parse(readFileSync(join(SDK, 'package.json'), 'utf8')) as { exports: Record<string, Exported> })
    .exports;
  const target = exportsMap[key]?.import ?? exportsMap['./*']?.import?.replace('*', key.slice(2));
  if (target === undefined) return null;
  const file = join(SDK, target);
  return existsSync(file) ? file : null;
};

/** Whether a file is the SDK's client code, however it was reached (a subpath or a relative import inside the SDK). */
const inSdkClient = (file: string): boolean => file.startsWith(join(SDK_ESM, 'client'));

/** Walks from the server's own files; returns each forbidden reach as "file → specifier", and every file walked. */
function walk(): { reaches: string[]; walked: string[] } {
  const seen = new Set<string>();
  const reaches: string[] = [];
  const queue = readdirSync(SRC)
    .filter((n) => /\.ts$/.test(n) && !/\.test\.ts$/.test(n))
    .map((n) => join(SRC, n));
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    if (inSdkClient(file)) {
      reaches.push(relative(MCP, file));
      continue;
    }
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (FORBIDDEN(spec)) {
        reaches.push(`${relative(MCP, file)} → ${spec}`);
        continue;
      }
      if (spec.startsWith('.')) {
        const next = resolveFile(file, spec);
        if (next !== null) queue.push(next);
        else if (!file.startsWith(SDK)) throw new Error(`Can't find ${spec} from ${relative(MCP, file)}`);
      } else if (spec.startsWith('@modelcontextprotocol/sdk/')) {
        const next = sdkFile(spec);
        if (next === null) throw new Error(`Can't find ${spec} from ${relative(MCP, file)}`);
        queue.push(next);
      }
    }
  }
  return { reaches, walked: [...seen].map((f) => relative(MCP, f)) };
}

describe('the server never starts a process', () => {
  it("reaches no node:child_process, cross-spawn or SDK client/ through any import of its own code", () => {
    const { reaches, walked } = walk();
    // The walk really went into the SDK, so a missed path can't make this pass by walking nothing.
    expect(walked.some((f) => f.includes(join('dist', 'esm', 'server', 'stdio.js')))).toBe(true);
    expect(walked.some((f) => f.startsWith(join('..', 'src', 'core')))).toBe(true);
    expect(reaches).toEqual([]);
  });

  it('finds a reach when one is there: the SDK client transport would be caught', () => {
    expect(FORBIDDEN('@modelcontextprotocol/sdk/client/stdio.js')).toBe(true);
    expect(FORBIDDEN('node:child_process')).toBe(true);
    expect(specifiers("import { spawn } from 'node:child_process';\nconst x = await import(\"cross-spawn\");")).toEqual([
      'node:child_process',
      'cross-spawn',
    ]);
    // The client transport itself does reach cross-spawn, which is why the server must never import it.
    const client = sdkFile('@modelcontextprotocol/sdk/client/stdio.js');
    expect(client).not.toBeNull();
    expect(inSdkClient(client ?? '')).toBe(true);
    expect(specifiers(readFileSync(client ?? '', 'utf8'))).toContain('cross-spawn');
  });
});
