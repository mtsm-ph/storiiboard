import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

// The licences of the packages inside the server's one file (Connect Claude Code): the app ships that file, so it ships
// their licences beside it, as it does ffmpeg's (src-tauri/tauri.conf.json's resources). Made by the build from what is
// in the bundle, never by hand, so a package that joins or leaves the bundle joins or leaves the list; the build fails,
// naming the package, when one has no licence file or a licence not on ALLOWED.

/** The file's name beside server.js. */
export const LICENCES_FILE = 'server-LICENSES.txt';

/**
 * The licences a package inside the server may have: permissive ones whose terms this file meets by carrying their text.
 * Not Apache-2.0: it also asks for the package's NOTICE file, which nothing here reads. No package has it today.
 */
export const ALLOWED = ['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause'] as const;

/**
 * A package whose package.json names no licence, by name, with the one its licence file is. Each was read by hand:
 * suncalc 2.1.1's LICENSE is the two-clause BSD text, word for word.
 */
export const NAMED: Readonly<Record<string, string>> = { suncalc: 'BSD-2-Clause' };

/**
 * The helpers Rolldown writes into the file it makes (`__commonJSMin` and the like): a module of its own with no file, by
 * this name. They are its code, so its licence goes in too, from the repo's node_modules, where Vite is.
 */
const HELPERS = '\0rolldown/';
const ROLLDOWN = join(import.meta.dirname, '..', 'node_modules', 'rolldown');

/** What the file says first. */
export const HEADING = 'The packages inside Storiiboard\'s MCP server (mcp/server.mjs), with their licenses.';

/** A package as the build found it: its licence as package.json names it, and its licence file's text, if it has one. */
export interface FoundPackage {
  name: string;
  version: string;
  licence: string | undefined;
  text: string | null;
}

/** A licence file: LICENSE, LICENCE or COPYING, in any case, with or without an ending. */
const LICENCE_FILE = /^(licen[cs]e|copying)(\.[^.]+)?$/i;

/**
 * The folder of the package a module is in: the innermost `node_modules`, then its name (two parts when scoped). Null
 * for a module of the repo's own. Either separator, so it reads Windows' ids too.
 */
export function packageFolder(id: string): string | null {
  const path = (id.split('?')[0] ?? '').replace(/^\0+/, '');
  const parts = path.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0) return null;
  const scoped = parts[at + 1]?.startsWith('@') === true;
  const end = at + (scoped ? 3 : 2);
  if (parts.length <= end) return null;
  return parts.slice(0, end).join('/');
}

/** A package's name, version, declared licence and licence text, read from its folder. Throws on one with no name. */
export function readPackage(folder: string): FoundPackage {
  const json = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown; license?: unknown };
  // Never the folder in its place: the file ships, and a path can hold this computer's user name.
  if (typeof json.name !== 'string' || json.name === '') throw new Error(`A package in the MCP server's bundle has no name in its package.json: ${folder}`);
  const name = json.name;
  const version = typeof json.version === 'string' ? json.version : '';
  const declared = json.license;
  const licence = typeof declared === 'string' ? declared : typeof declared === 'object' && declared !== null && typeof (declared as { type?: unknown }).type === 'string' ? (declared as { type: string }).type : undefined;
  const file = readdirSync(folder, { withFileTypes: true }).find((entry) => entry.isFile() && LICENCE_FILE.test(entry.name));
  const text = file === undefined ? null : readFileSync(join(folder, file.name), 'utf8');
  return { name, version, licence, text };
}

/**
 * The licences file's text from the packages found (the plugin's pure part): sorted by name, then version; each its
 * name, version and licence, then the licence's own text. Throws, naming the package, on one with no licence file or
 * a licence not on ALLOWED (a package.json naming none takes NAMED's).
 */
export function licencesText(packages: readonly FoundPackage[]): string {
  const sorted = [...packages].sort((a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name < b.name ? -1 : 1));
  const parts = [HEADING];
  for (const p of sorted) {
    const licence = p.licence ?? NAMED[p.name];
    if (licence === undefined || !(ALLOWED as readonly string[]).includes(licence)) {
      throw new Error(`${p.name} ${p.version} is in the MCP server's bundle with the license ${licence ?? '(none named)'}, which isn't one of ${ALLOWED.join(', ')}.`);
    }
    if (p.text === null || p.text.trim() === '') throw new Error(`${p.name} ${p.version} is in the MCP server's bundle with no license file.`);
    parts.push(`${'='.repeat(80)}\n${p.name} ${p.version}\nLicense: ${licence}\n${'-'.repeat(80)}\n\n${p.text.replace(/\r\n/g, '\n').trim()}`);
  }
  return `${parts.join('\n\n')}\n`;
}

/** The plugin: in generateBundle, every module of the chunk under a node_modules, by package, into LICENCES_FILE. */
export function licences(): Plugin {
  return {
    name: 'storiiboard-mcp-licences',
    generateBundle(_options, bundle) {
      const folders = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        for (const id of Object.keys(output.modules)) {
          const folder = id.startsWith(HELPERS) ? ROLLDOWN : packageFolder(id);
          if (folder !== null) folders.add(folder);
        }
      }
      // Two folders of one name and version (a link and its target) are one package.
      const found = new Map<string, FoundPackage>();
      for (const folder of folders) {
        const p = readPackage(folder);
        found.set(`${p.name}@${p.version}`, p);
      }
      this.emitFile({ type: 'asset', fileName: LICENCES_FILE, source: licencesText([...found.values()]) });
    },
  };
}
