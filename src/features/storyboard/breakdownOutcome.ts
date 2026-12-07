import type { StoredLines } from '../../core/model/breakdown';
import type { BreakdownProblem } from '../../core/ops/breakdownEdits';
import { t } from '../../core/i18n';

// How a breakdown edit settled, and what the scene's details do about it (7.7): kept apart from the component, so the
// rules are plain functions with tests of their own (the unit tests run without a DOM).

/**
 * How an edit settled: written or nothing to write (null), a reason it wrote nothing the person should hear about, or
 * `failed`: there was something to write and it wasn't written (the refusal has said why already).
 */
export type BreakdownOutcome = BreakdownProblem | 'failed' | null;

const PROBLEM = { duplicate: 'breakdown.duplicate', full: 'breakdown.full' } as const satisfies Record<BreakdownProblem, string>;

/**
 * The outcome from what the edit found as it landed and whether the write went through: something to write that wasn't
 * written (a refusal, or the project switched) is `failed`, so the details put back what was typed.
 */
export function editOutcome(problem: BreakdownProblem | null, writes: boolean, written: boolean): BreakdownOutcome {
  return writes && !written ? 'failed' : problem;
}

/**
 * Whether the field gets back what it held before the edit: the typed line in the new-line field, the stored line in a
 * changed one. Any outcome but a write (a problem, or a failure) puts it back, so nothing typed is lost and a field never
 * shows a line that isn't stored.
 */
export const putsBack = (outcome: BreakdownOutcome): boolean => outcome !== null;

/** The words for an outcome: a problem's, none for a failure (its refusal has said why) or a write. */
export const outcomeWords = (outcome: BreakdownOutcome): string | null => (outcome === null || outcome === 'failed' ? null : t(PROBLEM[outcome]));

/**
 * What a list says above its lines, or null: a list unreadable here (a newer version's) says so, whatever it shows; an
 * empty one says "None yet".
 */
export function listNote(stored: StoredLines): string | null {
  if (!stored.writable) return t('breakdown.unreadable');
  return stored.lines.length === 0 ? t('breakdown.empty') : null;
}
