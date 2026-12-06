import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { loadSettings, saveSettings, type ThemePreference } from '../../core/storage/settings';
import { startScrollbarProbe } from '../scrollLane';
import { applyTokens, type ProjectTheme } from './projectTheme';
import { applyTheme, DARK_QUERY, resolveTheme, type ResolvedTheme } from './theme';
import { KIT_TILE_ACCENT_BASE, tileAccentTheme, type TileAccentBase } from './tileAccent';
import { TileAccentThemeContext } from './tileAccentContext';

interface ThemeState {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeState | null>(null);

function osPrefersDark(): boolean {
  return window.matchMedia(DARK_QUERY).matches;
}

function subscribeToOs(onChange: () => void): () => void {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
}

interface ThemeProviderProps {
  children: ReactNode;
  /** The open project's own theme (1.15): its mode and colours; null for none open, or one with neither. */
  projectTheme?: ProjectTheme | null;
  /** Told the background colour each time it changes, for the window behind the page (the desktop app). */
  onBackground?: (colour: string | null) => void;
  /** The open project's family and picked accent, for the tiles' own colours (src/ui/theme/tileAccent.ts). */
  tileAccentBase?: TileAccentBase;
}

export function ThemeProvider({ children, projectTheme = null, onBackground, tileAccentBase = KIT_TILE_ACCENT_BASE }: ThemeProviderProps) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => loadSettings().theme);
  // Follow the OS live, so "System" tracks a Mac switching to dark at sunset. useSyncExternalStore re-reads the
  // OS after subscribing, so a switch between the first render and the subscription is not lost. Server renders
  // (the unit tests) have no OS to ask and render light.
  const osDark = useSyncExternalStore(subscribeToOs, osPrefersDark, () => false);

  const resolved = resolveTheme(preference, osDark, projectTheme?.mode ?? null);
  const tokens = projectTheme?.tokens?.[resolved] ?? null;

  useEffect(() => {
    applyTheme(resolved);
    applyTokens(tokens);
    onBackground?.(tokens?.bg ?? null);
  }, [resolved, tokens, onBackground]);

  // Whether scroll bars lie over the content, measured from the start and again on focus and resize, as the system can
  // switch styles while the app runs (6.27o, src/ui/scrollLane.ts).
  useEffect(() => startScrollbarProbe(), []);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    saveSettings({ theme: next, themeChosen: true });
  }, []);

  const value = useMemo(() => ({ preference, resolved, setPreference }), [preference, resolved, setPreference]);
  // The kit's colours show while a project's tokens can't be read, and the tiles' accents follow what shows: fitted
  // against the stored tokens on screen, not the family the prop names.
  const shownTokens = tokens ? (projectTheme?.tokens ?? null) : null;
  const base = shownTokens ? tileAccentBase : KIT_TILE_ACCENT_BASE;
  const tileAccent = useMemo(() => tileAccentTheme(base, shownTokens, resolved), [base, shownTokens, resolved]);
  return (
    <ThemeContext value={value}>
      <TileAccentThemeContext value={tileAccent}>{children}</TileAccentThemeContext>
    </ThemeContext>
  );
}

export function useTheme(): ThemeState {
  const state = useContext(ThemeContext);
  if (!state) throw new Error('useTheme needs a <ThemeProvider> above it');
  return state;
}
