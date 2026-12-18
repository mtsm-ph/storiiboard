import { beforeEach, describe, expect, it, vi } from 'vitest';

// A browser build reaches no file beside a project (Kevin, Dec 13): Show in Finder is never offered and never asked for.

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => false }));
vi.mock('./fileAccess', () => ({ isTauriApp: false, fileMode: 'memory' }));

import { besideShown, revealBeside } from './opener';
import { projectStore } from './projectStore';

beforeEach(() => {
  invoke.mockReset();
  projectStore.setState({ project: { file: { path: '/memory/Harbor Lights.sbd' } } as never });
});

describe('a browser build', () => {
  it('is always told no, and the reveal refuses without asking anything', async () => {
    expect(await besideShown(['fit', 'kept'])).toEqual([false, false]);
    await expect(revealBeside('fit')).rejects.toThrow("Storiiboard can't show that file in its folder.");
    expect(invoke).not.toHaveBeenCalled();
  });
});
