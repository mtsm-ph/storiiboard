import { BREAKDOWN_PROP, breakdownLines, cleanLine, MAX_LINES, sameLine, withLines, type BreakdownList } from '../model/breakdown';
import type { SbdRecord } from '../model/record';
import type { Change } from './ops';

// The edits of a scene's breakdown lists (7.7, Phase 7 decision 9): a line added (Enter in the scene's details), a line
// changed, a line removed; and an applied suggestion's lines (src/core/model/suggestion.ts), with the very edit a person
// makes. Each is one update of the scene, so one ⌘Z, and History shows the list before and after.

type Records = Readonly<Record<string, SbdRecord>>;

/**
 * What a person does to one list. A change or a remove names the line as it was drawn (`line`) beside its place: when
 * the list changed between drawing and landing (an undo, a suggestion applied) and that place holds another line now,
 * nothing is written, so the edit never lands on a line the person didn't touch.
 */
export type BreakdownEdit =
  | { kind: 'add'; text: string }
  | { kind: 'change'; index: number; line: string; text: string }
  | { kind: 'remove'; index: number; line: string }
  /** An applied suggestion's: the lines it takes off (by text, ignoring case), then those it adds at the end. */
  | { kind: 'lines'; add: readonly string[]; remove: readonly string[] };

/** Why an edit wrote nothing that the person should hear about: the line is there already, or the list is full. */
export type BreakdownProblem = 'duplicate' | 'full';

export interface BreakdownResult {
  changes: Change[];
  problem: BreakdownProblem | null;
}

const none = (problem: BreakdownProblem | null = null): BreakdownResult => ({ changes: [], problem });

/** The scene's list written as `lines`: taken off when it ends empty, nothing when it holds what it held. */
function written(scene: SbdRecord, list: BreakdownList, was: readonly string[], lines: readonly string[]): BreakdownResult {
  const prop = BREAKDOWN_PROP[list];
  if (lines.length === was.length && lines.every((line, i) => line === was[i])) return none();
  if (lines.length === 0) return { changes: [{ kind: 'update', id: scene.id, unset: [prop] }], problem: null };
  return { changes: [{ kind: 'update', id: scene.id, set: { [prop]: [...lines] } }], problem: null };
}

/**
 * One edit of a live scene's list, worked out from the records as they are when it lands. Nothing for a scene that
 * isn't live, a list that holds something other than lines (a newer version's: not a list, or any entry not text), a
 * line no longer where it was drawn, or a change that leaves it as it was;
 * a line already there (ignoring case) or past MAX_LINES says why.
 */
export function breakdownChange(records: Records, sceneId: string, list: BreakdownList, edit: BreakdownEdit): BreakdownResult {
  const scene = Object.hasOwn(records, sceneId) ? records[sceneId] : undefined;
  if (scene?.type !== 'scene' || scene.trashedAt !== null) return none();
  const stored = breakdownLines(scene.props, list);
  if (!stored.writable) return none();
  const was = stored.lines;
  switch (edit.kind) {
    case 'add': {
      const line = cleanLine(edit.text);
      if (line === '') return none();
      if (was.some((kept) => sameLine(kept, line))) return none('duplicate');
      if (was.length >= MAX_LINES) return none('full');
      return written(scene, list, was, [...was, line]);
    }
    case 'change': {
      if (edit.index < 0 || edit.index >= was.length || was[edit.index] !== edit.line) return none();
      const line = cleanLine(edit.text);
      // Emptied, it goes, as Remove takes it.
      if (line === '') return written(scene, list, was, was.filter((_, i) => i !== edit.index));
      if (was.some((kept, i) => i !== edit.index && sameLine(kept, line))) return none('duplicate');
      return written(scene, list, was, was.map((kept, i) => (i === edit.index ? line : kept)));
    }
    case 'remove': {
      if (edit.index < 0 || edit.index >= was.length || was[edit.index] !== edit.line) return none();
      return written(scene, list, was, was.filter((_, i) => i !== edit.index));
    }
    case 'lines': {
      const kept = was.filter((line) => !edit.remove.some((gone) => sameLine(gone, line)));
      return written(scene, list, was, withLines(kept, edit.add));
    }
  }
}
