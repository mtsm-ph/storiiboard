// Where focus goes once the Suggestions tile has drawn what a decision changed (7.2): the next suggestion's first action,
// Restore and apply when it offers one (D.5a review, L4), else its Apply; with nothing left to review, the line saying so.

/** In order: the first one present takes focus. */
export const AFTER_DECISION = ['[data-suggestion-detail] [data-review-restore-apply]', '[data-suggestion-detail] [data-review-apply]', '[data-review-empty]'] as const;

/** What focusAfterDecision reads of the tile: an element's querySelector, or a stand-in in tests. */
export interface Focusable {
  focus: () => void;
}
export interface FocusRoot {
  querySelector: (selector: string) => Focusable | null;
}

/** Focuses the first of AFTER_DECISION the tile holds; returns which, or null. */
export function focusAfterDecision(root: FocusRoot | null): string | null {
  if (root === null) return null;
  for (const selector of AFTER_DECISION) {
    const found = root.querySelector(selector);
    if (found) {
      found.focus();
      return selector;
    }
  }
  return null;
}

/** What a tile tells about focus besides its elements: whether focus is still on the element one selector names. */
export interface FocusState extends FocusRoot {
  focusedOn: (selector: string) => boolean;
}

/**
 * When Restore and apply lands after a decision (D.5a review 2, L2): the History read for the next suggestion came in
 * after focus went to its Apply. Focus moves on to Restore and apply only while that request is still the newest
 * (`asked` is the request focus was last put for, `newest` the tile's latest) and focus is still where it was put, so
 * a person who has moved on is never pulled back. Returns whether it moved.
 */
export function focusWhenOfferLands(root: FocusState | null, asked: number | null, newest: number | null, landedOn: string | null): boolean {
  const [restore] = AFTER_DECISION;
  if (root === null || asked === null || asked !== newest || landedOn === null || landedOn === restore || !root.focusedOn(landedOn)) return false;
  const found = root.querySelector(restore);
  if (!found) return false;
  found.focus();
  return true;
}

/**
 * The offer a tile shows (D.5a review 2, L2): the one read for these records; else, while a new read is on its way, the
 * last one shown for the same suggestion, `pending` (shown but not pressable: the turn checks everything again anyway).
 */
export function shownOffer<T>(fresh: T | null, previous: { offer: T | null; suggestionId: string } | null, suggestionId: string | null): { offer: T | null; pending: boolean } {
  if (fresh !== null) return { offer: fresh, pending: false };
  if (previous !== null && previous.offer !== null && previous.suggestionId === suggestionId) return { offer: previous.offer, pending: true };
  return { offer: null, pending: false };
}
