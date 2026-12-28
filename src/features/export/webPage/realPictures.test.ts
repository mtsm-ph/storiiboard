import { describe, expect, it, vi } from 'vitest';
import type { PlanPagesArgs } from '../planExport';
import { realPictures } from './pictures';

// The web page's real plan drawing (Export as a web page): the plan PDF's own pages, with no scale in words and no
// "Print at actual size", since a picture fitted to a web page has neither. The plan export is a stand-in that records
// what it was asked.

const asked: unknown[][] = [];

vi.mock('../planExport', () => ({
  makePages: (...args: unknown[]) => {
    asked.push(args);
    return Promise.resolve({ pages: [], draw: () => Promise.reject(new Error('no page')), unreadable: 0 });
  },
  paintPage: () => Promise.reject(new Error('not painted here')),
}));
vi.mock('../renderFrame', () => ({ renderFrame: () => Promise.reject(new Error('not drawn here')) }));
vi.mock('../../../core/media/canvas', () => ({ canvasBlob: () => Promise.resolve(null) }));

describe('the real pictures', () => {
  it('lay the plans out as the plan PDF does, with no scale in words', async () => {
    const pictures = await realPictures();
    const args = { records: {}, projectId: 'p', file: null, title: 'Harbor Lights' } as unknown as PlanPagesArgs;
    const views = [{ sceneId: 'sc1', setupId: 'su1' }];
    await pictures.plans(args, views);
    expect(asked).toEqual([[args, views, { noScaleWords: true }]]);
  });
});
