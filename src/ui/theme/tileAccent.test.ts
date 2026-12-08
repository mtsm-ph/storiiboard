import { afterEach, describe, expect, it } from 'vitest';
import { setLocale, t } from '../../core/i18n';
import { contrast, parseHex } from './generator/color';
import { FAMILIES } from './generator/families';
import { themeFor } from './generator/generate';
import {
  automaticTileAccent,
  fitTileAccent,
  fitTileAccentOn,
  KIT_TILE_ACCENT_BASE,
  readTileAccentBase,
  TILE_ACCENT_IDS,
  TILE_ACCENTS,
  tileAccentNameKey,
  tileAccentsOf,
  tileAccentTheme,
} from './tileAccent';

// The tile accent (Kevin, Dec 6): nine bright colours by name, fitted to every family and mode as a project's own
// accent is, and Automatic's pick from the project's accent.

const ratio = (a: string, b: string) => contrast(parseHex(a), parseHex(b));

afterEach(() => {
  setLocale('en');
});

describe('the tile accent colours', () => {
  it('are nine, stored by name, each with a base value and why', () => {
    expect(TILE_ACCENT_IDS).toEqual(['orange', 'red', 'pink', 'purple', 'blue', 'cyan', 'green', 'yellow', 'white']);
    expect(Object.keys(TILE_ACCENTS).sort()).toEqual([...TILE_ACCENT_IDS].sort());
    expect(Object.fromEntries(TILE_ACCENT_IDS.map((id) => [id, TILE_ACCENTS[id].base]))).toEqual({
      orange: '#F26B1D',
      red: '#E5242B',
      pink: '#F0509A',
      purple: '#9B5CF0',
      blue: '#2F7BF0',
      cyan: '#18B8D6',
      green: '#2DB55D',
      yellow: '#F5C518',
      white: '#FFFFFF',
    });
    for (const id of TILE_ACCENT_IDS) expect(TILE_ACCENTS[id].why.length, id).toBeGreaterThan(10);
  });

  it('have names in English and Spanish, and so do the button and Automatic', () => {
    const names = () => TILE_ACCENT_IDS.map((id) => t(tileAccentNameKey(id)));
    expect(names()).toEqual(['Orange', 'Red', 'Pink', 'Purple', 'Blue', 'Cyan', 'Green', 'Yellow', 'White']);
    expect(t('tile.accent.button', { title: 'Storyboard' })).toBe('Color of Storyboard');
    expect(t('tile.accent.automatic')).toBe('Automatic');
    expect(t('tile.accent.automaticWith', { color: 'Orange' })).toBe('Automatic (Orange)');
    setLocale('es');
    expect(names()).toEqual(['Naranja', 'Rojo', 'Rosa', 'Morado', 'Azul', 'Cian', 'Verde', 'Amarillo', 'Blanco']);
    expect(t('tile.accent.button', { title: 'Storyboard' })).toBe('Color de Storyboard');
    expect(t('tile.accent.automatic')).toBe('Automático');
    expect(t('tile.accent.automaticWith', { color: 'Naranja' })).toBe('Automático (Naranja)');
  });
});

describe('fitting a tile accent', () => {
  it('stands 3:1 against the background, the tile and its title bar, with ink on it at 4.5:1, in every family and mode', () => {
    for (const family of FAMILIES) {
      for (const mode of ['light', 'dark'] as const) {
        const surfaces = family[mode];
        for (const id of TILE_ACCENT_IDS) {
          const where = `${id} on ${family.name} ${mode}`;
          const { accent, contrast: ink } = fitTileAccent(id, family.id, mode);
          expect(ratio(accent, surfaces.bg), `${where}: background`).toBeGreaterThanOrEqual(3);
          // Title bar = surface: the title bar has no fill of its own (Tile.tsx), so one check covers the tile and it.
          expect(ratio(accent, surfaces.surface), `${where}: tile and title bar`).toBeGreaterThanOrEqual(3);
          expect(ink, `${where}: ink`).toBe(family.light.text);
          expect(ratio(ink, accent), `${where}: ink on it`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('draws the palette icon at 3:1 against the title bar in every family, light and dark', () => {
    // The icon at rest is the fitted accent on the title bar; hovered, it is ink on the accent (above).
    for (const family of FAMILIES) {
      for (const mode of ['light', 'dark'] as const) {
        for (const id of TILE_ACCENT_IDS) {
          expect(ratio(fitTileAccent(id, family.id, mode).accent, family[mode].surface), `${id} ${family.name} ${mode}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it('is the same value every time for the same colour, family and mode, and an unknown family is the kit', () => {
    expect(fitTileAccent('blue', 'navy', 'dark')).toBe(fitTileAccent('blue', 'navy', 'dark'));
    expect(fitTileAccent('green', 'hologram', 'light')).toEqual(fitTileAccent('green', 'paper', 'light'));
  });

  it('turns white into a grey on light themes and keeps it light on dark ones', () => {
    expect(fitTileAccent('white', 'paper', 'light').accent).toBe('#868686');
    expect(fitTileAccent('white', 'rose', 'light').accent).toBe('#858585');
    expect(fitTileAccent('white', 'paper', 'dark').accent).toBe('#C0C0C0');
  });

  it('gives these values on Paper, light and dark', () => {
    const on = (mode: 'light' | 'dark') => Object.fromEntries(TILE_ACCENT_IDS.map((id) => [id, fitTileAccent(id, 'paper', mode).accent]));
    expect(on('light')).toEqual({
      orange: '#E15D00',
      red: '#EF3234',
      pink: '#E84893',
      purple: '#9B5CF0',
      blue: '#2F7BF0',
      cyan: '#0093AD',
      green: '#009B47',
      yellow: '#A48200',
      white: '#868686',
    });
    expect(on('dark')).toEqual({
      orange: '#F26B1D',
      red: '#F6393A',
      pink: '#F0509A',
      purple: '#A061F5',
      blue: '#3480F5',
      cyan: '#18B8D6',
      green: '#2DB55D',
      yellow: '#E8BA00',
      white: '#C0C0C0',
    });
  });

  it('leaves every family’s project accent where it was', () => {
    // A project's own accent from fitAccent, one picked accent per family plus a grey and the kit's: the values from
    // before the tile accent reused fitAccent. A change to fitAccent that moves any of them fails here.
    const before: Record<string, [string, string, string]> = {
      '#DF5E27': ['paper', '#DF5E27', '#DF5E27'],
      '#D6336C': ['rose', '#E34076', '#E34076'],
      '#B5462E': ['clay', '#CD5C43', '#CD5C43'],
      '#C8962A': ['ochre', '#AC7D00', '#C8962A'],
      '#A69A3A': ['sand', '#938722', '#A69A3A'],
      '#7A8F2E': ['olive', '#7A8F2E', '#7A8F2E'],
      '#3F8F55': ['sage', '#3F8F55', '#3F8F55'],
      '#1E8C8C': ['teal', '#1F8D8D', '#1F8D8D'],
      '#5A7A8C': ['slate', '#638496', '#638496'],
      '#1E6BD6': ['navy', '#327DEA', '#327DEA'],
      '#7B4FD0': ['violet', '#9066E9', '#9066E9'],
      '#A8428C': ['plum', '#C159A3', '#C159A3'],
      '#8A8A8A': ['slate', '#868686', '#8A8A8A'],
    };
    for (const [picked, [family, light, dark]] of Object.entries(before)) {
      const theme = themeFor(picked);
      expect([theme.family, theme.light.accent, theme.dark.accent], picked).toEqual([family, light, dark]);
    }
    expect(new Set(Object.values(before).map(([family]) => family))).toEqual(new Set(FAMILIES.map((f) => f.id)));
    const kit = themeFor(null);
    expect([kit.family, kit.light.accent, kit.dark.accent]).toEqual(['paper', '#DF5E27', '#DF5E27']);
  });
});

describe('Automatic', () => {
  it('picks orange for the default theme and for its accent', () => {
    expect(automaticTileAccent(null)).toBe('orange');
    expect(automaticTileAccent('#DF5E27')).toBe('orange');
  });

  it('picks the bright colour nearest the project’s accent in OKLab', () => {
    expect(automaticTileAccent('#1E6BD6')).toBe('blue');
    expect(automaticTileAccent('#D6336C')).toBe('red');
    expect(automaticTileAccent('#A8428C')).toBe('pink');
    expect(automaticTileAccent('#7B4FD0')).toBe('purple');
    expect(automaticTileAccent('#3F8F55')).toBe('green');
    // A near-grey goes by the same distance: a mid grey sits nearest cyan, whose lightness is closest.
    expect(automaticTileAccent('#808285')).toBe('cyan');
  });

  it('reads an accent it can’t parse as none', () => {
    expect(automaticTileAccent('not a colour')).toBe('orange');
  });
});

describe('the tile accents for the theme on screen', () => {
  const navy = themeFor('#1E6BD6');
  const tokens = { light: navy.light, dark: navy.dark };

  it('fit against the stored tokens shown, not the family the prop names', () => {
    // Tokens a file stores need not be their family's: these have a white tile on a black background.
    const shown = { light: { ...navy.light, bg: '#000000', surface: '#FFFFFF', text: '#16150F' }, dark: navy.dark };
    const theme = tileAccentTheme({ family: 'navy', accent: '#1E6BD6' }, shown, 'light');
    for (const id of TILE_ACCENT_IDS) {
      const { accent, contrast: ink } = theme.fit(id);
      expect(ratio(accent, '#000000'), `${id}: background`).toBeGreaterThanOrEqual(3);
      expect(ratio(accent, '#FFFFFF'), `${id}: tile`).toBeGreaterThanOrEqual(3);
      expect(ink, id).toBe(navy.light.accentContrast);
      expect(theme.fit(id)).toEqual(fitTileAccentOn(id, shown.light, navy.light.accentContrast));
    }
    // Straight from the generator, they are the family's own surfaces, so the values are the family's.
    const generated = tileAccentTheme({ family: 'navy', accent: '#1E6BD6' }, tokens, 'dark');
    expect(generated.fit('green')).toEqual(fitTileAccent('green', 'navy', 'dark'));
  });

  it('are the kit’s, in the mode shown, with no tokens', () => {
    for (const mode of ['light', 'dark'] as const) {
      const theme = tileAccentTheme(KIT_TILE_ACCENT_BASE, null, mode);
      expect(theme.automatic).toBe('orange');
      expect(theme.fit('blue')).toEqual(fitTileAccent('blue', 'paper', mode));
    }
  });

  it('pick Automatic from the accent picked, else from the stored accent when that can’t be read', () => {
    expect(tileAccentTheme({ family: 'navy', accent: '#3F8F55' }, tokens, 'light').automatic).toBe('green');
    expect(tileAccentTheme({ family: 'navy', accent: null }, tokens, 'light').automatic).toBe('blue');
  });

  it('draw the theme’s own accent on hand-edited surfaces nothing passes on, never throwing', () => {
    const odd = { ...navy.light, bg: '#000000', surface: '#FFFFFF', accent: '#123456', accentContrast: '#808080' };
    const theme = tileAccentTheme({ family: 'navy', accent: null }, { light: odd, dark: navy.dark }, 'light');
    expect(fitTileAccentOn('red', odd, '#808080')).toBeNull();
    expect(theme.fit('red')).toEqual({ accent: '#123456', contrast: '#808080' });
  });
});

describe('reading what the tile accent needs from a project’s theme', () => {
  it('takes the family and the accent picked from a theme whose tokens show, and the kit’s otherwise', () => {
    const prop = { source: 'image', family: 'navy', accent_picked: '#1e6bd6' };
    expect(readTileAccentBase(prop, true)).toEqual({ family: 'navy', accent: '#1E6BD6' });
    expect(readTileAccentBase(prop, false)).toBe(KIT_TILE_ACCENT_BASE);
    expect(readTileAccentBase(undefined, true)).toBe(KIT_TILE_ACCENT_BASE);
    expect(readTileAccentBase({ family: 'hologram', accent_picked: 'red' }, true)).toEqual({ family: 'paper', accent: null });
  });

  it('keeps a saved map’s known colours and drops the rest, never the map', () => {
    expect(tileAccentsOf({ board: 'blue', scenes: 'chartreuse', player: 7, inspector: 'white' })).toEqual({ board: 'blue', inspector: 'white' });
    expect(tileAccentsOf(null)).toEqual({});
    expect(tileAccentsOf(['blue'])).toEqual({});
  });
});
