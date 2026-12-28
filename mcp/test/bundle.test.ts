import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ASSISTANT_TOOLS } from '../../src/core/model/assistantTools';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { ALLOWED, HEADING, licencesText, NAMED, packageFolder, readPackage, type FoundPackage } from '../licences';
import { functionAsValue, withoutComments } from './codeScan';
import { writeHarborLights } from './fixture';

// The server as the app ships it (Connect Claude Code): one file with its packages inside, which the person's own Node
// starts from the app's folder with nothing beside it, and the licences of what is inside, written by the build.

const mcp = join(import.meta.dirname, '..');
// The test's own build, never over mcp/dist (a build of the person's own).
const out = join(mcp, '..', 'test-results', 'connect-claude', 'dist-bundle');
const projectFolder = makeTestFolder();
const project = projectFolder.path('Harbor Lights.sbd');
/** A folder of the system's temporary folder: a package.json saying CommonJS, and below it the app's folder. */
let home = '';
let installed = '';
let bundle = '';
let licences = '';

/** Node's own modules the shipped file may import, and nothing else. */
const NODE_IMPORTS = ['node:crypto', 'node:fs', 'node:http', 'node:path', 'node:process', 'node:sqlite'];

beforeAll(async () => {
  mkdirSync(out, { recursive: true });
  const built = spawnSync(process.execPath, [join(mcp, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vite.config.ts', '--outDir', out, '--emptyOutDir'], {
    cwd: mcp,
    encoding: 'utf8',
  });
  expect(built.status, built.stderr).toBe(0);
  bundle = readFileSync(join(out, 'server.js'), 'utf8');
  licences = readFileSync(join(out, 'server-LICENSES.txt'), 'utf8');
  // As installed: copied alone, as server.mjs, under a package.json saying "type": "commonjs" (a person's home may hold
  // one above wherever the app is), with no node_modules anywhere above it.
  home = mkdtempSync(join(tmpdir(), 'sbd-bundle-'));
  writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'someone-elses', type: 'commonjs' }));
  mkdirSync(join(home, 'Storiiboard', 'mcp'), { recursive: true });
  installed = join(home, 'Storiiboard', 'mcp', 'server.mjs');
  copyFileSync(join(out, 'server.js'), installed);
  await writeHarborLights(project);
}, 120_000);

afterAll(() => {
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  projectFolder.remove();
});

/** The names of the packages whose code is in the bundle, from the module markers Rolldown leaves when not minifying. */
function bundledPackages(code: string): string[] {
  const names = new Set<string>();
  for (const marker of code.matchAll(/^\/\/ (\S*node_modules\/\S+)$/gm)) {
    const folder = packageFolder(marker[1] ?? '');
    if (folder !== null) names.add(folder.split('node_modules/').at(-1) ?? '');
  }
  return [...names].sort();
}

/** A package's version, from mcp/node_modules or, for SunCalc, the repo's. */
function versionOf(name: string): string {
  const folder = [join(mcp, 'node_modules', name), join(mcp, '..', 'node_modules', name)].find((at) => existsSync(join(at, 'package.json'))) ?? '';
  return (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { version: string }).version;
}

/** Every call of `require` as a function: TypeScript's parser, so a string holding the word is never counted. */
function requireCalls(code: string): string[] {
  const file = ts.createSourceFile('server.js', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') found.push(node.getText(file).slice(0, 120));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('the MCP server as the app ships it', () => {
  it('is built into exactly server.js and server-LICENSES.txt', () => {
    expect(readdirSync(out).sort()).toEqual(['server-LICENSES.txt', 'server.js']);
  });

  it('starts alone as server.mjs under a CommonJS package.json, with no import hook, lists exactly its tools and answers project_summary', async () => {
    const client = new Client({ name: 'storiiboard-test', version: '0.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [installed, project], cwd: join(home, 'Storiiboard'), stderr: 'ignore' }));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(ASSISTANT_TOOLS.map((tool) => tool.name).sort());
      const result = await client.callTool({ name: 'project_summary', arguments: {} });
      expect(result.isError).not.toBe(true);
      const text = (result.content as { type: string; text?: string }[]).map((part) => part.text ?? '').join('');
      const summary = JSON.parse(text) as { project?: { title?: unknown } };
      expect(summary.project?.title).toBe('Harbor Lights');
    } finally {
      await client.close();
    }
  });

  it('imports only Node’s own modules, from the list here', () => {
    const imports = [...bundle.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*(['"])([^'"]+)\1/gm)].map((m) => m[2] ?? '');
    const sideEffects = [...bundle.matchAll(/^\s*import\s*(['"])([^'"]+)\1/gm)].map((m) => m[2] ?? '');
    expect([...new Set([...imports, ...sideEffects])].sort()).toEqual(NODE_IMPORTS);
  });

  it('holds no network call, dynamic import, eval, native module or other way to reach code, its comments left out', () => {
    const code = withoutComments('server.js', bundle);
    expect(code).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/);
    expect(code).not.toMatch(/\bimport\s*\(/);
    expect(code).not.toMatch(/\beval\b/);
    expect(code).not.toMatch(/process\s*\.\s*dlopen/);
    expect(code).not.toMatch(/\.constructor\s*\(/);
    expect(code).not.toMatch(/createRequire|getBuiltinModule|process\s*\.\s*binding/);
    // ajv holds `require(` five times inside strings (code it could write, which nothing here asks it to): read as code,
    // never once a call.
    expect(requireCalls(bundle)).toEqual([]);
  });

  it('uses Function as a value only in the three places its packages always did', () => {
    // These three were there before too, in mcp/node_modules, when the SDK and zod were read from there at run time;
    // only their place moved, into this file. zod's two test whether a Function can be made (it falls back when not)
    // and ajv compiles a schema's validator with one. A fourth, from a package update or from our own code, fails here.
    expect(functionAsValue('server.js', bundle).map((line) => line.replace(/^server\.js:\d+: /, ''))).toEqual([
      'new Function("")',
      'F = Function',
      'new Function(`${names_1.default.self}`, `${names_1.default.scope}`, sourceCode)',
    ]);
  });

  it('ships the licences of every package whose code is inside, with its version and text, and none of this computer’s paths', () => {
    expect(licences.split('\n')[0]).toBe(HEADING);
    const packages = bundledPackages(bundle);
    expect(packages).toEqual(expect.arrayContaining(['@modelcontextprotocol/sdk', 'zod', 'suncalc']));
    for (const name of packages) {
      const version = versionOf(name);
      const entry = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} ${version.replace(/\./g, '\\.')}\\nLicense: (\\S+)\\n-+\\n\\n(.+)`, 'm');
      const found = entry.exec(licences);
      expect(found, name).not.toBeNull();
      expect(ALLOWED as readonly string[], name).toContain(found?.[1]);
    }
    // Each entry has its licence's own text after it.
    for (const block of licences.split(/^={80}$/m).slice(1)) expect(block.split(/^-{80}$/m)[1]?.trim().length ?? 0, block.slice(0, 60)).toBeGreaterThan(100);
    // suncalc names no licence in its package.json: it is said by name, as its LICENSE reads.
    expect(licences).toMatch(/^suncalc \S+\nLicense: BSD-2-Clause$/m);
    const root = join(mcp, '..');
    for (const path of [root, root.replace(/\\/g, '/'), homedir(), homedir().replace(/\\/g, '/'), tmpdir()]) expect(licences).not.toContain(path);
    expect(licences).not.toMatch(/node_modules|[A-Za-z]:[\\/](?:Users|home)|\/Users\/|\/home\//);
  });

  it('ships Rolldown’s licence too: its helpers are the one module in the file that comes from no file', () => {
    expect([...bundle.matchAll(/^\/\/ (\\0.*)$/gm)].map((m) => m[1])).toEqual(['\\0rolldown/runtime.js']);
    expect(licences).toContain(`\nrolldown ${versionOf('rolldown')}\nLicense: MIT\n`);
  });
});

describe('the licences plugin', () => {
  const mit = (name: string, version = '1.0.0'): FoundPackage => ({ name, version, licence: 'MIT', text: `MIT License\n\nCopyright (c) ${name}'s makers` });

  it('lists each package by name, with its version, licence and text, after the heading', () => {
    const text = licencesText([mit('zeta-pack'), mit('@harbor/lights', '2.1.0'), mit('alpha-pack')]);
    const names = [...text.matchAll(/^(\S+) (\S+)\nLicense: (\S+)$/gm)].map((m) => `${m[1] ?? ''} ${m[2] ?? ''} ${m[3] ?? ''}`);
    expect(names).toEqual(['@harbor/lights 2.1.0 MIT', 'alpha-pack 1.0.0 MIT', 'zeta-pack 1.0.0 MIT']);
    expect(text.startsWith(`${HEADING}\n`)).toBe(true);
    expect(text).toContain('Copyright (c) zeta-pack\'s makers');
  });

  it('fails, naming the package, on one with no licence file', () => {
    expect(() => licencesText([mit('alpha-pack'), { ...mit('quiet-pack'), text: null }])).toThrow(/quiet-pack 1\.0\.0 .*no license file/);
    expect(() => licencesText([{ ...mit('blank-pack'), text: '  \n' }])).toThrow(/blank-pack/);
  });

  it('fails, naming the package, on a licence not on the list, or none named', () => {
    expect(() => licencesText([{ ...mit('copyleft-pack'), licence: 'GPL-3.0' }])).toThrow(/copyleft-pack 1\.0\.0 .*GPL-3\.0/);
    expect(() => licencesText([{ ...mit('either-pack'), licence: '(MIT OR GPL-3.0)' }])).toThrow(/either-pack/);
    // Its NOTICE file would have to ship too, and nothing here carries one.
    expect(() => licencesText([{ ...mit('notice-pack'), licence: 'Apache-2.0' }])).toThrow(/notice-pack 1\.0\.0 .*Apache-2\.0/);
    expect(() => licencesText([{ ...mit('unnamed-pack'), licence: undefined }])).toThrow(/unnamed-pack .*none named/);
  });

  it('stops at a package with no name, never writing its folder in its place', () => {
    const folder = join(home, 'nameless');
    mkdirSync(folder);
    writeFileSync(join(folder, 'LICENSE'), 'MIT License');
    for (const text of ['{ "version": "1.0.0", "license": "MIT" }', '{ "name": "", "license": "MIT" }', '{ "name": 7, "license": "MIT" }']) {
      writeFileSync(join(folder, 'package.json'), text);
      expect(() => readPackage(folder)).toThrow(/has no name in its package\.json/);
    }
  });

  it('takes a licence by name only for a package on NAMED, and only when its package.json names none', () => {
    expect(NAMED).toEqual({ suncalc: 'BSD-2-Clause' });
    expect(licencesText([{ ...mit('suncalc', '2.1.1'), licence: undefined }])).toMatch(/^suncalc 2\.1\.1\nLicense: BSD-2-Clause$/m);
    expect(() => licencesText([{ ...mit('suncalc', '2.1.1'), licence: 'GPL-3.0' }])).toThrow(/suncalc/);
  });

  it('finds a module’s package folder: the innermost node_modules, scoped names too, either separator', () => {
    expect(packageFolder('/work/harbor/node_modules/ajv/dist/core.js')).toBe('/work/harbor/node_modules/ajv');
    expect(packageFolder('/work/harbor/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js')).toBe('/work/harbor/node_modules/@modelcontextprotocol/sdk');
    expect(packageFolder('/work/harbor/node_modules/express/node_modules/debug/src/index.js')).toBe('/work/harbor/node_modules/express/node_modules/debug');
    expect(packageFolder('C:\\Users\\robin\\harbor\\node_modules\\@scope\\pack\\index.js')).toBe('C:/Users/robin/harbor/node_modules/@scope/pack');
    expect(packageFolder('\0/work/harbor/node_modules/zod/index.js?commonjs-proxy')).toBe('/work/harbor/node_modules/zod');
    expect(packageFolder('/work/harbor/src/core/model/record.ts')).toBeNull();
    expect(packageFolder('/work/harbor/node_modules/@scope')).toBeNull();
  });
});
