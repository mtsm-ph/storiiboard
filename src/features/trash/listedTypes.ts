// The record types the Trash lists, by name alone, for words that count what went to the Trash without reading the Trash
// itself (D.5b: "(2 to the Trash)" after a trusted copy's changes applied). Kept here, apart from trash.ts, so History
// and the bring-in's notice needn't load the Trash's readers; listedTypes.test.ts ties it to trash.ts's trashKindOf, so
// a type the Trash starts listing fails the test until it is added here. A stretch of availability is removed, not
// trashed: it isn't here.

/** The record types the Trash lists: kindOf in trash.ts gives each a kind. */
export const TRASH_LISTED_TYPES: ReadonlySet<string> = new Set([
  'scene',
  'shot',
  'setup',
  'note',
  'media',
  'location',
  'person',
  'shoot_day',
  'gear_item',
  'board',
  'board_item',
  'plan',
  'plan_item',
  'folder',
]);

/** Whether the Trash lists a record of this type. */
export const isTrashListedType = (type: unknown): boolean => typeof type === 'string' && TRASH_LISTED_TYPES.has(type);
