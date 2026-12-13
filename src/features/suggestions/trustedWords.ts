import { t, tn } from '../../core/i18n';

// A trusted copy's file brought in (D.5b), counted in words, as the notice and History both say it: "9 applied (2 to the
// Trash), 3 to review". One function, so the two never word it differently; every word and every join from the
// translations.

/** What a trusted copy's bring-in applied and left to review. */
export interface TrustedCounts {
  applied: number;
  /** Of `applied`, the trashes of records the Trash lists (a stretch removed is applied only). */
  toTrash: number;
  review: number;
}

/** "9 applied (2 to the Trash), 3 to review"; each part only when it counts something, "applied" always. */
export function trustedDetails({ applied, toTrash, review }: TrustedCounts): string {
  const done = tn('changes.trusted.applied', applied);
  const withTrash = toTrash > 0 ? t('changes.trusted.appliedWithTrash', { applied: done, trash: tn('changes.trusted.toTrash', toTrash) }) : done;
  return review > 0 ? t('changes.trusted.withReview', { applied: withTrash, review: tn('changes.trusted.toReview', review) }) : withTrash;
}
