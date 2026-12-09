import { describe, expect, it } from 'vitest';
import { DEPARTMENT_WORKSPACES, departmentWorkspaceId, WORKSPACES, workspaceById, type WorkspaceId } from '../workspaces';
import { loadSettings } from '../../../core/storage/settings';
import { removeTile, sameLayout, split, stack, stackOf, tilesIn, type Layout } from './layout';
import { canUndoLayout, createLayoutStore, isUnsaved, LAYOUTS_KEY, layoutsOf, PREVIOUS_DEFAULTS, usable, withoutOldDefault } from './layoutStore';

function memory(initial: string | null = null) {
  let value = initial;
  return {
    getItem: (key: string) => (key === LAYOUTS_KEY ? value : null),
    setItem: (key: string, next: string) => {
      if (key === LAYOUTS_KEY) value = next;
    },
  };
}

describe('saved layouts', () => {
  it('start from the defaults, then remember changes across restarts', () => {
    const storage = memory();
    const store = createLayoutStore(storage);
    const current = layoutsOf(store.getState().layouts, 'storyboard').current;
    expect(sameLayout(current, WORKSPACES[0].defaultLayout())).toBe(true);

    store.getState().change('storyboard', removeTile(current, 'player'));
    const reopened = createLayoutStore(storage);
    expect(tilesIn(layoutsOf(reopened.getState().layouts, 'storyboard').current)).not.toContain('player');
  });

  it('show unsaved changes until saved, and reset to the saved layout', () => {
    const store = createLayoutStore(memory());
    const current = layoutsOf(store.getState().layouts, 'storyboard').current;
    store.getState().change('storyboard', removeTile(current, 'player'));
    expect(isUnsaved(layoutsOf(store.getState().layouts, 'storyboard'))).toBe(true);
    store.getState().save('storyboard');
    expect(isUnsaved(layoutsOf(store.getState().layouts, 'storyboard'))).toBe(false);

    store.getState().change('storyboard', removeTile(layoutsOf(store.getState().layouts, 'storyboard').current, 'scenes'));
    store.getState().resetToSaved('storyboard');
    expect(tilesIn(layoutsOf(store.getState().layouts, 'storyboard').current)).toContain('scenes');
  });

  it('undo one change at a time, only in the workspace asked', () => {
    const store = createLayoutStore(memory());
    const start = layoutsOf(store.getState().layouts, 'storyboard').current;
    const other = layoutsOf(store.getState().layouts, 'production').current;
    store.getState().change('storyboard', removeTile(start, 'player'));
    store.getState().change('production', removeTile(other, tilesIn(other)[0] ?? ''));
    expect(canUndoLayout(store.getState().past, 'storyboard')).toBe(true);

    expect(store.getState().undo('storyboard')).toBe(true);
    expect(layoutsOf(store.getState().layouts, 'storyboard').current).toBe(start);
    expect(layoutsOf(store.getState().layouts, 'production').current).not.toBe(other);
    expect(store.getState().undo('storyboard')).toBe(false);
    expect(canUndoLayout(store.getState().past, 'storyboard')).toBe(false);
  });

  it('fall back to the defaults for a corrupt entry or a tile this app does not know', () => {
    const unknownTile = JSON.stringify({
      storyboard: { current: { root: { kind: 'stack', id: 'x', tiles: ['hologram'], active: 'hologram' }, maximized: null } },
    });
    for (const raw of ['{oops', unknownTile]) {
      const store = createLayoutStore(memory(raw));
      expect(sameLayout(layoutsOf(store.getState().layouts, 'storyboard').current, WORKSPACES[0].defaultLayout())).toBe(true);
    }
  });
});

describe('a saved layout holding tiles this version no longer has', () => {
  it('keeps everything else where it was (polish B: the Settings tiles became the Settings window)', () => {
    const before = { root: split('row', [stack(['scenes', 'backups']), stack(['board']), stack(['theme'])]), maximized: null };
    const values = new Map([[LAYOUTS_KEY, JSON.stringify({ storyboard: { current: before, saved: before } })]]);
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, next: string) => void values.set(key, next) };
    const layouts = layoutsOf(createLayoutStore(storage).getState().layouts, 'storyboard');
    expect(tilesIn(layouts.current)).toEqual(['scenes', 'board']);
    expect(tilesIn(layouts.saved)).toEqual(['scenes', 'board']);
  });

  it('falls back to the default when none of its tiles is left', () => {
    expect(usable({ root: stack(['backups', 'storage']), maximized: null })).toBeNull();
    expect(usable('not a layout')).toBeNull();
  });

});

describe('a tile added to a built-in default since a layout was saved (6.0: Setups)', () => {
  // Every key kept, so the offered flag in the settings survives a restart as the layouts do.
  function machine(layouts: unknown) {
    const values = new Map([[LAYOUTS_KEY, JSON.stringify(layouts)]]);
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, next: string) => void values.set(key, next) };
  }
  // The Setup section's default before 6.0: the placeholders only.
  const before = () => ({
    root: split('row', [split('column', [stack(['layers']), stack(['library'])]), split('column', [stack(['plan']), stack(['frames'])]), stack(['selection'])]),
    maximized: null,
  });

  it('is put into a saved layout that lacks it, once, above Layers as the default has it', () => {
    const storage = machine({ setup: { current: before(), saved: before() } });
    const layouts = layoutsOf(createLayoutStore(storage).getState().layouts, 'setup');
    expect(tilesIn(layouts.saved)).toEqual(['setups', 'layers', 'library', 'plan', 'frames', 'selection']);
    expect(tilesIn(layouts.current)).toEqual(tilesIn(layouts.saved));
    expect(isUnsaved(layouts)).toBe(false);
    // Asked again, it is not added a second time.
    expect(tilesIn(layoutsOf(createLayoutStore(storage).getState().layouts, 'setup').current).filter((t) => t === 'setups')).toHaveLength(1);
  });

  it('stays closed once the person closes it, across restarts', () => {
    const storage = machine({ setup: { current: before(), saved: before() } });
    const store = createLayoutStore(storage);
    store.getState().change('setup', removeTile(layoutsOf(store.getState().layouts, 'setup').current, 'setups'));
    store.getState().save('setup');
    const reopened = layoutsOf(createLayoutStore(storage).getState().layouts, 'setup');
    expect(tilesIn(reopened.current)).not.toContain('setups');
    expect(tilesIn(reopened.saved)).not.toContain('setups');
  });

  it('stays closed when closed from the default on a computer that never saved the Setup layout', () => {
    const storage = machine({});
    const store = createLayoutStore(storage);
    store.getState().change('setup', removeTile(layoutsOf(store.getState().layouts, 'setup').current, 'setups'));
    expect(tilesIn(layoutsOf(createLayoutStore(storage).getState().layouts, 'setup').current)).not.toContain('setups');
  });

  it('leaves a saved layout that has it, and other workspaces, as they were', () => {
    const has = { root: split('row', [stack(['plan', 'setups']), stack(['layers'])]), maximized: null };
    const storyboard = { root: split('row', [stack(['scenes']), stack(['board'])]), maximized: null };
    const storage = machine({ setup: { current: has, saved: has }, storyboard: { current: storyboard, saved: storyboard } });
    const layouts = createLayoutStore(storage).getState().layouts;
    expect(sameLayout(layoutsOf(layouts, 'setup').current, has)).toBe(true);
    expect(layoutsOf(layouts, 'setup').current.root).toEqual(has.root);
    expect(layoutsOf(layouts, 'storyboard').current.root).toEqual(storyboard.root);
    for (const workspace of WORKSPACES.filter((w) => w.id !== 'setup' && w.id !== 'storyboard')) {
      expect(sameLayout(layoutsOf(layouts, workspace.id).current, workspace.defaultLayout())).toBe(true);
    }
  });

  it('is placed as opening it would be when the saved layout has no Layers tile', () => {
    const plain = { root: split('row', [stack(['plan']), stack(['selection'])]), maximized: null };
    const layouts = layoutsOf(createLayoutStore(machine({ setup: { current: plain, saved: plain } })).getState().layouts, 'setup');
    expect(tilesIn(layouts.current)).toEqual(['plan', 'selection', 'setups']);
  });

  // The left column of a Setup layout, as [tile, share] pairs.
  function leftColumn(layout: Layout): [string, number][] {
    const root = layout.root;
    if (root.kind !== 'split') throw new Error('Expected a split root.');
    const column = root.children[0];
    if (column?.kind !== 'split') throw new Error('Expected a left column.');
    return column.children.map((child, i) => [child.kind === 'stack' ? (child.tiles[0] ?? '') : 'split', column.sizes[i] ?? 0]);
  }
  // The Setup section's default before 6.0 exactly, as people saved it.
  const oldDefault = (): Layout => ({
    root: split(
      'row',
      [
        split('column', [stack(['layers']), stack(['library'])], [120, 688]),
        split('column', [stack(['plan']), stack(['frames'])], [658, 150]),
        stack(['selection']),
      ],
      [248, 824, 336],
    ),
    maximized: null,
  });

  it('gets about half its column from the old default saved as it was, the new default outright', () => {
    const layouts = layoutsOf(createLayoutStore(machine({ setup: { current: oldDefault(), saved: oldDefault() } })).getState().layouts, 'setup');
    expect(sameLayout(layouts.saved, workspaceById('setup').defaultLayout())).toBe(true);
    expect(sameLayout(layouts.current, workspaceById('setup').defaultLayout())).toBe(true);
    const column = Object.fromEntries(leftColumn(layouts.current));
    // The new default's own column (Setups and Layers, half each since 6.9 moved the Library under the Selection tile),
    // not the old ratio between Layers and Library.
    expect(Object.keys(column)).toEqual(['setups', 'layers']);
    expect(column.setups).toBeCloseTo(0.5, 5);
    expect(column.layers).toBeCloseTo(0.5, 5);
    // The Library under the Selection tile, about 55/45.
    const root = layouts.current.root;
    const right = root.kind === 'split' ? root.children[2] : undefined;
    if (right?.kind !== 'split') throw new Error('Expected a right column.');
    expect(right.children.map((child) => (child.kind === 'stack' ? child.tiles[0] : 'split'))).toEqual(['selection', 'library']);
    expect(right.sizes[0]).toBeCloseTo(444 / 808, 5);
  });

  it('gets its share from the old default changed only in its other columns, Layers and Library keeping their ratio', () => {
    const changed = oldDefault();
    if (changed.root.kind === 'split') changed.root.sizes = [0.25, 0.5, 0.25];
    const layouts = layoutsOf(createLayoutStore(machine({ setup: { current: changed, saved: changed } })).getState().layouts, 'setup');
    const column = Object.fromEntries(leftColumn(layouts.saved));
    expect(column.setups).toBeGreaterThanOrEqual(0.3);
    expect((column.layers ?? 0) / (column.library ?? 1)).toBeCloseTo(120 / 688, 5);
  });

  it('gets its share of the column from a customised layout, the others keeping their ratio', () => {
    const custom = oldDefault();
    if (custom.root.kind === 'split') custom.root.sizes = [0.3, 0.5, 0.2];
    const column = custom.root.kind === 'split' ? custom.root.children[0] : undefined;
    if (column?.kind === 'split') column.sizes = [0.4, 0.6];
    const layouts = layoutsOf(createLayoutStore(machine({ setup: { current: custom, saved: custom } })).getState().layouts, 'setup');
    const shares = Object.fromEntries(leftColumn(layouts.saved));
    expect(Object.keys(shares)).toEqual(['setups', 'layers', 'library']);
    expect(shares.setups).toBeCloseTo(0.5, 5);
    expect((shares.layers ?? 0) / (shares.library ?? 1)).toBeCloseTo(0.4 / 0.6, 5);
    expect(leftColumn(layouts.current)).toEqual(leftColumn(layouts.saved));
  });

  it('keeps a stack the person left maximized', () => {
    const custom = before();
    const plan = custom.root.children[1];
    const planStack = plan?.kind === 'split' ? plan.children[0] : undefined;
    const maximized = planStack?.id ?? '';
    const saved = { ...custom, maximized };
    const layouts = layoutsOf(createLayoutStore(machine({ setup: { current: saved, saved } })).getState().layouts, 'setup');
    expect(tilesIn(layouts.current)).toContain('setups');
    expect(layouts.current.maximized).toBe(maximized);
    expect(layouts.saved.maximized).toBe(maximized);
  });

  it('is offered again when the layouts could not be written', () => {
    const values = new Map([[LAYOUTS_KEY, JSON.stringify({ setup: { current: before(), saved: before() } })]]);
    let full = true;
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, next: string) => {
        if (key === LAYOUTS_KEY && full) throw new Error('QuotaExceededError');
        values.set(key, next);
      },
    };
    expect(tilesIn(layoutsOf(createLayoutStore(storage).getState().layouts, 'setup').current)).toContain('setups');
    expect(loadSettings(storage).tilesOffered).not.toContain('setup:setups');
    // Room again: the next start adds it and marks it.
    full = false;
    expect(tilesIn(layoutsOf(createLayoutStore(storage).getState().layouts, 'setup').current)).toContain('setups');
    expect(loadSettings(storage).tilesOffered).toContain('setup:setups');
  });
});

describe('department workspaces (3.6a)', () => {
  it('each keep a layout of their own, their default for one saved before they existed', () => {
    // Saved by a version with the sections alone.
    const storage = memory(JSON.stringify({ storyboard: { current: WORKSPACES[0].defaultLayout(), saved: WORKSPACES[0].defaultLayout() } }));
    const store = createLayoutStore(storage);
    const camera = departmentWorkspaceId('camera');
    expect(sameLayout(layoutsOf(store.getState().layouts, camera).current, workspaceById(camera).defaultLayout())).toBe(true);

    // Changed, it's remembered across a restart, undone on its own, and reset to its own default.
    store.getState().change(camera, removeTile(layoutsOf(store.getState().layouts, camera).current, 'scenes'));
    store.getState().change('storyboard', removeTile(layoutsOf(store.getState().layouts, 'storyboard').current, 'player'));
    expect(tilesIn(layoutsOf(createLayoutStore(storage).getState().layouts, camera).current)).toEqual(['department', 'inspector']);
    expect(store.getState().undo(camera)).toBe(true);
    expect(tilesIn(layoutsOf(store.getState().layouts, camera).current)).toEqual(['scenes', 'department', 'inspector']);
    expect(tilesIn(layoutsOf(store.getState().layouts, 'storyboard').current)).not.toContain('player');
    store.getState().change(camera, removeTile(layoutsOf(store.getState().layouts, camera).current, 'inspector'));
    store.getState().resetToDefault(camera);
    expect(tilesIn(layoutsOf(store.getState().layouts, camera).current)).toEqual(['scenes', 'department', 'inspector']);
  });
});

describe('an earlier default stored only because another workspace was written (6.9 review, L12)', () => {
  // Every key kept, so the settings and the layouts survive a restart together.
  function machine(layouts: unknown) {
    const values = new Map([[LAYOUTS_KEY, JSON.stringify(layouts)]]);
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, next: string) => void values.set(key, next) };
  }

  it('is written for a workspace never touched: changing another one stores every default of the day', () => {
    const storage = machine({});
    const store = createLayoutStore(storage);
    store.getState().change('storyboard', removeTile(layoutsOf(store.getState().layouts, 'storyboard').current, 'player'));
    const stored = JSON.parse(storage.getItem(LAYOUTS_KEY) ?? '{}') as Record<string, { saved: Layout }>;
    expect(stored.setup).toBeDefined();
    expect(sameLayout(stored.setup?.saved ?? workspaceById('storyboard').defaultLayout(), workspaceById('setup').defaultLayout())).toBe(true);
  });

  it('takes the default of today for each of the Setup workspace’s earlier defaults, saved and current', () => {
    const olds = PREVIOUS_DEFAULTS.setup ?? [];
    expect(olds).toHaveLength(4);
    for (const old of olds) {
      const layouts = layoutsOf(createLayoutStore(machine({ setup: { current: old(), saved: old() } })).getState().layouts, 'setup');
      expect(sameLayout(layouts.saved, workspaceById('setup').defaultLayout())).toBe(true);
      expect(sameLayout(layouts.current, workspaceById('setup').defaultLayout())).toBe(true);
      expect(isUnsaved(layouts)).toBe(false);
    }
  });

  it('keeps a layout the person changed from an earlier default, and their unsaved change over an untouched saved one', () => {
    const [old] = PREVIOUS_DEFAULTS.setup ?? [];
    if (!old) throw new Error('no earlier default');
    const changed = removeTile(old(), 'frames');
    const kept = layoutsOf(createLayoutStore(machine({ setup: { current: changed, saved: changed } })).getState().layouts, 'setup');
    expect(sameLayout(kept.saved, changed)).toBe(true);
    expect(sameLayout(kept.current, changed)).toBe(true);
    const mixed = layoutsOf(createLayoutStore(machine({ setup: { current: changed, saved: old() } })).getState().layouts, 'setup');
    expect(sameLayout(mixed.saved, workspaceById('setup').defaultLayout())).toBe(true);
    expect(sameLayout(mixed.current, changed)).toBe(true);
  });

  it('leaves the default of today, and other workspaces, as they were', () => {
    expect(sameLayout(withoutOldDefault('setup', workspaceById('setup').defaultLayout()), workspaceById('setup').defaultLayout())).toBe(true);
    const storyboard = workspaceById('storyboard').defaultLayout();
    expect(withoutOldDefault('storyboard', storyboard)).toBe(storyboard);
  });
});

describe('the Checks tile added to Production (7.4)', () => {
  // Every key kept, so the offered flag in the settings survives a restart as the layouts do.
  function machine(layouts: unknown) {
    const values = new Map([[LAYOUTS_KEY, JSON.stringify(layouts)]]);
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, next: string) => void values.set(key, next) };
  }
  // Production's default before 7.4.
  const before = (): Layout => ({
    root: split(
      'row',
      [
        split('column', [stack(['days']), stack(['calendar'])], [404, 404]),
        stack(['sheet']),
        split('column', [stack(['locations']), stack(['gear']), stack(['people'])], [270, 269, 269]),
      ],
      [400, 680, 336],
    ),
    maximized: null,
  });
  // One the person made of it: the Calendar closed.
  const customised = (): Layout => removeTile(before(), 'calendar');

  it('is put once under the call sheet in a saved Production layout from before, and nowhere else', () => {
    const storyboard = { root: split('row', [stack(['scenes']), stack(['board'])]), maximized: null };
    const storage = machine({ production: { current: customised(), saved: customised() }, storyboard: { current: storyboard, saved: storyboard } });
    const layouts = layoutsOf(createLayoutStore(storage).getState().layouts, 'production');
    expect(tilesIn(layouts.saved)).toEqual(['days', 'sheet', 'checks', 'locations', 'gear', 'people']);
    expect(tilesIn(layouts.current)).toEqual(tilesIn(layouts.saved));
    expect(isUnsaved(layouts)).toBe(false);
    // Under the call sheet, about a quarter of the column, as the new default has it.
    const root = layouts.current.root;
    const middle = root.kind === 'split' ? root.children[1] : undefined;
    if (middle?.kind !== 'split') throw new Error('Expected a middle column.');
    expect(middle.direction).toBe('column');
    expect(middle.children.map((child) => (child.kind === 'stack' ? child.tiles[0] : 'split'))).toEqual(['sheet', 'checks']);
    expect(middle.sizes[1]).toBeCloseTo(220 / 808, 5);
    // Asked again, it is not added a second time; the Storyboard stays as it was.
    const again = createLayoutStore(storage).getState().layouts;
    expect(tilesIn(layoutsOf(again, 'production').current).filter((tile) => tile === 'checks')).toHaveLength(1);
    expect(layoutsOf(again, 'storyboard').current.root).toEqual(storyboard.root);
  });

  it('gives a layout still exactly the old default the new default', () => {
    const layouts = layoutsOf(createLayoutStore(machine({ production: { current: before(), saved: before() } })).getState().layouts, 'production');
    expect(sameLayout(layouts.saved, workspaceById('production').defaultLayout())).toBe(true);
    expect(sameLayout(layouts.current, workspaceById('production').defaultLayout())).toBe(true);
  });

  it('doesn’t come back once the person closes it, across restarts', () => {
    const storage = machine({ production: { current: customised(), saved: customised() } });
    const store = createLayoutStore(storage);
    store.getState().change('production', removeTile(layoutsOf(store.getState().layouts, 'production').current, 'checks'));
    store.getState().save('production');
    const reopened = layoutsOf(createLayoutStore(storage).getState().layouts, 'production');
    expect(tilesIn(reopened.current)).not.toContain('checks');
    expect(tilesIn(reopened.saved)).not.toContain('checks');
    expect(loadSettings(storage).tilesOffered).toContain('production:checks');
  });
});

describe('tiles’ own colours (Kevin, Dec 6)', () => {
  it('are kept beside the layout across restarts, Automatic taking a tile out of the map', () => {
    const storage = memory();
    const store = createLayoutStore(storage);
    store.getState().setAccent('storyboard', 'board', 'blue');
    store.getState().setAccent('storyboard', 'scenes', 'yellow');
    // A colour is no layout change: nothing to undo, nothing unsaved.
    expect(canUndoLayout(store.getState().past, 'storyboard')).toBe(false);
    expect(isUnsaved(layoutsOf(store.getState().layouts, 'storyboard'))).toBe(false);
    expect(layoutsOf(createLayoutStore(storage).getState().layouts, 'storyboard').accents).toEqual({ board: 'blue', scenes: 'yellow' });

    store.getState().setAccent('storyboard', 'scenes', null);
    expect(layoutsOf(createLayoutStore(storage).getState().layouts, 'storyboard').accents).toEqual({ board: 'blue' });
    store.getState().setAccent('storyboard', 'board', null);
    expect(layoutsOf(createLayoutStore(storage).getState().layouts, 'storyboard')).not.toHaveProperty('accents');
    // Another workspace's tiles keep theirs.
    expect(layoutsOf(store.getState().layouts, 'production')).not.toHaveProperty('accents');
  });

  it('read a saved layout with or without the map, dropping a colour this version doesn’t know', () => {
    const layout = workspaceById('storyboard').defaultLayout();
    const without = createLayoutStore(memory(JSON.stringify({ storyboard: { current: layout, saved: layout } }))).getState().layouts;
    expect(layoutsOf(without, 'storyboard')).not.toHaveProperty('accents');
    expect(tilesIn(layoutsOf(without, 'storyboard').current)).toEqual(tilesIn(layout));

    const stored = { storyboard: { current: layout, saved: layout, accents: { board: 'green', scenes: 'chartreuse', inspector: 3 } } };
    const withMap = layoutsOf(createLayoutStore(memory(JSON.stringify(stored))).getState().layouts, 'storyboard');
    expect(withMap.accents).toEqual({ board: 'green' });
    expect(tilesIn(withMap.current)).toEqual(tilesIn(layout));
    // A map of nothing it knows is no map, and the layout still reads.
    const unknown = { storyboard: { current: layout, saved: layout, accents: { board: 'chartreuse' } } };
    expect(layoutsOf(createLayoutStore(memory(JSON.stringify(unknown))).getState().layouts, 'storyboard')).not.toHaveProperty('accents');
  });

  it('stay through layout changes, saving, undo, resets and a preset’s layouts', () => {
    const store = createLayoutStore(memory());
    store.getState().setAccent('storyboard', 'board', 'pink');
    const current = layoutsOf(store.getState().layouts, 'storyboard').current;
    store.getState().change('storyboard', removeTile(current, 'player'));
    store.getState().save('storyboard');
    store.getState().undo('storyboard');
    store.getState().resetToSaved('storyboard');
    store.getState().resetToDefault('storyboard');
    store.getState().put('storyboard', current);
    expect(layoutsOf(store.getState().layouts, 'storyboard').accents).toEqual({ board: 'pink' });
  });

  it('go with a workspace of the person’s own made from them', () => {
    const storage = memory();
    const store = createLayoutStore(storage);
    const layout = workspaceById('storyboard').defaultLayout();
    store.getState().add('custom-1', layout, { board: 'cyan' });
    expect(layoutsOf(store.getState().layouts, 'custom-1').accents).toEqual({ board: 'cyan' });
    store.getState().add('custom-2', layout);
    expect(layoutsOf(store.getState().layouts, 'custom-2')).not.toHaveProperty('accents');
  });
});

describe('side columns widened for the palette button (Kevin, Dec 8)', () => {
  function machine(layouts: unknown) {
    const values = new Map([[LAYOUTS_KEY, JSON.stringify(layouts)]]);
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, next: string) => void values.set(key, next) };
  }
  // A workspace's row split as the px the defaults give it: 1408 in the Storyboard and Setup, 1416 in Production.
  const widths = (layout: Layout, total = 1408) => {
    const root = layout.root;
    if (root.kind !== 'split') throw new Error('Expected a row split.');
    return root.sizes.map((share) => Math.round(share * total));
  };
  // Each workspace's default from just before the widening, as PREVIOUS_DEFAULTS keeps it.
  const lastOld = (workspace: WorkspaceId) => {
    const olds = PREVIOUS_DEFAULTS[workspace] ?? [];
    const last = olds[olds.length - 1];
    if (!last) throw new Error(`no earlier default for ${workspace}`);
    return last;
  };

  it('are the new defaults, each total unchanged', () => {
    expect(widths(workspaceById('storyboard').defaultLayout())).toEqual([278, 776, 354]);
    expect(widths(workspaceById('setup').defaultLayout())).toEqual([278, 776, 354]);
    expect(widths(workspaceById('production').defaultLayout(), 1416)).toEqual([400, 660, 356]);
    expect(widths(lastOld('storyboard')())).toEqual([248, 824, 336]);
    expect(widths(lastOld('setup')())).toEqual([248, 824, 336]);
    expect(widths(lastOld('production')(), 1416)).toEqual([400, 680, 336]);
  });

  it('give a layout still exactly the old default the new one, saved and current, its colours kept', () => {
    for (const workspace of ['storyboard', 'setup', 'production'] as const) {
      const old = lastOld(workspace);
      const stored = { [workspace]: { current: old(), saved: old(), accents: { [tilesIn(old())[0] ?? '']: 'blue' } } };
      const layouts = layoutsOf(createLayoutStore(machine(stored)).getState().layouts, workspace);
      expect(sameLayout(layouts.saved, workspaceById(workspace).defaultLayout())).toBe(true);
      expect(sameLayout(layouts.current, workspaceById(workspace).defaultLayout())).toBe(true);
      expect(isUnsaved(layouts)).toBe(false);
      expect(Object.values(layouts.accents ?? {})).toEqual(['blue']);
    }
  });

  it('widen every department’s workspace as the Storyboard, its old default taking the new one', () => {
    expect(DEPARTMENT_WORKSPACES.length).toBeGreaterThan(0);
    for (const workspace of DEPARTMENT_WORKSPACES) {
      expect(widths(workspace.defaultLayout())).toEqual([278, 776, 354]);
      const old = lastOld(workspace.id);
      expect(widths(old())).toEqual([248, 824, 336]);
      const layouts = layoutsOf(createLayoutStore(machine({ [workspace.id]: { current: old(), saved: old() } })).getState().layouts, workspace.id);
      expect(sameLayout(layouts.saved, workspace.defaultLayout())).toBe(true);
      expect(sameLayout(layouts.current, workspace.defaultLayout())).toBe(true);
    }
    // One the person changed is kept.
    const camera = departmentWorkspaceId('camera');
    const changed = removeTile(lastOld(camera)(), 'inspector');
    const kept = layoutsOf(createLayoutStore(machine({ [camera]: { current: changed, saved: changed } })).getState().layouts, camera);
    expect(sameLayout(kept.saved, changed)).toBe(true);
  });

  it('keep a tile the person left maximized in an untouched old default, found by its tile in the new one', () => {
    const maximizedOn = (layout: Layout, tile: string): Layout => {
      const stackId = stackOf(layout, tile)?.id;
      if (!stackId) throw new Error(`no ${tile}`);
      return { ...layout, maximized: stackId };
    };
    const cases: [WorkspaceId, Layout, string][] = [
      ['storyboard', lastOld('storyboard')(), 'inspector'],
      ['production', lastOld('production')(), 'checks'],
      // Through TILES_ADDED: Setup's default from before the Setups tile (6.0).
      [
        'setup',
        {
          root: split('row', [split('column', [stack(['layers']), stack(['library'])], [120, 688]), split('column', [stack(['plan']), stack(['frames'])], [658, 150]), stack(['selection'])], [248, 824, 336]),
          maximized: null,
        },
        'plan',
      ],
    ];
    for (const [workspace, old, tile] of cases) {
      const stored = maximizedOn(old, tile);
      const layouts = layoutsOf(createLayoutStore(machine({ [workspace]: { current: stored, saved: stored } })).getState().layouts, workspace);
      for (const layout of [layouts.saved, layouts.current]) {
        expect(sameLayout(layout, workspaceById(workspace).defaultLayout())).toBe(true);
        expect(layout.maximized).toBe(stackOf(layout, tile)?.id);
      }
    }
    // A maximized id that names no stack of the old layout leaves the new default unmaximized.
    const stray = { ...lastOld('storyboard')(), maximized: 'gone' };
    const plain = layoutsOf(createLayoutStore(machine({ storyboard: { current: stray, saved: stray } })).getState().layouts, 'storyboard');
    expect(plain.current.maximized).toBeNull();
  });

  it('give Production’s default from before the Checks tile (7.4) the new default too', () => {
    const before = (): Layout => ({
      root: split(
        'row',
        [
          split('column', [stack(['days']), stack(['calendar'])], [404, 404]),
          stack(['sheet']),
          split('column', [stack(['locations']), stack(['gear']), stack(['people'])], [270, 269, 269]),
        ],
        [400, 680, 336],
      ),
      maximized: null,
    });
    const layouts = layoutsOf(createLayoutStore(machine({ production: { current: before(), saved: before() } })).getState().layouts, 'production');
    expect(sameLayout(layouts.saved, workspaceById('production').defaultLayout())).toBe(true);
    expect(widths(layouts.current, 1416)).toEqual([400, 660, 356]);
  });

  it('give every earlier Setup default the new widths', () => {
    for (const old of PREVIOUS_DEFAULTS.setup ?? []) {
      const layouts = layoutsOf(createLayoutStore(machine({ setup: { current: old(), saved: old() } })).getState().layouts, 'setup');
      expect(widths(layouts.saved)).toEqual([278, 776, 354]);
      expect(widths(layouts.current)).toEqual([278, 776, 354]);
    }
  });

  it('keep a layout the person changed as it is: other widths, or the old widths with a tile closed', () => {
    for (const workspace of ['storyboard', 'setup', 'production'] as const) {
      const resized = lastOld(workspace)();
      if (resized.root.kind === 'split') resized.root.sizes = [0.2, 0.55, 0.25];
      // The last tile, never one TILES_ADDED would put back.
      const closed = removeTile(lastOld(workspace)(), tilesIn(resized).at(-1) ?? '');
      for (const changed of [resized, closed]) {
        const layouts = layoutsOf(createLayoutStore(machine({ [workspace]: { current: changed, saved: changed } })).getState().layouts, workspace);
        expect(sameLayout(layouts.saved, changed)).toBe(true);
        expect(sameLayout(layouts.current, changed)).toBe(true);
      }
    }
    // An unsaved change over an untouched old default: the saved one takes the new default, the change stays.
    const old = lastOld('storyboard');
    const changed = removeTile(old(), 'player');
    const mixed = layoutsOf(createLayoutStore(machine({ storyboard: { current: changed, saved: old() } })).getState().layouts, 'storyboard');
    expect(sameLayout(mixed.saved, workspaceById('storyboard').defaultLayout())).toBe(true);
    expect(sameLayout(mixed.current, changed)).toBe(true);
  });
});
