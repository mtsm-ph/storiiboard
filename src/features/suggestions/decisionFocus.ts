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
