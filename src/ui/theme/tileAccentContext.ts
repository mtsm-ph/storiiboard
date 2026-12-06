import { createContext, useContext } from 'react';
import { PAPER } from './generator/families';
import type { ResolvedTheme } from './theme';
import { fitTileAccent, type FittedTileAccent, type TileAccentChoice, type TileAccentId } from './tileAccent';

// What a tile needs to draw its accent (src/ui/theme/tileAccent.ts): the theme on screen (its family and mode) and the
// colour Automatic picks for the open project. Given by ThemeProvider; outside one (a unit test's lone tile) the kit
// in light mode, Automatic on orange.

export interface TileAccentTheme {
  family: string;
  mode: ResolvedTheme;
  automatic: TileAccentId;
}

export const TileAccentThemeContext = createContext<TileAccentTheme>({ family: PAPER.id, mode: 'light', automatic: 'orange' });

export interface ShownTileAccent extends FittedTileAccent {
  /** The colour shown: the choice, or Automatic's pick. */
  id: TileAccentId;
  automatic: TileAccentId;
}

/** A tile's choice fitted to the theme on screen. */
export function useTileAccent(choice: TileAccentChoice): ShownTileAccent {
  const theme = useContext(TileAccentThemeContext);
  const id = choice ?? theme.automatic;
  return { id, automatic: theme.automatic, ...fitTileAccent(id, theme.family, theme.mode) };
}

/** Every colour fitted to the theme on screen, for the swatches. */
export function useTileAccentTheme(): TileAccentTheme {
  return useContext(TileAccentThemeContext);
}
