import { useState, type KeyboardEvent } from 'react';
import { t } from '../core/i18n';
import { cx } from './cx';
import { PaletteGlyph } from './glyphs';
import { Menu } from './Menu';
import { swatchGridIndex } from './roving';
import { TILE_ACCENT_IDS, tileAccentNameKey, type TileAccentChoice } from './theme/tileAccent';
import { useTileAccentTheme } from './theme/tileAccentContext';

// A tile's palette button and its swatches (Kevin, Dec 6): Automatic, then the nine colours, each in its value fitted
// to the theme on screen. A choice changes this tile only and closes the list. Built on the app's Menu, floating, since
// the tile clips what overflows it. Left and Right move one choice, Up and Down a row of the grid (one Tab stop, so Tab
// leaves the list), Enter
// or Space chooses, Escape closes and returns focus to the button.

interface TileAccentMenuProps {
  /** The tile's title, for the button's name. */
  title: string;
  choice: TileAccentChoice;
  onChange: (choice: TileAccentChoice) => void;
}

/** Hover, keyboard focus and the open list look the same: the square filled with the accent, the icon in ink on it. */
const BUTTON =
  'inline-flex size-[24px] shrink-0 items-center justify-center text-tile-accent ' +
  'hover:bg-tile-accent hover:text-tile-accent-contrast ' +
  'focus-visible:bg-tile-accent focus-visible:text-tile-accent-contrast focus-visible:-outline-offset-2 focus-visible:outline-tile-accent-contrast ' +
  'aria-expanded:bg-tile-accent aria-expanded:text-tile-accent-contrast';

/** The swatches' columns (grid-cols-5 below). */
const COLUMNS = 5;

export function TileAccentMenu({ title, choice, onChange }: TileAccentMenuProps) {
  const theme = useTileAccentTheme();
  const choices: TileAccentChoice[] = [null, ...TILE_ACCENT_IDS];
  const current = choices.indexOf(choice);
  // The one choice Tab stops on: the one in force until the arrows move, so Tab leaves the list.
  const [roving, setRoving] = useState(current);
  const name = t('tile.accent.button', { title });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-tile-accent-choice]')];
    const at = items.findIndex((item) => item === document.activeElement);
    const next = swatchGridIndex(event.key, Math.max(0, at), items.length, COLUMNS);
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  };

  /** What every choice shares: its place in the roving order, its pressed state and what a press does. */
  const choiceProps = (option: TileAccentChoice, i: number) => {
    const picked = i === current;
    return {
      type: 'button' as const,
      'data-tile-accent-choice': '',
      // Focus starts on the choice in force.
      ...(picked ? { 'data-menu-start': '' } : {}),
      'aria-pressed': picked,
      tabIndex: i === roving ? 0 : -1,
      onFocus: () => {
        setRoving(i);
      },
      onClickChoice: () => {
        if (!picked) onChange(option);
      },
    };
  };

  return (
    // Marked so a press here never starts dragging the tile by its title bar.
    <div data-tile-accent="" className="flex">
      <Menu
        align="right"
        floating
        buttonTitle={name}
        buttonClassName={BUTTON}
        panelClassName="w-48 p-2"
        label={
          <>
            <PaletteGlyph />
            <span className="sr-only">{name}</span>
          </>
        }
      >
        {(close) => {
          const automatic = theme.fit(theme.automatic);
          const { onClickChoice: chooseAutomatic, ...automaticProps } = choiceProps(null, 0);
          return (
            // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the arrows move between the buttons inside, which are the controls
            <div role="group" aria-label={name} className="flex flex-col gap-2" onKeyDown={onKeyDown}>
              <button
                {...automaticProps}
                aria-label={t('tile.accent.automaticWith', { color: t(tileAccentNameKey(theme.automatic)) })}
                onClick={() => {
                  close();
                  chooseAutomatic();
                }}
                className={cx(
                  'sb-label flex h-8 items-center gap-2 border border-text px-1 text-left text-text hover:bg-surface-raised focus-visible:-outline-offset-4',
                  current === 0 && 'font-bold',
                )}
              >
                {/* Automatic's pick in its fitted value; a tick when the tile has no choice of its own. */}
                <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center border border-text text-[13px] font-bold" style={{ background: automatic.accent, color: automatic.contrast }}>
                  {current === 0 ? '✓' : ''}
                </span>
                {t('tile.accent.automatic')}
              </button>
              <div className="grid grid-cols-5 gap-2">
                {TILE_ACCENT_IDS.map((id, n) => {
                  const { accent, contrast } = theme.fit(id);
                  const { onClickChoice, ...props } = choiceProps(id, n + 1);
                  const picked = n + 1 === current;
                  return (
                    <button
                      key={id}
                      {...props}
                      aria-label={t(tileAccentNameKey(id))}
                      title={t(tileAccentNameKey(id))}
                      onClick={() => {
                        close();
                        onClickChoice();
                      }}
                      // The chosen one has a tick and a thicker ink border inside its square: a second cue besides
                      // the colour, and never the ring outside it that keyboard focus draws (the kit's ink ring).
                      className={cx(
                        'flex size-7 items-center justify-center border-text text-[13px] font-bold focus-visible:outline-offset-2',
                        picked ? 'border-[3px]' : 'border',
                      )}
                      style={{ background: accent, color: contrast }}
                    >
                      {picked ? <span aria-hidden="true">✓</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        }}
      </Menu>
    </div>
  );
}
