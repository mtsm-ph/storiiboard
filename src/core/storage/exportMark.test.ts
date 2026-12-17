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

/** Every call of chooseExportFile outside tests, with the origin it passes (null when it passes none). */
function callers(): { file: string; origin: string | null }[] {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const found: { file: string; origin: string | null }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        const text = readFileSync(path, 'utf8');
        for (const match of text.matchAll(/(?<!function )chooseExportFile\(/g)) {
          // The call's own arguments, to its closing bracket.
          let depth = 1;
          let at = match.index + match[0].length;
          while (depth > 0 && at < text.length) {
            if (text[at] === '(') depth += 1;
            else if (text[at] === ')') depth -= 1;
            at += 1;
          }
          const args = text.slice(match.index + match[0].length, at - 1);
          found.push({ file: relative(root, path).replaceAll('\\', '/'), origin: /,\s*'(own|copy)'\s*$/.exec(args)?.[1] ?? null });
        }
      }
    }
  };
  walk(root);
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

describe('every caller of chooseExportFile', () => {
  it('says whether it is the app’s own export or a copy of what a project holds', () => {
    // A new caller must say which, here and in its call: Save a copy of a project's bytes is `copy`, and only what the
    // app makes itself is `own`.
    expect(callers()).toEqual([
      { file: 'features/assets/attachmentEdits.ts', origin: 'copy' },
      { file: 'features/assets/attachmentEdits.ts', origin: 'copy' },
      { file: 'features/callsheets/exportCallSheet.ts', origin: 'own' },
      { file: 'features/department/sendChanges.ts', origin: 'own' },
      { file: 'features/export/ExportDialog.tsx', origin: 'own' },
    ]);
  });
});
