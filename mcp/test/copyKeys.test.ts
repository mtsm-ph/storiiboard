import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { textFileStatement } from '../../src/core/media/store';
import { COPIES_META_KEY, COPY_KEY_META_KEY } from '../../src/core/model/copyKeys';
import { SCRIPT_MIME } from '../../src/core/model/keptScript';
import { apply } from '../../src/core/ops/ops';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { openProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { makeServer } from '../src/server';
import { withoutComments } from './codeScan';
import { writeHarborLights } from './fixture';

// A copy's key and the project's copies (D.4a; docs/SBD_FORMAT.md, "A copy's key and the project's copies"): two meta
// rows the assistant never reads. A project holding both, with made-up keys and a kept script, is served in this process,
// and every tool is called (the read tools, read_script, run_checks and every propose tool). Every row and every blob the
// file hands the server is recorded at the server's one door to the file (readOnlyFile's openReadOnly): none holds
// either key, nor does any answer. And the server's code names neither row and reads no meta row but the schema's version.

/** Made-up keys in the form the app writes (43 base64url characters). */
const PROJECT_KEY = 'TESTKEYprojectlist0123456789abcdefghijklmnA';
const COPY_KEY = 'TESTKEYcopyownkey0123456789abcdefghijklmnoA';
const SCRIPT = 'INT. TICKET OFFICE - DAWN\n\nMara counts the till.\n';

/** What the file handed the server: every query's rows as JSON, and every blob read. */
const seen = vi.hoisted(() => ({ rows: [] as string[], blobs: [] as Uint8Array[] }));

vi.mock('../src/readOnlyFile', async (original) => {
  const actual = await original<typeof import('../src/readOnlyFile')>();
  return {
    ...actual,
    openReadOnly: (path: string) => {
      const file = actual.openReadOnly(path);
      return {
        ...file,
        query: async (...args: Parameters<typeof file.query>) => {
          const rows = await file.query(...args);
          seen.rows.push(JSON.stringify(rows));
          return rows;
        },
        readBlob: async (...args: Parameters<typeof file.readBlob>) => {
          const bytes = await file.readBlob(...args);
          if (bytes !== null) seen.blobs.push(bytes);
          return bytes;
        },
      };
    },
  };
});

/** One call of every tool, as an assistant would make them. */
const EVERY_CALL: { name: string; arguments: Record<string, unknown> }[] = [
  { name: 'project_summary', arguments: {} },
  { name: 'list_scenes', arguments: { include_trashed: true } },
  { name: 'list_shots', arguments: { include_trashed: true } },
  { name: 'get_schedule', arguments: {} },
  { name: 'get_call_sheet', arguments: { day: '1' } },
  { name: 'list_people', arguments: { include_trashed: true } },
  { name: 'list_gear', arguments: { include_trashed: true } },
  { name: 'list_locations', arguments: { include_trashed: true } },
  { name: 'get_plan', arguments: { scene: '12', setup: '1' } },
  { name: 'list_suggestions', arguments: { status: 'all', include_trashed: true } },
  { name: 'read_script', arguments: {} },
  { name: 'read_script', arguments: { offset: 5, limit: 20, include_trashed: true } },
  { name: 'run_checks', arguments: {} },
  { name: 'suggest_shot_changes', arguments: { changes: [{ frame: '12B', fields: { size: 'MCU' } }] } },
  { name: 'suggest_new_shots', arguments: { scene: '12', after: '12A', frames: [{ size: 'INSERT', action: 'The till drawer.' }] } },
  { name: 'suggest_reorder', arguments: { moves: [{ frame: '12B', after: 'start' }] } },
  { name: 'suggest_gear_for_day', arguments: { day: '2026-11-18', add: ['Boom kit Sennheiser'] } },
  { name: 'suggest_call_sheet_notes', arguments: { day: '1', notes: 'Breakfast from 05:00.' } },
  { name: 'suggest_trash', arguments: { items: [{ frame: '12B' }] } },
  { name: 'suggest_breakdown', arguments: { scenes: [{ scene: '12', props: ['Brass lantern'] }] } },
];

const folder = makeTestFolder();
const path = folder.path('Harbor Lights.sbd');
let client: Client;

beforeAll(async () => {
  await writeHarborLights(path);
  const project = await openProject(path, { driver: nodeDriver, backups: false });
  try {
    const sha = createHash('sha256').update(SCRIPT, 'utf8').digest('hex');
    const props = { kind: 'script', file: sha, source_name: 'Harbor Lights.fountain', format: 'fountain', byte_size: SCRIPT.length, imported_at: '2026-12-06T09:30:00.000Z' };
    await apply(project.file, [{ kind: 'create', record: { id: '33000000-0000-4000-8000-000000000001', type: 'media', parentId: project.projectId, sortKey: 'zz', props } }], {
      alsoWrite: [textFileStatement(sha, new TextEncoder().encode(SCRIPT), SCRIPT_MIME, new Date())],
    });
  } finally {
    await project.close();
  }
  const db = new DatabaseSync(path);
  try {
    const insert = db.prepare("INSERT INTO meta (id, key, value, created_at, updated_at) VALUES (?, ?, ?, 't', 't')");
    const copies = { format: 1, copies: [{ copy_id: 'c1', departments: ['wardrobe'], made_at: '2026-12-08T10:00:00.000Z', made_by: null, key: PROJECT_KEY, revoked_at: null, made: true }] };
    insert.run('m-copies', COPIES_META_KEY, JSON.stringify(copies));
    // A project holds its own `copy_key` only when it is a copy; this one holds both, so both are searched for.
    insert.run('m-copy-key', COPY_KEY_META_KEY, COPY_KEY);
  } finally {
    db.close();
  }
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await makeServer([path]).connect(serverSide);
  client = new Client({ name: 'storiiboard-test', version: '0.0.0' });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client.close();
  folder.remove();
});

describe('a copy’s key and the project’s copies, to the assistant', () => {
  it('reach no tool, through any row or blob the file hands the server, nor any answer', async () => {
    const answers: string[] = [];
    for (const call of EVERY_CALL) {
      const result = await client.callTool(call);
      const text = (result.content as { text?: string }[]).map((part) => part.text ?? '').join('');
      expect(result.isError, `${call.name}: ${text}`).not.toBe(true);
      answers.push(text);
    }
    // The search can see what it looks for: rows came through, the script's bytes among the blobs, words in the answers.
    expect(seen.rows.length).toBeGreaterThan(EVERY_CALL.length);
    expect(seen.blobs.some((bytes) => Buffer.from(bytes).toString('utf8') === SCRIPT)).toBe(true);
    expect(answers.join('')).toContain('Mara counts the till.');
    for (const key of [PROJECT_KEY, COPY_KEY]) {
      expect(seen.rows.some((rows) => rows.includes(key)), key).toBe(false);
      expect(seen.blobs.some((bytes) => Buffer.from(bytes).includes(Buffer.from(key, 'utf8'))), key).toBe(false);
      expect(answers.some((text) => text.includes(key)), key).toBe(false);
    }
  });

  it('are named nowhere in the server’s code, which reads no meta row but the schema’s version', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const files = readdirSync(src)
      .map((name) => join(src, name))
      .filter((file) => statSync(file).isFile() && /\.ts$/.test(file));
    expect(files.length).toBeGreaterThan(0);
    const metaReads: string[] = [];
    for (const file of files) {
      const code = withoutComments(file, readFileSync(file, 'utf8'));
      expect(code, file).not.toContain(COPY_KEY_META_KEY);
      expect(code, file).not.toMatch(/['"`]copies['"`]/);
      for (const match of code.matchAll(/FROM\s+meta\b[^"`]*/gi)) metaReads.push(match[0].trim());
    }
    expect(metaReads).toEqual(["FROM meta WHERE key = 'schema_version'"]);
  });
});
