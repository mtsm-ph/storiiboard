import { formatNumber, list, t, tn } from '../../core/i18n';
import { attachmentFields } from '../../core/model/attachment';
import type { SbdRecord } from '../../core/model/record';
import type { StoreRebuild } from '../../core/storage/driver';
import { placeOf } from './leftOutFiles';

// What Open backup says when a backup in the store's form (D.7 part 4; docs/SBD_FORMAT.md, Backups: the store) opened
// without some of its stored files: how many of how many, which, by the records that used them ("Location
// contract.pdf (SC 04) and a picture on SC 04 · Frame 4A"), as Import project data names what it left out
// (leftOutFiles.ts), and how to keep it from happening again.

type Records = Readonly<Record<string, SbdRecord>>;

/** The most uses the note names; the rest are counted ("and 2 more"). */
const MAX_PLACES = 10;

/** Each live record that used a file not found, named once: a file by its name and place, a picture by its place. */
function notFoundUses(records: Records, projectId: string, notFound: ReadonlySet<string>): string[] {
  const uses: string[] = [];
  for (const record of Object.values(records)) {
    const file = record.props.file;
    if (record.type !== 'media' || record.trashedAt !== null || typeof file !== 'string' || !notFound.has(file)) continue;
    const place = placeOf(records, projectId, record.parentId === null ? undefined : records[record.parentId]);
    const name = attachmentFields(record.props)?.name ?? '';
    const use = name !== '' ? (place !== '' ? t('backups.storeFileAt', { name, place }) : name) : place !== '' ? t('backups.storePictureOn', { place }) : '';
    if (use !== '' && !uses.includes(use)) uses.push(use);
  }
  return uses;
}

/**
 * The note for a backup's copy that opened without some of its stored files; '' when every one was found or the backup
 * was complete. `every`: every use named, for the notice's Copy list, else at most MAX_PLACES and a count of the rest.
 */
export function storeNotFoundNote(records: Records, projectId: string, rebuilt: StoreRebuild | null, every = false): string {
  if (rebuilt === null || rebuilt.notFound.length === 0) return '';
  const count = rebuilt.notFound.length;
  const total = formatNumber(rebuilt.storedFiles);
  const uses = notFoundUses(records, projectId, new Set(rebuilt.notFound));
  const shown = every ? uses.length : MAX_PLACES;
  const more = uses.length - shown;
  const places = more > 0 ? tn('projectJson.leftOutMore', more, { places: uses.slice(0, shown).join(', ') }) : list(uses);
  const first =
    uses.length > 0 ? tn('backups.storeNotFound', count, { total, places }) : tn('backups.storeNotFoundNowhere', count, { total });
  return [first, t(count === 1 ? 'backups.storeNotFoundWhereOne' : 'backups.storeNotFoundWhere'), t('backups.storeKeepWhole')].join(' ');
}
