import { describe, expect, it } from 'vitest';
import type { JsonValue, Props, SbdRecord } from '../model/record';
import { reviewSuggestion } from '../model/suggestion';
import { bringInChanges } from '../ops/suggestions';
import { readChangeFile } from './changeFile';

// A change file can never carry the script revision's row (7.11, Kevin, Dec 7; docs/SBD_FORMAT.md "Suggestions from a
// revised script"): the row is read only for `source` `app` and `scope` `script_revision`, and a file can set neither,
// so a file naming either is refused whole; one that asks for a scene's characters or a number without them is read
// under the assistant's row, which has neither, and is flagged outside the scope. Made-up names only: Harbor Lights.

const PROJECT = '0b6e2d0a-3f5c-4d8e-9c1a-7e2f4b5a6c3d';
const FILE = '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11';
const S1 = 'f2b7a1c0-1111-4c47-9a7e-2b1f0c6e9a11';
const S2 = 'f2b7a1c0-2222-4c47-9a7e-2b1f0c6e9a11';

type Json = { [key: string]: JsonValue };

const earlier = '2026-12-06T09:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: 'V',
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: earlier,
  updatedAt: earlier,
});
const board = (): Record<string, SbdRecord> =>
  Object.fromEntries(
    [
      record(PROJECT, 'project', null, { title: 'Harbor Lights' }),
      record('sc2', 'scene', PROJECT, { number: '2', name: 'DECK', int_ext: 'EXT' }),
      record('mara', 'character', PROJECT, { name: 'MARA' }),
    ].map((r) => [r.id, r]),
  );

const characters: Json = { id: S1, kind: 'update', target: { id: 'sc2', type: 'scene', label: 'SC 2', updated_at: earlier }, author: 'r1', created_at: earlier, data: { props: { character_ids: ['mara'] }, before: {} } };
const numbered: Json = { id: S2, kind: 'create', target: { type: 'scene', label: 'SC 12' }, author: 'r1', created_at: earlier, data: { type: 'scene', parent_id: PROJECT, after_id: 'sc2', props: { number: '12', name: 'HARBOR DINER' } } };

const file = (suggestions: Json[], createdBy = 'mcp'): Uint8Array =>
  new TextEncoder().encode(
    JSON.stringify({
      format: 'storiiboard.changes',
      version: 1,
      id: FILE,
      project_id: PROJECT,
      created_by: createdBy,
      created_at: earlier,
      people: [{ id: 'r1', name: 'Robin Vale', role: 'dp' }],
      suggestions,
    }),
  );

describe('a change file and the script revision’s row', () => {
  it('is refused whole when a suggestion says scope script_revision, source app, or both, whatever wrote it', () => {
    for (const createdBy of ['mcp', 'web', 'app', 'storiiboard']) {
      for (const says of [{ scope: 'script_revision' }, { source: 'app' }, { scope: 'script_revision', source: 'app' }, { scope: 'assistant' }]) {
        for (const suggestion of [characters, numbered]) {
          const read = readChangeFile(file([{ ...suggestion, ...says }], createdBy), PROJECT);
          expect(read, `${createdBy} ${JSON.stringify(says)}`).toEqual({ ok: false, refusal: { kind: 'bad_field', at: { in: 'suggestion', position: 1 } } });
        }
      }
    }
    // A clean file beside it is read: the refusal is the field's, not the file's shape.
    expect(readChangeFile(file([characters]), PROJECT).ok).toBe(true);
  });

  it('brings in a file without those fields as the assistant’s or a file’s, where characters and a number are outside the scope', () => {
    for (const createdBy of ['mcp', 'web']) {
      const read = readChangeFile(file([characters, numbered], createdBy), PROJECT);
      expect(read.ok).toBe(true);
      if (!read.ok) return;
      for (const suggestion of read.file.suggestions) {
        expect(suggestion.props.source).toBe(createdBy === 'mcp' ? 'mcp' : 'change_file');
        expect(suggestion.props).not.toHaveProperty('scope');
      }
      const brought = bringInChanges(board(), PROJECT, read.file);
      const records: Record<string, SbdRecord> = { ...board() };
      for (const change of brought.changes) {
        if (change.kind !== 'create' || change.record.id === undefined) continue;
        records[change.record.id] = record(change.record.id, 'suggestion', PROJECT, change.record.props ?? {});
      }
      const first = reviewSuggestion(records, PROJECT, S1);
      expect(first?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'character_ids' });
      expect(first?.canApply).toBe(false);
      const second = reviewSuggestion(records, PROJECT, S2);
      expect(second?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'number' });
      expect(second?.canApply).toBe(false);
    }
  });

  it('never applies a brought-in record carrying scope script_revision, as a 7.1 to 7.10 app kept it, under any source but app', () => {
    for (const source of ['change_file', 'mcp']) {
      const kept = record(S1, 'suggestion', PROJECT, {
        kind: 'update',
        target_id: 'sc2',
        target_type: 'scene',
        target_label: 'SC 2',
        target_updated_at: earlier,
        status: 'pending',
        source,
        scope: 'script_revision',
        change_file_id: FILE,
        author: { name: 'Robin Vale', role: 'dp' },
        note: '',
        data: { props: { character_ids: ['mara'] }, before: {} },
      });
      const review = reviewSuggestion({ ...board(), [S1]: kept }, PROJECT, S1);
      expect(review?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
      expect(review?.canApply).toBe(false);
      expect(review?.writes).toEqual([]);
    }
  });
});
