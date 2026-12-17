import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Show in Finder / Explorer for a file kept beside the project (Kevin, Dec 13): the page names the open project's handle
// and the record's id, never a path, and a refusal is one plain error with no path in it.

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('./fileAccess', () => ({ isTauriApp: true, fileMode: 'desktop' }));

import { setLocale } from '../core/i18n';
import { BESIDE_SHOWN_MAX, besideShown, revealBeside } from './opener';
import { projectStore } from './projectStore';

beforeEach(() => {
  invoke.mockReset();
  projectStore.setState({ project: { file: { nativeHandle: 7, path: 'C:/Users/robin/Films/Harbor Lights/Harbor Lights.sbd' } } as never });
});

afterEach(() => {
  setLocale('en');
});

describe('the desktop commands for a beside file', () => {
  it('ask Rust with the handle and the records’ ids only, all in one ask, answered in their order', async () => {
    invoke.mockResolvedValue([true, false, true]);
    expect(await besideShown(['fit', 'gone', 'kept'])).toEqual([true, false, true]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('beside_shown', { handle: 7, recordIds: ['fit', 'gone', 'kept'] });
    invoke.mockResolvedValue(undefined);
    await revealBeside('fit');
    expect(invoke).toHaveBeenLastCalledWith('reveal_beside', { handle: 7, recordId: 'fit' });
  });

  it('say no when Rust refuses, and a failed reveal is one plain error with no path in it, in the language in use', async () => {
    invoke.mockRejectedValue('C:\\Users\\robin\\Films\\Harbor Lights\\Wardrobe\\Fittings.mov is gone');
    expect(await besideShown(['fit', 'kept'])).toEqual([false, false]);
    await expect(revealBeside('fit')).rejects.toThrow("Storiiboard can't show that file in its folder.");
    setLocale('es');
    await expect(revealBeside('fit')).rejects.toThrow('Storiiboard no puede mostrar ese archivo en su carpeta.');
  });

  it('ask nothing with no project open', async () => {
    projectStore.setState({ project: null });
    expect(await besideShown(['fit'])).toEqual([false]);
    await expect(revealBeside('fit')).rejects.toThrow("Storiiboard can't show that file in its folder.");
    expect(invoke).not.toHaveBeenCalled();
  });

  it('ask nothing for no record, and read anything but one yes or no per id as no', async () => {
    expect(await besideShown([])).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
    for (const odd of [[true], true, null, [true, true, true]]) {
      invoke.mockResolvedValue(odd);
      expect(await besideShown(['fit', 'kept'])).toEqual([false, false]);
    }
  });

  it('ask in lists of at most 2,000, the answers put back in order', async () => {
    const ids = Array.from({ length: BESIDE_SHOWN_MAX * 2 + 1 }, (_, i) => `f${String(i)}`);
    invoke.mockImplementation((_cmd: string, args: { recordIds: string[] }) => Promise.resolve(args.recordIds.map((id) => Number(id.slice(1)) % 2 === 0)));
    const answers = await besideShown(ids);
    expect(invoke.mock.calls.map(([, args]) => (args as { recordIds: string[] }).recordIds.length)).toEqual([BESIDE_SHOWN_MAX, BESIDE_SHOWN_MAX, 1]);
    expect(answers).toEqual(ids.map((_, i) => i % 2 === 0));
  });
});
