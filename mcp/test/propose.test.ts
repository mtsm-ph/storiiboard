import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_TOOLS } from '../../src/core/model/assistantTools';
import type { SbdRecord } from '../../src/core/model/record';
import { readSuggestion, reviewSuggestion, scopeRowFor } from '../../src/core/model/suggestion';
import { apply, type Change } from '../../src/core/ops/ops';
import { bringInChangeFile } from '../../src/core/ops/suggestions';
import type { StoredBound } from '../../src/core/model/suggestionScope';
import { MAX_CHANGE_FILE_BYTES, MAX_SUGGESTION_BYTES, MAX_SUGGESTIONS, readChangeFile } from '../../src/core/storage/changeFile';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { openProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { buildChangeFile, nameText } from '../src/changeFile';
import { checkRoom, FolderRefused, MARKER_FORMAT, MARKER_NAME, MAX_FOLDER_BYTES, suggestionsFolder } from '../src/changeFolder';
import { readProject, type ProjectData } from '../src/project';
import {
  checkedChangeFile,
  RESERVE_NAME,
  reserveWrittenSize,
  reserveWrittenSizeUncached,
  suggestCallSheetNotes,
  suggestGearForDay,
  suggestNewShots,
  suggestReorder,
  suggestShotChanges,
  suggestTrash,
  SUGGESTION_TOO_LARGE,
  SUGGESTION_TOO_LARGE_GEAR,
  TOO_LARGE,
  waitingAtReserve,
  type Proposal,
} from '../src/propose';
import { writeProposal } from '../src/write';
import { CONTACTS, IDS, writeHarborLights } from './fixture';

// The propose tools over stdio (7.6), driven by the SDK's own client named as Claude Desktop names itself, against
// "Harbor Lights" (made-up people: Robin Vale, Sam Ortiz) with a note in scene 12. The server's first and only write:
// each call one new change file in the project's own Suggestions folder, which 7.1's reader accepts byte for byte and
// whose suggestions 7.0's reader reads unflagged; a refused value writing nothing at all; the folder made with its
// marker and nothing else; another project's folder refused; and nothing else beside the project ever changed.

// Round 8: a file can be made one the room check can't read (its name in UNREADABLE), as a volume or a permission might;
// every other open is the real one.
const { UNREADABLE } = vi.hoisted(() => ({ UNREADABLE: new Set<string>() }));
// Round 9: cleared after every test, so a test that fails part way leaves no file unreadable for the next.
afterEach(() => {
  UNREADABLE.clear();
});
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      if (UNREADABLE.has(basename(String(args[0])))) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return fs.openSync(...args);
    },
  };
});

const mcp = join(import.meta.dirname, '..');
const out = join(mcp, '..', 'test-results', '7.6', 'dist-test');
const server = join(out, 'server.js');
const fromMcp = pathToFileURL(join(import.meta.dirname, 'fromMcp.mjs')).href;
const base = makeTestFolder();
const original = base.path('Harbor Lights.sbd');
const NOTE = '30000000-0000-4000-8000-000000000001';
const CLIENT = 'Claude Desktop';
const SUGGESTIONS = 'Harbor Lights Suggestions';

const folders: ReturnType<typeof makeTestFolder>[] = [];

/** A fresh copy of the fixture in a folder of its own: the project and that folder. */
function freshProject(): { dir: string; path: string } {
  const folder = makeTestFolder();
  folders.push(folder);
  const path = folder.path('Harbor Lights.sbd');
  copyFileSync(original, path);
  return { dir: folder.dir, path };
}

async function connect(path: string, name = CLIENT): Promise<Client> {
  const c = new Client({ name, version: '1.0.0' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', fromMcp, server, path], stderr: 'ignore' }));
  return c;
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = await c.callTool({ name, arguments: args });
  const content = result.content as { type: string; text?: string }[];
  return { text: content.map((part) => part.text ?? '').join(''), isError: result.isError === true };
}

/** What a folder holds: every name, its size and its last change. */
function listing(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .map((name) => {
      const stat = statSync(join(dir, name));
      return `${name}|${stat.isDirectory() ? 'dir' : String(stat.size)}|${stat.isDirectory() ? '' : String(stat.mtimeMs)}`;
    });
}

/** Every propose tool, called as an assistant would call it on the fixture. */
const PROPOSE_CALLS: { name: string; arguments: Record<string, unknown>; count: number }[] = [
  { name: 'suggest_shot_changes', arguments: { changes: [{ frame: '12B', fields: { size: 'MCU', lens_mm: 85, t_stop: 4, action: 'Her hands, closer.' } }], note: 'Tighter for the count.' }, count: 1 },
  { name: 'suggest_new_shots', arguments: { scene: '12', after: '12A', frames: [{ size: 'INSERT', action: 'The till drawer.' }, { size: 'CU', location: 'Pier 9' }] }, count: 2 },
  { name: 'suggest_new_shots', arguments: { new_scene: { name: 'Pier at night', int_ext: 'EXT', day_night: 'NIGHT', location: 'Pier 9' }, frames: [{ size: 'WS' }, { size: 'MS' }] }, count: 3 },
  { name: 'suggest_reorder', arguments: { moves: [{ frame: '12B', after: 'start' }, { scene: '12', note: 1, after: '12B' }] }, count: 2 },
  { name: 'suggest_gear_for_day', arguments: { day: '2026-11-18', add: ['Boom kit Sennheiser'], remove: ['SkyPanel S60'] }, count: 1 },
  {
    name: 'suggest_call_sheet_notes',
    arguments: { day: '1', notes: 'Breakfast from 05:00.', call_time: '05:30', department_calls: { sound: '06:30' }, person_times: { 'Sam Ortiz': { hmu_ready: '05:45' } } },
    count: 2,
  },
  { name: 'suggest_trash', arguments: { items: [{ frame: '12B' }, { scene: '12', note: 1 }] }, count: 2 },
  // 7.7: one update a list that gains a line.
  { name: 'suggest_breakdown', arguments: { scenes: [{ scene: '12', props: ['Brass lantern', 'Ticket stub'], vfx: ['Sky replacement'] }] }, count: 2 },
];

beforeAll(async () => {
  mkdirSync(out, { recursive: true });
  const built = spawnSync(process.execPath, [join(mcp, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vite.config.ts', '--outDir', out, '--emptyOutDir'], {
    cwd: mcp,
    encoding: 'utf8',
  });
  expect(built.status, built.stderr).toBe(0);
  await writeHarborLights(original);
  // A note at the start of scene 12, for the reorder and the trash.
  const project = await openProject(original, { driver: nodeDriver, backups: false });
  await apply(project.file, [{ kind: 'create', record: { id: NOTE, type: 'note', parentId: IDS.scene12, sortKey: 'a0000', props: { text: 'Mara hums.' } } }]);
  await project.close();
}, 120_000);

afterAll(() => {
  for (const folder of folders) folder.remove();
  base.remove();
});

/** The change files in a project's Suggestions folder, by name. */
const changeFiles = (dir: string, folder = SUGGESTIONS): string[] => (existsSync(join(dir, folder)) ? readdirSync(join(dir, folder)).filter((n) => n.endsWith('.sbdchanges')).sort() : []);

describe('the propose tools over stdio (7.6)', () => {
  it('lists every tool of the one list, the read and check tools read-only, the propose tools writing; docs/MCP.md has each', async () => {
    const { path } = freshProject();
    const c = await connect(path);
    try {
      const { tools } = await c.listTools();
      expect(tools.map((t) => t.name)).toEqual(ASSISTANT_TOOLS.map((t) => t.name));
      for (const tool of tools) {
        const kind = ASSISTANT_TOOLS.find((t) => t.name === tool.name)?.kind;
        expect(tool.annotations?.readOnlyHint, tool.name).toBe(kind !== 'propose');
        expect(tool.annotations?.destructiveHint, tool.name).toBe(false);
        expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
      }
    } finally {
      await c.close();
    }
    const docs = readFileSync(join(mcp, '..', 'docs', 'MCP.md'), 'utf8');
    for (const tool of ASSISTANT_TOOLS) expect(docs, tool.name).toContain(`### ${tool.name}\n`);
  });

  it('writes one change file per call that 7.1’s reader accepts and whose suggestions 7.0’s reader reads unflagged', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const c = await connect(path);
    try {
      const ids = new Set<string>();
      for (const { name, arguments: args, count } of PROPOSE_CALLS) {
        const before = changeFiles(dir);
        const answer = await call(c, name, args);
        expect(answer.isError, `${name} ${answer.text}`).toBe(false);
        const after = changeFiles(dir);
        const added = after.filter((n) => !before.includes(n));
        expect(added, name).toHaveLength(1);
        const fileName = added[0] ?? '';
        expect(fileName, name).toMatch(/^\d{4}-\d\d-\d\d \d\d-\d\d-\d\dZ Claude Desktop [0-9a-f]{8}\.sbdchanges$/);
        const bytes = readFileSync(join(dir, SUGGESTIONS, fileName));
        const json = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
        expect(json).toMatchObject({ format: 'storiiboard.changes', version: 1, project_id: data.projectId, project_name: 'Harbor Lights', created_by: 'mcp', people: [{ id: 'a', name: CLIENT, role: 'assistant' }] });
        const read = readChangeFile(new Uint8Array(bytes), data.projectId);
        if (!read.ok) throw new Error(`${name}: refused ${read.refusal.kind}`);
        expect(read.file.suggestions, name).toHaveLength(count);
        expect(fileName.slice(-19, -11), name).toBe(read.file.id.slice(0, 8));
        ids.add(read.file.id);
        // As the app will hold them: each read by 7.0 against the project, beside the others of its file.
        const records: Record<string, SbdRecord> = { ...data.records };
        for (const s of read.file.suggestions) {
          records[s.id] = { id: s.id, type: 'suggestion', parentId: data.projectId, sortKey: 'z', props: s.props, trashedAt: null, trashedBy: null, createdAt: '2026-11-21T10:00:00.000Z', updatedAt: '2026-11-21T10:00:00.000Z' };
        }
        for (const s of read.file.suggestions) {
          const record = records[s.id] as SbdRecord;
          expect(readSuggestion(record).unknown, name).toEqual([]);
          expect(readSuggestion(record).source, name).toBe('mcp');
          const review = reviewSuggestion(records, data.projectId, s.id, data.slate);
          const flags = (review?.flags ?? []).filter((f) => f.kind !== 'waiting' && f.kind !== 'waiting_after');
          expect(flags, `${name} ${JSON.stringify(review?.flags)}`).toEqual([]);
          if (!review?.flags.some((f) => f.kind === 'waiting' || f.kind === 'waiting_after')) expect(review?.canApply, name).toBe(true);
        }
        // What it says back names the change file by its id and the folder by its name, never the file's name or path, and
        // what each suggestion would do; no contact detail.
        const said = JSON.parse(answer.text) as { written: Record<string, unknown> };
        expect(said.written).toEqual({ folder: SUGGESTIONS, folder_made: expect.any(Boolean) as unknown, change_file_id: read.file.id, suggestions: count });
        expect(answer.text, name).not.toContain(fileName);
        expect(answer.text, name).not.toContain(dir);
        for (const value of Object.values(CONTACTS).map(String)) expect(answer.text, name).not.toContain(value);
      }
      expect(ids.size).toBe(PROPOSE_CALLS.length);
    } finally {
      await c.close();
    }
  });

  it('refuses a value it can’t suggest in words, and writes nothing anywhere', async () => {
    const { dir, path } = freshProject();
    const bytes = readFileSync(path);
    const beside = listing(dir);
    const c = await connect(path);
    try {
      // Outside the assistant's scope: a frame's number is the project's own rule.
      const outside = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { number: '12Z' } }] });
      expect(outside.isError).toBe(true);
      expect(outside.text).toMatch(/^Nothing was written\. SC 12 · 12B: /);
      // A phone number typed into a frame's action.
      const phone = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: 'Call the pier on 555 867 5309 first.' } }] });
      expect(phone).toEqual({ isError: true, text: 'Nothing was written. SC 12 · 12B: action holds what reads as a phone number, an email, an address, coordinates or a map link. Contact details are never suggested: leave them out.' });
      // An email in a note: refused by the free-text rule, which reads the note alone (stored or not makes no difference).
      const stored = await call(c, 'suggest_trash', { items: [{ frame: '12B' }], note: `Robin says so (${CONTACTS.robinEmail}).` });
      expect(stored.isError).toBe(true);
      expect(stored.text).toContain('the note holds what reads as');
      // A focal length outside the lens picked for 12A (a Cooke S4 32 prime).
      const lens = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12A', fields: { lens_mm: 50 } }] });
      expect(lens.isError).toBe(true);
      expect(lens.text).toMatch(/^Nothing was written\. SC 12 · 12A: .*lens/i);
      // A size the board doesn't know, in a new frame.
      const size = await call(c, 'suggest_new_shots', { scene: '12', frames: [{ size: 'HUGE' }] });
      expect(size.isError).toBe(true);
      expect(size.text).toMatch(/^Nothing was written\./);
      // A frame, a day and gear that aren't there.
      expect((await call(c, 'suggest_trash', { items: [{ frame: '99Z' }] })).text).toBe('There\'s no frame numbered "99Z". list_shots lists them.');
      expect((await call(c, 'suggest_gear_for_day', { day: '7', add: ['Boom kit Sennheiser'] })).text).toBe('There\'s no shoot day "7". The days are 1 (2026-11-18).');
      expect((await call(c, 'suggest_gear_for_day', { day: '1', add: ['Fog machine'] })).text).toBe("There's no gear item of that name in the catalogue. list_gear lists it.");
      // Already as suggested is no refusal since round 4: written like any other (the round-4 tests).
      // A wrong argument, in our words.
      expect(await call(c, 'suggest_trash', { items: 'all' })).toEqual({ isError: true, text: 'suggest_trash: items is a list of { frame: "12A" }, { scene: "12" } or { scene: "12", note: 1 }, at most 200.' });
    } finally {
      await c.close();
    }
    expect(existsSync(join(dir, SUGGESTIONS))).toBe(false);
    expect(listing(dir)).toEqual(beside);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });

  it('makes the folder with its marker when it is missing, and changes nothing else beside the project', async () => {
    const { dir, path } = freshProject();
    const bytes = readFileSync(path);
    const beside = listing(dir);
    expect(beside.map((l) => l.split('|')[0])).toEqual(['Harbor Lights.sbd']);
    const data = await readProject(path);
    const c = await connect(path);
    try {
      expect((await call(c, 'suggest_trash', { items: [{ frame: '12B' }] })).isError).toBe(false);
    } finally {
      await c.close();
    }
    // Beside the project: the project as it was, and the one folder.
    expect(listing(dir).filter((l) => !l.startsWith(`${SUGGESTIONS}|`))).toEqual(beside);
    expect(readdirSync(dir).sort()).toEqual(['Harbor Lights.sbd', SUGGESTIONS].sort());
    expect(readFileSync(path).equals(bytes)).toBe(true);
    // In the folder: its marker, as 7.1 reads it, and the one change file; no temporary file.
    const inside = readdirSync(join(dir, SUGGESTIONS)).sort();
    expect(inside).toHaveLength(2);
    expect(inside.filter((n) => n !== MARKER_NAME)[0]).toMatch(/\.sbdchanges$/);
    expect(JSON.parse(readFileSync(join(dir, SUGGESTIONS, MARKER_NAME), 'utf8'))).toEqual({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' });
  });

  it('writes two files with two ids for two calls, and never repeats a name', async () => {
    const { dir, path } = freshProject();
    const c = await connect(path);
    try {
      for (let i = 0; i < 6; i += 1) expect((await call(c, 'suggest_trash', { items: [{ frame: '12B' }] })).isError).toBe(false);
    } finally {
      await c.close();
    }
    const names = changeFiles(dir);
    expect(names).toHaveLength(6);
    const ids = names.map((n) => (JSON.parse(readFileSync(join(dir, SUGGESTIONS, n), 'utf8')) as { id: string }).id);
    expect(new Set(ids).size).toBe(6);
    expect(new Set(names.map((n) => n.slice(-19, -11))).size).toBe(6);
  });

  it('refuses a folder of the project’s name that is another project’s, writing nothing', async () => {
    const { dir, path } = freshProject();
    mkdirSync(join(dir, SUGGESTIONS));
    const marker = JSON.stringify({ format: MARKER_FORMAT, project_id: '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f', project_name: 'Saltmarsh' });
    writeFileSync(join(dir, SUGGESTIONS, MARKER_NAME), marker);
    const before = listing(join(dir, SUGGESTIONS));
    const c = await connect(path);
    try {
      expect(await call(c, 'suggest_trash', { items: [{ frame: '12B' }] })).toEqual({
        isError: true,
        text: `The folder “${SUGGESTIONS}” beside the project is for another project, Saltmarsh: nothing was written.`,
      });
    } finally {
      await c.close();
    }
    expect(listing(join(dir, SUGGESTIONS))).toEqual(before);
  });

  it('refuses a file where the folder would be', async () => {
    const { dir, path } = freshProject();
    writeFileSync(join(dir, SUGGESTIONS), 'not a folder');
    const c = await connect(path);
    try {
      const answer = await call(c, 'suggest_trash', { items: [{ frame: '12B' }] });
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('nothing was written');
    } finally {
      await c.close();
    }
    expect(readFileSync(join(dir, SUGGESTIONS), 'utf8')).toBe('not a folder');
  });

  it('writes into a renamed project’s folder found by its marker, never making a second one', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const old = 'Harbor Nights Suggestions';
    mkdirSync(join(dir, old));
    writeFileSync(join(dir, old, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Nights' }));
    const c = await connect(path);
    try {
      const answer = await call(c, 'suggest_trash', { items: [{ frame: '12B' }] });
      expect(answer.isError, answer.text).toBe(false);
      expect(answer.text).toContain('asks to rename it');
    } finally {
      await c.close();
    }
    expect(existsSync(join(dir, SUGGESTIONS))).toBe(false);
    expect(changeFiles(dir, old)).toHaveLength(1);
  });

  it('runs the checks over stdio, with no contact detail in what it says', async () => {
    const { path } = freshProject();
    const c = await connect(path);
    try {
      const answer = await call(c, 'run_checks', {});
      expect(answer.isError, answer.text).toBe(false);
      const checks = JSON.parse(answer.text) as { findings: unknown[]; skipped: unknown[] };
      expect(Array.isArray(checks.findings)).toBe(true);
      expect(Array.isArray(checks.skipped)).toBe(true);
      for (const value of Object.values(CONTACTS).map(String)) expect(answer.text).not.toContain(value);
    } finally {
      await c.close();
    }
  });
});

// Round 2 (both reviews): no contact oracle, the bounds first, names two records share refused, the folder the app's.

/** A fresh copy of the fixture with `changes` applied as the app applies them. */
async function changedProject(changes: Change[]): Promise<{ dir: string; path: string }> {
  const fresh = freshProject();
  const project = await openProject(fresh.path, { driver: nodeDriver, backups: false });
  await apply(project.file, changes);
  await project.close();
  return fresh;
}

/** An answer with its ids made alike: two calls' answers differ by nothing else. */
const alike = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID');

/** The one change file a call wrote, as JSON text. */
const writtenText = (dir: string, before: readonly string[]): string => {
  const added = changeFiles(dir).filter((n) => !before.includes(n));
  expect(added).toHaveLength(1);
  return readFileSync(join(dir, SUGGESTIONS, added[0] ?? ''), 'utf8');
};

describe('the propose tools, round 2', () => {
  it('answers alike whether or not a value the assistant gave is one the project stores', async () => {
    const { dir, path } = freshProject();
    const c = await connect(path);
    try {
      // The review's probe: 41.8826 is the pier's stored latitude to 4 places; 41.8828 and 41.8824 are no one's.
      const stored = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { k1: '41.8825', k2: '41.8826' } }] });
      const unstored = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { k1: '41.8825', k2: '41.8828' } }] });
      const neither = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { k1: '41.8824', k2: '41.8828' } }] });
      expect(stored.isError).toBe(true);
      expect(stored).toEqual(unstored);
      expect(stored).toEqual(neither);
      expect(stored.text).toMatch(/^Nothing was written\. SC 12 · 12B: /);
      expect(existsSync(join(dir, SUGGESTIONS))).toBe(false);
    } finally {
      await c.close();
    }
  });

  it('writes exactly what was sent and answers alike, stored value or not, at every bound (round 3)', async () => {
    const { dir, path } = freshProject();
    const c = await connect(path);
    try {
      // Real fields reach the contact path. Each case twice, a stored value and one no record holds, of the same
      // length (a stored address, a stored latitude to 4 places, a stored phone's 7 digits): the same answer and a file
      // of the same length, holding exactly what was sent. (The folder made first, so both answers find it there.)
      expect((await call(c, 'suggest_trash', { items: [{ frame: '12B' }] })).isError).toBe(false);
      const pairs: [string, string][] = [
        [CONTACTS.address, '1300 Ocean Avenue, Bayport'],
        ['41.8826', '41.8828'],
        ['5550123', '5550124'],
      ];
      const pad = (filler: string, value: string, length: number) => filler.repeat(length - value.length) + value;
      /** The calls, by what each holds: at each bound, and padded with ﬀ, which NFKC makes two characters. */
      const cases = (value: string): { name: string; arguments: Record<string, unknown> }[] => [
        { name: 'suggest_shot_changes', arguments: { changes: [{ frame: '12B', fields: { title: `Outside ${value}`, action: `She walks to ${value}.` } }], note: `Gate at ${value}.` } },
        { name: 'suggest_trash', arguments: { items: [{ frame: '12B' }], note: pad('n', value, 2000) } },
        { name: 'suggest_shot_changes', arguments: { changes: [{ frame: '12B', fields: { action: pad('x', value, 10_000) } }] } },
        { name: 'suggest_shot_changes', arguments: { changes: [{ frame: '12B', fields: { action: pad('ﬀ', value, 10_000) } }] } },
        { name: 'suggest_shot_changes', arguments: { changes: Array.from({ length: 25 }, () => ({ frame: '12B', fields: { action: pad('x', value, 10_000) } })) } },
      ];
      for (const [storedValue, unstoredValue] of pairs) {
        const one = cases(storedValue);
        const other = cases(unstoredValue);
        for (const [i, call1] of one.entries()) {
          const call2 = other[i];
          if (!call2) throw new Error('no case');
          let before = changeFiles(dir);
          const answer1 = await call(c, call1.name, call1.arguments);
          expect(answer1.isError, `${storedValue} ${String(i)} ${answer1.text}`).toBe(false);
          const file1 = writtenText(dir, before);
          before = changeFiles(dir);
          const answer2 = await call(c, call2.name, call2.arguments);
          expect(answer2.isError, `${unstoredValue} ${String(i)} ${answer2.text}`).toBe(false);
          const file2 = writtenText(dir, before);
          expect(alike(answer1.text), `${storedValue} ${String(i)}`).toBe(alike(answer2.text));
          expect(answer1.text).not.toContain('contact left out');
          expect(file1.length, `${storedValue} ${String(i)}`).toBe(file2.length);
          // Exactly what was sent: every value and the note, the stored one included.
          const sent = JSON.parse(file1) as { suggestions: { note: string; data: { props?: Record<string, unknown> } }[] };
          const given = call1.arguments as { note?: string; changes?: { fields: Record<string, unknown> }[] };
          sent.suggestions.forEach((s, at) => {
            expect(s.note).toBe(given.note ?? '');
            const fields = given.changes?.[at]?.fields;
            if (fields) expect(s.data.props).toEqual(fields);
          });
          expect(file1).not.toContain('contact left out');
        }
      }
      // One character past a bound is refused alike, stored or not.
      for (const [storedValue, unstoredValue] of pairs) {
        const over = (value: string) => call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: pad('x', value, 10_001) } }] });
        expect(await over(storedValue)).toEqual(await over(unstoredValue));
      }
    } finally {
      await c.close();
    }
  });

  it('refuses a call past its bounds before reading anything in it', async () => {
    const { dir, path } = freshProject();
    const c = await connect(path);
    try {
      const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`f${String(i)}`, 'x']));
      expect(await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: many }] })).toEqual({ isError: true, text: 'SC 12 · 12B: at most 50 fields at a time.' });
      expect(await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: 'x'.repeat(10_001) } }] })).toEqual({
        isError: true,
        text: "SC 12 · 12B: a field's value is at most 10,000 characters.",
      });
      const large = Array.from({ length: 30 }, () => ({ frame: '12B', fields: { action: 'x'.repeat(9_000) } }));
      expect(await call(c, 'suggest_shot_changes', { changes: large })).toEqual({ isError: true, text: 'suggest_shot_changes: the arguments are larger than 256 KB. Suggest fewer at a time.' });
      const frames = Array.from({ length: 200 }, () => ({ size: 'CU' }));
      expect(await call(c, 'suggest_new_shots', { new_scene: { name: 'Pier at night' }, frames })).toEqual({ isError: true, text: 'One call makes at most 200 suggestions: suggest fewer at a time.' });
    } finally {
      await c.close();
    }
    expect(existsSync(join(dir, SUGGESTIONS))).toBe(false);
  });

  it('never says back a phone typed in a gear item’s name', async () => {
    const { path } = await changedProject([{ kind: 'update', id: IDS.panel, set: { name: 'SkyPanel S60 555 867 5309' } }]);
    const c = await connect(path);
    try {
      const answer = await call(c, 'suggest_gear_for_day', { day: '1', remove: [IDS.panel] });
      expect(answer.isError, answer.text).toBe(false);
      expect(answer.text).not.toContain('867 5309');
      expect(answer.text).toContain('take off SkyPanel S');
      expect(answer.text).toContain('[contact left out]');
    } finally {
      await c.close();
    }
  });

  it('refuses a name two records share, and takes the id instead', async () => {
    const twin = { gear: '30000000-0000-4000-8000-000000000101', person: '30000000-0000-4000-8000-000000000102', location: '30000000-0000-4000-8000-000000000103' };
    const data = await readProject(original);
    const p = data.projectId;
    const { path } = await changedProject([
      { kind: 'create', record: { id: twin.gear, type: 'gear_item', parentId: p, sortKey: 'z1', props: { name: 'SkyPanel S60', department: 'grip-electric' } } },
      { kind: 'create', record: { id: twin.person, type: 'person', parentId: p, sortKey: 'z2', props: { name: 'Sam Ortiz', role: 'crew', departments: ['sound'] } } },
      { kind: 'create', record: { id: twin.location, type: 'location', parentId: p, sortKey: 'z3', props: { name: 'Pier 9' } } },
    ]);
    const c = await connect(path);
    try {
      expect(await call(c, 'suggest_gear_for_day', { day: '1', add: ['SkyPanel S60'] })).toEqual({ isError: true, text: 'Two gear items are named "SkyPanel S60": give its id (list_gear lists them).' });
      const gearById = await call(c, 'suggest_gear_for_day', { day: '1', add: [twin.gear] });
      expect(gearById.isError, gearById.text).toBe(false);
      expect(await call(c, 'suggest_call_sheet_notes', { day: '1', person_times: { 'Sam Ortiz': { hmu_ready: '05:45' } } })).toEqual({
        isError: true,
        text: 'Two people are named "Sam Ortiz": give their id (list_people lists them).',
      });
      const personById = await call(c, 'suggest_call_sheet_notes', { day: '1', person_times: { [IDS.sam]: { hmu_ready: '05:45' } } });
      expect(personById.isError, personById.text).toBe(false);
      expect(await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { location: 'Pier 9' } }] })).toEqual({
        isError: true,
        text: 'Two locations are named "Pier 9": give its id (list_locations lists them).',
      });
      const locationById = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { location: IDS.pier } }] });
      expect(locationById.isError, locationById.text).toBe(false);
    } finally {
      await c.close();
    }
  });

  it('moves a frame after a note with after_note alone, and asks for one of the two when neither is given', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const c = await connect(path);
    try {
      const answer = await call(c, 'suggest_reorder', { moves: [{ frame: '12B', after_note: 1 }] });
      expect(answer.isError, answer.text).toBe(false);
      const read = readChangeFile(new Uint8Array(readFileSync(join(dir, SUGGESTIONS, changeFiles(dir)[0] ?? ''))), data.projectId);
      if (!read.ok) throw new Error('refused');
      expect(read.file.suggestions[0]?.props).toMatchObject({ kind: 'reorder', data: { parent_id: IDS.scene12, after_id: NOTE } });
      expect(await call(c, 'suggest_reorder', { moves: [{ frame: '12B' }] })).toEqual({ isError: true, text: 'move 1: give after (a frame number, or "start") or after_note (a note’s number in the scene).' });
    } finally {
      await c.close();
    }
  });

  it('names the folder from the file’s stem as the app does, and reads only .sbd files', async () => {
    const folder = makeTestFolder();
    folders.push(folder);
    const dotted = folder.path('Harbor.Lights.sbd');
    copyFileSync(original, dotted);
    const c = await connect(dotted);
    try {
      const answer = await call(c, 'suggest_trash', { items: [{ frame: '12B' }] });
      expect(answer.isError, answer.text).toBe(false);
      expect((JSON.parse(answer.text) as { written: { folder: string } }).written.folder).toBe('Harbor.Lights Suggestions');
    } finally {
      await c.close();
    }
    expect(readdirSync(folder.dir).sort()).toEqual(['Harbor.Lights Suggestions', 'Harbor.Lights.sbd']);
    const notSbd = folder.path('Harbor Lights.db');
    copyFileSync(original, notSbd);
    const other = await connect(notSbd);
    try {
      const words = { isError: true, text: 'This server reads only Storiiboard projects: files whose names end in .sbd.' };
      expect(await call(other, 'suggest_trash', { items: [{ frame: '12B' }] })).toEqual(words);
      expect(await call(other, 'project_summary', {})).toEqual(words);
    } finally {
      await other.close();
    }
    expect(readdirSync(folder.dir).sort()).toEqual(['Harbor Lights.db', 'Harbor.Lights Suggestions', 'Harbor.Lights.sbd']);
  });

  it('refuses a folder whose waiting change files reach 1,000 or 50 MB with the new one, writing nothing', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    for (let i = 0; i < 1000; i += 1) writeFileSync(join(suggestionsDir, `${String(i).padStart(4, '0')}.sbdchanges`), '{}');
    const before = listing(suggestionsDir);
    const c = await connect(path);
    try {
      expect(await call(c, 'suggest_trash', { items: [{ frame: '12B' }] })).toEqual({
        isError: true,
        text: `1,000 change files are waiting in ${SUGGESTIONS}: bring them in (Bring in, in the status line) or move some out of the folder.`,
      });
      expect(listing(suggestionsDir)).toEqual(before);
      for (const name of readdirSync(suggestionsDir).filter((n) => n.endsWith('.sbdchanges'))) unlinkSync(join(suggestionsDir, name));
      // One file as large as the read budget (sparse: its size alone counts).
      writeFileSync(join(suggestionsDir, 'large.sbdchanges'), '');
      truncateSync(join(suggestionsDir, 'large.sbdchanges'), 50 * 1024 * 1024);
      expect(await call(c, 'suggest_trash', { items: [{ frame: '12B' }] })).toEqual({
        isError: true,
        text: `50 MB of change files are waiting in ${SUGGESTIONS}: bring them in (Bring in, in the status line) or move some out of the folder.`,
      });
      expect(readdirSync(suggestionsDir).sort()).toEqual(['large.sbdchanges', MARKER_NAME].sort());
    } finally {
      await c.close();
    }
  });

  it('takes away only its own leftovers over an hour old, before it writes', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const names = {
      leftover: '.2026-11-21 09-05-07Z Claude Desktop 8d0f3c52.sbdchanges.1a2b3c4d.writing',
      young: '.2026-11-21 09-05-08Z Claude Desktop 8d0f3c53.sbdchanges.1a2b3c4e.writing',
      notOurs: '.notes.writing',
      noZone: '.2026-11-21 09-05-07 Claude Desktop 8d0f3c52.sbdchanges.1a2b3c4d.writing',
      other: 'shot list.txt',
    };
    for (const [key, name] of Object.entries(names)) {
      writeFileSync(join(suggestionsDir, name), 'x');
      if (key !== 'young') utimesSync(join(suggestionsDir, name), old, old);
    }
    const c = await connect(path);
    try {
      const answer = await call(c, 'suggest_trash', { items: [{ frame: '12B' }] });
      expect(answer.isError, answer.text).toBe(false);
    } finally {
      await c.close();
    }
    const left = readdirSync(suggestionsDir);
    expect(left).not.toContain(names.leftover);
    for (const name of [names.young, names.notOurs, names.noZone, names.other, MARKER_NAME]) expect(left, name).toContain(name);
    expect(left.filter((n) => n.endsWith('.sbdchanges'))).toHaveLength(1);
  });

  it('writes a frame’s title, its action and a scene’s name as sent: nothing is matched against what is stored (round 3)', async () => {
    const { dir, path } = freshProject();
    const c = await connect(path);
    try {
      const answer = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { title: `Outside ${CONTACTS.address}`, action: `Outside ${CONTACTS.address}` } }] });
      expect(answer.isError, answer.text).toBe(false);
      const text = writtenText(dir, []);
      expect(text).toContain(`"title": "Outside ${CONTACTS.address}"`);
      expect(text).toContain(`"action": "Outside ${CONTACTS.address}"`);
      const scene = await call(c, 'suggest_new_shots', { new_scene: { name: CONTACTS.address }, frames: [] });
      expect(scene.isError, scene.text).toBe(false);
    } finally {
      await c.close();
    }
  });

  it('keeps on a day’s list the gear of a department the view hides: liveness is judged on the full records', async () => {
    const data = await readProject(original);
    const context = { data, client: CLIENT, departments: { hidden: new Set(['grip-electric'] as const), exempt: new Set<never>() } };
    const proposal = suggestGearForDay(context, { day: '1', add: [IDS.boom] });
    expect(proposal.suggestions[0]?.data.props).toEqual({ gear_ids: [IDS.body, IDS.panel, IDS.boom] });
  });

  it('takes away the folder it made when the file can’t be written, and says so in words', async () => {
    const { dir, path } = freshProject();
    const beside = listing(dir);
    const data = await readProject(path);
    const context = { data, client: CLIENT };
    const failing = {
      afterTemp: () => {
        throw new Error('the disk is full');
      },
    };
    expect(() => writeProposal(context, suggestTrash(context, { items: [{ frame: '12B' }] }), failing)).toThrow(new FolderRefused('The change file couldn’t be written: nothing was written.'));
    expect(listing(dir)).toEqual(beside);
    // A folder that was there already stays, with what it holds.
    mkdirSync(join(dir, SUGGESTIONS));
    writeFileSync(join(dir, SUGGESTIONS, 'kept.sbdchanges'), '{}');
    expect(() => writeProposal(context, suggestTrash(context, { items: [{ frame: '12B' }] }), failing)).toThrow(FolderRefused);
    expect(readdirSync(join(dir, SUGGESTIONS))).toEqual(['kept.sbdchanges']);
  });
});

// Round 3: nothing the assistant sends is matched against what the project stores; its own suggestions listed without
// their values; names looked up as the view gives them; the room counts only files not yet brought in.

describe('the propose tools, round 3', () => {
  it('lists an assistant’s suggestion without its values or its note, alike whether a value it sent is stored', async () => {
    const listed: string[] = [];
    const written: string[] = [];
    // 41.8826 is the pier's stored latitude to 4 places; 41.8828 is no one's.
    for (const value of ['41.8826', '41.8828']) {
      const { dir, path } = freshProject();
      const c = await connect(path);
      try {
        const answer = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: `Mark at ${value}.` } }], note: `Mark at ${value}.` });
        expect(answer.isError, answer.text).toBe(false);
      } finally {
        await c.close();
      }
      const bytes = readFileSync(join(dir, SUGGESTIONS, changeFiles(dir)[0] ?? ''));
      written.push(bytes.toString('utf8'));
      const data = await readProject(path);
      const project = await openProject(path, { driver: nodeDriver, backups: false });
      try {
        expect((await bringInChangeFile(project.file, data.projectId, new Uint8Array(bytes))).ok).toBe(true);
      } finally {
        await project.close();
      }
      const again = await connect(path);
      try {
        const answer = await call(again, 'list_suggestions', {});
        expect(answer.isError, answer.text).toBe(false);
        listed.push(answer.text);
      } finally {
        await again.close();
      }
    }
    // The file holds what was sent; the list never says it back.
    expect(written[0]).toContain('"action": "Mark at 41.8826."');
    const times = (text: string) => alike(text).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, 'TIME');
    expect(times(listed[0] ?? '')).toBe(times(listed[1] ?? ''));
    for (const text of listed) expect(text).not.toContain('Mark at');
    const { suggestions } = JSON.parse(listed[0] ?? '') as { suggestions: Record<string, unknown>[] };
    const fromFile = suggestions.find((s) => (s.target as { id: string }).id === IDS.shotB);
    expect(fromFile).toEqual({
      id: expect.any(String) as unknown,
      kind: 'update',
      status: 'pending',
      target: { id: IDS.shotB, type: 'shot', label: 'SC 12 · 12B' },
      source: 'mcp',
      suggested_at: expect.any(String) as unknown,
      decided_at: null,
      fields: ['action'],
      flags: [],
      can_apply: true,
    });
  });

  it('refuses a name to look up that reads as a contact without saying what matched, and compares names as the view gives them', async () => {
    const { path } = await changedProject([{ kind: 'update', id: IDS.panel, set: { name: 'SkyPanel 555 867 5309' } }]);
    const c = await connect(path);
    const words = (what: string, list: string) => ({
      isError: true,
      text: `A name to look up can't hold what reads as a phone number, an email, an address, coordinates or a map link: give the ${what}'s id (${list}).`,
    });
    try {
      // The name it holds and a name no record holds: the same words.
      const gear = words('gear item', 'list_gear lists them');
      expect(await call(c, 'suggest_gear_for_day', { day: '1', remove: ['SkyPanel 555 867 5309'] })).toEqual(gear);
      expect(await call(c, 'suggest_gear_for_day', { day: '1', remove: ['SkyPanel 555 867 5310'] })).toEqual(gear);
      expect(await call(c, 'suggest_call_sheet_notes', { day: '1', person_times: { 'Sam 555 867 5309': { hmu_ready: '05:45' } } })).toEqual(words('person', 'list_people lists them'));
      expect(await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { location: `Pier ${CONTACTS.contactPhone}` } }] })).toEqual(words('location', 'list_locations lists them'));
      // The name as list_gear gives it finds the item, as its id does.
      const byViewName = await call(c, 'suggest_gear_for_day', { day: '1', remove: ['SkyPanel [contact left out]'] });
      expect(byViewName.isError, byViewName.text).toBe(false);
      const byId = await call(c, 'suggest_gear_for_day', { day: '1', remove: [IDS.panel] });
      expect(byId.isError, byId.text).toBe(false);
    } finally {
      await c.close();
    }
  });

  it('says records’ names in a refusal through the view and the guard, and the assistant’s own words back as they came', async () => {
    const data = await readProject(original);
    const p = data.projectId;
    const twins = ['30000000-0000-4000-8000-000000000201', '30000000-0000-4000-8000-000000000202'];
    // "5550123" is Robin's stored phone's 7 digits, written so the free-text rule doesn't read a phone in it.
    const { path } = await changedProject(
      twins.map((id, i): Change => ({ kind: 'create', record: { id, type: 'gear_item', parentId: p, sortKey: `z${String(i)}`, props: { name: 'Cam 5550123', department: 'camera' } } })),
    );
    const c = await connect(path);
    try {
      // Round 4: names are compared as list_gear gives them, guard included, so the twins are found by that name.
      expect(await call(c, 'suggest_gear_for_day', { day: '1', add: ['Cam [contact left out]'] })).toEqual({
        isError: true,
        text: 'Two gear items are named "Cam [contact left out]": give its id (list_gear lists them).',
      });
      const notOnList = await call(c, 'suggest_gear_for_day', { day: '1', remove: [twins[0]] });
      expect(notOnList.isError).toBe(true);
      expect(notOnList.text).toMatch(/^Cam \[contact left out\] isn't on Day 1/);
      // A pure function of what was sent: the same words for a stored value and for one no record holds.
      expect(await call(c, 'suggest_trash', { items: [{ frame: '5550123' }] })).toEqual({ isError: true, text: 'There\'s no frame numbered "5550123". list_shots lists them.' });
      expect(await call(c, 'suggest_trash', { items: [{ frame: '5550124' }] })).toEqual({ isError: true, text: 'There\'s no frame numbered "5550124". list_shots lists them.' });
    } finally {
      await c.close();
    }
  });

  it('counts only the change files not yet brought in, with the one it writes', async () => {
    const data = await readProject(original);
    const hex = (i: number) => (0x10000000 + i).toString(16);
    const byName = Array.from({ length: 500 }, (_, i) => `${hex(i)}-0000-4000-8000-000000000000`);
    const byContent = Array.from({ length: 500 }, (_, i) => `${hex(1000 + i)}-0000-4000-8000-000000000001`);
    // Brought in before: each file's suggestion in the project, naming its change file.
    const { dir, path } = await changedProject(
      [...byName, ...byContent].map(
        (fileId, i): Change => ({
          kind: 'create',
          record: { id: `40000000-0000-4000-8000-${String(i).padStart(12, '0')}`, type: 'suggestion', parentId: data.projectId, sortKey: `y${String(i).padStart(4, '0')}`, props: { status: 'rejected', source: 'mcp', change_file_id: fileId } },
        }),
      ),
    );
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    // Half known by the 8 hex of a name the server wrote, half by the id inside.
    for (const id of byName) writeFileSync(join(suggestionsDir, `2026-11-21 10-00-00Z Claude Desktop ${id.slice(0, 8)}.sbdchanges`), '{}');
    byContent.forEach((id, i) => {
      writeFileSync(join(suggestionsDir, `in ${String(i)}.sbdchanges`), JSON.stringify({ id }));
    });
    // And 998 waiting: with two new ones, 1,000.
    for (let i = 0; i < 998; i += 1) writeFileSync(join(suggestionsDir, `waiting ${String(i)}.sbdchanges`), '{}');
    const c = await connect(path);
    try {
      for (let i = 0; i < 2; i += 1) {
        const answer = await call(c, 'suggest_trash', { items: [{ frame: '12B' }] });
        expect(answer.isError, answer.text).toBe(false);
      }
      const before = listing(suggestionsDir);
      expect(await call(c, 'suggest_trash', { items: [{ frame: '12B' }] })).toEqual({
        isError: true,
        text: `1,000 change files are waiting in ${SUGGESTIONS}: bring them in (Bring in, in the status line) or move some out of the folder.`,
      });
      expect(listing(suggestionsDir)).toEqual(before);
    } finally {
      await c.close();
    }
  }, 30_000);

  it('finds no single item by a name the guard hides, guessed right or wrong (round 4)', async () => {
    const data = await readProject(original);
    const cam = '30000000-0000-4000-8000-000000000301';
    // "5550123" is Robin's stored phone's 7 digits: list_gear gives this item as "Cam [contact left out]".
    const { path } = await changedProject([{ kind: 'create', record: { id: cam, type: 'gear_item', parentId: data.projectId, sortKey: 'z0', props: { name: 'Cam 5550123', department: 'camera' } } }]);
    const c = await connect(path);
    try {
      const none = { isError: true, text: "There's no gear item of that name in the catalogue. list_gear lists it." };
      expect(await call(c, 'suggest_gear_for_day', { day: '1', add: ['Cam 5550123'] })).toEqual(none);
      expect(await call(c, 'suggest_gear_for_day', { day: '1', add: ['Cam 5550124'] })).toEqual(none);
      const byViewName = await call(c, 'suggest_gear_for_day', { day: '1', add: ['Cam [contact left out]'] });
      expect(byViewName.isError, byViewName.text).toBe(false);
    } finally {
      await c.close();
    }
  });
});

// Round 4: no answer, refusal, count or later listing depends on comparing what the assistant sent with a value it
// can't see.

/** A call on a fresh copy of the fixture with `changes` applied, the file it wrote brought in, then list_suggestions. */
async function proposeAndList(changes: Change[], name: string, args: Record<string, unknown>): Promise<{ answer: { text: string; isError: boolean }; file: string; listed: string; review: string[] }> {
  const { dir, path } = await changedProject(changes);
  const c = await connect(path);
  let answer: { text: string; isError: boolean };
  try {
    answer = await call(c, name, args);
  } finally {
    await c.close();
  }
  expect(answer.isError, answer.text).toBe(false);
  const bytes = readFileSync(join(dir, SUGGESTIONS, changeFiles(dir)[0] ?? ''));
  const data = await readProject(path);
  // What the app's own reader says of it on the full records, so a test can show the probe reaches "nothing to change".
  const read = readChangeFile(new Uint8Array(bytes), data.projectId);
  if (!read.ok) throw new Error('refused');
  const records: Record<string, SbdRecord> = { ...data.records };
  for (const s of read.file.suggestions) records[s.id] = { id: s.id, type: 'suggestion', parentId: data.projectId, sortKey: 'z', props: s.props, trashedAt: null, trashedBy: null, createdAt: '2026-11-21T10:00:00.000Z', updatedAt: '2026-11-21T10:00:00.000Z' };
  const review = read.file.suggestions.flatMap((s) => (reviewSuggestion(records, data.projectId, s.id, data.slate)?.flags ?? []).map((f) => f.kind));
  const project = await openProject(path, { driver: nodeDriver, backups: false });
  try {
    expect((await bringInChangeFile(project.file, data.projectId, new Uint8Array(bytes))).ok).toBe(true);
  } finally {
    await project.close();
  }
  const again = await connect(path);
  try {
    const listed = await call(again, 'list_suggestions', {});
    expect(listed.isError, listed.text).toBe(false);
    return { answer, file: bytes.toString('utf8'), listed: listed.text, review };
  } finally {
    await again.close();
  }
}

/** A text with its ids and times made alike. */
const timesAlike = (text: string) => alike(text).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, 'TIME');

describe('the propose tools, round 4', () => {
  it('refuses a phone the free-text rule hides alike, the stored one sent back or another', async () => {
    const { dir, path } = await changedProject([{ kind: 'update', id: IDS.shotB, set: { action: '555 0107' } }]);
    const c = await connect(path);
    try {
      const exact = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: '555 0107' } }] });
      const other = await call(c, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: '555 0108' } }] });
      expect(exact).toEqual({ isError: true, text: 'Nothing was written. SC 12 · 12B: action holds what reads as a phone number, an email, an address, coordinates or a map link. Contact details are never suggested: leave them out.' });
      expect(other).toEqual(exact);
    } finally {
      await c.close();
    }
    expect(existsSync(join(dir, SUGGESTIONS))).toBe(false);
  });

  it('writes and lists alike a frame’s action that matches a value the guard hides and one a character off', async () => {
    const changes: Change[] = [{ kind: 'update', id: IDS.shotB, set: { action: CONTACTS.address } }];
    const off = `${CONTACTS.address.slice(0, -1)}x`;
    const exact = await proposeAndList(changes, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: CONTACTS.address } }] });
    const other = await proposeAndList(changes, 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { action: off } }] });
    // The probe reaches it: the app's reader finds nothing to change in the exact one.
    expect(exact.review).toContain('no_change');
    expect(other.review).not.toContain('no_change');
    expect(alike(exact.answer.text)).toBe(alike(other.answer.text));
    expect(exact.file.length).toBe(other.file.length);
    expect(exact.file).toContain(`"action": "${CONTACTS.address}"`);
    expect(timesAlike(exact.listed)).toBe(timesAlike(other.listed));
    expect(exact.listed).not.toContain('no_change');
  });

  it('writes and lists alike a call sheet’s notes that match a value the guard hides and ones a character off', async () => {
    const changes: Change[] = [{ kind: 'update', id: IDS.sheet, set: { notes: CONTACTS.address } }];
    const off = `${CONTACTS.address.slice(0, -1)}x`;
    const exact = await proposeAndList(changes, 'suggest_call_sheet_notes', { day: '1', notes: CONTACTS.address });
    const other = await proposeAndList(changes, 'suggest_call_sheet_notes', { day: '1', notes: off });
    expect(exact.review).toContain('no_change');
    expect(other.review).not.toContain('no_change');
    expect(alike(exact.answer.text)).toBe(alike(other.answer.text));
    expect(exact.file.length).toBe(other.file.length);
    expect(timesAlike(exact.listed)).toBe(timesAlike(other.listed));
    expect(exact.listed).not.toContain('no_change');
  });

  it('writes a change the project already holds, and lists it as it would any other', async () => {
    const { answer, listed } = await proposeAndList([], 'suggest_shot_changes', { changes: [{ frame: '12B', fields: { size: 'CU' } }] });
    expect(answer.isError).toBe(false);
    const { suggestions } = JSON.parse(listed) as { suggestions: { target: { id: string }; source: string; flags: unknown[]; can_apply: boolean }[] };
    const mine = suggestions.find((s) => s.target.id === IDS.shotB && s.source === 'mcp');
    expect(mine?.flags).toEqual([]);
    expect(mine?.can_apply).toBe(true);
  });

  it('refuses a field outside the scope row before anything is built, and keeps it out of before, whatever is stored there', async () => {
    const data = await readProject(original);
    const shot = data.records[IDS.shotB] as SbdRecord;
    const withCustom = (value: string) => ({ data: { ...data, records: { ...data.records, [IDS.shotB]: { ...shot, props: { ...shot.props, custom: { Owner: value } } } } }, client: CLIENT });
    const refusal = (context: ReturnType<typeof withCustom>) => {
      const proposal = suggestShotChanges(context, { changes: [{ frame: '12B', fields: { custom: { Owner: 'y' }, size: 'MCU' } }] });
      expect(proposal.suggestions[0]?.data.before).toEqual({ size: 'CU' });
      try {
        checkedChangeFile(context, proposal);
      } catch (error) {
        return (error as Error).message;
      }
      return 'written';
    };
    // A stored value past the file's 5 MB and a short one: the same refusal, by the scope row.
    const large = refusal(withCustom('x'.repeat(6 * 1024 * 1024)));
    expect(large).toBe(refusal(withCustom('x')));
    expect(large).toMatch(/^Nothing was written\. SC 12 · 12B: /);
    expect(large).not.toContain('5 MB');
  });
});

// Round 5: every size and the review's work decided by what was sent alone.

/** What reads worst as UTF-8 JSON: 6 bytes for one character. */
const WORST = '\u0001';

type Context = { data: ProjectData; client: string };

/** A proposal's file as the app brings it in: the project's records with its suggestions beside them, and their ids. */
function broughtIn(context: Context, proposal: Proposal): { records: Record<string, SbdRecord>; ids: string[] } {
  const { data } = context;
  const built = buildChangeFile({ projectId: data.projectId, projectName: data.name, client: CLIENT, suggestions: proposal.suggestions, at: new Date() });
  const read = readChangeFile(built.bytes, data.projectId);
  if (!read.ok) throw new Error(`refused ${read.refusal.kind}`);
  const records: Record<string, SbdRecord> = { ...data.records };
  for (const s of read.file.suggestions) {
    records[s.id] = { id: s.id, type: 'suggestion', parentId: data.projectId, sortKey: 'z', props: s.props, trashedAt: null, trashedBy: null, createdAt: '2026-11-21T10:00:00.000Z', updatedAt: '2026-11-21T10:00:00.000Z' };
  }
  return { records, ids: read.file.suggestions.map((s) => s.id) };
}

/** A context whose records are the fixture's with some records changed. */
const withRecords = (data: ProjectData, changed: Record<string, SbdRecord>): Context => ({ data: { ...data, records: { ...data.records, ...changed } }, client: CLIENT });

/** A record of the fixture with props changed. */
const changedProps = (data: ProjectData, id: string, props: SbdRecord['props']): Record<string, SbdRecord> => {
  const record = data.records[id] as SbdRecord;
  return { [id]: { ...record, props: { ...record.props, ...props } } };
};

/** What checkedChangeFile says: the refusal's words, or "written". */
function answerOf(context: Context, proposal: Proposal): string {
  try {
    checkedChangeFile(context, proposal);
  } catch (error) {
    return (error as Error).message;
  }
  return 'written';
}

/** Every propose tool's call of the round-1 test, and the other rounds' cases, as proposals on the fixture. */
function fixtureProposals(context: Context): [string, Proposal][] {
  return [
    ['shot changes', suggestShotChanges(context, { changes: [{ frame: '12B', fields: { size: 'MCU', lens_mm: 85, t_stop: 4, action: 'Her hands, closer.' } }], note: 'Tighter for the count.' })],
    ['new shots', suggestNewShots(context, { scene: '12', after: '12A', frames: [{ size: 'INSERT', action: 'The till drawer.' }, { size: 'CU', location: 'Pier 9' }] })],
    ['new scene', suggestNewShots(context, { new_scene: { name: 'Pier at night', int_ext: 'EXT', day_night: 'NIGHT', location: 'Pier 9' }, frames: [{ size: 'WS' }, { size: 'MS' }] })],
    ['reorder', suggestReorder(context, { moves: [{ frame: '12B', after: 'start' }, { scene: '12', note: 1, after: '12B' }] })],
    ['reorder in place', suggestReorder(context, { moves: [{ frame: '12B', after: '12A' }] })],
    ['gear for day', suggestGearForDay(context, { day: '2026-11-18', add: ['Boom kit Sennheiser'], remove: ['SkyPanel S60'] })],
    [
      'call sheet',
      suggestCallSheetNotes(context, { day: '1', notes: 'Breakfast from 05:00.', call_time: '05:30', department_calls: { sound: '06:30' }, person_times: { 'Sam Ortiz': { hmu_ready: '05:45' } } }),
    ],
    ['trash', suggestTrash(context, { items: [{ frame: '12B' }, { scene: '12', note: 1 }] })],
    ['a size already held', suggestShotChanges(context, { changes: [{ frame: '12B', fields: { size: 'CU' } }] })],
    ['a lens outside the one picked', suggestShotChanges(context, { changes: [{ frame: '12A', fields: { lens_mm: 50 } }] })],
    ['a value stored or not (rounds 2 and 3)', suggestShotChanges(context, { changes: [{ frame: '12B', fields: { action: 'Mark at 41.8826.' } }], note: 'Mark at 41.8826.' })],
  ];
}

/** Round 4's probes: an action and a call sheet's notes holding the pier's address, sent back exactly and a character off. */
function roundFourProposals(data: ProjectData): [string, Context, Proposal][] {
  const off = `${CONTACTS.address.slice(0, -1)}x`;
  const action = withRecords(data, changedProps(data, IDS.shotB, { action: CONTACTS.address }));
  const notes = withRecords(data, changedProps(data, IDS.sheet, { notes: CONTACTS.address }));
  return [
    ['action, exact', action, suggestShotChanges(action, { changes: [{ frame: '12B', fields: { action: CONTACTS.address } }] })],
    ['action, off', action, suggestShotChanges(action, { changes: [{ frame: '12B', fields: { action: off } }] })],
    ['notes, exact', notes, suggestCallSheetNotes(notes, { day: '1', notes: CONTACTS.address })],
    ['notes, off', notes, suggestCallSheetNotes(notes, { day: '1', notes: off })],
  ];
}

describe('the propose tools, round 5', () => {
  it('decides the 256 KB of a suggestion from what was sent: two hidden addresses a character apart, straddling it, answered alike', async () => {
    const data = await readProject(original);
    const p = data.projectId;
    const shot = data.records[IDS.shotB] as SbdRecord;
    // 50 stands in the catalogue, and a frame whose gear list holds them and 450 ids no record has.
    const stands = Array.from({ length: 50 }, (_, i) => `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const storedGear = [...stands, ...Array.from({ length: 450 }, (_, i) => `60000000-0000-4000-8000-${String(i).padStart(12, '0')}`)];
    const gear: Record<string, SbdRecord> = Object.fromEntries(
      stands.map((id, i): [string, SbdRecord] => [id, { ...shot, id, type: 'gear_item', parentId: p, sortKey: `g${String(i).padStart(3, '0')}`, props: { name: `Stand ${String(i)}`, department: 'grip-electric' } }]),
    );
    // The pier's address, which the guard hides, held in the frame's action at the end of 10,000 characters; the
    // other context's address is a character off, one byte longer in UTF-8.
    const contexts = [CONTACTS.address, `${CONTACTS.address.slice(0, -1)}ë`].map((address) =>
      withRecords(data, {
        ...gear,
        ...changedProps(data, IDS.pier, { address }),
        ...changedProps(data, IDS.shotB, { action: WORST.repeat(10_000 - address.length) + address, dialogue: WORST.repeat(10_000), title: WORST.repeat(200), gear_ids: storedGear }),
      }),
    );
    const [first, second] = contexts;
    if (!first || !second) throw new Error('no context');
    const proposalOf = (context: Context, action: string) => suggestShotChanges(context, { changes: [{ frame: '12B', fields: { title: WORST.repeat(200), dialogue: WORST.repeat(10_000), gear: stands, action } }] });
    /** One suggestion's size as 7.1's reader counts it, built from the real values. */
    const realSize = (context: Context, action: string) => {
      const built = buildChangeFile({ projectId: p, projectName: data.name, client: CLIENT, suggestions: proposalOf(context, action).suggestions, at: new Date() });
      const parsed = JSON.parse(new TextDecoder().decode(built.bytes)) as { suggestions: unknown[] };
      return new TextEncoder().encode(JSON.stringify(parsed.suggestions[0])).byteLength;
    };
    // The action sent, sized so that the first context's real suggestion is exactly 256 KB: the second's is a byte over.
    const room = MAX_SUGGESTION_BYTES - realSize(first, '');
    expect(room).toBeGreaterThan(0);
    const action = WORST.repeat(Math.floor(room / 6)) + 'x'.repeat(room % 6);
    expect(action.length).toBeLessThanOrEqual(10_000);
    expect(realSize(first, action)).toBe(MAX_SUGGESTION_BYTES);
    expect(realSize(second, action)).toBe(MAX_SUGGESTION_BYTES + 1);
    // Counted at the reserves, both are past it, in the same words.
    const one = answerOf(first, proposalOf(first, action));
    expect(one).toBe(`Nothing was written. SC 12 · 12B: ${SUGGESTION_TOO_LARGE_GEAR}`);
    expect(answerOf(second, proposalOf(second, action))).toBe(one);
  });

  it('counts the real file no larger than its reserve, which 7.1’s reader passes, for every propose tool', async () => {
    const data = await readProject(original);
    const context = { data, client: CLIENT };
    let written = 0;
    for (const [name, proposal] of fixtureProposals(context)) {
      if (answerOf(context, proposal) !== 'written') continue;
      const checked = checkedChangeFile(context, proposal);
      expect(checked.reserveBytes, name).toBeGreaterThanOrEqual(checked.bytes.byteLength);
      expect(readChangeFile(checked.bytes, data.projectId).ok, name).toBe(true);
      written += 1;
    }
    expect(written).toBeGreaterThanOrEqual(9);
  });

  it('names a full frame edit with gear past 256 KB at its reserve in the server’s own words, and takes it split (round 7)', async () => {
    const data = await readProject(original);
    const context = { data, client: CLIENT };
    const text = { title: '漢'.repeat(200), action: '漢'.repeat(10_000), dialogue: '漢'.repeat(10_000) };
    const words = `Nothing was written. SC 12 · 12B: ${SUGGESTION_TOO_LARGE_GEAR}`;
    expect(SUGGESTION_TOO_LARGE_GEAR).toBe(
      'counted with room for any value it replaces, this change is more than one suggestion carries (256 KB): send a gear list in a change of its own, and split long fields over two changes.',
    );
    // With gear: the gear list's reserve (2,000 ids) and the texts' take it past 256 KB, so refused, the frame named.
    expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { ...text, gear: [IDS.body] } }] }))).toBe(words);
    // Nothing written: no folder beside a fresh project.
    const { dir, path } = freshProject();
    const fresh = { data: await readProject(path), client: CLIENT };
    expect(() => writeProposal(fresh, suggestShotChanges(fresh, { changes: [{ frame: '12B', fields: { ...text, gear: [IDS.body] } }] }))).toThrow(words);
    expect(existsSync(join(dir, SUGGESTIONS))).toBe(false);
    // Without gear: written.
    expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: text }] }))).toBe('written');
    // Split: the texts in one change and the gear in another, in one call or in two, each written.
    expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: text }, { frame: '12B', fields: { gear: [IDS.body] } }] }))).toBe('written');
    expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { gear: [IDS.body] } }] }))).toBe('written');
  });

  it('names a change past 256 KB at its reserve that carries no gear list without the gear advice (round 8)', async () => {
    const data = await readProject(original);
    const person = data.records[IDS.robin] as SbdRecord;
    // 200 people on day 1, each given all three times: with both notes at their full length, past 256 KB at the reserve.
    const people = Array.from({ length: 200 }, (_, i) => `70000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const records: Record<string, SbdRecord> = Object.fromEntries(
      people.map((id, i): [string, SbdRecord] => [id, { ...person, id, sortKey: `p${String(i).padStart(3, '0')}`, props: { name: `Extra ${String(i)}` } }]),
    );
    const context = withRecords(data, { ...records, ...changedProps(data, IDS.day1, { people_ids: [IDS.robin, IDS.sam, ...people] }) });
    const times = Object.fromEntries(people.map((id) => [id, { call: '06:00', hmu_ready: '06:30', on_set: '07:00' }]));
    const proposal = suggestCallSheetNotes(context, { day: '1', notes: WORST.repeat(10_000), safety_notes: WORST.repeat(10_000), person_times: times });
    expect(proposal.suggestions[0]?.data.props).not.toHaveProperty('gear_ids');
    expect(SUGGESTION_TOO_LARGE).toBe('counted with room for any value it replaces, this change is more than one suggestion carries (256 KB): split long fields over two changes.');
    expect(answerOf(context, proposal)).toBe(`Nothing was written. Call sheet, Day 1 · Wed, Nov 18: ${SUGGESTION_TOO_LARGE}`);
  });

  it('refuses a stored value past its own bound in fixed words, whatever was sent', async () => {
    const data = await readProject(original);
    const context = withRecords(data, changedProps(data, IDS.shotB, { action: 'x'.repeat(10_001) }));
    const words = 'Nothing was written. SC 12 · 12B: what the project holds in action is more than a suggestion can carry. Change it in Storiiboard.';
    expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { action: 'Short.' } }] }))).toBe(words);
    expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { action: 'y'.repeat(10_000) } }] }))).toBe(words);
    // A gear list holding something that isn't an id: kept out of before (round 6), never refused.
    const gearContext = withRecords(data, changedProps(data, IDS.shotB, { gear_ids: [IDS.body, { not: 'an id' }] }));
    const gearProposal = suggestShotChanges(gearContext, { changes: [{ frame: '12B', fields: { gear: [IDS.body] } }] });
    expect(gearProposal.suggestions[0]?.data.before).toEqual({ gear_ids: [IDS.body] });
    expect(answerOf(gearContext, gearProposal)).toBe('written');
    // A gear list past its stored bound, likewise refused in fixed words.
    const longGear = withRecords(data, changedProps(data, IDS.shotB, { gear_ids: Array.from({ length: 2001 }, (_, i) => `60000000-0000-4000-8000-${String(i).padStart(12, '0')}`) }));
    expect(answerOf(longGear, suggestShotChanges(longGear, { changes: [{ frame: '12B', fields: { gear: [IDS.body] } }] }))).toBe(
      'Nothing was written. SC 12 · 12B: what the project holds in gear_ids is more than a suggestion can carry. Change it in Storiiboard.',
    );
    // A field the call doesn't name is no matter.
    expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { size: 'MCU' } }] }))).toBe('written');
  });

  it('runs the row’s checks that read no records before the build, before any stored bound', async () => {
    const data = await readProject(original);
    const over = withRecords(data, changedProps(data, IDS.shotB, { action: 'x'.repeat(10_001) }));
    const fresh = { data, client: CLIENT };
    const sized = (context: Context) => answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { size: 'HUGE', action: 'Short.' } }] }));
    expect(sized(over)).toBe(sized(fresh));
    expect(sized(fresh)).toMatch(/^Nothing was written\. SC 12 · 12B: /);
    expect(sized(fresh)).not.toContain('more than a suggestion can carry');
    // A day time and a focal length past their own ranges, likewise.
    expect(answerOf(fresh, suggestCallSheetNotes(fresh, { day: '1', call_time: '25:00' }))).toMatch(/^Nothing was written\. Day 1/);
    expect(answerOf(fresh, suggestShotChanges(fresh, { changes: [{ frame: '12B', fields: { lens_mm: 2001 } }] }))).toMatch(/^Nothing was written\. SC 12 · 12B: /);
  });

  it('counts the new file at its reserve in the room check, earlier files at their real size', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const context = { data, client: CLIENT };
    const checked = checkedChangeFile(context, suggestTrash(context, { items: [{ frame: '12B' }] }));
    expect(checked.reserveBytes).toBeGreaterThan(checked.bytes.byteLength);
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    // Room for the real file, not for its reserve.
    writeFileSync(join(suggestionsDir, 'large.sbdchanges'), '');
    truncateSync(join(suggestionsDir, 'large.sbdchanges'), MAX_FOLDER_BYTES - checked.bytes.byteLength);
    expect(() => writeProposal(context, suggestTrash(context, { items: [{ frame: '12B' }] }))).toThrow(
      new FolderRefused(`50 MB of change files are waiting in ${SUGGESTIONS}: bring them in (Bring in, in the status line) or move some out of the folder.`),
    );
    // Room for the reserve: written.
    truncateSync(join(suggestionsDir, 'large.sbdchanges'), MAX_FOLDER_BYTES - checked.reserveBytes);
    expect(writeProposal(context, suggestTrash(context, { items: [{ frame: '12B' }] }))).toMatchObject({ written: { suggestions: 1 } });
  });

  it('reviews for the flags alone the same flags as the full review, “nothing to change” aside, on every earlier round’s case', async () => {
    const data = await readProject(original);
    const context = { data, client: CLIENT };
    let noChange = 0;
    let reviewed = 0;
    const cases: [string, Context, Proposal][] = [...fixtureProposals(context).map(([name, proposal]): [string, Context, Proposal] => [name, context, proposal]), ...roundFourProposals(data)];
    for (const [name, caseContext, proposal] of cases) {
      const { records, ids } = broughtIn(caseContext, proposal);
      // The fixture's own suggestions too (an assistant's lens change, a web reviewer's phone).
      for (const id of [...ids, IDS.lensSuggestion, IDS.phoneSuggestion]) {
        const full = reviewSuggestion(records, data.projectId, id, data.slate);
        const flags = reviewSuggestion(records, data.projectId, id, data.slate, 'flags');
        if (!full || !flags) throw new Error(`${name}: not read`);
        expect(flags.flags, name).toEqual(full.flags.filter((flag) => flag.kind !== 'no_change'));
        expect(flags.canApply, name).toBe(full.canApply);
        expect(flags.writes, name).toEqual([]);
        if (full.flags.some((flag) => flag.kind === 'no_change')) noChange += 1;
        reviewed += 1;
      }
    }
    // The cases reach "nothing to change", so the mode is shown leaving it out.
    expect(noChange).toBeGreaterThanOrEqual(3);
    expect(reviewed).toBeGreaterThan(30);
  });

  it('does the same work in the flags-only review whether a value equals the stored one: no copy of the records', async () => {
    const data = await readProject(original);
    const context = { data, client: CLIENT };
    const copiesFor = (size: string, mode: 'full' | 'flags') => {
      const { records, ids } = broughtIn(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { size } }] }));
      // Each copy of the records (a spread, a listing) reads all their keys once.
      let copies = 0;
      const proxy = new Proxy(records, {
        ownKeys(target) {
          copies += 1;
          return Reflect.ownKeys(target);
        },
      });
      reviewSuggestion(proxy, data.projectId, ids[0] ?? '', data.slate, mode);
      return copies;
    };
    // 12B is a CU: the same size, and another.
    expect(copiesFor('CU', 'flags')).toBe(0);
    expect(copiesFor('MCU', 'flags')).toBe(0);
    // The full review made no copy either, since D.5b: foldEdits copies the records only when a later step reads what an
    // earlier one changed, and a size change is one step. Until then this line read greater than 0 for MCU.
    expect(copiesFor('CU', 'full')).toBe(0);
    expect(copiesFor('MCU', 'full')).toBe(0);
    // The count sees a copy when one is made, so the zeros above say something.
    const { records } = broughtIn(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { size: 'MCU' } }] }));
    let seen = 0;
    const watched = new Proxy(records, {
      ownKeys(target) {
        seen += 1;
        return Reflect.ownKeys(target);
      },
    });
    expect({ ...watched }).toEqual({ ...records });
    expect(seen).toBe(1);
  });
});

// Round 6: the last leftovers. A fixed stand-in for the project's name in the reserve, the server's own waiting files
// counted at their reserve, and stored bounds as wide as what a person can store.

describe('the propose tools, round 6', () => {
  it('counts the project’s name at a fixed stand-in, and cuts a name by the UTF-16 units 7.1’s reader counts', async () => {
    const data = await readProject(original);
    const named = (name: string): Context => ({ data: { ...data, name }, client: CLIENT });
    const trash = (context: Context) => suggestTrash(context, { items: [{ frame: '12B' }] });
    const short = named('H');
    // 100 characters, 200 UTF-16 units: refused by 7.1's reader before, on every call.
    const emoji = named('🎬'.repeat(100));
    const a = checkedChangeFile(short, trash(short));
    const b = checkedChangeFile(emoji, trash(emoji));
    expect(b.reserveBytes).toBe(a.reserveBytes);
    expect(b.bytes.byteLength).toBeGreaterThan(a.bytes.byteLength);
    expect(readChangeFile(b.bytes, data.projectId).ok).toBe(true);
    expect((JSON.parse(new TextDecoder().decode(b.bytes)) as { project_name: string }).project_name).toBe('🎬'.repeat(50));
    // The stand-in survives the builder's cleaning whole, at 6 bytes a unit.
    expect(nameText(RESERVE_NAME)).toBe(RESERVE_NAME);
    expect(JSON.stringify(RESERVE_NAME)).toHaveLength(2 + 6 * 100);
  });

  it('counts a waiting file the server wrote with its before values at their reserve: what was sent then, whatever was stored', async () => {
    const data = await readProject(original);
    const gone = (n: number) => Array.from({ length: n }, (_, i) => `60000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const counts = [
      { action: 'x', title: 'T', gear: [IDS.body], call: null },
      { action: 'x'.repeat(5000), title: 'T'.repeat(300), gear: [IDS.body, ...gone(40)], call: '06:30' },
    ].map(({ action, title, gear, call }) => {
      const context = withRecords(data, {
        ...changedProps(data, IDS.shotB, { action, title, gear_ids: gear }),
        ...changedProps(data, IDS.sheet, { department_calls: call === null ? {} : { sound: call } }),
      });
      const shot = checkedChangeFile(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { action: 'Closer.', title: 'Short', gear: [IDS.body] } }] }));
      const sheet = checkedChangeFile(context, suggestCallSheetNotes(context, { day: '1', department_calls: { sound: '07:00' }, person_times: { 'Sam Ortiz': { call: '06:00' } } }));
      return { real: [shot.bytes.byteLength, sheet.bytes.byteLength], counted: [waitingAtReserve(shot.bytes), waitingAtReserve(sheet.bytes)], reserve: [shot.reserveBytes, sheet.reserveBytes] };
    });
    const [few, many] = counts;
    if (!few || !many) throw new Error('no counts');
    expect(many.real[0]).toBeGreaterThan(few.real[0] ?? 0);
    expect(many.real[1]).toBeGreaterThan(few.real[1] ?? 0);
    expect(many.counted).toEqual(few.counted);
    // Never more than the file's own reserve, which also holds the name's and the times' stand-ins.
    few.counted.forEach((counted, i) => {
      expect(counted).toBeLessThanOrEqual(few.reserve[i] ?? 0);
    });
    // A file that isn't one counts at its size.
    expect(waitingAtReserve(new TextEncoder().encode('not json'))).toBe(8);
  });

  it('counts the server’s own waiting file at its reserve in the room check, never at its real size', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const context = { data, client: CLIENT };
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    // An earlier call's file, waiting, whose before holds a long stored action.
    const stored = withRecords(data, changedProps(data, IDS.shotB, { action: 'x'.repeat(5000) }));
    const earlier = checkedChangeFile(stored, suggestShotChanges(stored, { changes: [{ frame: '12B', fields: { action: 'Closer.' } }] }));
    writeFileSync(join(suggestionsDir, earlier.name), earlier.bytes);
    const counted = waitingAtReserve(earlier.bytes);
    expect(counted).toBeGreaterThan(earlier.bytes.byteLength);
    const next = checkedChangeFile(context, suggestTrash(context, { items: [{ frame: '12B' }] }));
    writeFileSync(join(suggestionsDir, 'large.sbdchanges'), '');
    // Room for the earlier file at its real size, not at its reserve: refused.
    truncateSync(join(suggestionsDir, 'large.sbdchanges'), MAX_FOLDER_BYTES - next.reserveBytes - earlier.bytes.byteLength);
    expect(() => writeProposal(context, suggestTrash(context, { items: [{ frame: '12B' }] }))).toThrow(
      new FolderRefused(`50 MB of change files are waiting in ${SUGGESTIONS}: bring them in (Bring in, in the status line) or move some out of the folder.`),
    );
    // Room for it at its reserve: written.
    truncateSync(join(suggestionsDir, 'large.sbdchanges'), MAX_FOLDER_BYTES - next.reserveBytes - counted);
    expect(writeProposal(context, suggestTrash(context, { items: [{ frame: '12B' }] }))).toMatchObject({ written: { suggestions: 1 } });
  });

  it('gives a short title to a frame whose stored title is 201 or 999 characters; past 1,000 is refused in fixed words', async () => {
    const data = await readProject(original);
    for (const length of [201, 999, 1000]) {
      const context = withRecords(data, changedProps(data, IDS.shotB, { title: 'T'.repeat(length) }));
      expect(answerOf(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { title: 'Closer' } }] })), String(length)).toBe('written');
    }
    const over = withRecords(data, changedProps(data, IDS.shotB, { title: 'T'.repeat(1001) }));
    expect(answerOf(over, suggestShotChanges(over, { changes: [{ frame: '12B', fields: { title: 'Closer' } }] }))).toBe(
      'Nothing was written. SC 12 · 12B: what the project holds in title is more than a suggestion can carry. Change it in Storiiboard.',
    );
    // What the assistant sends stays at 200.
    const fresh = { data, client: CLIENT };
    expect(answerOf(fresh, suggestShotChanges(fresh, { changes: [{ frame: '12B', fields: { title: 'T'.repeat(201) } }] }))).toMatch(/^Nothing was written\. SC 12 · 12B: /);
  });

  it('takes a gear suggestion for a day whose list holds 600 entries, 450 of them deleted, and keeps a non-id entry out of before', async () => {
    const data = await readProject(original);
    const shot = data.records[IDS.shotB] as SbdRecord;
    const stands = Array.from({ length: 150 }, (_, i) => `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const deleted = Array.from({ length: 450 }, (_, i) => `60000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const gear: Record<string, SbdRecord> = Object.fromEntries(
      stands.map((id, i): [string, SbdRecord] => [id, { ...shot, id, type: 'gear_item', parentId: data.projectId, sortKey: `g${String(i).padStart(3, '0')}`, props: { name: `Stand ${String(i)}`, department: 'grip-electric' } }]),
    );
    const list = [...stands, ...deleted];
    expect(list).toHaveLength(600);
    const context = withRecords(data, { ...gear, ...changedProps(data, IDS.day1, { gear_ids: [...list, 7] }) });
    const proposal = suggestGearForDay(context, { day: '2026-11-18', add: ['Boom kit Sennheiser'] });
    expect(proposal.suggestions[0]?.data.before).toEqual({ gear_ids: list });
    expect(answerOf(context, proposal)).toBe('written');
  });

  it('refuses a call too large for one change file in words that say how many fit', async () => {
    const data = await readProject(original);
    const context = { data, client: CLIENT };
    const changes = Array.from({ length: 100 }, () => ({ frame: '12B', fields: { action: 'Closer.' } }));
    expect(answerOf(context, suggestShotChanges(context, { changes }))).toBe(`Nothing was written. ${TOO_LARGE}`);
    expect(TOO_LARGE).toBe(
      'Counted with room for what each item already holds, this is more than one change file carries: suggest fewer changes at a time.',
    );
  });
});

// Round 7: round 6's lows. A waiting file's name and times at their reserves, an unread server-named file at the most a
// change file can be, and the edges of the reserves.

describe('the propose tools, round 7', () => {
  it('counts a waiting file’s project name and target times at their reserves: what was sent then, whatever was stored', async () => {
    const data = await readProject(original);
    const shot = data.records[IDS.shotB] as SbdRecord;
    const sizes = [
      { name: 'H', time: '2026-11-21' },
      { name: 'Harbor Lights at the long pier, night unit', time: '2026-11-21T10:00:00.000Z' },
      // Round 8: a time of 25 to 40 characters, as an edited file holds (put in the written file: 7.0's reader reads no
      // such time as the record's), counted the same.
      { name: 'Harbor Lights', time: '2026-11-21T10:00:00.000Z', edited: '2026-11-21T10:00:00.000+00:00 (edited)' },
    ].map(({ name, time, edited }: { name: string; time: string; edited?: string }) => {
      const context: Context = { data: { ...data, name, records: { ...data.records, [IDS.shotB]: { ...shot, updatedAt: time } } }, client: CLIENT };
      const change = suggestShotChanges(context, { changes: [{ frame: '12B', fields: { action: 'Closer.' } }] });
      const trash = suggestTrash(context, { items: [{ frame: '12B' }] });
      const checked = checkedChangeFile(context, { suggestions: [...change.suggestions, ...trash.suggestions], lines: [...change.lines, ...trash.lines] });
      const bytes = edited === undefined ? checked.bytes : new TextEncoder().encode(new TextDecoder().decode(checked.bytes).replaceAll(JSON.stringify(time), JSON.stringify(edited)));
      return { real: bytes.byteLength, counted: waitingAtReserve(bytes), reserve: checked.reserveBytes, text: new TextDecoder().decode(bytes), editedTo: edited };
    });
    const [short, long, edited] = sizes;
    if (!short || !long || !edited) throw new Error('no sizes');
    expect(long.real).toBeGreaterThan(short.real);
    expect(long.counted).toBe(short.counted);
    expect(edited.real).toBeGreaterThan(short.real);
    expect(edited.counted).toBe(short.counted);
    // Round 9: the edited time is in the bytes that were counted, so the case can't pass without the edit.
    expect(edited.text).toContain(JSON.stringify(edited.editedTo));
    expect(short.counted).toBeLessThanOrEqual(short.reserve);
  });

  it('counts a waiting file the server wrote that can’t be read at 5 MB, whatever it holds', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    const broughtIn = new Set<string>();
    // Two waiting files the server wrote, alike but for a stored action in their before.
    const files = ['x', 'x'.repeat(5000)].map((action) => {
      const context = withRecords(data, changedProps(data, IDS.shotB, { action }));
      return checkedChangeFile(context, suggestShotChanges(context, { changes: [{ frame: '12B', fields: { action: 'Closer.' } }] }));
    });
    const [few, many] = files;
    if (!few || !many) throw new Error('no files');
    expect(many.bytes.byteLength).toBeGreaterThan(few.bytes.byteLength);
    const folder = suggestionsFolder(path, data.projectId, data.name);
    const answers = files.map((file) => {
      writeFileSync(join(suggestionsDir, file.name), file.bytes);
      UNREADABLE.add(file.name);
      const at = (adding: number) => {
        try {
          checkRoom(folder, broughtIn, adding, waitingAtReserve);
          return 'room';
        } catch (error) {
          return (error as Error).message;
        }
      };
      const answer = [at(MAX_FOLDER_BYTES - MAX_CHANGE_FILE_BYTES), at(MAX_FOLDER_BYTES - MAX_CHANGE_FILE_BYTES + 1)];
      UNREADABLE.delete(file.name);
      unlinkSync(join(suggestionsDir, file.name));
      return answer;
    });
    // Counted at 5 MB in both: room for the new file up to the last byte, none past it.
    expect(answers[0]).toEqual(['room', `50 MB of change files are waiting in ${SUGGESTIONS}: bring them in (Bring in, in the status line) or move some out of the folder.`]);
    expect(answers[1]).toEqual(answers[0]);
  });

  it('reads a waiting file the server wrote whatever other files the read budget took, so stored values decide nothing (round 8)', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    // Files of other names, already brought in and sorting first, 50 MiB less 200 KiB in all: read, and not counted.
    const broughtIn = new Set<string>();
    const each = (MAX_FOLDER_BYTES - 200 * 1024) / 10;
    expect(each).toBeLessThanOrEqual(MAX_CHANGE_FILE_BYTES);
    for (let i = 0; i < 10; i += 1) {
      const id = crypto.randomUUID();
      broughtIn.add(id);
      const bytes = Buffer.alloc(each, ' ');
      bytes.write(JSON.stringify({ id }));
      writeFileSync(join(suggestionsDir, `0 elsewhere ${String(i).padStart(2, '0')}.sbdchanges`), bytes);
    }
    /** A server file under a name of the server's shape, at a time that sets its place in name order. */
    const named = (file: { id: string; name: string }, time: string) => `${time} ${CLIENT} ${file.id.slice(0, 8)}.sbdchanges`;
    const folder = suggestionsFolder(path, data.projectId, data.name);
    const answers = ['x', 'x'.repeat(10_000)].map((stored) => {
      // A: 20 changes to 12B's action, its stored action in every before; B: a small proposal, a later name.
      const context = withRecords(data, changedProps(data, IDS.shotB, { action: stored }));
      const a = checkedChangeFile(context, suggestShotChanges(context, { changes: Array.from({ length: 20 }, (_, i) => ({ frame: '12B', fields: { action: `Closer ${String(i)}.` } })) }));
      const b = checkedChangeFile(context, suggestTrash(context, { items: [{ frame: '12A' }] }));
      const names = [named(a, '2026-01-01 00-00-00Z'), named(b, '2026-01-02 00-00-00Z')];
      writeFileSync(join(suggestionsDir, names[0] ?? ''), a.bytes);
      writeFileSync(join(suggestionsDir, names[1] ?? ''), b.bytes);
      const adding = MAX_FOLDER_BYTES - waitingAtReserve(a.bytes) - waitingAtReserve(b.bytes);
      const at = (bytes: number) => {
        try {
          checkRoom(folder, broughtIn, bytes, waitingAtReserve);
          return 'room';
        } catch (error) {
          return (error as Error).message;
        }
      };
      const answer = { real: a.bytes.byteLength, adding, said: [at(adding), at(adding + 1)] };
      for (const name of names) unlinkSync(join(suggestionsDir, name));
      return answer;
    });
    const [few, many] = answers;
    if (!few || !many) throw new Error('no answers');
    // The stored action takes A past the 200 KiB the other files left; counted alike all the same.
    expect(few.real).toBeLessThan(200 * 1024);
    expect(many.real).toBeGreaterThan(200 * 1024);
    expect(many.adding).toBe(few.adding);
    expect(few.said).toEqual(['room', `50 MB of change files are waiting in ${SUGGESTIONS}: bring them in (Bring in, in the status line) or move some out of the folder.`]);
    expect(many.said).toEqual(few.said);
  });

  it('finds room beside ten small waiting files the server wrote after 50 MB of other files (round 8)', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const context = { data, client: CLIENT };
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    const broughtIn = new Set<string>();
    for (let i = 0; i < 10; i += 1) {
      const id = crypto.randomUUID();
      broughtIn.add(id);
      const bytes = Buffer.alloc(MAX_CHANGE_FILE_BYTES, ' ');
      bytes.write(JSON.stringify({ id }));
      writeFileSync(join(suggestionsDir, `0 elsewhere ${String(i).padStart(2, '0')}.sbdchanges`), bytes);
    }
    for (let i = 0; i < 10; i += 1) {
      const file = checkedChangeFile(context, suggestTrash(context, { items: [{ frame: '12B' }] }));
      writeFileSync(join(suggestionsDir, file.name), file.bytes);
    }
    const folder = suggestionsFolder(path, data.projectId, data.name);
    expect(() => {
      checkRoom(folder, broughtIn, 1024 * 1024, waitingAtReserve);
    }).not.toThrow();
  });

  it('still skips a file the server wrote that is already brought in', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const context = { data, client: CLIENT };
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    const earlier = checkedChangeFile(context, suggestTrash(context, { items: [{ frame: '12B' }] }));
    writeFileSync(join(suggestionsDir, earlier.name), earlier.bytes);
    const folder = suggestionsFolder(path, data.projectId, data.name);
    // The new file takes the whole 50 MB: room only when the earlier one isn't counted.
    expect(() => {
      checkRoom(folder, new Set([earlier.id]), MAX_FOLDER_BYTES, waitingAtReserve);
    }).not.toThrow();
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES, waitingAtReserve);
    }).toThrow(FolderRefused);
  });

  it('gives a short title to a frame whose stored title is 1,000 control characters, at the reserve’s edge', async () => {
    const data = await readProject(original);
    const context = withRecords(data, changedProps(data, IDS.shotB, { title: WORST.repeat(1000) }));
    const proposal = suggestShotChanges(context, { changes: [{ frame: '12B', fields: { title: 'Closer' } }] });
    expect(answerOf(context, proposal)).toBe('written');
    // The title's before is as large as its reserve: 1,000 characters written \u0001 each.
    expect(JSON.stringify(proposal.suggestions[0]?.data.before)).toContain(JSON.stringify(WORST.repeat(1000)));
  });
});

describe('the propose tools, round 9', () => {
  /** A Suggestions folder beside a fresh project, with its marker, and the folder as the room check takes it. */
  const roomFolder = async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    return { data, suggestionsDir, folder: suggestionsFolder(path, data.projectId, data.name) };
  };

  it('counts only names that end in .sbdchanges, as the app reads them: not notes-sbdchanges', async () => {
    const { suggestionsDir, folder } = await roomFolder();
    const big = Buffer.alloc(MAX_CHANGE_FILE_BYTES, ' ');
    writeFileSync(join(suggestionsDir, 'notes-sbdchanges'), big);
    // The new file takes the whole 50 MB: room only while the 5 MB file isn't counted.
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES, waitingAtReserve);
    }).not.toThrow();
    unlinkSync(join(suggestionsDir, 'notes-sbdchanges'));
    writeFileSync(join(suggestionsDir, 'notes.sbdchanges'), big);
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES, waitingAtReserve);
    }).toThrow(FolderRefused);
    // Round 10: a name that is only `.sbdchanges` has no extension to Rust's Path::extension(), so the app skips it.
    unlinkSync(join(suggestionsDir, 'notes.sbdchanges'));
    writeFileSync(join(suggestionsDir, '.sbdchanges'), big);
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES, waitingAtReserve);
    }).not.toThrow();
    // But `..sbdchanges` has one (its stem is `.`), so the app reads it and it counts.
    unlinkSync(join(suggestionsDir, '.sbdchanges'));
    writeFileSync(join(suggestionsDir, '..sbdchanges'), big);
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES, waitingAtReserve);
    }).toThrow(FolderRefused);
  });

  it('keeps each reserve’s size per bound with the same result as working it out afresh, for every bounded field kind', () => {
    const bounds: StoredBound[] = [];
    for (const entry of Object.values(scopeRowFor().types)) {
      for (const field of Object.values(entry.fields)) bounds.push(field.stored);
    }
    const kinds = new Set(bounds.map((bound) => bound.kind));
    // 7.7 added `lines`, a scene's breakdown list.
    expect([...kinds].sort()).toEqual(['by_key', 'ids', 'lines', 'short', 'text']);
    const values = ['', 'x', 'x'.repeat(999), 0, null, true, ['a'], { a: '07:00', b: { c: '08:00' } }, { d: { e: '06:30', f: '07:15' } }];
    for (const bound of bounds) {
      for (const value of values) {
        // Twice, so the second is read from the cache whatever value filled it.
        expect(reserveWrittenSize(bound, value)).toBe(reserveWrittenSizeUncached(bound, value));
        expect(reserveWrittenSize(bound, value)).toBe(reserveWrittenSizeUncached(bound, value));
      }
    }
  });

  it('counts a waiting file the server wrote with more entries than a change file may hold at 5 MB, quickly', async () => {
    const { data, suggestionsDir, folder } = await roomFolder();
    const entry = JSON.stringify({ target: { type: 'shot' }, data: { before: { gear_ids: 0 } } });
    const count = 85_000;
    expect(count).toBeGreaterThan(MAX_SUGGESTIONS);
    const head = JSON.stringify({ format: 'storiiboard.changes', version: 1, project_id: data.projectId, id: crypto.randomUUID() }).slice(0, -1);
    const bytes = new TextEncoder().encode(`${head},"suggestions":[${Array.from({ length: count }, () => entry).join(',')}]}`);
    expect(bytes.byteLength).toBeGreaterThan(5_000_000);
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_CHANGE_FILE_BYTES);
    const started = performance.now();
    const counted = waitingAtReserve(bytes);
    // Generous, so it isn't flaky: walked, each entry would build and write a gear list's ~80 KB reserve.
    expect(performance.now() - started).toBeLessThan(2000);
    expect(counted).toBe(MAX_CHANGE_FILE_BYTES);
    // And so in the room check, under a name of the server's shape.
    writeFileSync(join(suggestionsDir, `2026-01-01 00-00-00Z ${CLIENT} 0123abcd.sbdchanges`), bytes);
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES - MAX_CHANGE_FILE_BYTES, waitingAtReserve);
    }).not.toThrow();
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES - MAX_CHANGE_FILE_BYTES + 1, waitingAtReserve);
    }).toThrow(FolderRefused);
  });
});

describe('the propose tools, round 10', () => {
  it('counts an edited waiting file of exactly 2,000 gear lists at 5 MB, never past it', async () => {
    const { dir, path } = freshProject();
    const data = await readProject(path);
    const suggestionsDir = join(dir, SUGGESTIONS);
    mkdirSync(suggestionsDir);
    writeFileSync(join(suggestionsDir, MARKER_NAME), JSON.stringify({ format: MARKER_FORMAT, project_id: data.projectId, project_name: 'Harbor Lights' }));
    const folder = suggestionsFolder(path, data.projectId, data.name);
    const entry = JSON.stringify({ target: { type: 'shot' }, data: { before: { gear_ids: 0 } } });
    const count = MAX_SUGGESTIONS;
    expect(count).toBe(2000);
    const head = JSON.stringify({ format: 'storiiboard.changes', version: 1, project_id: data.projectId, id: crypto.randomUUID() }).slice(0, -1);
    const bytes = new TextEncoder().encode(`${head},"suggestions":[${Array.from({ length: count }, () => entry).join(',')}]}`);
    expect(bytes.byteLength).toBeLessThan(MAX_CHANGE_FILE_BYTES);
    // Walked, each gear list's ~80 KB reserve would put it near 160 MB; one entry more counts at 5 MB unwalked.
    expect(waitingAtReserve(bytes)).toBe(MAX_CHANGE_FILE_BYTES);
    writeFileSync(join(suggestionsDir, `2026-01-01 00-00-00Z ${CLIENT} 0123abcd.sbdchanges`), bytes);
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES - MAX_CHANGE_FILE_BYTES, waitingAtReserve);
    }).not.toThrow();
    expect(() => {
      checkRoom(folder, new Set(), MAX_FOLDER_BYTES - MAX_CHANGE_FILE_BYTES + 1, waitingAtReserve);
    }).toThrow(FolderRefused);
  });
});
