// The name check (Dec 9): red when a pull request adds a line holding a name that must never be committed. Fixtures,
// tests and comments use made-up names (CLAUDE.md, Safety); this catches a real one before it merges. Only the lines the
// pull request adds count: a removed line or one it leaves as it was never does, so an older line is no reason for red.
//
//   node scripts/addedNames.ts [base]        base defaults to origin/v2; CI passes origin/<the PR's base branch>
//
// It reads `git diff --unified=0 <base>...HEAD`. Each added line is lowercased and split into words on anything that
// isn't a letter or a digit (Unicode), and every word and every pair of adjacent words joined by one space is hashed
// (SHA-256 of its UTF-8, hex). A hash in FORBIDDEN is red. The names themselves are never in the repo, nor anything that
// spells them out: only their hashes, and the message says "a forbidden name", never which. Exits 1 when one is found
// or the diff can't be read, so a broken step is never mistaken for a clean run. Plain TypeScript Node runs as is (type
// stripping, Node 22.18 and later): no enums.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** SHA-256 of each forbidden word or pair of words, lowercase, as `candidates` gives them. */
export const FORBIDDEN: ReadonlySet<string> = new Set([
  '34db50ca8937677e116687bc6bdd99f065cf24a241f2d286ac5272b3b7aefc1e',
  'f26e0ccdc3fb23c141c519871ab14f68e962e20c5ec7578bd9f796dd416b9f78',
  '277cbf7c39e07bdb284cdccaa6bf6bacdaa4173c3f117406fa3509d6f4ce9362',
]);

export interface AddedLine {
  /** The file's path in the new tree, from the repo's root. */
  file: string;
  /** The line's number in the new file. */
  line: number;
  text: string;
}

/** A path from a `+++ ` header: git's `b/` prefix taken off, `/dev/null` (a deleted file) as none. */
function newPath(header: string): string | null {
  let path = header.slice(4).trim();
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  if (path === '/dev/null') return null;
  return path.startsWith('b/') ? path.slice(2) : path;
}

/** Every line a unified diff adds, with its file and its number in the new file. */
export function addedLines(diff: string): AddedLine[] {
  const added: AddedLine[] = [];
  let file: string | null = null;
  // Inside a hunk; outside, a file's header lines (`--- `, `+++ `) are read as headers, never as lines.
  let inHunk = false;
  let next = 0;
  for (const raw of diff.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      file = null;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      next = Number(hunk[1]);
      continue;
    }
    if (!inHunk) {
      if (line.startsWith('+++ ')) file = newPath(line);
      continue;
    }
    if (line.startsWith('+')) {
      if (file !== null) added.push({ file, line: next, text: line.slice(1) });
      next += 1;
    } else if (line.startsWith(' ')) {
      next += 1;
    }
    // `-` (removed) and `\ No newline at end of file` take no line of the new file.
  }
  return added;
}

/** A line's words, lowercased, split on anything that isn't a letter or a digit. */
export function words(text: string): string[] {
  return text
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
}

/** Each word of a line, and each pair of adjacent words joined by one space. */
export function candidates(text: string): string[] {
  const each = words(text);
  const pairs = each.slice(1).map((word, i) => [each[i], word].join(' '));
  return [...each, ...pairs];
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The added lines holding a word or pair of words whose hash is in `forbidden`. */
export function forbiddenLines(diff: string, forbidden: ReadonlySet<string>): AddedLine[] {
  return addedLines(diff).filter((added) => candidates(added.text).some((candidate) => forbidden.has(sha256(candidate))));
}

/** The message for one line: where it is, never what it holds. */
export function findingLine(found: AddedLine): string {
  return `${found.file}:${String(found.line)} adds a forbidden name.`;
}

export function main(args: string[], forbidden: ReadonlySet<string> = FORBIDDEN): number {
  const base = args[0] ?? 'origin/v2';
  let diff: string;
  try {
    diff = execFileSync(
      'git',
      ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--unified=0', '--src-prefix=a/', '--dst-prefix=b/', `${base}...HEAD`],
      { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 },
    );
  } catch (error) {
    console.error(`Can't read the changes since ${base}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const found = forbiddenLines(diff, forbidden);
  for (const line of found) console.log(findingLine(line));
  if (found.length === 0) {
    console.log(`No forbidden name in the lines added since ${base}.`);
    return 0;
  }
  console.log(`${String(found.length)} added ${found.length === 1 ? 'line holds' : 'lines hold'} a forbidden name: use a made-up one (CLAUDE.md, Safety).`);
  return 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
