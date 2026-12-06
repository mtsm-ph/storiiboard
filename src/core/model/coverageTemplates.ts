import { list, t, type MessageKey } from '../i18n';
import type { CoverageFrame, CoverageKind } from './coverage';

// The words Suggest coverage writes into each proposed frame's action (7.8, Phase 7 decision 11), one template per kind,
// reworded here and in the translation files only. `named` is the template with the characters' names; `alone` the one
// for a frame with none (a scene with no characters still gets a master, a medium and an insert).
//
// The action is a stored value: it is written in the app's language at the moment the suggestion is made, and never
// changes after, as anything a person types into an action doesn't. A suggestion shows what Apply will write, so the
// words can't follow a later language switch; and a frame's action is the board's text, which a person edits freely.

export interface CoverageTemplate {
  named: MessageKey;
  alone: MessageKey;
}

export const COVERAGE_TEMPLATES: Readonly<Record<CoverageKind, CoverageTemplate>> = {
  master: { named: 'coverage.action.master', alone: 'coverage.action.masterAlone' },
  medium: { named: 'coverage.action.medium', alone: 'coverage.action.mediumAlone' },
  single: { named: 'coverage.action.single', alone: 'coverage.action.singleAlone' },
  insert: { named: 'coverage.action.insert', alone: 'coverage.action.insert' },
};

/**
 * A proposed frame's action in the app's language now: "Master: MARA and THEO.", "Single on MARA.", "Insert.". `names`
 * are its characters' names, in the frame's order; an empty one reads as "a character".
 */
export function coverageAction(frame: Pick<CoverageFrame, 'kind'>, names: readonly string[]): string {
  const template = COVERAGE_TEMPLATES[frame.kind];
  const shown = names.map((name) => (name.trim() === '' ? t('coverage.aCharacter') : name.trim()));
  if (shown.length === 0 || frame.kind === 'insert') return t(template.alone);
  return frame.kind === 'single' ? t(template.named, { character: shown[0] ?? '' }) : t(template.named, { characters: list(shown) });
}
