import { useId } from 'react';
import { cx } from './cx';
import { roveFocus } from './roving';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  /** Read after the label (aria-describedby) and shown on hover, when the label alone doesn't say what it does. */
  hint?: string;
}

interface SegmentedControlProps<T extends string> {
  label: string;
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** md: 30px cells, label above. sm: 18px cells, label beside, for the status bar. */
  size?: 'md' | 'sm';
  disabled?: boolean;
  /** The label read by screen readers only, where the row around the control already shows what it is for (6.8's layers). */
  hideLabel?: boolean;
  /**
   * Rows of this many cells, for a list too long for one row (Export's formats): a rule between rows as between cells,
   * the last cell spanning what is left of its row. Without it, one row, exactly as before.
   */
  columns?: number;
}

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  size = 'md',
  disabled = false,
  hideLabel = false,
  columns,
}: SegmentedControlProps<T>) {
  const labelId = useId();
  const perRow = columns !== undefined && columns >= 1 ? Math.floor(columns) : null;
  // The last cell's span: what is left of its row (none when the row is full).
  const lastSpan = perRow === null ? 1 : perRow - ((options.length - 1) % perRow);
  return (
    <div className={cx('flex', size === 'md' ? 'flex-col gap-[5px]' : 'items-center gap-2')}>
      <span id={labelId} className={cx('sb-label', size === 'sm' && 'text-text-muted', hideLabel && 'sr-only')}>
        {label}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="grid border border-text"
        style={{ gridTemplateColumns: `repeat(${String(perRow ?? options.length)}, minmax(0, 1fr))` }}
      >
        {options.map((option, i) => {
          const selected = option.value === value;
          // With nothing chosen yet (a new frame's size), the first cell is the Tab stop, so the group stays reachable.
          const tabStop = selected || (i === 0 && !options.some((o) => o.value === value));
          const spans = perRow !== null && i === options.length - 1 && lastSpan > 1;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              disabled={disabled}
              aria-checked={selected}
              title={option.hint}
              aria-describedby={option.hint ? `${labelId}-${option.value}` : undefined}
              tabIndex={tabStop ? 0 : -1}
              {...(spans ? { style: { gridColumn: `span ${String(lastSpan)} / span ${String(lastSpan)}` } } : {})}
              onClick={() => {
                onChange(option.value);
              }}
              onKeyDown={(event) => {
                const next = roveFocus(event, i, options.length, '[role="radio"]');
                const nextOption = next === null ? undefined : options[next];
                if (nextOption) onChange(nextOption.value);
              }}
              className={cx(
                'sb-label focus-visible:-outline-offset-4',
                // Many options (the seven shot sizes) share a narrow tile, so their cells give up side padding.
                size === 'md' ? cx('h-[30px]', options.length > 4 ? 'px-1' : 'px-3') : 'h-[18px] px-2',
                perRow === null ? i > 0 && 'border-l border-text' : cx(i % perRow > 0 && 'border-l border-text', i >= perRow && 'border-t border-text'),
                // Selection is an ink fill, never orange. Focus always lands on the selected cell, so its ring
                // flips to ink-inverse: an ink ring on an ink fill would be invisible.
                selected ? 'bg-text text-text-inverse focus-visible:outline-text-inverse' : 'text-text',
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {/* Hints for screen readers, outside the group so they're never read as one of its radios. */}
      {options.map(
        (option) =>
          option.hint && (
            <span key={option.value} id={`${labelId}-${option.value}`} className="sr-only">
              {option.hint}
            </span>
          ),
      )}
    </div>
  );
}
