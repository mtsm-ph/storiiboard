import { COPY_SOURCE, type Suggestion } from '../../core/model/suggestion';

// A review group's id (7.2, D.5a review M1), apart from review.ts so the status line's Review (src/app/changeFiles.ts) names
// a group without loading the review screen's readers.

/**
 * The import a suggestion belongs to, by an id of its own: a department copy's (D.5a review, M1) by its source, its copy
 * and its file together, so a file id a sender chose can never put one copy's changes in another copy's group, or in a
 * version 1 file's; any other by its change file, else by itself.
 */
export function importGroupId(suggestion: Pick<Suggestion, 'source' | 'copyId' | 'changeFileId'>, recordId: string): string {
  if (suggestion.source === COPY_SOURCE && suggestion.copyId !== null) return `copy:${suggestion.copyId}:${suggestion.changeFileId ?? recordId}`;
  return suggestion.changeFileId ?? recordId;
}
