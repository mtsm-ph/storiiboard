import { t, tn } from '../../core/i18n';
import type { PicturePointer } from '../../core/ops/ops';

/**
 * The words for pictures brought out of the Trash because a live record still shows them (Kevin, Dec 7), as opening a
 * project, Empty Trash in the Trash tile and in Settings → Storage say them: frames' pictures counted, the key image
 * and the company logo named as such. `by` lists each picture's pointer; without it, all `count` are frames' pictures.
 * Empty when there are none.
 */
export function broughtOutLine(count: number, by?: readonly PicturePointer[]): string {
  const pointers = by ?? Array.from({ length: count }, (): PicturePointer => 'frame');
  const frames = pointers.filter((pointer) => pointer === 'frame').length;
  return [
    ...(frames > 0 ? [tn('trash.mendedShown', frames)] : []),
    ...(pointers.includes('key_image') ? [t('trash.mendedKeyImage')] : []),
    ...(pointers.includes('company_logo') ? [t('trash.mendedCompanyLogo')] : []),
  ].join(' ');
}
