import { describe, expect, it } from 'vitest';
import { addedLines, candidates, findingLine, forbiddenLines, sha256, words } from './addedNames';

// Made-up names only: the real list's hashes are never used here.
const FORBIDDEN = new Set([sha256('harbor lights'), sha256('quillmoor')]);

/** A diff as `git diff --unified=0` gives it. */
const diff = (file: string, hunks: string): string =>
  [`diff --git a/${file} b/${file}`, 'index 1111111..2222222 100644', `--- a/${file}`, `+++ b/${file}`, hunks].join('\n');

describe('addedLines', () => {
  it('numbers each added line in the new file, across hunks and files', () => {
    const text = [
      diff('src/a.ts', ['@@ -3 +3,2 @@', '-old', '+first', '+second', '@@ -20,0 +21 @@', '+later'].join('\n')),
      diff('src/b.ts', ['@@ -1,2 +0,0 @@', '-gone', '-gone too', '@@ -7 +5 @@', '-before', '+after'].join('\n')),
    ].join('\n');
    expect(addedLines(text)).toEqual([
      { file: 'src/a.ts', line: 3, text: 'first' },
      { file: 'src/a.ts', line: 4, text: 'second' },
      { file: 'src/a.ts', line: 21, text: 'later' },
      { file: 'src/b.ts', line: 5, text: 'after' },
    ]);
  });

  it('reads the headers as headers, a new file and a deleted one included', () => {
    const text = [
      'diff --git a/new.ts b/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.ts',
      '@@ -0,0 +1 @@',
      '+++ starts like a header',
      'diff --git a/old.ts b/old.ts',
      'deleted file mode 100644',
      '--- a/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-the whole file',
    ].join('\n');
    expect(addedLines(text)).toEqual([{ file: 'new.ts', line: 1, text: '++ starts like a header' }]);
  });

  it('takes a path with spaces and a CRLF diff', () => {
    const text = diff('docs/Harbor notes.md', ['@@ -1 +1 @@', '-a', '+b'].join('\n')).replaceAll('\n', '\r\n');
    expect(addedLines(text)).toEqual([{ file: 'docs/Harbor notes.md', line: 1, text: 'b' }]);
  });
});

describe('words and candidates', () => {
  it('lowercases and splits on anything but letters and digits, Unicode included', () => {
    expect(words('Café-Lumière_2 x86!')).toEqual(['café', 'lumière', '2', 'x86']);
    expect(candidates('One, two three')).toEqual(['one', 'two', 'three', 'one two', 'two three']);
  });
});

describe('forbiddenLines', () => {
  it('finds an added line holding a forbidden word or pair', () => {
    const text = diff('src/x.ts', ['@@ -1,0 +1,3 @@', '+const a = 1;', '+// Quillmoor shoot', '+const project = "Harbor Lights.sbd";'].join('\n'));
    expect(forbiddenLines(text, FORBIDDEN).map((found) => found.line)).toEqual([2, 3]);
  });

  it('never counts a removed line', () => {
    const text = diff('src/x.ts', ['@@ -4 +3,0 @@', '-const project = "Harbor Lights.sbd";'].join('\n'));
    expect(forbiddenLines(text, FORBIDDEN)).toEqual([]);
  });

  it('ignores case and punctuation', () => {
    const text = diff('src/x.ts', ['@@ -9,0 +10 @@', '+HARBOR-LIGHTS!'].join('\n'));
    expect(forbiddenLines(text, FORBIDDEN)).toEqual([{ file: 'src/x.ts', line: 10, text: 'HARBOR-LIGHTS!' }]);
  });

  it('never matches inside a longer word, nor a pair that only one word of', () => {
    const text = diff('src/x.ts', ['@@ -1,0 +1,3 @@', '+harborlights', '+harbor', '+quillmoors harbor lightship'].join('\n'));
    expect(forbiddenLines(text, FORBIDDEN)).toEqual([]);
  });

  it('reports the file and the line in the new file, never the name', () => {
    const text = diff('src-tauri/src/sbd.rs', ['@@ -100,2 +120,3 @@', '+fine', '+fine too', '+let target = "Harbor Lights.sbd";'].join('\n'));
    const found = forbiddenLines(text, FORBIDDEN);
    expect(found.map(({ file, line }) => ({ file, line }))).toEqual([{ file: 'src-tauri/src/sbd.rs', line: 122 }]);
    const messages = found.map(findingLine);
    expect(messages).toEqual(['src-tauri/src/sbd.rs:122 adds a forbidden name.']);
    expect(messages.join('\n').toLowerCase()).not.toContain('harbor');
  });
});
