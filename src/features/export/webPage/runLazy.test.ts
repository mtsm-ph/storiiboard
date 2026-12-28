import { describe, expect, it, vi } from 'vitest';

// The web page's run (Export as a web page, brief B) loads nothing heavy until a page is made: the frame drawing, the
// plans' drawing (Konva through planRender), the gathering and pdf-lib's fontkit come in with the run's dynamic imports,
// never with the module, so the Export window can import it as the app starts. Each mock's factory runs only if
// something imports it.

const loaded = vi.hoisted(() => ({ planRender: false, renderFrame: false, fontkit: false, gather: false }));

vi.mock('../planRender', () => {
  loaded.planRender = true;
  return {};
});
vi.mock('../renderFrame', () => {
  loaded.renderFrame = true;
  return {};
});
vi.mock('./gather', () => {
  loaded.gather = true;
  return {};
});
vi.mock('@pdf-lib/fontkit', () => {
  loaded.fontkit = true;
  return { default: {} };
});

describe('the web page’s run', () => {
  it('loads without the drawing, the gathering or fontkit', async () => {
    const run = await import('./run');
    expect(typeof run.makeWebPage).toBe('function');
    expect(loaded).toEqual({ planRender: false, renderFrame: false, fontkit: false, gather: false });
  });
});
