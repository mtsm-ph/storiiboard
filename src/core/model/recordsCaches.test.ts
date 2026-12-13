import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every reading kept per records object is made with recordsCache (D.5b review): writeInPlace lets a working copy's go
// through it, so a trusted copy's dry run never reads a reading from before the change it just wrote. A map made with
// `new WeakMap` and read by the records object (`.get(records)`) is one that would go stale. Readings kept by a token
// (unchangedToken) are new for a records object written in place, and need nothing.

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('readings kept per records object', () => {
  it('are all made with recordsCache', () => {
    const found: string[] = [];
    for (const path of [...files('src/core'), ...files('src/features')]) {
      const text = readFileSync(path, 'utf8');
      if (/new WeakMap<(Records|Readonly<Record<string, SbdRecord>>)\b/.test(text)) found.push(`${path}: WeakMap keyed by records`);
      for (const [, name] of text.matchAll(/const (\w+) = new WeakMap</g)) {
        if (name !== undefined && new RegExp(`\\b${name}\\.get\\(records\\)`).test(text)) found.push(`${path}: ${name}`);
      }
    }
    // recordsCache's own map, and the one map keyed by records that isn't a reading: a write gate's version count.
    expect(found.filter((line) => !/recordIndex\.ts|writeGate\.ts/.test(line))).toEqual([]);
  });
});
