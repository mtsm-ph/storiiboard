import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { tauriAppData } from './appData';
import { packRawTx, tauriDriver } from './tauriDriver';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset();
});

// Playwright can't drive the Mac app, so this checks the one thing the Rust tests can't: that each call reaches its
// command with the argument names Tauri maps onto the Rust parameters (camelCase here, snake_case there).
describe('the desktop driver', () => {
  it('sends each call to its Rust command', async () => {
    invokeMock.mockImplementation((command: string) =>
      Promise.resolve(command === 'sbd_open' ? 7 : command === 'sbd_query' ? [{ lens: 35 }] : null),
    );
    const file = await tauriDriver.open('/Projects/Bey.sbd');
    await file.tx([{ sql: 'INSERT INTO t VALUES (?)', params: [1] }, { sql: 'DELETE FROM t' }]);
    expect(await file.query('SELECT lens FROM shots', ['1A'])).toEqual([{ lens: 35 }]);
    await file.backup('scheduled', 'Bey 2026-11-02 14-05.sbd');
    await file.listBackups();
    await file.deleteBackup('Bey 2026-11-02 14-05.sbd');
    await file.close();
    await tauriAppData.write('recent.json', '[]');

    expect(invokeMock.mock.calls).toEqual([
      ['sbd_open', { path: '/Projects/Bey.sbd' }],
      [
        'sbd_tx',
        {
          handle: 7,
          statements: [
            { sql: 'INSERT INTO t VALUES (?)', params: [1] },
            { sql: 'DELETE FROM t', params: [] },
          ],
        },
      ],
      ['sbd_query', { handle: 7, sql: 'SELECT lens FROM shots', params: ['1A'] }],
      ['sbd_backup', { handle: 7, kind: 'scheduled', fileName: 'Bey 2026-11-02 14-05.sbd' }],
      ['sbd_backups', { handle: 7 }],
      ['sbd_delete_backup', { handle: 7, fileName: 'Bey 2026-11-02 14-05.sbd' }],
      ['sbd_close', { handle: 7 }],
      ['app_data_write', { name: 'recent.json', contents: '[]' }],
    ]);
  });

  // Pictures go over as raw bytes, not a JSON array of numbers four times their size (decided Nov 2).
  // The one complete copy: Rust has no local clock, so the list takes the page's as a stamp, only when given.
  it('asks for the backups with the page’s clock as a local stamp', async () => {
    invokeMock.mockImplementation((command: string) => Promise.resolve(command === 'sbd_open' ? 7 : []));
    const file = await tauriDriver.open('/Projects/Harbor Lights.sbd');
    await file.listBackups(new Date(2026, 11, 18, 9, 5, 40));
    expect(invokeMock.mock.calls[1]).toEqual(['sbd_backups', { handle: 7, now: '2026-12-18 09-05' }]);
  });

  it('sends a transaction with bytes in it as one raw body, and reads bytes back', async () => {
    invokeMock.mockImplementation((command: string) =>
      Promise.resolve(command === 'sbd_open' ? 7 : command === 'sbd_read_blob' ? new Uint8Array([9, 8]).buffer : null),
    );
    const file = await tauriDriver.open('/Projects/Bey.sbd');
    const image = new Uint8Array([0, 255, 10, 13]);
    await file.tx([{ sql: 'INSERT INTO media_files (sha256, bytes) VALUES (?, ?)', params: ['ab', image] }]);
    expect(await file.readBlob('SELECT bytes FROM media_files WHERE sha256 = ?', ['ab'])).toEqual(new Uint8Array([9, 8]));

    const [command, body] = invokeMock.mock.calls[1] ?? [];
    expect(command).toBe('sbd_tx_raw');
    expect(body).toEqual(packRawTx(7, [{ sql: 'INSERT INTO media_files (sha256, bytes) VALUES (?, ?)', params: ['ab', image] }]));
    expect(invokeMock.mock.calls[2]).toEqual(['sbd_read_blob', { handle: 7, sql: 'SELECT bytes FROM media_files WHERE sha256 = ?', params: ['ab'] }]);
  });

  it('packs a raw body as the Rust side reads it: header length, JSON header, then the bytes', () => {
    const body = packRawTx(3, [
      { sql: 'A', params: [new Uint8Array([1, 2, 3]), 'x'] },
      { sql: 'B', params: [new Uint8Array([4, 5])] },
    ]);
    const length = new DataView(body.buffer).getUint32(0);
    const header: unknown = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + length)));
    expect(header).toEqual({
      handle: 3,
      statements: [
        { sql: 'A', params: [{ $blob: [0, 3] }, 'x'] },
        { sql: 'B', params: [{ $blob: [3, 2] }] },
      ],
    });
    expect([...body.subarray(4 + length)]).toEqual([1, 2, 3, 4, 5]);
  });

  it("turns the Rust side's error message into an Error", async () => {
    invokeMock.mockRejectedValueOnce('A file already exists at that path.');
    const failure = tauriDriver.create('/Projects/Bey.sbd');
    await expect(failure).rejects.toBeInstanceOf(Error);
    invokeMock.mockRejectedValueOnce('A file already exists at that path.');
    await expect(tauriDriver.create('/Projects/Bey.sbd')).rejects.toThrow('A file already exists at that path.');
  });
});

// A new project that is whole or not there (Kevin, Dec 8): created staged, filled, then finished, or abandoned with the
// fill's own error said.
describe('the desktop driver’s whole-or-none create', () => {
  const answer = (failing: string[] = []) =>
    invokeMock.mockImplementation((command: string) => {
      if (failing.includes(command)) return Promise.reject(new Error(`${command} failed`));
      if (command === 'sbd_create_staged') return Promise.resolve({ handle: 9, path: '/Projects/.Bey.sbd.partial-00ff' });
      if (command === 'sbd_finish_staged') return Promise.resolve({ stagedLeft: false });
      return Promise.resolve(null);
    });

  it('creates staged, fills the staged file, then finishes it, and resolves to what the fill did', async () => {
    answer();
    const made = await tauriDriver.createWhole('/Projects/Bey.sbd', async (file) => {
      expect(file.path).toBe('/Projects/.Bey.sbd.partial-00ff');
      await file.tx([{ sql: 'DELETE FROM t' }]);
      return 'filled';
    });
    expect(made).toBe('filled');
    expect(invokeMock.mock.calls).toEqual([
      ['sbd_create_staged', { path: '/Projects/Bey.sbd' }],
      ['sbd_tx', { handle: 9, statements: [{ sql: 'DELETE FROM t', params: [] }] }],
      ['sbd_finish_staged', { handle: 9 }],
    ]);
  });

  it('abandons that handle when the fill fails, and throws the fill’s own error, even when the abandon fails too', async () => {
    for (const failing of [[], ['sbd_abandon_staged']]) {
      invokeMock.mockReset();
      answer(failing);
      const refused = new Error('database or disk is full');
      await expect(tauriDriver.createWhole('/Projects/Bey.sbd', () => Promise.reject(refused))).rejects.toBe(refused);
      expect(invokeMock.mock.calls).toEqual([
        ['sbd_create_staged', { path: '/Projects/Bey.sbd' }],
        ['sbd_abandon_staged', { handle: 9 }],
      ]);
    }
  });

  it('says a refused finish as Rust words it, and never abandons after it', async () => {
    answer(['sbd_finish_staged']);
    await expect(tauriDriver.createWhole('/Projects/Bey.sbd', () => Promise.resolve())).rejects.toThrow('sbd_finish_staged failed');
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual(['sbd_create_staged', 'sbd_finish_staged']);
  });
});
