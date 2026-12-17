import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Show in Finder / Show in Explorer for a file kept beside the project (Kevin, Dec 13): beside Save a copy, only for a
// file found and only when Rust says so, asked when the statuses are read (one ask for every found file, by the records' ids),
// and gone after a failed reveal with focus kept in the row. Made-up project: Harbor Lights; made-up paths only.

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('../../app/fileAccess', () => ({ isTauriApp: true, fileMode: 'desktop' }));

import { noticeStore } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { setLocale } from '../../core/i18n';
import { besideState } from '../../core/model/besideFile';
import type { Props, SbdRecord } from '../../core/model/record';
import { BesideFileParts, revealFromRow } from './BesideFile';
import { besideStatusStore, checkBeside, forgetShown } from './besideStatus';

const GB = 1024 * 1024 * 1024;
const PROJECT_PATH = 'C:/Users/robin/Films/Harbor Lights/Harbor Lights.sbd';

const beside = (id: string, props: Props = {}): SbdRecord => ({
  id,
  type: 'media',
  parentId: 'p',
  sortKey: 'a',
  props: { kind: 'file', source_name: 'Wardrobe fittings.mov', source_path: `Wardrobe/${id}.mov`, byte_size: Math.round(1.2 * GB), mime: 'video/quicktime', ...props },
  createdAt: '',
  updatedAt: '',
  trashedAt: null,
  trashedBy: null,
});

const parts = (status: { exists: boolean } | null | undefined, shown: boolean) => {
  const record = beside('fit');
  return renderToString(
    <BesideFileParts record={record} name="Wardrobe fittings.mov" state={besideState(record.props, status, false)} named={(s) => `${s}, Wardrobe fittings.mov`} shown={shown} />,
  );
};

const SHOW = /Show in (Finder|Explorer|folder)/;

beforeEach(() => {
  invoke.mockReset();
  besideStatusStore.setState({ status: {}, shown: {} });
});

afterEach(() => {
  setLocale('en');
  projectStore.setState({ project: null, records: {} });
});

describe('the beside file row’s Show in Finder (Kevin, Dec 13)', () => {
  it('is there only for a found file Rust said can be shown, beside Save a copy, with the file’s name in its label', () => {
    const html = parts({ exists: true }, true);
    expect(html).toMatch(SHOW);
    expect(html).toContain('data-file-reveal');
    expect(html).toMatch(/aria-label="Show in (Finder|Explorer|folder), Wardrobe fittings.mov"/);
    expect(html.indexOf('Save a copy')).toBeLessThan(html.search(SHOW));
    expect(parts({ exists: true }, false)).not.toMatch(SHOW);
    // Not found, not checked or still checking: no reveal, whatever was said before.
    for (const status of [{ exists: false }, null, undefined]) expect(parts(status, true)).not.toMatch(SHOW);
  });

  it('reads in Spanish', () => {
    setLocale('es');
    expect(parts({ exists: true }, true)).toMatch(/Mostrar en (Finder|el Explorador|la carpeta)/);
  });

  it('is asked of Rust when the statuses are read, in one ask for every found file and by their records’ ids alone', async () => {
    projectStore.setState({
      project: { file: { nativeHandle: 7, path: PROJECT_PATH } } as never,
      records: { here: beside('here'), gone: beside('gone'), kept: beside('kept'), also: beside('also') },
    });
    invoke.mockImplementation((cmd: string, args: { paths?: string[]; recordIds?: string[] }) => {
      if (cmd === 'beside_status') return Promise.resolve(args.paths?.map((path) => (path.includes('gone') ? { exists: false, size: null } : { exists: true, size: 1 })));
      if (cmd === 'beside_shown') return Promise.resolve(args.recordIds?.map((id) => id !== 'kept'));
      return Promise.reject(new Error(cmd));
    });
    await checkBeside();
    const asked = invoke.mock.calls.filter(([cmd]) => cmd === 'beside_shown').map(([, args]) => args as unknown);
    expect(asked).toEqual([{ handle: 7, recordIds: ['here', 'kept', 'also'] }]);
    expect(besideStatusStore.getState().shown).toEqual({ here: true, kept: false, also: true });
  });

  it('goes after a failed reveal, says so, and keeps focus in the row', async () => {
    projectStore.setState({ project: { file: { nativeHandle: 7, path: PROJECT_PATH } } as never });
    besideStatusStore.setState({ status: { fit: { exists: true, size: 1 } }, shown: { fit: true } });
    invoke.mockRejectedValue('C:\\Users\\robin\\Films\\Harbor Lights\\Wardrobe\\fit.mov is gone');
    const focus = vi.fn();
    const button = { closest: () => ({ querySelector: (selector: string) => (selector === '[data-file-save-copy]' ? { focus } : null) }) } as unknown as HTMLElement;
    revealFromRow(button, 'fit');
    await vi.waitFor(() => {
      expect(besideStatusStore.getState().shown.fit).toBe(false);
    });
    expect(invoke).toHaveBeenCalledWith('reveal_beside', { handle: 7, recordId: 'fit' });
    expect(focus).toHaveBeenCalled();
    expect(noticeStore.getState().message).toBe("Storiiboard can't show that file in its folder.");
    expect(noticeStore.getState().message).not.toContain('robin');
  });

  it('an answer older than a failed reveal is dropped', async () => {
    projectStore.setState({ project: { file: { nativeHandle: 7, path: PROJECT_PATH } } as never, records: { fit: beside('fit') } });
    let answer: (value: boolean[]) => void = () => undefined;
    invoke.mockImplementation((cmd: string) => {
      if (cmd === 'beside_status') return Promise.resolve([{ exists: true, size: 1 }]);
      return new Promise<boolean[]>((resolve) => {
        answer = resolve;
      });
    });
    const checking = checkBeside();
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('beside_shown', { handle: 7, recordIds: ['fit'] });
    });
    forgetShown('fit');
    answer([true]);
    await checking;
    expect(besideStatusStore.getState().shown.fit).toBe(false);
  });

  it('a failed reveal drops only its own row’s answer in flight; the other rows keep theirs', async () => {
    projectStore.setState({
      project: { file: { nativeHandle: 7, path: PROJECT_PATH } } as never,
      records: { fit: beside('fit'), kept: beside('kept'), also: beside('also') },
    });
    let answer: (value: boolean[]) => void = () => undefined;
    invoke.mockImplementation((cmd: string, args: { paths?: string[] }) => {
      if (cmd === 'beside_status') return Promise.resolve(args.paths?.map(() => ({ exists: true, size: 1 })));
      return new Promise<boolean[]>((resolve) => {
        answer = resolve;
      });
    });
    const checking = checkBeside();
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('beside_shown', { handle: 7, recordIds: ['fit', 'kept', 'also'] });
    });
    forgetShown('kept');
    answer([true, true, true]);
    await checking;
    expect(besideStatusStore.getState().shown).toEqual({ fit: true, kept: false, also: true });
    // The next check asks afresh, the forgotten row included.
    invoke.mockImplementation((cmd: string, args: { paths?: string[]; recordIds?: string[] }) => {
      if (cmd === 'beside_status') return Promise.resolve(args.paths?.map(() => ({ exists: true, size: 1 })));
      return Promise.resolve(args.recordIds?.map(() => true));
    });
    await checkBeside();
    expect(besideStatusStore.getState().shown).toEqual({ fit: true, kept: true, also: true });
  });
});
