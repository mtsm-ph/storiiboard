import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TAKEN_OUT } from '../../src/core/model/assistantView';
import { ASSISTANT_TOOLS } from '../../src/core/model/assistantTools';
import type { SbdRecord } from '../../src/core/model/record';
import { reviewSuggestion } from '../../src/core/model/suggestion';
import { apply, getRecord, type Change } from '../../src/core/ops/ops';
import { applySuggestion, bringInChangeFile } from '../../src/core/ops/suggestions';
import { readChangeFile } from '../../src/core/storage/changeFile';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { openProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { guardedAnswer } from '../src/guard';
import { readProject } from '../src/project';
import { checkedChangeFile, reserveWrittenSizeUncached, suggestBreakdown, type BreakdownArgs } from '../src/propose';
import { listScenes, ToolError } from '../src/tools';
import { writeProposal } from '../src/write';
import { CONTACTS, IDS, writeHarborLights } from './fixture';

// suggest_breakdown (7.7, Phase 7 decisions 9 and 16), called as the server calls it, on "Harbor Lights" (made-up
// people: Robin Vale, Sam Ortiz) with scene 12's props list holding two lines: one change file of `update` suggestions,
// one a scene a list that gains a line, which 7.1's reader takes and the app applies with the details' own edit; every
// refusal in words that depend on what was sent and what the tools show, never on stored text they hide.

const base = makeTestFolder();
const original = base.path('Harbor Lights.sbd');
const SUGGESTIONS = 'Harbor Lights Suggestions';
const CLIENT = 'Claude Desktop';
const folders: ReturnType<typeof makeTestFolder>[] = [];

beforeAll(async () => {
  await writeHarborLights(original);
  const project = await openProject(original, { driver: nodeDriver, backups: false });
  await apply(project.file, [{ kind: 'update', id: IDS.scene12, set: { breakdown_props: ['Brass lantern', 'Ticket stub'] } }]);
  await project.close();
}, 120_000);

afterAll(() => {
  for (const folder of folders) folder.remove();
  base.remove();
});

/** A fresh copy of the fixture, with `changes` applied: its folder and path. */
async function fresh(changes: Change[] = []): Promise<{ dir: string; path: string }> {
  const folder = makeTestFolder();
  folders.push(folder);
  const path = folder.path('Harbor Lights.sbd');
  copyFileSync(original, path);
  if (changes.length > 0) {
    const project = await openProject(path, { driver: nodeDriver, backups: false });
    await apply(project.file, changes);
    await project.close();
  }
  return { dir: folder.dir, path };
}

/** The call as the server makes it: the proposal checked and written, its answer guarded; or the refusal's words. */
async function call(path: string, args: BreakdownArgs): Promise<{ ok: true; answer: string } | { ok: false; words: string }> {
  const data = await readProject(path);
  const context = { data, client: CLIENT };
  try {
    return { ok: true, answer: JSON.stringify(guardedAnswer(data.records, writeProposal(context, suggestBreakdown(context, args)))) };
  } catch (error) {
    if (error instanceof ToolError) return { ok: false, words: error.message };
    throw error;
  }
}

const changeFiles = (dir: string): string[] => (existsSync(join(dir, SUGGESTIONS)) ? readdirSync(join(dir, SUGGESTIONS)).filter((n) => n.endsWith('.sbdchanges')) : []);

/** An answer with its ids made alike. */
const alike = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID');

describe('suggest_breakdown (7.7)', () => {
  it('is on the tools list, a propose tool, with its words', () => {
    expect(ASSISTANT_TOOLS.find((t) => t.name === 'suggest_breakdown')).toEqual({ name: 'suggest_breakdown', kind: 'propose', words: 'assistant.tool.suggest_breakdown' });
  });

  it('writes one change file: an update a list that gains a line, the list as it was then the new lines', async () => {
    const { dir, path } = await fresh();
    const said = await call(path, { scenes: [{ scene: 'SC 12', props: [' brass LANTERN', 'Oil drum', 'oil drum', 'Rope coil'], wardrobe: [], vfx: ['Sky replacement'] }], note: 'From the script.' });
    if (!said.ok) throw new Error(said.words);
    const answer = JSON.parse(said.answer) as { written: { suggestions: number }; suggestions: { kind: string; target: string; says: string }[] };
    expect(answer.written.suggestions).toBe(2);
    expect(answer.suggestions.map(({ kind, target, says }) => ({ kind, target, says }))).toEqual([
      { kind: 'update', target: 'SC 12', says: 'Add 2 lines to SC 12’s props.' },
      { kind: 'update', target: 'SC 12', says: 'Add 1 line to SC 12’s VFX.' },
    ]);
    const [name] = changeFiles(dir);
    const bytes = new Uint8Array(readFileSync(join(dir, SUGGESTIONS, name ?? '')));
    const data = await readProject(path);
    const read = readChangeFile(bytes, data.projectId);
    if (!read.ok) throw new Error(read.refusal.kind);
    const file = JSON.parse(new TextDecoder().decode(bytes)) as { suggestions: { kind: string; target: unknown; note: string; data: unknown }[] };
    expect(file.suggestions.map(({ kind, target, note, data: d }) => ({ kind, target, note, data: d }))).toEqual([
      {
        kind: 'update',
        target: { id: IDS.scene12, type: 'scene', label: 'SC 12', updated_at: data.records[IDS.scene12]?.updatedAt },
        note: 'From the script.',
        data: { props: { breakdown_props: ['Brass lantern', 'Ticket stub', 'Oil drum', 'Rope coil'] }, before: { breakdown_props: ['Brass lantern', 'Ticket stub'] } },
      },
      {
        kind: 'update',
        target: { id: IDS.scene12, type: 'scene', label: 'SC 12', updated_at: data.records[IDS.scene12]?.updatedAt },
        note: 'From the script.',
        data: { props: { breakdown_vfx: ['Sky replacement'] }, before: { breakdown_vfx: null } },
      },
    ]);
    // As the app reads them: no flag, each can be applied; brought in and applied, the lines land on the scene.
    const records: Record<string, SbdRecord> = { ...data.records };
    for (const s of read.file.suggestions) records[s.id] = { id: s.id, type: 'suggestion', parentId: data.projectId, sortKey: 'z', props: s.props, trashedAt: null, trashedBy: null, createdAt: '2026-12-06T10:00:00.000Z', updatedAt: '2026-12-06T10:00:00.000Z' };
    for (const s of read.file.suggestions) {
      const review = reviewSuggestion(records, data.projectId, s.id, data.slate);
      expect(review?.flags).toEqual([]);
      expect(review?.canApply).toBe(true);
    }
    const project = await openProject(path, { driver: nodeDriver, backups: false });
    try {
      expect((await bringInChangeFile(project.file, data.projectId, bytes)).ok).toBe(true);
      for (const s of read.file.suggestions) expect((await applySuggestion(project.file, data.projectId, s.id)).applied).toBe(true);
      const scene = await getRecord(project.file, IDS.scene12);
      expect(scene?.props.breakdown_props).toEqual(['Brass lantern', 'Ticket stub', 'Oil drum', 'Rope coil']);
      expect(scene?.props.breakdown_vfx).toEqual(['Sky replacement']);
    } finally {
      await project.close();
    }
  });

  it('takes a scene by its id, and list_scenes shows each list', async () => {
    const { path } = await fresh();
    const data = await readProject(path);
    const listed = listScenes({ data }, {}) as { scenes: { number: string; breakdown: Record<string, string[]> }[] };
    expect(listed.scenes.find((s) => s.number === '12')?.breakdown).toEqual({ props: ['Brass lantern', 'Ticket stub'], wardrobe: [], vehicles: [], stunts: [], vfx: [] });
    const said = await call(path, { scenes: [{ scene: IDS.scene12, stunts: ['Fall from the jetty'] }] });
    expect(said.ok).toBe(true);
  });

  it('refuses in words, and writes nothing, for what was sent and for a scene not there or in the Trash', async () => {
    const { dir, path } = await fresh();
    const refused = async (args: BreakdownArgs) => {
      const said = await call(path, args);
      if (said.ok) throw new Error('written');
      return said.words;
    };
    expect(await refused({ scenes: [{ scene: '12', props: ['x'.repeat(201)] }] })).toBe('Scene 1 of the call, props: a line is at most 200 characters.');
    expect(await refused({ scenes: [{ scene: '12', wardrobe: ['Yellow\noilskin'] }] })).toBe('Scene 1 of the call, wardrobe: a line is one line, with no line break.');
    expect(await refused({ scenes: [{ scene: '12', vfx: ['Tab\there'] }] })).toBe("Scene 1 of the call, VFX: a line can't hold a control or format character (the zero-width joiners aside).");
    // Round 3: a format character too (a bidi override), in the same words; the joiners U+200C and U+200D are text.
    expect(await refused({ scenes: [{ scene: '12', vfx: [`Sky ${String.fromCharCode(0x202e)}replaced`] }] })).toBe(
      "Scene 1 of the call, VFX: a line can't hold a control or format character (the zero-width joiners aside).",
    );
    expect(await refused({ scenes: [{ scene: '12', props: Array.from({ length: 201 }, (_, i) => `Line ${String(i)}`) }] })).toBe('Scene 1 of the call, props: at most 200 lines a list.');
    expect(await refused({ scenes: [{ scene: '12', props: ['  '] }] })).toBe("Scene 1 of the call, props: a line can't be empty.");
    expect(await refused({ scenes: [{ scene: '12', props: [`Call ${CONTACTS.robinPhone}`] }] })).toBe(
      'Scene 1 of the call, props: a line holds what reads as a phone number, an email, an address, coordinates or a map link. Contact details are never suggested: leave them out.',
    );
    expect(await refused({ scenes: [{ scene: '12' }] })).toBe('suggest_breakdown: give lines for at least one list (props, wardrobe, vehicles, stunts, vfx).');
    expect(await refused({ scenes: [{ scene: '99', props: ['Rope'] }] })).toBe('There\'s no scene numbered "99". The scenes are 12.');
    // Scene 13 is in the Trash: refused by its number and by its id, as the other tools refuse it.
    expect(await refused({ scenes: [{ scene: '13', props: ['Rope'] }] })).toBe('There\'s no scene numbered "13". The scenes are 12.');
    expect(await refused({ scenes: [{ scene: IDS.scene13, props: ['Rope'] }] })).toBe(`There's no scene numbered "${IDS.scene13}". The scenes are 12.`);
    expect(await refused({ scenes: [{ scene: '12', props: ['Rope'] }, { scene: 'SC 12', vfx: ['Rain'] }] })).toBe('SC 12 is named twice: give each scene once.');
    // Two lines held, 199 more: past 200, by the count list_scenes shows.
    expect(await refused({ scenes: [{ scene: '12', props: Array.from({ length: 199 }, (_, i) => `Line ${String(i)}`) }] })).toBe(
      'SC 12’s props would hold more than 200 lines (it holds 2): suggest fewer.',
    );
    // Every line already there: nothing to suggest.
    expect(await refused({ scenes: [{ scene: '12', props: ['TICKET STUB'] }] })).toBe('Nothing to suggest.');
    expect(changeFiles(dir)).toEqual([]);
    expect(existsSync(join(dir, SUGGESTIONS))).toBe(false);
  });

  it('refuses a stored list past its own bound in fixed words, whatever was sent', async () => {
    const { path } = await fresh([{ kind: 'update', id: IDS.scene12, set: { breakdown_props: ['x'.repeat(250)] } }]);
    const words = 'Nothing was written. SC 12: what the project holds in breakdown_props is more than a suggestion can carry. Change it in Storiiboard.';
    expect(await call(path, { scenes: [{ scene: '12', props: ['Rope'] }] })).toEqual({ ok: false, words });
    expect(await call(path, { scenes: [{ scene: '12', props: ['x'.repeat(250).slice(0, 200)] }] })).toEqual({ ok: false, words });
  });

  it('refuses a stored list with an entry that isn’t text as a newer version’s, whatever was sent (round 3)', async () => {
    const { dir, path } = await fresh([{ kind: 'update', id: IDS.scene12, set: { breakdown_props: ['Rope', { text: 'Oar', done: true }] } }]);
    const words = "Nothing was written. SC 12: breakdown_props was made by a newer version of Storiiboard and can't be changed here.";
    expect(await call(path, { scenes: [{ scene: '12', props: ['Net'] }] })).toEqual({ ok: false, words });
    expect(await call(path, { scenes: [{ scene: '12', props: ['Rope'] }] })).toEqual({ ok: false, words });
    expect(changeFiles(dir)).toEqual([]);
  });

  it('takes a line with a zero-width joiner, as a Persian or Devanagari word or an emoji sequence needs (round 3)', async () => {
    const { path } = await fresh();
    const said = await call(path, { scenes: [{ scene: '12', props: [`Pin ${String.fromCodePoint(0x1f469, 0x200d, 0x1f692)}`, `Sign ${String.fromCharCode(0x645, 0x6cc, 0x200c, 0x62e, 0x648, 0x627, 0x647, 0x645)}`] }] });
    expect(said.ok).toBe(true);
  });

  it('trims joiners at a line’s ends, refuses joiners alone as empty, and compares lines without them (round 4)', async () => {
    const zwnj = String.fromCharCode(0x200c);
    const zwj = String.fromCharCode(0x200d);
    const { dir, path } = await fresh();
    expect(await call(path, { scenes: [{ scene: '12', props: [`${zwj}${zwnj} ${zwj}`] }] })).toEqual({ ok: false, words: "Scene 1 of the call, props: a line can't be empty." });
    // A line already on the list but for a joiner, and the same line twice but for one: nothing new.
    expect(await call(path, { scenes: [{ scene: '12', props: [`Ticket${zwj} stub`, `Oil ${zwnj}drum`, 'Oil drum'] }] })).toMatchObject({ ok: true });
    const [name] = changeFiles(dir);
    const file = JSON.parse(readFileSync(join(dir, SUGGESTIONS, name ?? ''), 'utf8')) as { suggestions: { data: { props: Record<string, unknown> } }[] };
    expect(file.suggestions.map((s) => s.data.props)).toEqual([{ breakdown_props: ['Brass lantern', 'Ticket stub', `Oil ${zwnj}drum`] }]);
    // Joiners at the ends are trimmed as spaces are.
    const ends = await fresh();
    expect(await call(ends.path, { scenes: [{ scene: '12', props: [`${zwj} Rope coil${zwnj}`] }] })).toMatchObject({ ok: true });
    const [kept] = changeFiles(ends.dir);
    const written = JSON.parse(readFileSync(join(ends.dir, SUGGESTIONS, kept ?? ''), 'utf8')) as { suggestions: { data: { props: Record<string, unknown> } }[] };
    expect(written.suggestions.map((s) => s.data.props)).toEqual([{ breakdown_props: ['Brass lantern', 'Ticket stub', 'Rope coil'] }]);
  });

  it('adds to a list holding a contact a person typed: the free-text rule reads only the lines sent', async () => {
    const { path } = await fresh([{ kind: 'update', id: IDS.scene12, set: { breakdown_wardrobe: [`Cap from Robin, ${CONTACTS.robinPhone}`] } }]);
    const data = await readProject(path);
    const listed = JSON.stringify(guardedAnswer(data.records, listScenes({ data }, {})));
    expect(listed).toContain(`Cap from Robin, ${TAKEN_OUT}`);
    expect(listed).not.toContain(CONTACTS.robinPhone);
    const said = await call(path, { scenes: [{ scene: '12', wardrobe: ['Yellow oilskin'] }] });
    if (!said.ok) throw new Error(said.words);
    expect(said.answer).not.toContain(CONTACTS.robinPhone);
  });

  it('answers alike whether a line sent matches stored text the guard hides or not (round 4)', async () => {
    // The pier's address, which the guard hides, typed into a props line; a line sent as the same text or a character off.
    const changes: Change[] = [{ kind: 'update', id: IDS.scene12, set: { breakdown_vehicles: [`Van at ${CONTACTS.address}`] } }];
    const exact = await fresh(changes);
    const other = await fresh(changes);
    const a = await call(exact.path, { scenes: [{ scene: '12', vehicles: [`Van at ${CONTACTS.address}`] }] });
    const b = await call(other.path, { scenes: [{ scene: '12', vehicles: [`Van at ${CONTACTS.address.slice(0, -1)}x`] }] });
    if (!a.ok || !b.ok) throw new Error('refused');
    expect(alike(a.answer)).toBe(alike(b.answer));
    const size = (dir: string) => readFileSync(join(dir, SUGGESTIONS, changeFiles(dir)[0] ?? '')).byteLength;
    expect(size(exact.dir)).toBe(size(other.dir));
  });

  it('decides every size from what was sent and how many lines a list holds, never from the stored lines’ text (round 5)', async () => {
    const short = await readProject((await fresh([{ kind: 'update', id: IDS.scene12, set: { breakdown_props: ['A', 'B'] } }])).path);
    const long = await readProject((await fresh([{ kind: 'update', id: IDS.scene12, set: { breakdown_props: ['A'.repeat(200), 'B'.repeat(200)] } }])).path);
    const at = new Date('2026-12-06T10:00:00.000Z');
    const counted = (data: typeof short) => checkedChangeFile({ data, client: CLIENT }, suggestBreakdown({ data, client: CLIENT }, { scenes: [{ scene: '12', props: ['Rope'] }] }), at).reserveBytes;
    expect(counted(short)).toBe(counted(long));
    // The real files differ by the stored text, and each is within its reserve.
    const built = (data: typeof short) => checkedChangeFile({ data, client: CLIENT }, suggestBreakdown({ data, client: CLIENT }, { scenes: [{ scene: '12', props: ['Rope'] }] }), at);
    expect(built(long).bytes.byteLength).toBeGreaterThan(built(short).bytes.byteLength);
    expect(built(long).bytes.byteLength).toBeLessThanOrEqual(built(long).reserveBytes);
  });

  it('reserves a list not there as the `null` it is written as: 4 bytes (round 2)', () => {
    const bound = { kind: 'lines', most: 200, max: 200 } as const;
    expect(reserveWrittenSizeUncached(bound, null)).toBe(4);
    expect(reserveWrittenSizeUncached(bound, [])).toBe(2);
  });
});
