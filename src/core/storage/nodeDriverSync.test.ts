import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nodeDriver, setSyncForTests, SYNC_BY_DEFAULT } from './nodeDriver';
import { makeTestFolder, type TestFolder } from './testFolder';

// The unit suite's switch (Kevin, Dec 18; src/core/storage/testNoSync.ts): the Node driver skips its per-commit sync
// here, syncs again when a test about the disk asks, and the switch refuses to work outside Vitest.

let folder: TestFolder;

beforeEach(() => {
  folder = makeTestFolder();
});

afterEach(() => {
  // The environment first: a stubbed test that failed leaves VITEST empty, and the setter would then throw here,
  // burying that test's own error and leaving its folder behind.
  vi.unstubAllEnvs();
  // As the setup file leaves it, for the next test.
  setSyncForTests(false);
  folder.remove();
});

describe('the unit suite’s sync switch', () => {
  it('starts from syncing every commit, the setting every caller outside the unit suite keeps', () => {
    expect(SYNC_BY_DEFAULT).toBe(true);
  });

  it('syncs every commit on a fresh copy of the driver no setter has touched (synchronous = FULL)', async () => {
    // The setup file switched off only the copy it loaded; a fresh import starts from the module's own default.
    vi.resetModules();
    vi.doUnmock('./nodeDriver');
    const fresh = await import('./nodeDriver');
    const file = await fresh.nodeDriver.create(folder.path('Harbor Lights.sbd'));
    expect(await file.query('PRAGMA synchronous')).toEqual([{ synchronous: 2 }]);
    expect(await file.query('PRAGMA fullfsync')).toEqual([{ fullfsync: 1 }]);
    await file.close();
  });

  it('leaves a fresh connection unsynced in the suite (synchronous = OFF)', async () => {
    const file = await nodeDriver.create(folder.path('Harbor Lights.sbd'));
    expect(await file.query('PRAGMA synchronous')).toEqual([{ synchronous: 0 }]);
    await file.close();
  });

  it('syncs every commit again once a test turns it back on (synchronous = FULL)', async () => {
    setSyncForTests(true);
    const file = await nodeDriver.create(folder.path('Harbor Lights.sbd'));
    expect(await file.query('PRAGMA synchronous')).toEqual([{ synchronous: 2 }]);
    expect(await file.query('PRAGMA fullfsync')).toEqual([{ fullfsync: 1 }]);
    await file.close();
  });

  it('applies to connections opened after the switch, not to one already open', async () => {
    const path = folder.path('Harbor Lights.sbd');
    const made = await nodeDriver.create(path);
    setSyncForTests(true);
    expect(await made.query('PRAGMA synchronous')).toEqual([{ synchronous: 0 }]);
    await made.close();
    const reopened = await nodeDriver.open(path);
    expect(await reopened.query('PRAGMA synchronous')).toEqual([{ synchronous: 2 }]);
    await reopened.close();
  });

  it('throws outside Vitest and changes nothing', async () => {
    vi.stubEnv('VITEST', '');
    expect(() => {
      setSyncForTests(false);
    }).toThrow('setSyncForTests runs only under Vitest.');
    expect(() => {
      setSyncForTests(true);
    }).toThrow('setSyncForTests runs only under Vitest.');
    vi.unstubAllEnvs();
    const file = await nodeDriver.create(folder.path('Harbor Lights.sbd'));
    expect(await file.query('PRAGMA synchronous')).toEqual([{ synchronous: 0 }]);
    await file.close();
  });
});
