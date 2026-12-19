// The Mac's end-to-end shards hold exactly the whole suite (Kevin, Dec 18): the Checkpoint workflow splits the WebKit
// run across three Macs with Playwright's --shard, and this reads Playwright's own listings (--list --reporter=json) of
// the whole suite and of each shard, and fails when a test is in no shard, in two, or a shard is empty. A test is its
// file, its title path and its project, so two files' tests with one title stay two tests.
//
//   node scripts/shardCheck.ts [--allow-empty-shards] whole.json shard-1.json shard-2.json shard-3.json
//
// --allow-empty-shards is for a run narrowed by e2e/ONLY.txt: Playwright shards by whole files when nothing is
// fullyParallel, so one or two specs leave a shard with nothing to run. The whole listing still must hold a test.
//
// Prints the counts, names every test that differs, and exits 1 on any difference or a listing it can't read. Plain
// TypeScript Node runs as is (type stripping, Node 22.18 and later): no enums.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (value: Json | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: Json | undefined): JsonObject[] => (Array.isArray(value) ? value.filter(isObject) : []);
const text = (value: Json | undefined): string => (typeof value === 'string' ? value : '');

/** Every test in a Playwright JSON listing, as `[project] file › titles`, in the order listed. */
export function testIds(report: JsonObject): string[] {
  const out: string[] = [];
  const walk = (suite: JsonObject, titles: string[]) => {
    for (const spec of list(suite.specs)) {
      for (const test of list(spec.tests)) {
        out.push(`[${text(test.projectName)}] ${text(spec.file)} › ${[...titles, text(spec.title)].join(' › ')}`);
      }
    }
    // A file's own suite is titled with its name, which the spec's file already gives.
    for (const child of list(suite.suites)) walk(child, child.file !== undefined && text(child.title) === text(child.file) ? titles : [...titles, text(child.title)]);
  };
  for (const suite of list(report.suites)) walk(suite, []);
  return out;
}

/** Errors the listing itself reported (a spec that threw as it loaded): its tests can't be counted. */
export const listingErrors = (report: JsonObject): string[] => list(report.errors).map((error) => text(error.message).split('\n')[0]?.trim() || 'an error');

export interface ShardCheck {
  ok: boolean;
  counts: { whole: number; shards: number[] };
  problems: string[];
}

/** Compares the whole suite's tests with the shards': the union is the whole, no test twice, no shard empty. */
export function checkShards(
  whole: readonly string[],
  shards: readonly (readonly string[])[],
  { allowEmptyShards = false }: { allowEmptyShards?: boolean } = {},
): ShardCheck {
  const problems: string[] = [];
  if (whole.length === 0) problems.push('The whole suite holds no test.');
  const wholeSet = new Set(whole);
  for (const id of whole.filter((id, at) => whole.indexOf(id) !== at)) problems.push(`Listed twice in the whole suite: ${id}`);
  const where = new Map<string, number[]>();
  shards.forEach((ids, at) => {
    if (ids.length === 0 && !allowEmptyShards) problems.push(`Shard ${String(at + 1)} holds no test.`);
    for (const id of ids) where.set(id, [...(where.get(id) ?? []), at + 1]);
  });
  for (const id of whole) if (!where.has(id)) problems.push(`In no shard: ${id}`);
  for (const [id, found] of where) {
    if (found.length > 1) problems.push(`In more than one shard (${found.join(', ')}): ${id}`);
    if (!wholeSet.has(id)) problems.push(`In shard ${found.join(', ')} but not in the whole suite: ${id}`);
  }
  return { ok: problems.length === 0, counts: { whole: whole.length, shards: shards.map((ids) => ids.length) }, problems };
}

function main(argv: readonly string[]): number {
  const allowEmptyShards = argv.includes('--allow-empty-shards');
  const args = argv.filter((arg) => arg !== '--allow-empty-shards');
  if (args.length < 2) {
    console.error('Usage: node scripts/shardCheck.ts [--allow-empty-shards] whole.json shard-1.json [shard-2.json …]');
    return 1;
  }
  const listings: string[][] = [];
  let unreadable = false;
  for (const path of args) {
    try {
      const report = JSON.parse(readFileSync(path, 'utf8')) as Json;
      if (!isObject(report)) throw new Error('not a Playwright listing');
      const errors = listingErrors(report);
      for (const error of errors) console.error(`${path}: ${error}`);
      if (errors.length > 0) unreadable = true;
      listings.push(testIds(report));
    } catch (error) {
      console.error(`Can't read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }
  const [whole = [], ...shards] = listings;
  const result = checkShards(whole, shards, { allowEmptyShards });
  console.log(`The whole suite: ${String(result.counts.whole)} tests.`);
  result.counts.shards.forEach((count, at) => {
    console.log(`Shard ${String(at + 1)}/${String(shards.length)}: ${String(count)} tests.`);
  });
  console.log(`The shards together: ${String(result.counts.shards.reduce((sum, count) => sum + count, 0))} tests.`);
  for (const problem of result.problems) console.log(problem);
  if (result.ok && !unreadable) console.log('The shards hold exactly the whole suite.');
  return result.ok && !unreadable ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
