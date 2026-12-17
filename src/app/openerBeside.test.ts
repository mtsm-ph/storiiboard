import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Show in Finder / Explorer for a file kept beside the project (Kevin, Dec 13): the page names the open project's handle
// and the record's id, never a path, and a refusal is one plain error with no path in it.

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('./fileAccess', () => ({ isTauriApp: true, fileMode: 'desktop' }));

import { setLocale } from '../core/i18n';
import { besideShown, revealBeside } from './opener';
import { projectStore } from './projectStore';

beforeEach(() => {
  invoke.mockReset();
  projectStore.setState({ project: { file: { nativeHandle: 7, path: 'C:/Users/robin/Films/Harbor Lights/Harbor Lights.sbd' } } as never });
});

afterEach(() => {
  setLocale('en');
});

describe('the desktop commands for a beside file', () => {
  it('ask Rust with the handle and the record’s id only', async () => {
    invoke.mockResolvedValue(true);
    expect(await besideShown('fit')).toBe(true);
    expect(invoke).toHaveBeenCalledWith('beside_shown', { handle: 7, recordId: 'fit' });
    await revealBeside('fit');
    expect(invoke).toHaveBeenLastCalledWith('reveal_beside', { handle: 7, recordId: 'fit' });
  });

  it('say no when Rust refuses, and a failed reveal is one plain error with no path in it, in the language in use', async () => {
    invoke.mockRejectedValue('C:\\Users\\robin\\Films\\Harbor Lights\\Wardrobe\\Fittings.mov is gone');
    expect(await besideShown('fit')).toBe(false);
    await expect(revealBeside('fit')).rejects.toThrow("Storiiboard can't show that file in its folder.");
    setLocale('es');
    await expect(revealBeside('fit')).rejects.toThrow('Storiiboard no puede mostrar ese archivo en su carpeta.');
  });

  it('ask nothing with no project open', async () => {
    projectStore.setState({ project: null });
    expect(await besideShown('fit')).toBe(false);
    await expect(revealBeside('fit')).rejects.toThrow("Storiiboard can't show that file in its folder.");
    expect(invoke).not.toHaveBeenCalled();
  });
});
