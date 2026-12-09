import { useId, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { IconButton } from './Button';
import { cx } from './cx';
import { CloseGlyph, GripGlyph, MaximizeGlyph, RestoreGlyph } from './glyphs';
import { roveFocus } from './roving';
import { useScrollLane } from './scrollLane';
import type { TileAccentChoice } from './theme/tileAccent';
import { useTileAccent } from './theme/tileAccentContext';
import { TileAccentMenu } from './TileAccentMenu';
import { useFocusKeptOnHide, useTileRoom } from './tileRoom';
import { t } from '../core/i18n';

export interface TileTab {
  id: string;
  label: string;
}

interface TileProps {
  /** Position in the workspace layout; shown as 01, 02… */
  index: number;
  title: string;
  /** Muted extra after the title, such as a count. */
  meta?: string;
  /** Stacked tiles share one frame; the open tab sits on oatmeal. */
  tabs?: readonly TileTab[];
  activeTab?: string;
  onTabChange?: (id: string) => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  onClose?: () => void;
  /** Docking: the title bar becomes a drag handle, and the grip a button for keyboard moves. */
  drag?: {
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onGripKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
    /** True while this tile is being moved from the keyboard. */
    moving?: boolean;
  };
  /** The tile's own colour (src/ui/theme/tileAccent.ts), of its open tab in a stack; none is Automatic. */
  accent?: TileAccentChoice | undefined;
  /** Given, the title bar has a palette button to choose the colour. */
  onAccentChange?: ((choice: TileAccentChoice) => void) | undefined;
  /** Marks the tile as a drop target for docking. */
  stackId?: string | undefined;
  className?: string | undefined;
  style?: CSSProperties | undefined;
  children?: ReactNode;
}

export function Tile({
  index,
  title,
  meta,
  tabs,
  activeTab,
  onTabChange,
  maximized = false,
  onToggleMaximize,
  onClose,
  drag,
  accent = null,
  onAccentChange,
  stackId,
  className,
  style,
  children,
}: TileProps) {
  const shown = useTileAccent(accent);
  // The fitted colour and what reads on it, for the strip and the palette button's classes (theme.css). On screen
  // only: tiles are never printed, and no export, print or PDF path draws one.
  const accentVariables = { '--tile-accent': shown.accent, '--tile-accent-contrast': shown.contrast } as CSSProperties;
  const baseId = useId();
  const tabId = (id: string) => `${baseId}-tab-${id}`;
  const hasTabs = tabs !== undefined && tabs.length > 0;
  // The body is what scrolls in most tiles (it is a block, so their own roots grow with their content).
  const body = useRef<HTMLDivElement>(null);
  useScrollLane(body);
  // Which of its buttons the title bar has room for, by the tile's outer width (src/ui/tileRoom.ts).
  const section = useRef<HTMLElement>(null);
  const room = useTileRoom(section);
  const actions = useRef<HTMLDivElement>(null);
  useFocusKeptOnHide(actions, room);

  return (
    <section
      ref={section}
      aria-label={title}
      data-stack-id={stackId}
      data-tile-accent-shown={shown.id}
      className={cx('flex min-h-0 min-w-0 flex-col overflow-hidden border border-border bg-surface', className)}
      style={{ ...accentVariables, ...style }}
    >
      <div
        className={cx('relative flex h-titlebar shrink-0 items-center gap-2 border-b border-border pr-1 pl-2', drag && 'touch-none select-none')}
        onPointerDown={(event) => {
          // The title bar drags the tile, except from its own buttons (the grip is the one that does) and the open
          // colour list.
          const target = event.target as HTMLElement;
          const button = target.closest('button');
          if (target.closest('[data-tile-accent]')) return;
          if (drag && (!button || button.dataset.grip !== undefined)) drag.onPointerDown(event);
        }}
      >
        {/* The tile's colour: 3 px along the top of the title bar, inside the tile's outline. Only on the tiles whose
            colour can be chosen (the dock's); the Projects screen and the Catalogue draw none. */}
        {onAccentChange && (
          <span aria-hidden="true" data-tile-accent-strip="" className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-tile-accent" />
        )}
        {drag ? (
          <button
            type="button"
            data-grip=""
            aria-label={t('tile.move', { title })}
            aria-pressed={drag.moving ?? false}
            aria-keyshortcuts="Enter"
            onKeyDown={drag.onGripKeyDown}
            className="flex h-5 w-3 shrink-0 cursor-grab items-center justify-center focus-visible:outline-offset-0"
          >
            <GripGlyph />
          </button>
        ) : (
          <GripGlyph />
        )}
        {/* Shortened in a narrow tile, never pushing the tile's own buttons out of it (quality pass: a squeezed tile's
            close button slid under the next tile's grip). The full name is the tile's label and this tooltip. */}
        <span className="sb-label min-w-0 truncate font-bold" title={title}>
          {String(index).padStart(2, '0')} / {title}
        </span>
        {meta !== undefined && <span className="sb-label shrink-0 text-text-muted">{meta}</span>}

        {hasTabs && (
          // Stretched to the title bar's content box, so the open tab stops at the rule instead of covering it, and
          // starting under the colour strip, so the open tab's oatmeal never crosses it.
          <div
            role="tablist"
            aria-label={t('tile.tabs', { title })}
            className={cx('ml-1.5 flex min-w-0 self-stretch overflow-hidden', onAccentChange && 'mt-[3px]')}
          >
            {tabs.map((tab, i) => {
              const open = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  id={tabId(tab.id)}
                  type="button"
                  role="tab"
                  aria-selected={open}
                  tabIndex={open ? 0 : -1}
                  onClick={() => {
                    onTabChange?.(tab.id);
                  }}
                  onKeyDown={(event) => {
                    const next = roveFocus(event, i, tabs.length, '[role="tab"]');
                    const nextTab = next === null ? undefined : tabs[next];
                    if (nextTab) onTabChange?.(nextTab.id);
                  }}
                  className={cx(
                    // Shortened like the title in a narrow tile, so the tabs never run under its buttons.
                    'sb-label flex min-w-6 items-center border-r border-border px-2.5 focus-visible:-outline-offset-4',
                    i === 0 && 'border-l',
                    // Muted text never sits on oatmeal (3.8:1), so the open tab switches to ink. Bold is the second
                    // cue: the oatmeal fill alone sits too close to the panel to mark which tab is open.
                    open ? 'bg-surface-raised font-bold text-text' : 'text-text-muted',
                  )}
                >
                  {/* Its own box, so a shortened label shows its ellipsis. */}
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* In a narrow tile the buttons give way one by one, so the title keeps room for its number and a letter or two
            (48 px, about "01 / S…"): the palette first, in a tile under 162 px, then maximize, under 138 px; close
            never. By the tile's outer width, whatever its border renders as (src/ui/tileRoom.ts). */}
        <div ref={actions} className="ml-auto flex shrink-0">
          {onAccentChange && (
            // The `hidden` attribute, which the stylesheet's reset makes win over `flex`.
            <div className="flex" hidden={room !== 'all'}>
              <TileAccentMenu title={title} choice={accent} onChange={onAccentChange} />
            </div>
          )}
          {onToggleMaximize && (
            <IconButton
              size="sm"
              hidden={room === 'one'}
              label={t(maximized ? 'tile.restore' : 'tile.maximize', { title })}
              onClick={onToggleMaximize}
            >
              {maximized ? <RestoreGlyph /> : <MaximizeGlyph />}
            </IconButton>
          )}
          {onClose && (
            <IconButton size="sm" label={t('tile.close', { title })} onClick={onClose}>
              <CloseGlyph />
            </IconButton>
          )}
        </div>
      </div>

      <div
        ref={body}
        data-scroll-root=""
        className="min-h-0 flex-1 overflow-auto"
        {...(hasTabs && activeTab !== undefined
          ? { role: 'tabpanel', 'aria-labelledby': tabId(activeTab) }
          : {})}
      >
        {children}
      </div>
    </section>
  );
}
