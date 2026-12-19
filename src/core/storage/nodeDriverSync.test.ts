import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { makeTestFolder, type TestFolder } from './testFolder';

// The unit suite's switch (Kevin, Dec 18; src/core/storage/testNoSync.ts): the Node driver skips its per-commit sync
// here, syncs again when a test about the disk asks, and the switch refuses to work outside Vitest.

let folder: TestFolder;

beforeEach(() => {
  folder = makeTestFolder();
});

afterEach(() => {
  // As the setup file leaves it, for the next test.
  setSyncForTests(false);
  vi.unstubAllEnvs();
  folder.remove();
});

describe('the unit suite’s sync switch', () => {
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
