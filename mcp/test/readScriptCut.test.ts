import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TAKEN_OUT } from '../../src/core/model/assistantView';
import { SCRIPT_MIME } from '../../src/core/model/keptScript';
import type { SbdRecord } from '../../src/core/model/record';
import { textFileStatement } from '../../src/core/media/store';
import { apply, type Change } from '../../src/core/ops/ops';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { createProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { guardedAnswer } from '../src/guard';
import { readProject, type ProjectData } from '../src/project';
import { cutText, readScript, SCRIPT_GUARDED_WHOLE } from '../src/script';

// read_script, round 2 (7.7): a part is exactly a slice of the whole answer wherever it is cut (the guard runs once on
// the whole text, and the server doesn't guard the part again); cuts fall on code points; the title page is never
// given; and only a text blob within 5 MB is read. Made-up scripts, people and places only.

const SCRIPT_ID = '31000000-0000-4000-8000-000000000001';
const UUID_IN_TEXT = '30000000-0000-4000-8000-555012300001';

const DRAFT = `Title: Harbor Lights
Contact: Robin Vale
Address: 9 Quay Lane, Port Ellis

INT. TICKET OFFICE - DAWN #12#

Mara walks down 21 Main Street to the office.

The tide chart reads 40.71284 and the crate is tagged ${UUID_IN_TEXT} in chalk.

EXT. DECK - NIGHT #13#

Wind 🌊🌊 over the deck, and 𝒜 on the hull.
`;

const folder = makeTestFolder();
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** A project whose kept script names `file`, with `bytes` stored under that hash as `mime`. */
async function projectWith(name: string, text: string, options: { mime?: string; format?: string } = {}): Promise<ProjectData> {
  const path = folder.path(`${name}.sbd`);
  const project = await createProject(path, { driver: nodeDriver, backups: false });
  const p = project.projectId;
  const bytes = new TextEncoder().encode(text);
  const record = (id: string, type: SbdRecord['type'], sortKey: string, props: SbdRecord['props']): Change => ({ kind: 'create', record: { id, type, parentId: p, sortKey, props } });
  await apply(
    project.file,
    [
      record('31000000-0000-4000-8000-000000000002', 'person', 'a0001', { name: 'Robin Vale', role: 'dp', phone: '+1 555 0123' }),
      record('31000000-0000-4000-8000-000000000003', 'location', 'a0002', { name: 'Ticket office', address: '1 Main St', latitude: 40.7128, longitude: -74.006 }),
      record(SCRIPT_ID, 'media', 'a0003', {
        kind: 'script',
        file: sha(text),
        source_name: 'Harbor Lights.fountain',
        format: options.format ?? 'fountain',
        byte_size: bytes.length,
        imported_at: '2026-12-06T09:30:00.000Z',
      }),
    ],
    { alsoWrite: [textFileStatement(sha(text), bytes, options.mime ?? SCRIPT_MIME, new Date())] },
  );
  await project.close();
  return readProject(path, { scripts: true });
}

/** The answer as it leaves the server for this tool. */
const answer = (d: ProjectData, args: Parameters<typeof readScript>[1] = {}) =>
  guardedAnswer(d.records, readScript({ data: d }, args), SCRIPT_GUARDED_WHOLE) as Record<string, unknown>;

let data: ProjectData;
beforeAll(async () => {
  data = await projectWith('Harbor Lights', DRAFT);
});
afterAll(() => {
  folder.remove();
});

describe('read_script, cut anywhere', () => {
  it('gives exactly the slice of the whole answer for every offset and limit around an address, a coordinate and an id', () => {
    const whole = String(answer(data).text);
    // The whole answer as the guard decides it: "21 Main Street" isn't the stored "1 Main St"; the stored coordinate typed
    // to 5 places is taken out; the id stays whole.
    expect(whole).toContain('21 Main Street');
    expect(whole).toContain(`The tide chart reads ${TAKEN_OUT} and`);
    expect(whole).not.toContain('40.71');
    for (const marker of ['21 Main Street', TAKEN_OUT, UUID_IN_TEXT.slice(0, 8)]) {
      const around = whole.indexOf(marker);
      expect(around, marker).toBeGreaterThanOrEqual(0);
      for (let offset = Math.max(0, around - 4); offset <= around + marker.length + 30; offset += 1) {
        for (const limit of [1, 2, 3, 5, 9, 14, 21, 40]) {
          const part = answer(data, { offset, limit });
          const end = typeof part.next_offset === 'number' ? part.next_offset : whole.length;
          expect(part.text, `${String(offset)}+${String(limit)}`).toBe(whole.slice(Number(part.offset), end));
          expect(part.offset).toBe(offset);
        }
      }
    }
    // A part starting inside the id, the server's way, still holds its digits as the whole does: never taken out by the cut.
    const at = whole.indexOf(UUID_IN_TEXT) + 24;
    expect(answer(data, { offset: at, limit: 12 }).text).toBe(whole.slice(at, at + 12));
  });

  it('cuts on code points: never inside a pair, and paging one at a time over emoji ends', () => {
    const whole = String(answer(data).text);
    const wave = whole.indexOf('🌊');
    // A start inside a pair moves back to it; an end inside one moves back, or past it when that would give nothing.
    expect(answer(data, { offset: wave + 1, limit: 4 })).toMatchObject({ offset: wave, text: '🌊🌊' });
    expect(answer(data, { offset: wave, limit: 1 })).toMatchObject({ text: '🌊', next_offset: wave + 2 });
    expect(answer(data, { offset: wave, limit: 3 })).toMatchObject({ text: '🌊', next_offset: wave + 2 });
    expect(cutText('a🌊b', 0, 2)).toEqual({ offset: 0, end: 1 });
    expect(cutText('🌊', 1, 1)).toEqual({ offset: 0, end: 2 });
    // Paging with limit 1 from the first wave to the end: every call moves forward, and the parts make the whole.
    let offset: number | null = wave;
    const parts: string[] = [];
    for (let calls = 0; offset !== null; calls += 1) {
      expect(calls).toBeLessThan(whole.length);
      const part: Record<string, unknown> = answer(data, { offset, limit: 1 });
      parts.push(String(part.text));
      const next = part.next_offset;
      if (typeof next === 'number') expect(next).toBeGreaterThan(offset);
      offset = typeof next === 'number' ? next : null;
    }
    expect(parts.join('')).toBe(whole.slice(wave));
    expect(parts.every((part) => !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part))).toBe(true);
  });
});

describe('read_script, without the title page', () => {
  it('starts at the first scene heading: no contact or address from the title block, and counts in the text returned', () => {
    const read = answer(data);
    const text = String(read.text);
    expect(text.startsWith('INT. TICKET OFFICE - DAWN #12#')).toBe(true);
    for (const left of ['Title:', 'Contact:', 'Address:', 'Quay Lane', 'Port Ellis', 'Robin Vale']) expect(JSON.stringify(read)).not.toContain(left);
    expect(read).toMatchObject({ total_chars: text.length, byte_size: new TextEncoder().encode(text).length });
    const scenes = read.scenes as { heading: string; at: number }[];
    expect(scenes.map((s) => [s.heading, s.at])).toEqual([
      ['INT. TICKET OFFICE - DAWN', 0],
      ['EXT. DECK - NIGHT', text.indexOf('EXT. DECK')],
    ]);
  });

  it('with no heading, gives the text after a Fountain title block; leaves Final Draft’s title page out wherever it sits', async () => {
    const noHeading = await projectWith('No Heading', 'Title: Harbor Lights\nAddress: 9 Quay Lane, Port Ellis\n\nMara waits by the pier.\n');
    expect(answer(noHeading)).toMatchObject({ text: 'Mara waits by the pier.\n', scenes: [] });

    const fdx = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
  <Content>
    <Paragraph Number="1" Type="Scene Heading"><Text>INT. TICKET OFFICE - DAWN</Text></Paragraph>
    <Paragraph Type="Action"><Text>Mara counts the till.</Text></Paragraph>
  </Content>
  <TitlePage>
    <Content>
      <Paragraph Type="Text"><Text>Robin Vale, 9 Quay Lane, Port Ellis</Text></Paragraph>
    </Content>
  </TitlePage>
</FinalDraft>
`;
    const read = answer(await projectWith('Final Draft', fdx, { format: 'fdx' }));
    const text = String(read.text);
    expect(text.startsWith('<Paragraph Number="1" Type="Scene Heading">')).toBe(true);
    expect(text).toContain('Mara counts the till.');
    expect(text).not.toMatch(/TitlePage|Quay Lane|Robin Vale/);
    expect(read.scenes).toEqual([{ number: '1', heading: 'INT. TICKET OFFICE - DAWN', at: 0 }]);
  });
});

describe('read_script, what it reads', () => {
  it('reads only a text blob: a script record naming a PDF’s hash answers as no kept text', async () => {
    const pdf = await projectWith('Names a PDF', '%PDF-1.7 made-up bytes', { mime: 'application/pdf' });
    expect(pdf.scriptTexts?.get(sha('%PDF-1.7 made-up bytes'))).toBeNull();
    expect(answer(pdf)).toMatchObject({ kept: false });
    expect(JSON.stringify(answer(pdf))).not.toContain('made-up bytes');
  });
});
