import { useState } from 'react';

// Whether an Inspector shows its frame's department notes (D.3d review): a fold, so thirteen note fields don't stand
// between the department grid and the rest of the Inspector. Closed by default on a frame whose shown departments have
// no note, open on one where any has one. What the person chooses is kept on this computer, per Inspector (its
// workspace), never in the project, and for each of those two cases apart: closing the notes on a frame that has some
// never hides a note on the next frame that has one unless they closed it there too.

/** The key in this browser's storage, per Inspector. */
export const notesFoldKey = (inspector: string): string => `storiiboard.department-notes.${inspector}`;

/** The person's choice per case, or absent for the default (closed without notes, open with them). */
interface FoldChoice {
  withNotes?: boolean;
  withoutNotes?: boolean;
}

function savedChoice(inspector: string): FoldChoice {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage.getItem(notesFoldKey(inspector)) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null) return {};
    const read = (key: string): boolean | undefined => {
      const value: unknown = (parsed as Record<string, unknown>)[key];
      return typeof value === 'boolean' ? value : undefined;
    };
    const withNotes = read('withNotes');
    const withoutNotes = read('withoutNotes');
    return { ...(withNotes === undefined ? {} : { withNotes }), ...(withoutNotes === undefined ? {} : { withoutNotes }) };
  } catch {
    return {};
  }
}

/** Open or closed for a frame with or without notes, by the person's choice or the default. */
export const notesOpen = (choice: FoldChoice, anyNote: boolean): boolean => (anyNote ? (choice.withNotes ?? true) : (choice.withoutNotes ?? false));

/** The fold's state for this Inspector and frame, and the toggle that keeps the choice on this computer. */
export function useNotesFold(inspector: string, anyNote: boolean): [boolean, () => void] {
  const [choice, setChoice] = useState<{ inspector: string; value: FoldChoice }>(() => ({ inspector, value: savedChoice(inspector) }));
  const now = choice.inspector === inspector ? choice.value : savedChoice(inspector);
  const open = notesOpen(now, anyNote);
  const toggle = () => {
    const value: FoldChoice = { ...now, [anyNote ? 'withNotes' : 'withoutNotes']: !open };
    setChoice({ inspector, value });
    try {
      globalThis.localStorage.setItem(notesFoldKey(inspector), JSON.stringify(value));
    } catch {
      // Storage refused (a private window): the choice holds for this session only.
    }
  };
  return [open, toggle];
}
