import { describe, expect, it } from 'vitest';
import { checkShards, listingErrors, testIds } from './shardCheck';

// The Mac's three end-to-end shards hold exactly the whole suite (Kevin, Dec 18), read from Playwright's listings.

const spec = (file: string, title: string) => ({ title, file, tests: [{ projectName: 'webkit', status: 'skipped' }] });

describe('the Mac shards against the whole suite', () => {
  it('passes when the shards together are the whole suite, each test once', () => {
    const result = checkShards(['a', 'b', 'c', 'd'], [['a', 'b'], ['c'], ['d']]);
    expect(result).toEqual({ ok: true, counts: { whole: 4, shards: [2, 1, 1] }, problems: [] });
  });

  it('fails on a test in no shard, naming it', () => {
    const result = checkShards(['a', 'b', 'c', 'd'], [['a'], ['b'], ['d']]);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['In no shard: c']);
  });

  it('fails on a test in two shards, naming it and the shards', () => {
    const result = checkShards(['a', 'b', 'c'], [['a', 'b'], ['b'], ['c']]);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['In more than one shard (1, 2): b']);
  });

  it('fails on an empty shard', () => {
    const result = checkShards(['a', 'b'], [['a'], ['b'], []]);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['Shard 3 holds no test.']);
  });

  it('passes an empty shard with --allow-empty-shards, for a run e2e/ONLY.txt narrows to one spec', () => {
    expect(checkShards(['a'], [['a'], [], []], { allowEmptyShards: true })).toEqual({
      ok: true,
      counts: { whole: 1, shards: [1, 0, 0] },
      problems: [],
    });
    const without = checkShards(['a'], [['a'], [], []]);
    expect(without.ok).toBe(false);
    expect(without.problems).toEqual(['Shard 2 holds no test.', 'Shard 3 holds no test.']);
  });

  it('fails on an empty whole suite, even with --allow-empty-shards', () => {
    const result = checkShards([], [[], [], []], { allowEmptyShards: true });
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['The whole suite holds no test.']);
  });

  it('still fails on a test in no shard with --allow-empty-shards', () => {
    const result = checkShards(['a', 'b'], [['a'], [], []], { allowEmptyShards: true });
    expect(result.problems).toEqual(['In no shard: b']);
  });

  it('fails on a test a shard holds that the whole suite doesn’t', () => {
    const result = checkShards(['a', 'b', 'c'], [['a'], ['b'], ['c', 'x']]);
    expect(result.problems).toEqual(['In shard 3 but not in the whole suite: x']);
  });

  it('reads each test by project, file and title path, so one title in two files is two tests', () => {
    const report = {
      suites: [
        {
          title: 'player.spec.ts',
          file: 'player.spec.ts',
          specs: [spec('player.spec.ts', 'opens a project')],
          suites: [{ title: '2.7 the player', file: 'player.spec.ts', specs: [spec('player.spec.ts', 'grabs a still')] }],
        },
        { title: 'trash.spec.ts', file: 'trash.spec.ts', specs: [spec('trash.spec.ts', 'opens a project')] },
      ],
      errors: [],
    };
    const ids = testIds(report);
    expect(ids).toEqual([
      '[webkit] player.spec.ts › opens a project',
      '[webkit] player.spec.ts › 2.7 the player › grabs a still',
      '[webkit] trash.spec.ts › opens a project',
    ]);
    // The same title from the second file is missing from every shard, and is named as such.
    const result = checkShards(ids, [[ids[0] ?? ''], [ids[1] ?? ''], [ids[0] ?? '']]);
    expect(result.problems).toEqual([
      'In no shard: [webkit] trash.spec.ts › opens a project',
      'In more than one shard (1, 3): [webkit] player.spec.ts › opens a project',
    ]);
  });

  it('reads the errors of a listing whose spec didn’t load', () => {
    expect(listingErrors({ errors: [{ message: 'SyntaxError: Unexpected token\n  at e2e/broken.spec.ts:3' }] })).toEqual([
      'SyntaxError: Unexpected token',
    ]);
    expect(listingErrors({ errors: [] })).toEqual([]);
  });
});
