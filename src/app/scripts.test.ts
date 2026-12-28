import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BROWSER_SCRIPT_EXTENSIONS, chooseScript, SCRIPT_EXTENSIONS } from './scripts';

// What Import script… offers (more script formats, Kevin Dec 12): the page's list and the desktop app's Open dialog
// (src-tauri/src/pictures.rs) are the same, and the browser build's file input leaves out .docx, which only Rust reads.

const root = join(import.meta.dirname, '../..');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the script extensions', () => {
  it('are the same on the page and in pictures.rs', () => {
    const rust = readFileSync(join(root, 'src-tauri', 'src', 'pictures.rs'), 'utf8');
    const list = /const SCRIPT_EXTENSIONS: &\[&str\] = &\[([^\]]*)\];/.exec(rust)?.[1] ?? '';
    const listed = Array.from(list.matchAll(/"([a-z]+)"/g), (m) => m[1]);
    expect(listed).toEqual([...SCRIPT_EXTENSIONS]);
    expect(listed).toEqual(expect.arrayContaining(['md', 'docx', 'txt']));
  });

  it('leave .docx out of the browser build’s file input', async () => {
    expect(BROWSER_SCRIPT_EXTENSIONS).not.toContain('docx');
    expect(BROWSER_SCRIPT_EXTENSIONS).toEqual(SCRIPT_EXTENSIONS.filter((e) => e !== 'docx'));
    // The input chooseScript makes, cancelled at once: no DOM here, so a stand-in records what it was given.
    const listeners = new Map<string, () => void>();
    const input = {
      type: '',
      accept: '',
      hidden: false,
      files: null,
      addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
      remove: () => undefined,
      click: () => listeners.get('cancel')?.(),
    };
    vi.stubGlobal('document', { createElement: () => input, body: { append: () => undefined } });
    expect(await chooseScript()).toBeNull();
    expect(input.type).toBe('file');
    expect(input.accept).toBe('.fountain,.spmd,.txt,.fdx,.pdf,.md');
  });
});
