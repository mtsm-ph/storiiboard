import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TAKEN_OUT } from '../../src/core/model/assistantView';
import { SCRIPT_MIME } from '../../src/core/model/keptScript';
import type { Props } from '../../src/core/model/record';
import { textFileStatement } from '../../src/core/media/store';
import { apply } from '../../src/core/ops/ops';
import { docxText } from '../../src/core/script/docxText';
import { markdownText } from '../../src/core/script/markdownText';
import { pdfLayoutText, type PdfText } from '../../src/core/script/pdfLayout';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { createProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { guardedAnswer } from '../src/guard';
import { readProject, type ProjectData } from '../src/project';
import { DEFAULT_SCRIPT_CHARS, MAX_SCRIPT_CHARS, readScript } from '../src/script';
import type { ToolContext } from '../src/tools';

// read_script (7.7): the kept script a part at a time, its scene headings at their offsets, the Trash, and contacts
// taken out of the whole text before any part is cut from it. Made-up scripts and people only.

const SCRIPT_ID = '30000000-0000-4000-8000-000000000001';
const PERSON_ID = '30000000-0000-4000-8000-000000000002';
/** A stored phone of a made-up person, typed again in the script in a shape the free-text rule alone wouldn't take. */
const STORED_PHONE = '+1 555 0123';

const DRAFT = `Title: Harbor Lights

INT. TICKET OFFICE - DAWN #12#

Mara counts the till.

MARA
Last run tonight. Call the office on 555-0142 if the fog rolls in.

EXT. DECK - NIGHT #13#

Robin's pager reads 5 5 5 0 1 2 3.

.FLASHBACK - THE PIER

Water.
`;

const folder = makeTestFolder();
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** A project keeping `text` as its script (or none), with a person whose phone is stored. */
async function projectWith(name: string, text: string | null, script: Props = {}, trashed = false): Promise<ProjectData> {
  const path = folder.path(`${name}.sbd`);
  const project = await createProject(path, { driver: nodeDriver, backups: false });
  const p = project.projectId;
  const bytes = text === null ? null : new TextEncoder().encode(text);
  await apply(
    project.file,
    [
      { kind: 'create', record: { id: PERSON_ID, type: 'person', parentId: p, sortKey: 'a0001', props: { name: 'Robin Vale', role: 'dp', phone: STORED_PHONE } } },
      ...(text === null
        ? []
        : [
            {
              kind: 'create' as const,
              record: {
                id: SCRIPT_ID,
                type: 'media' as const,
                parentId: p,
                sortKey: 'a0002',
                props: { kind: 'script', file: sha(text), source_name: 'Harbor Lights.fountain', format: 'fountain', byte_size: bytes?.length ?? 0, imported_at: '2026-12-06T09:30:00.000Z', ...script },
              },
            },
          ]),
    ],
    { alsoWrite: bytes ? [textFileStatement(sha(text ?? ''), bytes, SCRIPT_MIME, new Date())] : [] },
  );
  if (trashed) await apply(project.file, [{ kind: 'trash', id: SCRIPT_ID }]);
  await project.close();
  return readProject(path, { scripts: true });
}

let data: ProjectData;
beforeAll(async () => {
  data = await projectWith('Harbor Lights', DRAFT);
});
afterAll(() => {
  folder.remove();
});

const context = (d: ProjectData = data): ToolContext => ({ data: d });
/** The answer as it leaves the server: the tool's, then the guard's last check. */
const answer = (d: ProjectData, args: Parameters<typeof readScript>[1] = {}) => guardedAnswer(d.records, readScript(context(d), args)) as Record<string, unknown>;

describe('read_script', () => {
  it('reads the kept script with its name, format, size and when, and every scene heading where it starts', () => {
    const read = answer(data);
    expect(read).toMatchObject({
      kept: true,
      source_name: 'Harbor Lights.fountain',
      format: 'fountain',
      imported_at: '2026-12-06T09:30:00.000Z',
      // 7.7 round 2: the size of the text given (title page left out, contacts scrubbed), never the stored text's.
      byte_size: new TextEncoder().encode(String(read.text)).length,
      offset: 0,
      limit: DEFAULT_SCRIPT_CHARS,
      next_offset: null,
    });
    const text = String(read.text);
    expect(read.total_chars).toBe(text.length);
    const scenes = read.scenes as { number: string | null; heading: string; at: number }[];
    expect(scenes.map((s) => [s.number, s.heading])).toEqual([
      ['12', 'INT. TICKET OFFICE - DAWN'],
      ['13', 'EXT. DECK - NIGHT'],
      [null, 'FLASHBACK - THE PIER'],
    ]);
    // Each offset is where its heading starts in the text as returned.
    expect(scenes.map((s) => text.slice(s.at, s.at + 12))).toEqual(['INT. TICKET ', 'EXT. DECK - ', '.FLASHBACK -']);
    // Never the hash or anything else of the record.
    expect(JSON.stringify(read)).not.toContain(sha(DRAFT));
  });

  it('takes out a phone number typed in the script, and a stored one typed again, before any part is cut', () => {
    const whole = String(answer(data).text);
    expect(whole).toContain(`Call the office on ${TAKEN_OUT} if the fog rolls in.`);
    expect(whole).toContain(`Robin's pager reads ${TAKEN_OUT}.`);
    expect(whole).not.toMatch(/555|0142/);
    // A part cut anywhere across where the numbers were never holds a piece of one. Round 3: where the number was in the
    // text returned (the title page left out), so the window straddles it.
    const around = whole.indexOf(`Call the office on ${TAKEN_OUT}`) + 'Call the office on '.length;
    expect(around).toBeGreaterThanOrEqual(20);
    for (let offset = around - 20; offset < around + 20; offset += 1) {
      for (const limit of [1, 3, 5, 9]) {
        const part = String(answer(data, { offset, limit }).text);
        expect(part, `${String(offset)}+${String(limit)}`).not.toMatch(/\d{2}/);
      }
    }
  });

  it('pages by offset and limit, says where the next part starts, and keeps to the cap', async () => {
    const whole = String(answer(data).text);
    const first = answer(data, { offset: 0, limit: 40 });
    expect(first).toMatchObject({ offset: 0, limit: 40, next_offset: 40, total_chars: whole.length });
    expect(first.text).toBe(whole.slice(0, 40));
    const second = answer(data, { offset: 40, limit: 40 });
    expect(second.text).toBe(whole.slice(40, 80));
    // Past the end: nothing, not an error; a negative offset or a limit past the cap is held to them.
    expect(answer(data, { offset: whole.length + 500 })).toMatchObject({ text: '', offset: whole.length, next_offset: null });
    expect(answer(data, { offset: -5, limit: 10 })).toMatchObject({ offset: 0, text: whole.slice(0, 10) });

    // A long script: 100,000 characters when the call doesn't say, at most 200,000.
    const long = `${DRAFT}\n${'The ferry rocks against the pier. '.repeat(9000)}\n\nINT. WHEELHOUSE - NIGHT\n\nMara steers.\n`;
    const big = await projectWith('Long', long);
    const plain = answer(big);
    expect(String(plain.text)).toHaveLength(DEFAULT_SCRIPT_CHARS);
    expect(plain.next_offset).toBe(DEFAULT_SCRIPT_CHARS);
    const most = answer(big, { limit: MAX_SCRIPT_CHARS + 50_000 });
    expect(most).toMatchObject({ limit: MAX_SCRIPT_CHARS, next_offset: MAX_SCRIPT_CHARS });
    expect(String(most.text)).toHaveLength(MAX_SCRIPT_CHARS);
    const scenes = plain.scenes as { heading: string; at: number }[];
    const last = scenes.at(-1);
    expect(last?.heading).toBe('INT. WHEELHOUSE - NIGHT');
    // A part can start at a scene.
    expect(String(answer(big, { offset: last?.at ?? 0, limit: 23 }).text)).toBe('INT. WHEELHOUSE - NIGHT');
  });

  it('reads a PDF’s kept text, its scenes by the layout reader', async () => {
    const at = (row: number, x: number, text: string): PdfText => ({ page: 1, x, y: 720 - row * 12, width: text.length * 7.2, text });
    const text = pdfLayoutText([at(2, 72, '12'), at(2, 108, 'INT. TICKET OFFICE - DAWN'), at(4, 108, 'Mara counts the till.'), at(6, 108, 'EXT. DECK - NIGHT')]);
    const pdf = await projectWith('From PDF', text, { format: 'pdf', source_name: 'Harbor Lights.pdf' });
    const read = answer(pdf);
    expect(read).toMatchObject({ format: 'pdf', source_name: 'Harbor Lights.pdf', text });
    const scenes = read.scenes as { number: string | null; heading: string; at: number }[];
    expect(scenes.map((s) => [s.number, s.heading, text.slice(s.at, s.at + 4)])).toEqual([
      ['12', 'INT. TICKET OFFICE - DAWN', 'INT.'],
      [null, 'EXT. DECK - NIGHT', 'EXT.'],
    ]);
  });

  it('says so when no script is kept, or its text isn’t in the file, never as an error', async () => {
    const none = await projectWith('No Script', null);
    expect(answer(none)).toEqual({ kept: false, note: expect.stringContaining('No script is kept in this project') as string });
    const lost = { ...data, scriptTexts: new Map<string, string | null>() };
    expect(answer(lost)).toEqual({ kept: false, note: expect.stringContaining("isn't in the project file") as string });
  });

  it('leaves a script in the Trash out unless asked, then reads it marked trashed', async () => {
    const binned = await projectWith('Binned', DRAFT, {}, true);
    expect(answer(binned)).toEqual({ kept: false, note: expect.stringContaining('No script is kept') as string });
    const asked = answer(binned, { include_trashed: true });
    expect(asked).toMatchObject({ kept: true, trashed: true, source_name: 'Harbor Lights.fountain' });
    expect(typeof asked.trashed_at).toBe('string');
  });

  it('answers the same whatever offset and limit are asked: they only cut the text', () => {
    const whole = String(answer(data).text);
    for (const [offset, limit] of [
      [0, 1],
      [7, 30],
      [100, 200_000],
    ] as const) {
      const part = answer(data, { offset, limit });
      expect(part.text).toBe(whole.slice(offset, Math.min(whole.length, offset + limit)));
      expect(part.scenes).toEqual(answer(data).scenes);
      expect(part.total_chars).toBe(whole.length);
    }
  });
});

// More script formats (Kevin, Dec 12): a kept script from plain text, Word or Markdown is the text the import read, read
// by Fountain's rules; what comes before its first heading (a title block, the writer's contact) is never given.
describe('read_script of a plain text, Word or Markdown script', () => {
  const COVER = ['Harbor Lights', 'Written by Robin Vale', 'robin.vale@example.com', '12 Quay Lane, Port Avon'] as const;
  const BODY = ['INT. TICKET OFFICE - DAWN #12#', 'Mara counts the till.', 'MARA', 'Last run tonight.', 'EXT. DECK - NIGHT #13#', 'Wind.'] as const;
  const kept: [string, string, string][] = [
    ['txt', 'Harbor Lights.txt', `${COVER.join('\n')}\n\n${BODY[0]}\n\n${BODY[1]}\n\n${BODY[2]}\n${BODY[3]}\n\n${BODY[4]}\n\n${BODY[5]}\n`],
    [
      'md',
      'Harbor Lights.md',
      markdownText(`# ${COVER[0]}\n\n*${COVER[1]}*\n[${COVER[2]}](mailto:${COVER[2]})\n${COVER[3]}\n\n## ${BODY[0]}\n\n${BODY[1]}\n\n**${BODY[2]}**\n${BODY[3]}\n\n**${BODY[4]}**\n\n${BODY[5]}\n`),
    ],
    ['docx', 'Harbor Lights.docx', docxText([...COVER, ...BODY])],
  ];

  it.each(kept)('reads a kept %s script with its format and its scenes’ places, never what comes before the first heading', async (format, name, text) => {
    const d = await projectWith(`Kept ${format}`, text, { format, source_name: name, byte_size: new TextEncoder().encode(text).length });
    const read = answer(d);
    expect(read).toMatchObject({ kept: true, format, source_name: name });
    const scenes = read.scenes as { number: string | null; heading: string; at: number }[];
    expect(scenes.map((s) => [s.number, s.heading])).toEqual([
      ['12', 'INT. TICKET OFFICE - DAWN'],
      ['13', 'EXT. DECK - NIGHT'],
    ]);
    const given = String(read.text);
    expect(scenes.map((s) => given.slice(s.at, s.at + 9))).toEqual(['INT. TICK', 'EXT. DECK']);
    expect(given.startsWith('INT. TICKET OFFICE - DAWN')).toBe(true);
    for (const line of ['Harbor Lights', 'Robin Vale', 'robin.vale', 'example.com', 'Quay Lane']) expect(given).not.toContain(line);
  });
});
