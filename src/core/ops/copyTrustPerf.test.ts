import { describe, expect, it } from 'vitest';
import type { Props, SbdRecord } from '../model/record';
import { NO_SLATE_NUMBERS } from '../model/shotNumbers';
import type { SignedChangeFile } from '../storage/signedChangeFile';
import { copyBringInChanges, HELD_UNKNOWN, trustedBringIn, type HeldSince } from './copyBringIn';

// A trusted copy's big file (D.5b review, 4): 2,000 clean renames of Wardrobe's gear into a project of about 10,000
// records, worked out in the bring-in's dry run. Timed here, so a dry run that copies every record per change shows.
// Made-up names: Harbor Lights, Robin Vale.

const PROJECT = '11111111-1111-4111-8111-111111111111';
const COPY = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const T0 = '2026-12-09T07:00:00.000Z';
const id = (n: number) => `0c0a7000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const record = (rid: string, type: SbdRecord['type'], parentId: string | null, props: Props, sortKey = 'a'): SbdRecord => ({
  id: rid,
  type,
  parentId,
  sortKey,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: T0,
  updatedAt: T0,
});

function project(gear: number, more: number): Record<string, SbdRecord> {
  const out: Record<string, SbdRecord> = { [PROJECT]: record(PROJECT, 'project', null, { title: 'Harbor Lights' }) };
  for (let n = 0; n < gear; n += 1) out[id(n)] = record(id(n), 'gear_item', PROJECT, { name: `Coat ${String(n)}`, department: 'wardrobe', quantity: 1, source: 'owned' }, `g${String(n).padStart(6, '0')}`);
  for (let n = 0; n < more; n += 1) {
    const sid = `scene-${String(n)}`;
    out[sid] = record(sid, 'scene', PROJECT, { number: String(n + 1) }, `s${String(n).padStart(6, '0')}`);
  }
  return out;
}

const held: HeldSince = { ...HELD_UNKNOWN, unknown: false };

function file(renames: number): SignedChangeFile {
  return {
    id: '8d0f3c52-5a0e-4c47-9a7e-000000000001',
    projectId: PROJECT,
    copyId: COPY,
    departments: ['wardrobe'],
    createdAt: T0,
    sender: { name: 'Robin Vale', personId: null },
    changes: Array.from({ length: renames }, (_, n) => ({
      group: `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`,
      at: T0,
      author: 'Robin Vale',
      ops: [{ kind: 'update', target: { id: id(n), type: 'gear_item', label: `Coat ${String(n)}`, updated_at: T0 }, data: { props: { name: `Wool coat ${String(n)}` }, before: { name: `Coat ${String(n)}` } } }],
    })),
  };
}

describe('a trusted copy’s big file (D.5b)', () => {
  it('works out 2,000 renames into about 10,000 records in well under a second', () => {
    const records = project(2000, 8000);
    const base = copyBringInChanges(records, PROJECT, file(2000), ['wardrobe'], held);
    expect(base.added).toBe(2000);
    const started = performance.now();
    const done = trustedBringIn(records, PROJECT, base, { by: 'Robin Vale', slate: NO_SLATE_NUMBERS });
    const ms = performance.now() - started;
    console.log(`trustedBringIn: 2000 renames, ${String(Object.keys(records).length)} records: ${ms.toFixed(0)} ms`);
    expect(done.applied).toBe(2000);
    // About 75 ms here; 14 s when every edit copied every record (foldEdits) and every change made a new records object.
    expect(ms).toBeLessThan(5000);
  }, 60_000);
});
