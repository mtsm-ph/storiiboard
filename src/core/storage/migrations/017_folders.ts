import type { Migration } from '../migrate';

// Schema v17 (D.7 part 1, departments by file: folders): the `folder` record type and a file's `folder_id` (docs/
// SBD_FORMAT.md, Folders). No table changes and nothing is rewritten, as 015 and 016: a file from before opens with
// every record as it was. The number says a file may hold a folder, so an older Storiiboard, which would stop on a
// record type it doesn't know, refuses the file rather than open it. migrate() copies the file to a backup before it
// runs, as for every upgrade.

export const folders: Migration = {
  version: 17,
  description: 'Folders: the folder record type and a file’s folder_id, props only, no table change',
  statements: [],
};
