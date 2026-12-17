import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { chooseExportFile } from './exportFiles';

// Save a copy marks the file as coming from another project (Kevin, Dec 13; src-tauri/src/mark.rs). The page says which
// a single file is (ExportOrigin): the app's own exports go as `action: 'own'`, unmarked; a copy, or a write that says
// nothing, goes with no action and Rust marks it. Rust answers `not_marked` when the drive couldn't hold the mark.

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

function headerOf(body: unknown): Record<string, unknown> {
  const bytes = body as Uint8Array;
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))) as Record<string, unknown>;
}

const writes = () => invokeMock.mock.calls.filter(([command]) => command === 'export_write').map(([, body]) => headerOf(body));

let answer = '';
beforeEach(() => {
  answer = '';
  invokeMock.mockReset();
  invokeMock.mockImplementation((command: string) => Promise.resolve(command === 'export_choose_file' ? '/Exports/Harbor Lights.pdf' : answer));
});

describe('a single file the Save dialog picked', () => {
  it('says it is the app’s own only when its caller says so', async () => {
    const own = await chooseExportFile('Harbor Lights.pdf', true, 'own');
    await own?.write('Harbor Lights.pdf', new Uint8Array([1]));
    const copy = await chooseExportFile('Harbor Lights.pdf', true, 'copy');
    await copy?.write('Harbor Lights.pdf', new Uint8Array([1]));
    const unsaid = await chooseExportFile('Harbor Lights.pdf', true);
    await unsaid?.write('Harbor Lights.pdf', new Uint8Array([1]));
    expect(writes()).toEqual([{ path: '/Exports/Harbor Lights.pdf', action: 'own' }, { path: '/Exports/Harbor Lights.pdf' }, { path: '/Exports/Harbor Lights.pdf' }]);
  });

  it('reads Rust’s answer: not marked only when Rust says so', async () => {
    const marked = await chooseExportFile('Harbor Lights.pdf', true, 'copy');
    expect(marked?.notMarked).toBe(false);
    await marked?.write('Harbor Lights.pdf', new Uint8Array([1]));
    expect(marked?.notMarked).toBe(false);
    answer = 'not_marked';
    const refused = await chooseExportFile('Harbor Lights.pdf', true, 'copy');
    await refused?.write('Harbor Lights.pdf', new Uint8Array([1]));
    expect(refused?.notMarked).toBe(true);
  });

  it('in the browser build downloads, and never says it isn’t marked', async () => {
    const target = await chooseExportFile('Harbor Lights.pdf', false, 'copy');
    expect(target?.notMarked).toBeUndefined();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('matches what Rust reads: the action `own`, the answers `not_marked`', () => {
    const rust = readFileSync(new URL('../../../src-tauri/src/export.rs', import.meta.url), 'utf8');
    expect(rust).toMatch(/const OWN: &str = "own";/);
    expect(rust).toMatch(/const NOT_MARKED: &str = "not_marked";/);
    const mark = readFileSync(new URL('../../../src-tauri/src/mark.rs', import.meta.url), 'utf8');
    expect(mark).toMatch(/#\[serde\(rename_all = "snake_case"\)\]\s*pub\(crate\) enum Mark \{[\s\S]*NotMarked,/);
  });
});

type Scan = { calls: { file: string; origin: string | null }[]; problems: string[] };

const NAME = 'chooseExportFile';
const FROM_EXPORT_FILES = String.raw`from\s*['"][^'"]*\bexportFiles(?:\.tsx?)?['"]`;

/** The top-level arguments of the call whose opening bracket ends at `open`, and where the call ends. */
function argumentsAt(text: string, open: number): { args: string[]; end: number } {
  const args: string[] = [];
  let depth = 1;
  let at = open;
  let from = open;
  while (depth > 0 && at < text.length) {
    const char = text[at];
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    if ((char === ',' && depth === 1) || depth === 0) {
      args.push(text.slice(from, at).trim());
      from = at + 1;
    }
    at += 1;
  }
  // A trailing comma leaves an empty last argument: not an argument.
  if (args.length > 0 && args[args.length - 1] === '') args.pop();
  return { args, end: at };
}

/**
 * Every use of chooseExportFile in one file: a call must say `'own'` or `'copy'` plainly, as its third argument; it may
 * be imported only under its own name, from exportFiles, and never re-exported, so no caller escapes this scan.
 */
function scan(file: string, text: string): Scan {
  const calls: Scan['calls'] = [];
  const problems: string[] = [];
  const accounted = new Set<number>();
  // Re-exports of exportFiles itself, whatever they name: a caller could then import it from elsewhere.
  for (const match of text.matchAll(new RegExp(String.raw`export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s*(?:as\s+\w+\s*)?${FROM_EXPORT_FILES}`, 'g')))
    problems.push(`${file}: re-exports exportFiles (${match[0].replace(/\s+/g, ' ')})`);
  // A namespace import of exportFiles reaches the function by another name.
  for (const match of text.matchAll(new RegExp(String.raw`import\s+(?:type\s+)?\*\s*as\s+\w+\s*${FROM_EXPORT_FILES}`, 'g')))
    problems.push(`${file}: imports exportFiles whole (${match[0].replace(/\s+/g, ' ')})`);
  // Named imports: chooseExportFile only under its own name.
  for (const match of text.matchAll(new RegExp(String.raw`import\s+(?:type\s+)?\{([^}]*)\}\s*${FROM_EXPORT_FILES}`, 'g'))) {
    const braces = match.index + match[0].indexOf('{') + 1;
    let offset = 0;
    for (const part of (match[1] ?? '').split(',')) {
      const name = part.trim();
      if (new RegExp(String.raw`\b${NAME}\b`).test(name)) {
        if (name === NAME) accounted.add(braces + offset + part.indexOf(NAME));
        else problems.push(`${file}: imports ${NAME} under another name (${name})`);
      }
      offset += part.length + 1;
    }
  }
  for (const match of text.matchAll(new RegExp(String.raw`\b${NAME}\b`, 'g'))) {
    const at = match.index;
    if (accounted.has(at)) continue;
    const before = text.slice(Math.max(0, at - 30), at);
    const after = text.slice(at + NAME.length);
    if (/export\s+async\s+function\s+$/.test(before) && file === 'core/storage/exportFiles.ts') continue;
    const call = /^\s*\(/.exec(after);
    if (call && !/[\w$'"`]$|\.\s*$/.test(before) && !/\bfunction\s+$/.test(before)) {
      const { args } = argumentsAt(text, at + NAME.length + call[0].length);
      const origin = args.length === 3 ? (/^'(own|copy)'$/.exec(args[2] ?? '')?.[1] ?? null) : null;
      calls.push({ file, origin });
      if (origin === null) problems.push(`${file}: calls ${NAME} without a plain 'own' or 'copy' (${args.join(', ')})`);
      continue;
    }
    problems.push(`${file}: uses ${NAME} other than by a plain import or a call (${text.slice(Math.max(0, at - 20), at + NAME.length + 10).replace(/\s+/g, ' ')})`);
  }
  return { calls, problems };
}

/** Every use of chooseExportFile in src/: calls outside tests, with the origin each passes, and anything that escapes. */
function scanSource(): Scan {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const found: Scan = { calls: [], problems: [] };
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) {
        const file = relative(root, path).replaceAll('\\', '/');
        // This file's own examples of what escapes are left out.
        if (file === 'core/storage/exportMark.test.ts') continue;
        const { calls, problems } = scan(file, readFileSync(path, 'utf8'));
        if (/\.test\.tsx?$/.test(entry.name)) {
          // Tests call it as they like; a re-export from one would still let app code reach it by another way.
          found.problems.push(...problems.filter((problem) => /re-exports/.test(problem)));
        } else {
          found.calls.push(...calls);
          found.problems.push(...problems);
        }
      }
    }
  };
  walk(root);
  found.calls.sort((a, b) => a.file.localeCompare(b.file));
  return found;
}

describe('every caller of chooseExportFile', () => {
  it('says whether it is the app’s own export or a copy of what a project holds', () => {
    // A new caller must say which, here and in its call: Save a copy of a project's bytes is `copy`, and only what the
    // app makes itself is `own`.
    const { calls, problems } = scanSource();
    expect(problems).toEqual([]);
    expect(calls).toEqual([
      { file: 'features/assets/attachmentEdits.ts', origin: 'copy' },
      { file: 'features/assets/attachmentEdits.ts', origin: 'copy' },
      { file: 'features/callsheets/exportCallSheet.ts', origin: 'own' },
      { file: 'features/department/sendChanges.ts', origin: 'own' },
      { file: 'features/export/ExportDialog.tsx', origin: 'own' },
    ]);
  });

  it('catches a caller that escapes it', () => {
    const escapes = (text: string) => scan('features/harbor/lights.ts', text).problems.length > 0;
    const plain = "import { chooseExportFile } from '../../core/storage/exportFiles';\nawait chooseExportFile(name, true, 'copy');";
    expect(escapes(plain)).toBe(false);
    expect(escapes("import { chooseExportFile, type ExportTarget } from '../../core/storage/exportFiles';\nawait chooseExportFile(\n  name,\n  true,\n  'own',\n);")).toBe(false);
    // Another name.
    expect(escapes("import { chooseExportFile as pick } from '../../core/storage/exportFiles';\nawait pick(name, true);")).toBe(true);
    expect(escapes("import * as files from '../../core/storage/exportFiles';\nawait files.chooseExportFile(name, true);")).toBe(true);
    expect(escapes("import { chooseExportFile } from '../../core/storage/exportFiles';\nconst pick = chooseExportFile;")).toBe(true);
    // A re-export, of the function or the module.
    expect(escapes("export { chooseExportFile } from '../../core/storage/exportFiles';")).toBe(true);
    expect(escapes("export * from '../../core/storage/exportFiles';")).toBe(true);
    expect(escapes("import { chooseExportFile } from '../../core/storage/exportFiles';\nexport { chooseExportFile };")).toBe(true);
    // An origin that isn't plain.
    for (const origin of ['', ", origin", ", desk ? 'own' : 'copy'", ", 'own' as const", ', "own"', ", 'mine'", ", 'own', extra"])
      expect(escapes(`import { chooseExportFile } from '../../core/storage/exportFiles';\nawait chooseExportFile(name, true${origin});`)).toBe(true);
  });
});
