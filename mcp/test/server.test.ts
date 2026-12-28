import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withoutContacts } from '../../src/core/model/assistantView';
import { SCRIPT_MIME } from '../../src/core/model/keptScript';
import type { SbdRecord } from '../../src/core/model/record';
import { textFileStatement } from '../../src/core/media/store';
import { apply, type Change } from '../../src/core/ops/ops';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { createProject, openProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { SCHEMA_VERSION } from '../../src/core/storage/migrations';
import { readProject } from '../src/project';
import { OPEN_ONCE } from '../src/readOnlyFile';
import { toolContext } from '../src/server';
import { functionAsValue, withoutComments } from './codeScan';
import { CONTACTS, DEPARTMENT_NOTES, IDS, setSchemaVersion, SOUND_SUGGESTED_NOTE, writeHarborLights } from './fixture';

// The MCP server over stdio, driven by the SDK's own client (7.5): the built bundle, started as Claude Desktop starts it,
// against "Harbor Lights" written in the test. Every tool, its shape, the Trash, the refusals, and no contact detail in
// anything it ever says.

const mcp = join(import.meta.dirname, '..');
// Round 2: the test's build goes to test-results/7.5/dist-test/, never over mcp/dist (a build of the person's own).
const out = join(mcp, '..', 'test-results', '7.5', 'dist-test');
// The server is one file with its packages inside (Connect Claude Code), so it starts from there as it is.
const server = join(out, 'server.js');
// The same build with the SDK and zod left outside, for the one test that reads our own code after bundling: their code
// inside the shipped file is held to its own list in bundle.test.ts.
const outside = join(mcp, '..', 'test-results', '7.5', 'dist-outside');
const folder = makeTestFolder();
const project = folder.path('Harbor Lights.sbd');

const TOOLS = ['project_summary', 'list_scenes', 'list_shots', 'get_schedule', 'get_call_sheet', 'list_people', 'list_gear', 'list_locations', 'get_plan', 'list_suggestions', 'read_script'];
/** The check tool, read-only (7.6), and the seven propose tools (7.6's six and 7.7's suggest_breakdown), which each write one change file. */
const CHECK_TOOLS = ['run_checks'];
const PROPOSE_TOOLS = ['suggest_shot_changes', 'suggest_new_shots', 'suggest_reorder', 'suggest_gear_for_day', 'suggest_call_sheet_notes', 'suggest_trash', 'suggest_breakdown'];

/** One call of every tool, as an assistant would make them. */
const EVERY_CALL: { name: string; arguments: Record<string, unknown> }[] = [
  { name: 'project_summary', arguments: {} },
  { name: 'list_scenes', arguments: {} },
  { name: 'list_scenes', arguments: { include_trashed: true } },
  { name: 'list_shots', arguments: {} },
  { name: 'list_shots', arguments: { include_trashed: true } },
  { name: 'list_shots', arguments: { scene: '12' } },
  { name: 'list_shots', arguments: { shoot_day: '2026-11-18' } },
  { name: 'get_schedule', arguments: {} },
  { name: 'get_call_sheet', arguments: { day: '2026-11-18' } },
  { name: 'get_call_sheet', arguments: { day: '1' } },
  { name: 'list_people', arguments: {} },
  { name: 'list_people', arguments: { include_trashed: true } },
  { name: 'list_gear', arguments: {} },
  { name: 'list_gear', arguments: { include_trashed: true } },
  { name: 'list_locations', arguments: {} },
  { name: 'list_locations', arguments: { include_trashed: true } },
  { name: 'get_plan', arguments: { scene: '12' } },
  { name: 'get_plan', arguments: { scene: '12', setup: '1' } },
  { name: 'list_suggestions', arguments: {} },
  { name: 'list_suggestions', arguments: { status: 'all', include_trashed: true } },
  { name: 'read_script', arguments: {} },
  { name: 'read_script', arguments: { offset: 10, limit: 50, include_trashed: true } },
];

let client: Client;

async function connect(args: string[]): Promise<Client> {
  const c = new Client({ name: 'storiiboard-test', version: '0.0.0' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [server, ...args], stderr: 'ignore' }));
  return c;
}

interface Answer {
  text: string;
  isError: boolean;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  const result = await c.callTool({ name, arguments: args });
  const content = result.content as { type: string; text?: string }[];
  return { text: content.map((part) => part.text ?? '').join(''), isError: result.isError === true };
}

async function json(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const answer = await call(client, name, args);
  expect(answer.isError, answer.text).toBe(false);
  return JSON.parse(answer.text) as Record<string, unknown>;
}

/** What a folder holds: every name, its size and its last change. */
function listing(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .map((name) => {
      const stat = statSync(join(dir, name));
      return `${name}|${String(stat.size)}|${String(stat.mtimeMs)}`;
    });
}

beforeAll(async () => {
  // The bundle, built as `npm run build --prefix mcp` builds it, into the test's own folder.
  mkdirSync(out, { recursive: true });
  const built = spawnSync(process.execPath, [join(mcp, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vite.config.ts', '--outDir', out, '--emptyOutDir'], {
    cwd: mcp,
    encoding: 'utf8',
  });
  expect(built.status, built.stderr).toBe(0);
  await build({
    configFile: join(mcp, 'vite.config.ts'),
    logLevel: 'warn',
    ssr: { external: ['@modelcontextprotocol/sdk', 'zod'] },
    build: { outDir: outside, emptyOutDir: true },
  });
  await writeHarborLights(project);
  client = await connect([project]);
}, 120_000);

afterAll(async () => {
  await client.close();
  folder.remove();
});

describe('the MCP server over stdio', () => {
  it('lists the eleven read tools and 7.6’s seven: the read tools and run_checks read-only, the propose tools not, each closed to the world', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS, ...CHECK_TOOLS, ...PROPOSE_TOOLS].sort());
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!PROPOSE_TOOLS.includes(tool.name));
      expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
      expect(tool.description?.length, tool.name).toBeGreaterThan(20);
    }
  });

  it('answers project_summary with the project and what it holds', async () => {
    const summary = await json('project_summary');
    expect(summary.project).toMatchObject({ title: 'Harbor Lights', aspect_ratio: '2.39:1', company: 'Harbor Pictures', schema_version: SCHEMA_VERSION });
    expect(summary.counts).toEqual({
      scenes: 1,
      frames: 2,
      frames_need_to_shoot: 2,
      setups: 1,
      shoot_days: 1,
      people: 2,
      characters: 1,
      locations: 2,
      gear_items: 4,
      suggestions_pending: 2,
    });
    expect(summary.left_out).toContain('Contact details are never returned');
  });

  it('lists scenes, leaving the Trash out unless asked', async () => {
    const live = (await json('list_scenes')).scenes as Record<string, unknown>[];
    expect(live.map((s) => s.number)).toEqual(['12']);
    expect(live[0]).toMatchObject({
      label: 'SC 12',
      name: 'Ticket office at dawn',
      int_ext: 'INT',
      day_night: 'DAWN',
      location: { id: IDS.pier, name: 'Pier 9' },
      pages: '1 3/8',
      characters: [{ id: IDS.mara, name: 'MARA' }],
      frames: 2,
      setups: [{ id: IDS.setup1, number: 1, name: 'Window side' }],
    });
    const all = (await json('list_scenes', { include_trashed: true })).scenes as Record<string, unknown>[];
    expect(all.map((s) => [s.number, s.trashed ?? false])).toEqual([
      ['12', false],
      ['13', true],
    ]);
  });

  it('lists a scene’s shots by its number, with their specs as the slate has them', async () => {
    for (const scene of ['12', 'SC 12', ' 12 ']) {
      const shots = (await json('list_shots', { scene })).shots as Record<string, unknown>[];
      expect(shots.map((s) => s.number), scene).toEqual(['12A', '12B']);
    }
    const [first] = (await json('list_shots', { scene: '12' })).shots as Record<string, unknown>[];
    expect(first).toMatchObject({
      number: '12A',
      size: 'WS',
      lens_mm: 32,
      lens: { id: IDS.lens, name: 'Cooke S4 32', squeeze: 1 },
      t_stop: 2.8,
      status: 'need',
      action: 'Mara counts the till.',
      location: { id: IDS.pier, name: 'Pier 9' },
      shoot_day: { id: IDS.day1, number: 1, date: '2026-11-18' },
      setup: { id: IDS.setup1, number: 1, name: 'Window side' },
      gear: [{ id: IDS.body, name: 'Alexa Mini LF' }],
    });
    const onDay = (await json('list_shots', { shoot_day: '2026-11-18' })).shots as Record<string, unknown>[];
    expect(onDay.map((s) => s.number)).toEqual(['12A']);
    const all = (await json('list_shots', { include_trashed: true })).shots as Record<string, unknown>[];
    expect(all.map((s) => [s.number, s.trashed ?? false])).toEqual([
      ['12A', false],
      ['12B', false],
      ['13A', true],
    ]);
  });

  it('gives the look line cut as the app reads it, and a frame’s AI mark only with its picture there (7.9)', async () => {
    const marks = makeTestFolder();
    try {
      const path = marks.path('Harbor Lights.sbd');
      copyFileSync(project, path);
      const picture = '30000000-0000-4000-8000-000000000001';
      const opened = await openProject(path, { driver: nodeDriver, backups: false });
      await apply(opened.file, [
        // Over 1,000 characters, with spaces round it: cut to 1,000 when read, as SBD_FORMAT says.
        { kind: 'update', id: opened.projectId, set: { look: `  Kodak 5219, ${'soft halation '.repeat(100)}  ` } },
        { kind: 'create', record: { id: picture, type: 'media', parentId: IDS.shotA, sortKey: 'a0000', props: { kind: 'image', file: 'e'.repeat(64), mime: 'image/jpeg', width: 1600, height: 900 } } },
        { kind: 'update', id: IDS.shotA, set: { media_id: picture, picture_ai: true } },
        // A mark on a frame whose picture is missing (deleted for good, named again by a restore) reads as none.
        { kind: 'update', id: IDS.shotB, set: { media_id: '30000000-0000-4000-8000-000000000002', picture_ai: true } },
      ]);
      await opened.close();
      const c = await connect([path]);
      try {
        const summary = JSON.parse((await call(c, 'project_summary')).text) as { project: { look: string } };
        expect(Array.from(summary.project.look)).toHaveLength(1000);
        expect(summary.project.look.startsWith('Kodak 5219, soft halation soft')).toBe(true);
        const shots = (JSON.parse((await call(c, 'list_shots', { scene: '12' })).text) as { shots: Record<string, unknown>[] }).shots;
        expect(shots.map((s) => [s.number, s.has_picture, s.picture_ai])).toEqual([
          ['12A', true, true],
          ['12B', false, false],
        ]);
      } finally {
        await c.close();
      }
    } finally {
      marks.remove();
    }
    // The fixture as written has no look line and no mark.
    expect((await json('project_summary')).project).toMatchObject({ look: '' });
    const plain = (await json('list_shots', { scene: '12' })).shots as Record<string, unknown>[];
    expect(plain.map((s) => s.picture_ai)).toEqual([false, false]);
  });

  it('never reads a frame’s mark on a picture in the Trash, with include_trashed or without (7.9 round 3)', async () => {
    const marks = makeTestFolder();
    try {
      const path = marks.path('Harbor Lights.sbd');
      copyFileSync(project, path);
      const picture = '30000000-0000-4000-8000-000000000003';
      const opened = await openProject(path, { driver: nodeDriver, backups: false });
      await apply(opened.file, [
        { kind: 'create', record: { id: picture, type: 'media', parentId: IDS.shotA, sortKey: 'a0000', props: { kind: 'image', file: 'f'.repeat(64), mime: 'image/jpeg', width: 1600, height: 900 } } },
        { kind: 'update', id: IDS.shotA, set: { media_id: picture, picture_ai: true } },
      ]);
      await apply(opened.file, [{ kind: 'trash', id: picture }]);
      await opened.close();
      const c = await connect([path]);
      try {
        for (const args of [{ scene: '12' }, { scene: '12', include_trashed: true }]) {
          const shots = (JSON.parse((await call(c, 'list_shots', args)).text) as { shots: Record<string, unknown>[] }).shots;
          const first = shots.find((s) => s.number === '12A');
          expect(first?.picture_ai, JSON.stringify(args)).toBe(false);
        }
      } finally {
        await c.close();
      }
    } finally {
      marks.remove();
    }
  });

  it('gives the schedule with the app’s own totals', async () => {
    const schedule = await json('get_schedule');
    expect(schedule.minutes_per_setup).toBe(30);
    expect(schedule.days).toEqual([
      expect.objectContaining({
        id: IDS.day1,
        number: 1,
        date: '2026-11-18',
        call_time: '06:00',
        wrap_time: '18:00',
        totals: { frames: 1, setups: 1, minutes: 30 },
        people: { called: 2, confirmed: 1, chosen: true },
        gear: [
          { id: IDS.body, name: 'Alexa Mini LF' },
          { id: IDS.panel, name: 'SkyPanel S60' },
        ],
      }),
    ]);
    expect(schedule.unscheduled_need_to_shoot).toEqual([{ id: IDS.shotB, number: '12B', scene: '12' }]);
  });

  it('gives a day’s call sheet by its date or its number, with no phone or email', async () => {
    const byDate = await json('get_call_sheet', { day: '2026-11-18' });
    const byNumber = await json('get_call_sheet', { day: '1' });
    expect(byNumber).toEqual(byDate);
    expect(byDate.day).toMatchObject({ number: 1, of: 1, date: '2026-11-18', call_time: '06:00' });
    expect(byDate.cast).toEqual([{ id: IDS.sam, name: 'Sam Ortiz', characters: ['MARA'], call: '06:00', hmu_ready: null, on_set: null }]);
    const [location] = byDate.locations as Record<string, unknown>[];
    expect(location).toMatchObject({ name: 'Pier 9', has_place: true, time_zone: { zone: 'America/New_York', from: 'location' } });
    expect((location?.sun as Record<string, unknown>).sunrise).toMatch(/^\d\d:\d\d$/);
    expect(location?.safety).toMatchObject({ country_code: 'US', emergency_numbers: [{ kind: 'emergency', number: '911' }], hospital: { name: 'Bayport General', emergency_department: true } });
    // The location's notes keep their words; the guard's phone number inside them is taken out.
    expect(location?.notes).toBe('Gate opens at 5. Night guard: [contact left out].');
    expect(byDate.notes).toEqual({ general: 'Breakfast from 05:30 at the ticket office.', safety: 'Wet planks on the pier.' });
  });

  it('lists people, gear and locations without their contact details', async () => {
    const people = await json('list_people');
    expect(people.people).toEqual([
      { id: IDS.robin, name: 'Robin Vale', role: 'dp', departments: ['camera', 'grip-electric'], title: 'Director of photography', full_view: null, plays: [] },
      { id: IDS.sam, name: 'Sam Ortiz', role: 'cast', departments: ['cast'], title: '', full_view: null, plays: ['MARA'] },
    ]);
    const gear = (await json('list_gear')).gear as Record<string, unknown>[];
    expect(gear.map((g) => g.name)).toEqual(['Alexa Mini LF', 'Cooke S4 32', 'SkyPanel S60', 'Boom kit Sennheiser']);
    expect(gear[0]).toMatchObject({ kind: 'camera_body', body: { letter: 'A', sensor_mode: 'Open Gate', sensor_width_mm: 36.7, sensor_height_mm: 25.54 } });
    expect(gear[2]).toMatchObject({ watts: 450, source: 'rental', owner: 'Bayport Lighting', day_rate: 85 });
    const withTrash = (await json('list_gear', { include_trashed: true })).gear as Record<string, unknown>[];
    expect(withTrash.find((g) => g.id === IDS.oldDolly)).toMatchObject({ name: 'Doorway dolly', trashed: true });
    const locations = (await json('list_locations')).locations as Record<string, unknown>[];
    expect(locations.map((l) => l.name)).toEqual(['Pier 9', 'Robin’s flat']);
    expect(locations[0]).toMatchObject({ status: 'confirmed', time_zone: 'America/New_York', country_code: 'US', has_place: true, photos: 1, light_reference: true });
    for (const location of locations) for (const key of ['address', 'parking', 'latitude', 'longitude', 'contact_phone', 'map_name']) expect(location, key).not.toHaveProperty(key);
  });

  it('gives a setup’s plan in metres, with its camera, light, sun and window', async () => {
    const plan = await json('get_plan', { scene: '12', setup: '1' });
    expect(plan.setup).toEqual({ id: IDS.setup1, number: 1, name: 'Window side' });
    expect(plan.room).toMatchObject({ id: IDS.room, name: 'Ticket office', ceiling_height_m: 2.7 });
    expect(plan.north).toMatchObject({ plan_rotation_deg: 0 });
    expect((plan.walls as unknown[]).length).toBe(4);
    expect(plan.openings).toEqual([expect.objectContaining({ id: IDS.window, kind: 'window', wall_id: IDS.wallS, along_m: 2, width_m: 1.2, sill_m: 0.9, top_m: 2.1, height_m: 1.2 })]);
    const [camera] = plan.cameras as Record<string, unknown>[];
    expect(camera).toMatchObject({ letter: 'A', lens: { from: 'frame', focal_mm: 32, squeeze: 1 }, sensor_mode: { name: 'Open Gate', width_mm: 36.7, height_mm: 25.54 }, frames: [{ id: IDS.shotA, number: '12A' }] });
    // The fixture's own: a 36.7 mm wide Open Gate frame (the 2.39:1 frame fitted inside keeps the width) on 32 mm,
    // 2 × atan(36.7 / 64) = 59.663°.
    expect((camera?.field_of_view as Record<string, number>).horizontal_deg).toBeCloseTo(59.66, 2);
    expect(plan.lights).toEqual([expect.objectContaining({ id: IDS.light, watts: 450, watts_from: 'gear', height_m: 2.1 })]);
    expect(plan.watts).toEqual({ total_known: 450, lights: 1, lights_without_watts: 0 });
    const sun = (plan.items as Record<string, unknown>[]).find((i) => i.id === IDS.sun);
    expect(sun?.sun).toMatchObject({ place: { source: 'location', location: { id: IDS.pier } }, date: { source: 'shootDay', date: '2026-11-18' }, zone: { zone: 'America/New_York', from: 'location' } });
    const [window] = plan.windows as Record<string, unknown>[];
    expect(window).toMatchObject({ id: IDS.window, wall: 'outside', facing: { point: 'S' }, missing: null });
    expect((window?.hours as unknown[]).length).toBeGreaterThan(0);
    // Without a setup: the scene's room and its blocking only.
    const room = await json('get_plan', { scene: '12' });
    expect(room.setup).toBeNull();
    expect(room.cameras).toEqual([]);
  });

  it('lists suggestions with the app’s flags in words, a contact field left out', async () => {
    const { suggestions } = (await json('list_suggestions')) as { suggestions: Record<string, unknown>[] };
    expect(suggestions.map((s) => s.id)).toEqual([IDS.lensSuggestion, IDS.phoneSuggestion]);
    // An assistant's suggestion (source mcp, 7.6 round 3): its field names and its target as the records name it, never
    // its values or its note.
    expect(suggestions[0]).toMatchObject({ kind: 'update', status: 'pending', target: { id: IDS.shotA, type: 'shot', label: 'SC 12 · 12A' }, fields: ['t_stop'], can_apply: true });
    expect(suggestions[0]).not.toHaveProperty('data');
    expect(suggestions[0]).not.toHaveProperty('note');
    expect(suggestions[1]).toMatchObject({ data: { props: { title: 'DP' }, before: {} }, fields_left_out: ['phone'], can_apply: false });
    expect((suggestions[1]?.flags as { words: string }[]).every((f) => f.words.length > 0)).toBe(true);
  });

  it('never returns a contact detail, from any tool, trashed items included', async () => {
    const values = [...Object.values(CONTACTS).map(String), '+1 555 0177', '+1 555 0999', 'office@harbor.example', 'IMG_4012.JPG', 'C:/Users/robin'];
    for (const { name, arguments: args } of EVERY_CALL) {
      const answer = await call(client, name, args);
      expect(answer.isError, `${name} ${answer.text}`).toBe(false);
      for (const value of values) expect(answer.text, `${name} ${JSON.stringify(args)}`).not.toContain(value);
      // Coordinates as the file holds them, and cut to four places as a lookup would send them.
      for (const n of [CONTACTS.latitude, CONTACTS.longitude, CONTACTS.ownLatitude, CONTACTS.photoLatitude]) expect(answer.text, name).not.toContain(n.toFixed(4));
    }
  });

  it('gives stored contact details when the project’s own switch is on, read from the file it opened (Kevin, Dec 6)', async () => {
    const opened = folder.path('Pier Run.sbd');
    await writeHarborLights(opened, { contacts: true });
    const on = await connect([opened]);
    try {
      const people = await call(on, 'list_people');
      expect(people.isError, people.text).toBe(false);
      const robin = (JSON.parse(people.text) as { people: Record<string, unknown>[] }).people.find((p) => p.id === IDS.robin);
      expect(robin).toMatchObject({ phone: CONTACTS.robinPhone, email: CONTACTS.robinEmail });
      const locations = await call(on, 'list_locations');
      for (const value of [CONTACTS.address, CONTACTS.contactPhone, CONTACTS.contactEmail, CONTACTS.parking]) expect(locations.text).toContain(value);
      // Still never: a person's own fields, a location's, a photo's place and time, a suggested phone, a stored path.
      for (const { name, arguments: args } of EVERY_CALL) {
        const answer = await call(on, name, args);
        expect(answer.isError, `${name} ${answer.text}`).toBe(false);
        for (const value of [CONTACTS.personCustom, '+1 555 0177', CONTACTS.photoTakenAt, '+1 555 0999', 'IMG_4012.JPG', 'C:/Users/robin']) expect(answer.text, name).not.toContain(value);
      }
    } finally {
      await on.close();
    }
    // The same server's other project, switch off, as before.
    const off = await call(client, 'list_people');
    expect(off.text).not.toContain(CONTACTS.robinPhone);
  });

  it('reads a department marked no from the file it opened, exempts no one, and hides nothing until departments have files (Kevin, Dec 6)', async () => {
    const flagged = folder.path('Sound Says No.sbd');
    await writeHarborLights(flagged, { soundMarkedNo: true });
    // The context every tool is given: sound hidden, read from its department record; no one exempt.
    const flaggedData = await readProject(flagged);
    const plainData = await readProject(project);
    const context = toolContext(flaggedData, 'storiiboard-test');
    expect([...(context.departments?.hidden ?? [])]).toEqual(['sound']);
    expect(context.departments?.exempt.size).toBe(0);
    expect(toolContext(plainData, 'storiiboard-test').departments?.hidden.size).toBe(0);
    // Over stdio, every tool answers as for the same project unflagged: the boom kit carries sound but is no file of it.
    // Only what differs between two files written apart is set aside: the project's id, its file name, record times.
    const same = (text: string, data: typeof plainData, name: string) =>
      text.replaceAll(data.projectId, 'PROJECT').replaceAll(`"file_name":"${name}"`, '"file_name":"FILE"').replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, 'TIME');
    const marked = await connect([flagged]);
    try {
      for (const { name, arguments: args } of EVERY_CALL) {
        const answer = await call(marked, name, args);
        const plain = await call(client, name, args);
        expect(answer.isError, `${name} ${answer.text}`).toBe(false);
        expect(same(answer.text, flaggedData, 'Sound Says No'), `${name} ${JSON.stringify(args)}`).toBe(same(plain.text, plainData, 'Harbor Lights'));
      }
      expect((await call(marked, 'list_gear')).text).toContain('Boom kit Sennheiser');
    } finally {
      await marked.close();
    }
  });

  // D.8 (Kevin, Dec 12): a department's own notes on a frame go out with it in list_shots, through the shared filter; a
  // department marked "the assistant may not read" keeps its notes in, and a note in the Trash never goes.
  describe('department notes', () => {
    const NOTE_MARKERS = ['HL-SOUND-NOTE', 'HL-CAMERA-NOTE', 'HL-WARDROBE-NOTE', 'HL-TRASHED-NOTE', 'HL-SOUND-SUGGESTED'];
    /** list_suggestions with every status and the Trash: the copy's two suggestions on sound's note among them. */
    const allSuggestions = async (c: Client) => {
      const answer = await call(c, 'list_suggestions', { status: 'all', include_trashed: true });
      expect(answer.isError, answer.text).toBe(false);
      return answer.text;
    };
    /** Every answer of every read tool and of run_checks, as the assistant would read it. */
    const everyText = async (c: Client): Promise<string[]> => {
      const texts: string[] = [];
      for (const { name, arguments: args } of [...EVERY_CALL, { name: 'run_checks', arguments: {} }]) {
        const answer = await call(c, name, args);
        expect(answer.isError, `${name} ${answer.text}`).toBe(false);
        texts.push(answer.text);
      }
      return texts;
    };
    const notesOf = async (c: Client, args: Record<string, unknown>) =>
      (JSON.parse((await call(c, 'list_shots', args)).text) as { shots: { number: string; notes: { department: string; text: string }[] }[] }).shots.map((s) => [s.number, s.notes]);

    it('lists a frame’s department notes in call-sheet order, scrubbed, none from the Trash', async () => {
      const path = folder.path('Ferry Notes.sbd');
      await writeHarborLights(path, { departmentNotes: true });
      const c = await connect([path]);
      try {
        const camera = withoutContacts(DEPARTMENT_NOTES.shotA.camera.note);
        expect(camera).not.toContain('555 0166');
        expect(camera).toContain('HL-CAMERA-NOTE: B body on the dolly.');
        const twelveA = [
          { department: 'camera', text: camera },
          { department: 'wardrobe', text: DEPARTMENT_NOTES.shotA.wardrobe.note },
          { department: 'sound', text: DEPARTMENT_NOTES.shotA.sound.note },
        ];
        expect(await notesOf(c, { scene: '12' })).toEqual([
          ['12A', twelveA],
          ['12B', []],
        ]);
        // 13A is in the Trash, with its scene: listed when asked, its note never.
        expect(await notesOf(c, { include_trashed: true })).toEqual([
          ['12A', twelveA],
          ['12B', []],
          ['13A', []],
        ]);
        for (const text of await everyText(c)) {
          expect(text).not.toContain('HL-TRASHED-NOTE');
          expect(text).not.toContain('555 0166');
        }
        // Unmarked, sound's copy's change of its note is listed with both notes, the live one and the one in the Trash.
        const suggestions = JSON.parse(await allSuggestions(c)) as { suggestions: { id: string; data: unknown; trashed?: boolean }[] };
        const fromCopy = suggestions.suggestions.filter((s) => s.id === IDS.soundNoteSuggestion || s.id === IDS.trashedSoundNoteSuggestion);
        expect(fromCopy.map((s) => [s.id, s.trashed ?? false])).toEqual([
          [IDS.soundNoteSuggestion, false],
          [IDS.trashedSoundNoteSuggestion, true],
        ]);
        for (const s of fromCopy) {
          expect(s.data).toEqual({
            props: { department_status: { sound: { note: withoutContacts(SOUND_SUGGESTED_NOTE) } } },
            before: { department_status: { sound: { note: withoutContacts(DEPARTMENT_NOTES.shotA.sound.note) } } },
          });
        }
      } finally {
        await c.close();
      }
    });

    it('never sends a note of a department marked no, in any answer, and keeps the others', async () => {
      const path = folder.path('Ferry Notes Kept.sbd');
      await writeHarborLights(path, { departmentNotes: true, soundMarkedNo: true });
      const c = await connect([path]);
      try {
        const texts = await everyText(c);
        for (const text of texts) {
          expect(text).not.toContain('HL-SOUND-NOTE');
          expect(text).not.toContain('HL-SOUND-SUGGESTED');
        }
        // Sound's copy's two suggestions are still listed, as changes of nothing the assistant may read.
        const suggestions = await allSuggestions(c);
        for (const marker of ['HL-SOUND-NOTE', 'HL-SOUND-SUGGESTED']) expect(suggestions).not.toContain(marker);
        expect(suggestions).toContain(IDS.soundNoteSuggestion);
        expect(suggestions).toContain(IDS.trashedSoundNoteSuggestion);
        expect(texts.join('\n')).toContain('HL-CAMERA-NOTE');
        const [first] = (JSON.parse((await call(c, 'list_shots', { scene: '12' })).text) as { shots: Record<string, unknown>[] }).shots;
        expect(first?.notes).toEqual([
          { department: 'camera', text: withoutContacts(DEPARTMENT_NOTES.shotA.camera.note) },
          { department: 'wardrobe', text: DEPARTMENT_NOTES.shotA.wardrobe.note },
        ]);
        // Its ticks aren't its words: sound's Done stays.
        expect(first?.departments).toContainEqual({ department: 'sound', states: ['done'] });
        // Of the four notes, only the live frame's unmarked departments' go.
        for (const marker of NOTE_MARKERS) expect(texts.join('\n').includes(marker), marker).toBe(marker === 'HL-CAMERA-NOTE' || marker === 'HL-WARDROBE-NOTE');
      } finally {
        await c.close();
      }
    });
  });

  it('answers a bad argument as a tool error in words', async () => {
    const noScene = await call(client, 'list_shots', { scene: '99' });
    expect(noScene).toEqual({ isError: true, text: 'There\'s no scene numbered "99". The scenes are 12.' });
    const noSetup = await call(client, 'get_plan', { scene: '12', setup: '7' });
    expect(noSetup).toEqual({ isError: true, text: 'Scene 12 has no setup "7". Its setups are 1.' });
    const noDay = await call(client, 'get_call_sheet', { day: '2027-01-01' });
    expect(noDay).toEqual({ isError: true, text: 'There\'s no shoot day "2027-01-01". The days are 1 (2026-11-18).' });
    // In our words, never zod's list of issues (round 2).
    expect(await call(client, 'list_scenes', { include_trashed: 'yes' })).toEqual({ isError: true, text: 'list_scenes: include_trashed is true or false.' });
    expect(await call(client, 'get_call_sheet', {})).toEqual({ isError: true, text: 'get_call_sheet: day is needed: day is a date as text (YYYY-MM-DD) or a day number ("3").' });
    expect(await call(client, 'list_shots', { scene: 12, include_trashed: 1 })).toEqual({
      isError: true,
      text: 'list_shots: scene is a scene number as text, as on the slate ("12", "4A"); include_trashed is true or false.',
    });
    expect(await call(client, 'list_suggestions', { status: 'maybe' })).toEqual({ isError: true, text: 'list_suggestions: status is pending, approved, rejected or all.' });
    expect((await call(client, 'no_such_tool', {})).text).toMatch(/^There's no tool named no_such_tool\. The tools are project_summary, /);
    const elsewhere = await call(client, 'project_summary', { project: folder.path('Other.sbd') });
    expect(elsewhere).toEqual({ isError: true, text: 'This server reads only Harbor Lights.' });
    const byName = await call(client, 'project_summary', { project: 'Harbor Lights' });
    expect(byName.isError).toBe(false);
  });

  it('reads the script in parts within the cap, and says so when none is kept (7.7)', async () => {
    expect(await call(client, 'read_script', { limit: 200_001 })).toEqual({ isError: true, text: 'read_script: limit is a whole number of characters, from 1 to 200,000.' });
    expect(await call(client, 'read_script', { offset: -1 })).toEqual({
      isError: true,
      text: 'read_script: offset is a whole number of characters from the start of the text, 0 or more.',
    });
    // This fixture imported no script: an answer, not an error.
    expect(await json('read_script')).toMatchObject({ kept: false });
  });

  it('gives a part of the kept script that is exactly the slice of the whole answer, through the server’s own call (7.7 round 3)', async () => {
    const scriptFolder = makeTestFolder();
    try {
      const path = scriptFolder.path('Ticket Office.sbd');
      const text = 'INT. TICKET OFFICE - DAWN\n\nMara walks down 21 Main Street to the office.\n';
      const made = await createProject(path, { driver: nodeDriver, backups: false });
      const bytes = new TextEncoder().encode(text);
      const sha = createHash('sha256').update(text, 'utf8').digest('hex');
      const create = (id: string, type: SbdRecord['type'], sortKey: string, props: SbdRecord['props']): Change => ({ kind: 'create', record: { id, type, parentId: made.projectId, sortKey, props } });
      await apply(
        made.file,
        [
          create('32000000-0000-4000-8000-000000000001', 'location', 'a0001', { name: 'Ticket office', address: '1 Main St' }),
          create('32000000-0000-4000-8000-000000000002', 'media', 'a0002', {
            kind: 'script',
            file: sha,
            source_name: 'Ticket Office.fountain',
            format: 'fountain',
            byte_size: bytes.length,
            imported_at: '2026-12-06T09:30:00.000Z',
          }),
        ],
        { alsoWrite: [textFileStatement(sha, bytes, SCRIPT_MIME, new Date())] },
      );
      await made.close();
      const c = await connect([path]);
      try {
        const read = async (args: Record<string, unknown>) => {
          const answer = await call(c, 'read_script', args);
          expect(answer.isError, answer.text).toBe(false);
          return JSON.parse(answer.text) as Record<string, unknown>;
        };
        const whole = String((await read({})).text);
        // "21 Main Street" isn't the stored "1 Main St": the whole keeps it.
        expect(whole).toContain('21 Main Street');
        const at = whole.indexOf('21 Main Street') + 1;
        expect(whole.slice(at).startsWith('1 Main Street')).toBe(true);
        for (const limit of [3, 9, 13, 40]) {
          const part = await read({ offset: at, limit });
          // The part starts at "1 Main Street", and is the whole's slice: never redacted by where it was cut.
          expect(String(part.text).startsWith('1 Main Street'.slice(0, limit)), String(limit)).toBe(true);
          const end = typeof part.next_offset === 'number' ? part.next_offset : whole.length;
          expect(part.text, String(limit)).toBe(whole.slice(at, end));
        }
      } finally {
        await c.close();
      }
    } finally {
      scriptFolder.remove();
    }
  });

  it('scrubs a refusal’s words, which can repeat what the assistant asked for (round 3)', async () => {
    expect(await call(client, 'list_shots', { scene: '+1 555 0123' })).toEqual({ isError: true, text: 'There\'s no scene numbered "[contact left out]". The scenes are 12.' });
    expect(await call(client, 'get_call_sheet', { day: 'r@example.com' })).toEqual({ isError: true, text: 'There\'s no shoot day "[contact left out]". The days are 1 (2026-11-18).' });
    expect((await call(client, 'no_such_tool_5550123456', {})).text).toMatch(/^There's no tool named no_such_tool_\[contact left out\]\. The tools are /);
  });

  it('refuses a missing file, a newer one and an older one in words, changing none', async () => {
    const newer = folder.path('Newer.sbd');
    const older = folder.path('Older.sbd');
    copyFileSync(project, newer);
    copyFileSync(project, older);
    setSchemaVersion(newer, SCHEMA_VERSION + 1);
    setSchemaVersion(older, SCHEMA_VERSION - 1);
    const newerBytes = readFileSync(newer);
    const olderBytes = readFileSync(older);
    const c = await connect([folder.path('Missing.sbd'), newer, older]);
    try {
      expect(await call(c, 'project_summary', { project: 'Missing' })).toEqual({ isError: true, text: "There's no project file at that path." });
      const newerAnswer = (await call(c, 'project_summary', { project: 'Newer' })).text;
      expect(newerAnswer).toMatch(/^This project was saved by a newer version of Storiiboard/);
      // The server's remedy, not the app's (round 2).
      expect(newerAnswer).toContain('Rebuild the server (npm run build --prefix mcp) after updating Storiiboard.');
      const old = await call(c, 'list_scenes', { project: 'Older' });
      expect(old.isError).toBe(true);
      expect(old.text).toMatch(/^This project was saved by an older version of Storiiboard/);
      expect((await call(c, 'project_summary')).text).toBe('Name the project: Missing, Newer, Older.');
    } finally {
      await c.close();
    }
    expect(readFileSync(newer).equals(newerBytes)).toBe(true);
    expect(readFileSync(older).equals(olderBytes)).toBe(true);
  });

  it('refuses a file in WAL mode before SQLite opens it, and nothing appears beside it', async () => {
    const walFolder = makeTestFolder();
    try {
      const path = walFolder.path('Harbor Lights.sbd');
      copyFileSync(project, path);
      const db = new DatabaseSync(path);
      db.exec('PRAGMA journal_mode = WAL');
      db.close();
      // Header bytes 18 and 19 now say WAL; closing took the -wal and -shm files away.
      expect([...readFileSync(path).subarray(18, 20)]).toEqual([2, 2]);
      const bytes = readFileSync(path);
      const before = listing(walFolder.dir);
      expect(before.map((line) => line.split('|')[0])).toEqual(['Harbor Lights.sbd']);
      const c = await connect([path]);
      try {
        expect(await call(c, 'project_summary')).toEqual({ isError: true, text: OPEN_ONCE });
        expect(listing(walFolder.dir)).toEqual(before);
      } finally {
        await c.close();
      }
      expect(readFileSync(path).equals(bytes)).toBe(true);
      expect(listing(walFolder.dir)).toEqual(before);
    } finally {
      walFolder.remove();
    }
  });

  it('numbers a name two of its projects share, in the order it was given them, and never names their folders', async () => {
    const east = makeTestFolder();
    const west = makeTestFolder();
    try {
      mkdirSync(east.path('East'));
      mkdirSync(west.path('West'));
      const one = east.path('East', 'Harbor Lights.sbd');
      const two = west.path('West', 'Harbor Lights.sbd');
      copyFileSync(project, one);
      copyFileSync(project, two);
      const c = await connect([one, two]);
      try {
        // Round 3: numbered, never by folder (a folder can name a person or a client).
        const shared = await call(c, 'project_summary', { project: 'Harbor Lights' });
        expect(shared).toEqual({ isError: true, text: '2 projects are named Harbor Lights: name one as Harbor Lights (1) or Harbor Lights (2).' });
        const unnamed = await call(c, 'project_summary');
        expect(unnamed.text).toBe('Name the project: Harbor Lights (1), Harbor Lights (2).');
        for (const answer of [shared, unnamed]) {
          expect(answer.text).not.toContain('East');
          expect(answer.text).not.toContain('West');
        }
        // The label it gave is a name it takes, as is a path; in another case only where the system's names ignore case
        // (Windows and the Mac), as the server's own `same` reads them (found on CI's Linux, Nov 21).
        expect((await call(c, 'project_summary', { project: 'Harbor Lights (1)' })).isError).toBe(false);
        const caseless = process.platform === 'win32' || process.platform === 'darwin';
        expect((await call(c, 'project_summary', { project: 'harbor lights (2)' })).isError).toBe(!caseless);
        expect((await call(c, 'project_summary', { project: two })).isError).toBe(false);
      } finally {
        await c.close();
      }
    } finally {
      east.remove();
      west.remove();
    }
  });

  it('never numbers a shared name as another file is named, and reads the same path given twice as one project (round 4)', async () => {
    const east = makeTestFolder();
    const west = makeTestFolder();
    try {
      mkdirSync(east.path('East'));
      mkdirSync(west.path('West'));
      const one = east.path('East', 'Harbor Lights.sbd');
      const two = west.path('West', 'Harbor Lights.sbd');
      const named = east.path('East', 'Harbor Lights (2).sbd');
      for (const path of [one, two, named]) copyFileSync(project, path);
      // `one` given twice: one project, so the name is still shared by two.
      const c = await connect([one, two, named, one]);
      try {
        const unnamed = await call(c, 'project_summary');
        expect(unnamed.text).toBe('Name the project: Harbor Lights (1), Harbor Lights (3), Harbor Lights (2).');
        const shared = await call(c, 'project_summary', { project: 'Harbor Lights' });
        expect(shared.text).toBe('2 projects are named Harbor Lights: name one as Harbor Lights (1) or Harbor Lights (3).');
        // Each label and the real file's own name each open one project.
        for (const label of ['Harbor Lights (1)', 'Harbor Lights (2)', 'Harbor Lights (3)']) expect((await call(c, 'project_summary', { project: label })).isError, label).toBe(false);
      } finally {
        await c.close();
      }
      // The same path twice, and nothing else: one project, needing no name.
      const twice = await connect([one, one]);
      try {
        expect((await call(twice, 'project_summary')).isError).toBe(false);
      } finally {
        await twice.close();
      }
    } finally {
      east.remove();
      west.remove();
    }
  });

  it('is built into one file that imports only Node’s crypto, fs, http, path and sqlite, the SDK’s stdio and web-standard HTTP servers and zod, with its packages left outside', () => {
    const bundle = readFileSync(join(outside, 'server.js'), 'utf8');
    const imports = [...bundle.matchAll(/^import\b.*?from\s*"([^"]+)";?$/gm)].map((m) => m[1]);
    expect([...new Set(imports)].sort()).toEqual([
      '@modelcontextprotocol/sdk/server/mcp.js',
      '@modelcontextprotocol/sdk/server/stdio.js',
      // Local HTTP (7.10): the web-standard transport, without @hono/node-server.
      '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js',
      // The call request's schema (round 2): calls are answered by the server's own argument check.
      '@modelcontextprotocol/sdk/types.js',
      'node:crypto',
      'node:fs',
      'node:http',
      'node:path',
      'node:sqlite',
      'zod',
    ]);
    expect(bundle).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|\brequire\s*\(/);
    // A dynamic import is held to the same list (round 3): one plain string literal, naming a module in it.
    const allowed = new Set(imports);
    for (const call of bundle.matchAll(/\bimport\s*\(/g)) {
      const named = /^\s*(['"])([^'"`$\\]+)\1\s*\)/.exec(bundle.slice(call.index + call[0].length));
      expect(named?.[2], bundle.slice(call.index, call.index + 80)).toBeDefined();
      expect(allowed.has(named?.[2] ?? ''), named?.[2]).toBe(true);
    }
    // Round 4: the same on the code with its comments left out, so a comment can't hide a call or stand in for one.
    const code = withoutComments('server.js', bundle);
    for (const call of code.matchAll(/\bimport\s*\(/g)) {
      const named = /^\s*(['"])([^'"`$\\]+)\1\s*\)/.exec(code.slice(call.index + call[0].length));
      expect(named?.[2], code.slice(call.index, call.index + 80)).toBeDefined();
      expect(allowed.has(named?.[2] ?? ''), named?.[2]).toBe(true);
    }
    // A side-effect import (`import "…"`) and a re-export (`export … from "…"`) reach a module too: the same list.
    const sideEffects = [...bundle.matchAll(/^\s*import\s*(['"])([^'"]+)\1/gm)].map((m) => m[2] ?? '');
    const reExports = [...bundle.matchAll(/^\s*export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"]+)\1/gm)].map((m) => m[2] ?? '');
    for (const name of [...sideEffects, ...reExports]) expect(allowed.has(name), name).toBe(true);
    // And the bans the sources are held to (boundary.test.ts), on what actually runs.
    expect(bundle).not.toMatch(/\beval\b/);
    expect(functionAsValue('server.js', bundle)).toEqual([]);
    expect(bundle).not.toMatch(/process\s*\.\s*dlopen/);
    expect(bundle).not.toMatch(/\.constructor\s*\(/);
  });

  it('runs Kevin’s probe: the Node it runs on, and node:sqlite opening a file read-only', async () => {
    // Any probe folder already there (another run's) is left out of the count.
    const probeFolders = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('storiiboard-probe-')));
    const c = new Client({ name: 'storiiboard-test', version: '0.0.0' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(mcp, 'probe', 'probe.mjs')], stderr: 'ignore' }));
    try {
      const answer = await call(c, 'node_check');
      expect(answer.isError).toBe(false);
      const check = JSON.parse(answer.text) as Record<string, unknown>;
      expect(check.node).toBe(process.version);
      expect(check.sqlite).toMatch(/^opened read-only, SQLite \d+\.\d+/);
      // What the server needs of node:sqlite, as the probe finds it (round 2), errors by their codes only.
      expect(check).toMatchObject({ set_return_arrays: 'function', columns: 'function' });
      expect(check.read_only_option).toMatch(/^honoured: a write is refused \(SQLite \d+\)$/);
      // Its temp file is gone with its folder.
      expect(readdirSync(tmpdir()).filter((name) => name.startsWith('storiiboard-probe-') && !probeFolders.has(name))).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('leaves the project file and its folder exactly as they were after a session of every tool', async () => {
    const copyFolder = makeTestFolder();
    try {
      const path = copyFolder.path('Harbor Lights.sbd');
      copyFileSync(project, path);
      const bytes = readFileSync(path);
      const before = listing(copyFolder.dir);
      const c = await connect([path]);
      try {
        for (const { name, arguments: args } of EVERY_CALL) expect((await call(c, name, args)).isError, name).toBe(false);
        // While the session is open, too: no journal, lock or backup beside it.
        expect(listing(copyFolder.dir)).toEqual(before);
      } finally {
        await c.close();
      }
      expect(readFileSync(path).equals(bytes)).toBe(true);
      expect(listing(copyFolder.dir)).toEqual(before);
    } finally {
      copyFolder.remove();
    }
  });
});
