import type { MessageKey } from '../../core/i18n';
import { deltaE, parseHex, rgbToLab } from './generator/color';
import { FAMILIES, PAPER, type Family, type Surfaces } from './generator/families';
import { fitAccent, type ModeTokens } from './generator/generate';
import type { ResolvedTheme } from './theme';

// The tile accent (Kevin, Dec 6): a colour of each tile's own, a 3 px strip along the top of its title bar and its
// palette button, so tiles side by side are told apart. Nine bright colours, stored by name (never as a hex), each
// fitted to the theme on screen the way a project's own accent is (fitAccent: hue kept, lightness then chroma moved only
// as far as AA needs), worked out here at runtime and never stored. On screen only: tiles are never printed, so no
// export, print or PDF path draws it.

export const TILE_ACCENT_IDS = ['orange', 'red', 'pink', 'purple', 'blue', 'cyan', 'green', 'yellow', 'white'] as const;

export type TileAccentId = (typeof TILE_ACCENT_IDS)[number];

/** A tile's choice as the layout keeps it: a colour, or none (Automatic). */
export type TileAccentChoice = TileAccentId | null;

/** The base values each colour is fitted from, with why each is the value it is. */
export const TILE_ACCENTS: Readonly<Record<TileAccentId, { base: string; why: string }>> = {
  orange: { base: '#F26B1D', why: 'A brighter orange than the kit accent (#DF5E27), so Automatic on the default theme reads as the kit.' },
  red: { base: '#E5242B', why: 'A clean signal red, far enough from Truffle (#A35139, the warning) to never read as one.' },
  pink: { base: '#F0509A', why: 'A hot pink, apart from red by hue and from purple by warmth.' },
  purple: { base: '#9B5CF0', why: 'A blue-leaning violet, apart from pink and from blue.' },
  blue: { base: '#2F7BF0', why: 'A clear mid blue, the hue of most blue logos, apart from cyan.' },
  cyan: { base: '#18B8D6', why: 'A cyan bright enough to read apart from blue and green.' },
  green: { base: '#2DB55D', why: 'A leaf green, warmer than cyan, cooler than yellow.' },
  yellow: { base: '#F5C518', why: 'A warm yellow that turns ochre on light themes, never into the golden hour (#FFB162).' },
  white: { base: '#FFFFFF', why: 'No colour at all: white on dark themes, a grey on light ones, for a quiet tile.' },
};

export const isTileAccentId = (value: unknown): value is TileAccentId =>
  typeof value === 'string' && (TILE_ACCENT_IDS as readonly string[]).includes(value);

/** Each colour's name, spelled out so the i18n test finds every key in use. */
const NAME_KEYS: Readonly<Record<TileAccentId, MessageKey>> = {
  orange: 'tile.accent.orange',
  red: 'tile.accent.red',
  pink: 'tile.accent.pink',
  purple: 'tile.accent.purple',
  blue: 'tile.accent.blue',
  cyan: 'tile.accent.cyan',
  green: 'tile.accent.green',
  yellow: 'tile.accent.yellow',
  white: 'tile.accent.white',
};

/** The colour's name key, for its swatch and Automatic's pick. */
export const tileAccentNameKey = (id: TileAccentId): MessageKey => NAME_KEYS[id];

/** The family a theme's surfaces come from, by its stored id; an unknown one is the kit's. */
export const familyById = (id: string): Family => FAMILIES.find((f) => f.id === id) ?? PAPER;

export interface FittedTileAccent {
  /** The colour drawn: the strip, the icon, the hovered square. */
  accent: string;
  /** What reads on it: the theme's ink, as fitAccent returns it. */
  contrast: string;
}

const fitted = new Map<string, FittedTileAccent | null>();

/**
 * A colour fitted to the surfaces on screen: 3:1 against the background and the tile (the title bar is the tile's own
 * surface, which fitAccent already checks, so nothing is added for it), `ink` on it at 4.5:1. Cached by the values it
 * was fitted against; the same values always give the same colour. Null when nothing passes, which only surfaces typed
 * into a file by hand can cause: fitAccent passes every family's (generate.test.ts sweeps them).
 */
export function fitTileAccentOn(id: TileAccentId, surfaces: Surfaces, ink: string): FittedTileAccent | null {
  const key = `${id}:${surfaces.bg}:${surfaces.surface}:${surfaces.text}:${ink}`;
  const known = fitted.get(key);
  if (known !== undefined) return known;
  let value: FittedTileAccent | null;
  try {
    const { accent, accentContrast } = fitAccent(TILE_ACCENTS[id].base, surfaces, ink);
    value = { accent, contrast: accentContrast };
  } catch {
    value = null;
  }
  fitted.set(key, value);
  return value;
}

/** A colour fitted to a family's surfaces in a mode, as the kit and a theme straight from the generator show them. */
export function fitTileAccent(id: TileAccentId, familyId: string, mode: ResolvedTheme): FittedTileAccent {
  const family = familyById(familyId);
  // The text on the accent is the light mode's ink in both modes, as a project theme's is (themeFor). Every family
  // passes (the tests sweep them), so the base value is only a formality here.
  return fitTileAccentOn(id, family[mode], family.light.text) ?? { accent: TILE_ACCENTS[id].base, contrast: family.light.text };
}

/** What a tile needs to draw its accent: the colour Automatic picks, and each colour fitted to the theme on screen. */
export interface TileAccentTheme {
  automatic: TileAccentId;
  fit: (id: TileAccentId) => FittedTileAccent;
}

/** The stored tokens of a project's theme, both modes, as readProjectTheme reads them; null for the kit's. */
type ShownTokens = Readonly<Record<ResolvedTheme, ModeTokens>> | null;

/**
 * The tile accents for the theme on screen: fitted against the surfaces actually shown (a project's stored tokens, or
 * the kit's), never against the family its prop names, since stored tokens are what the page paints. Automatic reads
 * the accent picked, else the stored light accent when that can't be read.
 */
export function tileAccentTheme(base: TileAccentBase, tokens: ShownTokens, mode: ResolvedTheme): TileAccentTheme {
  const automatic = automaticTileAccent(base.accent ?? tokens?.light.accent ?? null);
  const shown = tokens?.[mode];
  if (!shown) return { automatic, fit: (id) => fitTileAccent(id, PAPER.id, mode) };
  // Surfaces nothing passes on (a hand-edited file) draw the theme's own accent, which is what they show already.
  const own = { accent: shown.accent, contrast: shown.accentContrast };
  return { automatic, fit: (id) => fitTileAccentOn(id, shown, shown.accentContrast) ?? own };
}

/**
 * Automatic: the bright colour nearest the project's own accent (as its theme stores it, before fitting), by distance in
 * OKLab; orange for the default theme, which has none.
 */
export function automaticTileAccent(projectAccent: string | null): TileAccentId {
  if (projectAccent === null) return 'orange';
  let from;
  try {
    from = rgbToLab(parseHex(projectAccent));
  } catch {
    return 'orange';
  }
  let best: TileAccentId = 'orange';
  let bestDistance = Infinity;
  for (const id of TILE_ACCENT_IDS) {
    const distance = deltaE(from, rgbToLab(parseHex(TILE_ACCENTS[id].base)));
    if (distance < bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

/** What the tile accent needs from a project's `theme` prop: its family and the accent picked, or the kit's. */
export interface TileAccentBase {
  family: string;
  accent: string | null;
}

export const KIT_TILE_ACCENT_BASE: TileAccentBase = { family: PAPER.id, accent: null };

/**
 * Read from the stored prop with the same care as its tokens are: only a theme whose tokens show (`hasTokens`, from
 * readProjectTheme) has a family and an accent of its own; otherwise the kit's colours show, and so does its base.
 */
export function readTileAccentBase(prop: unknown, hasTokens: boolean): TileAccentBase {
  if (!hasTokens || typeof prop !== 'object' || prop === null || Array.isArray(prop)) return KIT_TILE_ACCENT_BASE;
  const theme = prop as Record<string, unknown>;
  const family = typeof theme.family === 'string' ? familyById(theme.family).id : PAPER.id;
  const picked = theme.accent_picked;
  const accent = typeof picked === 'string' && /^#[0-9a-f]{6}$/i.test(picked) ? picked.toUpperCase() : null;
  return { family, accent };
}

/** A saved map from tile id to colour, as this version can use it: an entry it doesn't know is dropped, never the map. */
export function tileAccentsOf(value: unknown): Record<string, TileAccentId> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const kept: Record<string, TileAccentId> = {};
  for (const [tile, id] of Object.entries(value as Record<string, unknown>)) if (isTileAccentId(id)) kept[tile] = id;
  return kept;
}
