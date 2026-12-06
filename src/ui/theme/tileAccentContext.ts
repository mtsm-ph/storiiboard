import { createContext, useContext } from 'react';
import { PAPER } from './generator/families';
import { fitTileAccent, type FittedTileAccent, type TileAccentChoice, type TileAccentId, type TileAccentTheme } from './tileAccent';

// What a tile needs to draw its accent (src/ui/theme/tileAccent.ts): each colour fitted to the theme on screen and the
// colour Automatic picks for the open project. Given by ThemeProvider; outside one (a unit test's lone tile) the kit in
// light mode, Automatic on orange.

export const TileAccentThemeContext = createContext<TileAccentTheme>({
  automatic: 'orange',
  fit: (id) => fitTileAccent(id, PAPER.id, 'light'),
});

export interface ShownTileAccent extends FittedTileAccent {
  /** The colour shown: the choice, or Automatic's pick. */
  id: TileAccentId;
  automatic: TileAccentId;
}

/** A tile's choice fitted to the theme on screen. */
export function useTileAccent(choice: TileAccentChoice): ShownTileAccent {
  const theme = useContext(TileAccentThemeContext);
  const id = choice ?? theme.automatic;
  return { id, automatic: theme.automatic, ...theme.fit(id) };
}

/** Every colour fitted to the theme on screen, for the swatches. */
export function useTileAccentTheme(): TileAccentTheme {
  return useContext(TileAccentThemeContext);
}
