import { t } from '../../core/i18n';
import { parseDegrees } from '../../core/model/plan';
import { tidy } from '../../ui/canvas/placement';
import { degreesText, TypedField } from '../birdseye/plan/selectionFields';
import { derivedSideTooSmall, isFrameKind, type ItemFields, type TypedGeometry } from './items';

// Width, Height and Rotation typed for one selected item (S5.1): what a keyboard user has where a pointer has the
// handles. The plan's Selection tile's fields (6.2a), each written when it's left or Enter is pressed, one op group each.

/** A size as typed: a plain number of board units, a decimal comma taken as a point; null when it isn't one. */
export function parseSize(typed: string): number | null {
  const text = typed.trim().replace(',', '.');
  return /^(\d+(\.\d*)?|\.\d+)$/.test(text) ? Number(text) : null;
}

/** The words a typed size is refused with when the item keeps its shape and its other side would fall under 8. */
export function sizeRefusal(fields: ItemFields, patch: TypedGeometry): string | null {
  const side = derivedSideTooSmall(fields, patch);
  if (side === null) return null;
  return side === 'height' ? t('moodboard.sizeRefusedHeight') : t('moodboard.sizeRefusedWidth');
}

interface SizeFieldsProps {
  id: string;
  fields: ItemFields;
  /** Writes the change; false when it is refused and nothing is written. */
  onChange: (id: string, patch: TypedGeometry) => boolean;
}

export function SizeFields({ id, fields, onChange }: SizeFieldsProps) {
  // Keyed by the item and the field, never the value, so an undo shows in the field and Enter keeps the focus there.
  const keyed = (field: string) => `${id}:${field}`;
  const size = (apply: (value: number) => TypedGeometry) => (typed: string) => {
    const value = parseSize(typed);
    if (value === null) return false;
    const patch = apply(value);
    return sizeRefusal(fields, patch) ?? onChange(id, patch);
  };
  return (
    <div role="group" aria-label={t('moodboard.geometry')} className="flex items-end gap-2">
      <div className="w-20">
        <TypedField key={keyed('width')} label={t('moodboard.width')} text={String(tidy(fields.width))} onCommit={size((width) => ({ width }))} refused={t('moodboard.sizeRefused')} />
      </div>
      {/* A text box is as tall as its words, so its height isn't typed. */}
      {fields.kind !== 'text' && (
        <div className="w-20">
          <TypedField key={keyed('height')} label={t('moodboard.height')} text={String(tidy(fields.height))} onCommit={size((height) => ({ height }))} refused={t('moodboard.sizeRefused')} />
        </div>
      )}
      {/* A section and a page are always upright. */}
      {!isFrameKind(fields.kind) && (
        <div className="w-20">
          <TypedField
            key={keyed('rotation')}
            label={t('moodboard.rotation')}
            text={degreesText(fields.rotation)}
            onCommit={(typed) => {
              const degrees = parseDegrees(typed);
              return degrees !== null && onChange(id, { rotation: degrees });
            }}
            refused={t('moodboard.rotationRefused')}
          />
        </div>
      )}
    </div>
  );
}
