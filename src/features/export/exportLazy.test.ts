import { describe, expect, it, vi } from 'vitest';

// The export registry loads with the app (AppShell → ExportHost → registry), so nothing heavy may come with it: fontkit,
// which measures and embeds fonts, loads only when a PDF is made (6.10 review: planPages.ts had imported it statically).
// The mock's factory runs only if something imports fontkit, so it records whether importing the registry did.

const loaded = vi.hoisted(() => ({ fontkit: false }));

// The web page (brief C): what its run loads (the gathering, the frame and plan drawing, the bundled fonts) is recorded as
// it loads, each module itself all the same.
const heavy = vi.hoisted(() => ({ gather: false, renderFrame: false, planRender: false, font: false }));
vi.mock('./webPage/gather', async (original) => {
  heavy.gather = true;
  return await original();
});
vi.mock('./renderFrame', async (original) => {
  heavy.renderFrame = true;
  return await original();
});
vi.mock('./planRender', async (original) => {
  heavy.planRender = true;
  return await original();
});
vi.mock('../../ui/fonts/intertight/InterTight[wght].ttf?url', () => {
  heavy.font = true;
  return { default: 'inter-tight.ttf' };
});
vi.mock('../../ui/fonts/jetbrainsmono/JetBrainsMono[wght].ttf?url', () => {
  heavy.font = true;
  return { default: 'jetbrains-mono.ttf' };
});

vi.mock('@pdf-lib/fontkit', () => {
  loaded.fontkit = true;
  return { default: { create: () => ({ layout: () => ({ glyphs: [] }), unitsPerEm: 1000 }) } };
});

describe('the web page’s format (brief C)', () => {
  it('loads none of the gathering, the drawing or a font, and the registry none of the gathering or a font', async () => {
    vi.resetModules();
    const format = await import('./webPageFormat');
    await import('./WebPageOptions');
    expect(format.webPageFormat.id).toBe('web-page');
    expect(heavy).toEqual({ gather: false, renderFrame: false, planRender: false, font: false });
    // The registry itself already brings the frame and plan drawing with the storyboard PDF and the plans; never the
    // page's gathering or a font file.
    const registry = await import('./registry');
    expect(registry.FORMATS.some((f) => f.id === 'web-page')).toBe(true);
    expect(heavy.gather).toBe(false);
    expect(heavy.font).toBe(false);
    // And each record is seen when its module does load: the mocks above are the modules the format would pull in.
    expect(heavy.renderFrame && heavy.planRender).toBe(true);
    await import('./webPage/gather');
    expect(heavy.gather).toBe(true);
    await import('../../ui/fonts/intertight/InterTight[wght].ttf?url');
    expect(heavy.font).toBe(true);
  });
});

describe('the export registry (6.10 review)', () => {
  it('loads without fontkit', async () => {
    const registry = await import('./registry');
    expect(registry.PLAN_FORMATS.length).toBeGreaterThan(0);
    expect(loaded.fontkit).toBe(false);
    // And fontkit does load when a plan's page is measured: the mock above is the module the registry would have pulled in.
    const { fontMeasure } = await import('./planPages');
    await fontMeasure({});
    expect(loaded.fontkit).toBe(true);
  });
});
