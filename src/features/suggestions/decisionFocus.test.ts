import { describe, expect, it } from 'vitest';
import { AFTER_DECISION, focusWhenOfferLands, shownOffer } from './decisionFocus';

// Restore and apply while its History read is on its way (D.5a review 2, L2): the last offer stays shown, not pressable,
// until the new read lands; and focus put on Apply after a decision moves on to Restore and apply when it lands, only
// while that request is the newest and focus is still where it was put.

const [RESTORE, APPLY] = AFTER_DECISION;

describe('the offer shown', () => {
  it('is the fresh one once read', () => {
    expect(shownOffer('fresh', { offer: 'old', suggestionId: 's1' }, 's1')).toEqual({ offer: 'fresh', pending: false });
  });

  it('keeps the last one for the same suggestion, pending, while a new read is on its way', () => {
    expect(shownOffer(null, { offer: 'old', suggestionId: 's1' }, 's1')).toEqual({ offer: 'old', pending: true });
    // Another suggestion's last offer is never shown for this one.
    expect(shownOffer(null, { offer: 'old', suggestionId: 's2' }, 's1')).toEqual({ offer: null, pending: false });
    // None shown before: nothing.
    expect(shownOffer(null, { offer: null, suggestionId: 's1' }, 's1')).toEqual({ offer: null, pending: false });
    expect(shownOffer<string>(null, null, 's1')).toEqual({ offer: null, pending: false });
  });
});

describe('focus when the offer lands', () => {
  const tile = (present: readonly string[], focused: string | null) => {
    const moved: string[] = [];
    return {
      moved,
      root: {
        querySelector: (selector: string) =>
          present.includes(selector)
            ? {
                focus: () => {
                  moved.push(selector);
                },
              }
            : null,
        focusedOn: (selector: string) => selector === focused,
      },
    };
  };

  it('moves from Apply to Restore and apply while the request is the newest and focus is still on Apply', () => {
    const { root, moved } = tile([RESTORE, APPLY], APPLY);
    expect(focusWhenOfferLands(root, 3, 3, APPLY)).toBe(true);
    expect(moved).toEqual([RESTORE]);
  });

  it('stays put when a newer request came, focus moved on, it landed there already, or nothing is offered', () => {
    const newer = tile([RESTORE, APPLY], APPLY);
    expect(focusWhenOfferLands(newer.root, 3, 4, APPLY)).toBe(false);
    const elsewhere = tile([RESTORE, APPLY], null);
    expect(focusWhenOfferLands(elsewhere.root, 3, 3, APPLY)).toBe(false);
    const already = tile([RESTORE, APPLY], RESTORE);
    expect(focusWhenOfferLands(already.root, 3, 3, RESTORE)).toBe(false);
    const none = tile([APPLY], APPLY);
    expect(focusWhenOfferLands(none.root, 3, 3, APPLY)).toBe(false);
    expect(focusWhenOfferLands(null, 3, 3, APPLY)).toBe(false);
    for (const t of [newer, elsewhere, already, none]) expect(t.moved).toEqual([]);
  });
});
