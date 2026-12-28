import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectStore } from '../../app/projectStore';
import { setLocale, t } from '../../core/i18n';
import { fieldChanges, fieldLabel } from '../history/summary';
import { readOriginal } from '../../core/media/store';
import { projectAttachments } from '../../core/model/attachment';
import { keptScriptFields, MAX_SCRIPT_BYTES, projectScript, scriptCopyName } from '../../core/model/keptScript';
import type { SbdRecord } from '../../core/model/record';
import { sceneFields } from '../../core/model/storyboard';
import { parseFdx } from '../../core/script/fdx';
import { parseFountain } from '../../core/script/fountain';
import { parseScreenplayPdf, pdfLayoutText, type PdfText } from '../../core/script/pdfLayout';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, openProject, type Project } from '../../core/storage/project';
import { importProjectJson, projectJsonBytes, readProjectJson } from '../../core/storage/projectJson';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { board } from '../storyboard/board';
import { saveScriptCopy, trashAttachment } from '../assets/attachmentEdits';
import { readScript, readWordScript, type ReadScript } from './chooseAndRead';
import { scriptScenesOf } from '../../core/model/coverage';
import { writeImport, type ScriptToImport } from './keepScript';

// The imported script kept in the project (7.7, Phase 7 decision 8; docs/SBD_FORMAT.md "The kept script"): written with
// the import's scenes in one op group, replaced in place by a revision with the earlier text in History, listed in the
// Assets tile with Save a copy, trashed and restored, and carried by the JSON export. Made-up scripts only.

const written: { name: string; bytes: Uint8Array }[] = [];
vi.mock('../../core/storage/exportFiles', () => ({
  chooseExportFile: (name: string) => Promise.resolve({ label: name, write: (as: string, bytes: Uint8Array) => Promise.resolve(void written.push({ name: as, bytes })) }),
}));

const DRAFT = `Title: Harbor Lights

INT. TICKET OFFICE - DAWN

Mara counts the till.

MARA
Last run tonight.

EXT. DECK - NIGHT

Wind.
`;

/** The draft revised: a scene added at the end. */
const REVISED = `${DRAFT}
INT. WHEELHOUSE - NIGHT

MARA
Hold her steady.
`;

const FDX = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
  <Content>
    <Paragraph Number="1" Type="Scene Heading"><Text>INT. TICKET OFFICE - DAWN</Text></Paragraph>
    <Paragraph Type="Action"><Text>Mara counts the till.</Text></Paragraph>
    <Paragraph Number="2" Type="Scene Heading"><Text>EXT. DECK - NIGHT</Text></Paragraph>
  </Content>
</FinalDraft>
`;

const at = (page: number, row: number, x: number, text: string): PdfText => ({ page, x, y: 720 - row * 12, width: text.length * 7.2, text });
const PDF: PdfText[] = [
  at(1, 2, 72, '1'),
  at(1, 2, 108, 'INT. TICKET OFFICE - DAWN'),
  at(1, 4, 108, 'Mara counts the till.'),
  at(1, 6, 72, '2'),
  at(1, 6, 108, 'EXT. DECK - NIGHT'),
  at(1, 8, 108, 'Wind.'),
];

const fountain = (text: string, fileName = 'Harbor Lights.fountain'): ScriptToImport => ({ fileName, script: parseFountain(text), text, format: 'fountain' });

let folder: TestFolder;
let project: Project;
beforeEach(async () => {
  written.length = 0;
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await projectStore.getState().open(project);
});
afterEach(async () => {
  await projectStore.getState().close();
  folder.remove();
});

const records = () => projectStore.getState().records;
/** A kept script's hash, '' when there's none. */
const fileOf = (record: SbdRecord | null | undefined): string => (record ? (keptScriptFields(record.props)?.file ?? '') : '');
const script = (): SbdRecord | null => projectScript(records(), project.projectId);
const scenes = () => board(records(), project.projectId).map((s) => sceneFields(s.record.props).name);
const textOf = async (sha: string) => {
  const stored = await readOriginal(project.file, sha);
  return stored ? { text: new TextDecoder().decode(stored.bytes), mime: stored.mime } : null;
};
/** Pending suggestions to add a scene, made by a revision (7.11). */
const pendingSceneCreates = () =>
  Object.values(records()).filter((r) => r.type === 'suggestion' && r.props.kind === 'create' && r.props.target_type === 'scene' && r.props.status === 'pending' && r.props.source === 'app' && r.props.scope === 'script_revision');
const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

describe('an imported script, kept', () => {
  it('is kept from a Fountain file with its scenes: kind, text by hash, name, format, size and when', async () => {
    const now = new Date('2026-12-06T09:30:00.000Z');
    const done = await writeImport(projectStore, project.projectId, fountain(DRAFT), now);
    expect(done).toMatchObject({ written: true, tooBig: null });
    expect(done.made).toHaveLength(2);
    const kept = script();
    expect(kept?.parentId).toBe(project.projectId);
    expect(kept?.props).toEqual({
      kind: 'script',
      file: await sha256(DRAFT),
      source_name: 'Harbor Lights.fountain',
      format: 'fountain',
      byte_size: new TextEncoder().encode(DRAFT).length,
      imported_at: '2026-12-06T09:30:00.000Z',
    });
    expect(await textOf(fileOf(kept))).toEqual({ text: DRAFT, mime: 'text/plain' });
  });

  it('is kept from a Final Draft file as its XML, and from a PDF as its text laid out', async () => {
    await writeImport(projectStore, project.projectId, { fileName: 'Harbor Lights.fdx', script: parseFdx(FDX), text: FDX, format: 'fdx' });
    const fdx = keptScriptFields(script()?.props ?? {});
    expect(fdx).toMatchObject({ format: 'fdx', sourceName: 'Harbor Lights.fdx' });
    expect((await textOf(fdx?.file ?? ''))?.text).toBe(FDX);

    // A PDF into another project: its text as the import extracted it, laid out.
    await projectStore.getState().close();
    project = await createProject(folder.path('Deck.sbd'), { driver: nodeDriver, backups: false });
    await projectStore.getState().open(project);
    const text = pdfLayoutText(PDF);
    await writeImport(projectStore, project.projectId, { fileName: 'Harbor Lights.pdf', script: parseScreenplayPdf(PDF), text, format: 'pdf' });
    const pdf = keptScriptFields(script()?.props ?? {});
    expect(pdf).toMatchObject({ format: 'pdf', sourceName: 'Harbor Lights.pdf' });
    expect((await textOf(pdf?.file ?? ''))?.text).toBe(text);
    expect(scenes()).toEqual(['TICKET OFFICE', 'DECK']);
  });

  it('reads a file’s text and format as the import reads it: Final Draft by its XML, anything else as Fountain', async () => {
    const encode = (text: string) => new TextEncoder().encode(text).buffer;
    expect(await readScript('Harbor Lights.fdx', encode(FDX))).toMatchObject({ text: FDX, format: 'fdx' });
    expect(await readScript('draft.txt', encode(FDX))).toMatchObject({ format: 'fdx' });
    const read = await readScript('Harbor Lights.fountain', encode(DRAFT));
    expect(read).toMatchObject({ text: DRAFT, format: 'fountain' });
    expect(read.script.scenes).toHaveLength(2);
  });

  it('is replaced in place by a revision, in the same one op as its suggestions, with the earlier text’s hash in History', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    const first = script();
    const before = await sha256(DRAFT);
    await writeImport(projectStore, project.projectId, fountain(REVISED, 'Harbor Lights v2.fountain'));
    const kept = script();
    expect(kept?.id).toBe(first?.id);
    expect(kept?.props).toMatchObject({ file: await sha256(REVISED), source_name: 'Harbor Lights v2.fountain' });
    expect(Object.values(records()).filter((r) => r.type === 'media' && r.props.kind === 'script')).toHaveLength(1);
    // One update of the script, in the group that suggested the new scene (7.11: a revision suggests, it makes no scene).
    const ops = await project.file.query('SELECT group_id, kind, before, after FROM ops WHERE record_id = ? ORDER BY seq', [first?.id ?? '']);
    expect(ops.map((op) => op.kind)).toEqual(['create', 'update']);
    const update = ops[1];
    expect((JSON.parse(String(update?.before)) as { props: { file: string } }).props.file).toBe(before);
    const group = await project.file.query(
      "SELECT count(*) AS n FROM ops WHERE group_id = ? AND kind = 'create' AND json_extract(after, '$.type') = 'suggestion' AND json_extract(after, '$.props.kind') = 'create' AND json_extract(after, '$.props.target_type') = 'scene' AND json_extract(after, '$.props.source') = 'app' AND json_extract(after, '$.props.scope') = 'script_revision'",
      [update?.group_id ?? ''],
    );
    expect(group[0]?.n).toBe(1);
    const made = await project.file.query("SELECT count(*) AS n FROM ops WHERE group_id = ? AND kind = 'create' AND json_extract(after, '$.type') = 'scene'", [update?.group_id ?? '']);
    expect(made[0]?.n).toBe(0);
    // Both texts are in the file.
    expect((await textOf(before))?.text).toBe(DRAFT);
    expect((await textOf(await sha256(REVISED)))?.text).toBe(REVISED);
  });

  it('goes with its scenes on one undo: the import, and a revision back to the draft', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    await writeImport(projectStore, project.projectId, fountain(REVISED));
    // 7.11: the revision's new scene waits as a pending suggestion; the board keeps the draft's two.
    expect(scenes()).toHaveLength(2);
    expect(pendingSceneCreates()).toHaveLength(1);
    await projectStore.getState().undo();
    expect(scenes()).toHaveLength(2);
    expect(script()?.props.file).toBe(await sha256(DRAFT));
    expect(Object.values(records()).filter((r) => r.type === 'suggestion')).toEqual([]);
    await projectStore.getState().undo();
    expect(scenes()).toEqual([]);
    expect(script()).toBeNull();
    await projectStore.getState().redo();
    expect(scenes()).toHaveLength(2);
    expect(script()?.props.file).toBe(await sha256(DRAFT));
  });

  it('isn’t kept over 5 MB: the scenes still import, and the import says so', async () => {
    const long = `${DRAFT}\n${'The ferry rocks. '.repeat(Math.ceil(MAX_SCRIPT_BYTES / 17) + 10)}\n`;
    const done = await writeImport(projectStore, project.projectId, fountain(long));
    expect(done.written).toBe(true);
    expect(done.tooBig).toBe(new TextEncoder().encode(long).length);
    expect(done.tooBig).toBeGreaterThan(MAX_SCRIPT_BYTES);
    expect(scenes()).toEqual(['TICKET OFFICE', 'DECK']);
    expect(script()).toBeNull();
    expect(await project.file.query("SELECT sha256 FROM media_files WHERE mime = 'text/plain'")).toEqual([]);
    const words = t('script.importedNotKept', { scenes: '2 scenes', name: 'Harbor Lights.fountain', size: '5.1 MB', undo: 'Ctrl+Z' });
    expect(words).toContain('5.1 MB');
    expect(words).toContain('isn’t kept');
  });

  it('writes nothing for the same text again; changed text under the same headings replaces only the script', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    const first = script();
    const groupCount = async () => (await project.file.query('SELECT count(*) AS n FROM op_groups'))[0]?.n;
    const groups = await groupCount();
    // The same text again, under another name: no new scene, nothing written.
    const same = await writeImport(projectStore, project.projectId, fountain(DRAFT, 'Other.fountain'));
    expect(same).toMatchObject({ made: [], scriptKept: false });
    expect(await groupCount()).toBe(groups);
    expect(script()?.props.source_name).toBe('Harbor Lights.fountain');

    // Other words under the same headings: only the script, replaced in place, in one op group of its own.
    const rain = DRAFT.replace('Wind.', 'Rain.');
    const changed = await writeImport(projectStore, project.projectId, fountain(rain, 'Other.fountain'));
    expect(changed).toMatchObject({ written: true, made: [], scriptKept: true });
    expect(await groupCount()).toBe(Number(groups) + 1);
    expect(script()?.id).toBe(first?.id);
    expect(script()?.props).toMatchObject({ file: await sha256(rain), source_name: 'Other.fountain' });
    expect(scenes()).toEqual(['TICKET OFFICE', 'DECK']);
    const [last] = await project.file.query('SELECT group_id FROM ops ORDER BY seq DESC LIMIT 1');
    const group = await project.file.query('SELECT record_id, kind, before FROM ops WHERE group_id = ?', [last?.group_id ?? '']);
    expect(group.map((op) => [op.record_id, op.kind])).toEqual([[first?.id, 'update']]);
    // The earlier hash is in History, and both texts are in the file.
    expect((JSON.parse(String(group[0]?.before)) as { props: { file: string } }).props.file).toBe(await sha256(DRAFT));
    expect((await textOf(await sha256(rain)))?.text).toBe(rain);
    expect((await textOf(await sha256(DRAFT)))?.text).toBe(DRAFT);
    // One undo takes the revision back.
    await projectStore.getState().undo();
    expect(script()?.props.file).toBe(await sha256(DRAFT));
  });

  it('puts back a missing text when the same text comes in again with new scenes', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    const sha = await sha256(DRAFT);
    // The scenes trashed and the text's bytes gone from the file (a damaged or hand-edited file).
    for (const id of Object.values(records()).filter((r) => r.type === 'scene').map((r) => r.id)) await projectStore.getState().apply([{ kind: 'trash', id }]);
    await project.file.tx([{ sql: 'DELETE FROM media_files WHERE sha256 = ?', params: [sha] }]);
    expect(await textOf(sha)).toBeNull();
    const again = await writeImport(projectStore, project.projectId, fountain(DRAFT));
    // 7.11: a revision suggests, it makes no scene. The draft prints no scene numbers, so the import's rule (importNumbers.ts)
    // numbers its two scenes past the trashed 1 and 2, as a first import would: two new scenes, suggested as 3 and 4, in
    // the group that puts the text back.
    expect(again.made).toEqual([]);
    expect(again.revision).toMatchObject({ changed: 0, new: 2, dropped: 0 });
    expect(pendingSceneCreates().map((r) => (r.props.data as { props: { number: string } }).props.number)).toEqual(['3', '4']);
    // The script record names the same text, unchanged; its bytes are back.
    expect(again.scriptKept).toBe(false);
    expect(script()?.props.file).toBe(sha);
    expect(await textOf(sha)).toEqual({ text: DRAFT, mime: 'text/plain' });
  });

  it('shows a revision in History by its file name and when, never its hash or size', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT), new Date('2026-12-06T09:30:00.000Z'));
    const before = script();
    await writeImport(projectStore, project.projectId, fountain(REVISED, 'Harbor Lights v2.fountain'), new Date('2026-12-06T10:30:00.000Z'));
    const after = script();
    if (!before || !after) throw new Error('no script');
    const changes = fieldChanges(before, after);
    expect(changes.map((c) => c.prop).sort()).toEqual(['imported_at', 'source_name']);
    setLocale('en');
    expect([fieldLabel('source_name'), fieldLabel('imported_at')]).toEqual(['File name', 'Imported']);
    setLocale('es');
    expect([fieldLabel('source_name'), fieldLabel('imported_at')]).toEqual(['Nombre del archivo', 'Importado']);
    setLocale('en');
  });

  it('says the earlier script stays kept when a later import is over 5 MB', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    const long = `${REVISED}\n${'The ferry rocks. '.repeat(Math.ceil(MAX_SCRIPT_BYTES / 17) + 10)}\n`;
    const done = await writeImport(projectStore, project.projectId, fountain(long));
    expect(done).toMatchObject({ written: true, hadScript: true, scriptKept: false });
    // 7.11: a revision suggests, it makes no scene: the revised script's new scene waits as one pending create.
    expect(done.made).toEqual([]);
    expect(done.revision).toMatchObject({ changed: 0, new: 1, dropped: 0 });
    expect(pendingSceneCreates()).toHaveLength(1);
    expect(script()?.props.file).toBe(await sha256(DRAFT));
    const words = t('script.importedNotKeptEarlierStays', { scenes: '1 scene', name: 'Harbor Lights.fountain', size: '5.1 MB', undo: 'Ctrl+Z' });
    expect(words).toContain('the script kept before stays kept');
  });

  it('is listed in the Assets tile as the project’s script, and Save a copy writes its text', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    const listed = projectAttachments(records(), project.projectId);
    expect(listed.map((a) => [a.fields.kind, a.fields.name, a.on.id])).toEqual([['script', 'Harbor Lights.fountain', project.projectId]]);
    const fields = keptScriptFields(script()?.props ?? {});
    await saveScriptCopy(fields?.file ?? '', fields?.sourceName ?? '', fields?.format ?? null);
    expect(written.map((w) => [w.name, new TextDecoder().decode(w.bytes)])).toEqual([['Harbor Lights.fountain', DRAFT]]);
    // A Final Draft file's copy is its XML as .fdx; a PDF's is its text as .txt; an unusable name a plain one.
    expect(scriptCopyName('Harbor Lights.fdx', 'fdx')).toBe('Harbor Lights.fdx');
    expect(scriptCopyName('Harbor Lights.pdf', 'pdf')).toBe('Harbor Lights.txt');
    expect(scriptCopyName('Harbor Lights.spmd', 'fountain')).toBe('Harbor Lights.spmd');
    expect(scriptCopyName('draft', 'fountain')).toBe('draft.txt');
    expect(scriptCopyName('CON.fountain', 'fountain')).toBe('script.fountain');
  });

  it('goes to the Trash and comes back as an attachment does', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    const id = script()?.id ?? '';
    expect(await projectStore.getState().applyWith((now) => ({ changes: trashAttachment(now, id) }))).toBe(true);
    expect(script()).toBeNull();
    expect(projectScript(records(), project.projectId, { includeTrashed: true })?.id).toBe(id);
    expect(projectAttachments(records(), project.projectId)).toEqual([]);
    await projectStore.getState().apply([{ kind: 'restore', id }]);
    expect(script()?.id).toBe(id);
    // A revision while it's in the Trash makes a new one; restored beside it, the newer import is the project's.
    await projectStore.getState().apply([{ kind: 'trash', id }]);
    await writeImport(projectStore, project.projectId, fountain(REVISED), new Date(Date.now() + 60_000));
    const newer = script()?.id;
    expect(newer).not.toBe(id);
    await projectStore.getState().apply([{ kind: 'restore', id }]);
    expect(script()?.id).toBe(newer);
  });

  it('round-trips through the JSON export exactly, its text with it', async () => {
    await writeImport(projectStore, project.projectId, fountain(DRAFT));
    const kept = script();
    for (const contents of ['full_archive', 'project_data'] as const) {
      const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, new Date(), undefined, undefined, contents)));
      const copy = folder.path(`Copy ${contents}.sbd`);
      await importProjectJson(nodeDriver, copy, data);
      const opened = await openProject(copy, { driver: nodeDriver, backups: false });
      try {
        const [row] = await opened.file.query('SELECT props, created_at, updated_at FROM records WHERE id = ?', [kept?.id ?? '']);
        expect(JSON.parse(String(row?.props))).toEqual(kept?.props);
        const stored = await readOriginal(opened.file, fileOf(kept));
        expect(stored && new TextDecoder().decode(stored.bytes)).toBe(DRAFT);
        expect(stored?.mime).toBe('text/plain');
      } finally {
        await opened.close();
      }
    }
  });
});

// More script formats (Kevin, Dec 12): plain text, Word and Markdown are kept as the text the import read, each with its
// own format value; a value this version doesn't know is kept as it is and read as Fountain.
describe('a kept script from plain text, Word or Markdown', () => {
  const encode = (text: string) => new TextEncoder().encode(text).buffer;
  const MARKDOWN = DRAFT.replace('Title: Harbor Lights\n\n', '# Harbor Lights\n\n').replace('INT. TICKET OFFICE - DAWN', '**INT. TICKET OFFICE - DAWN**').replace('MARA\n', '**MARA**\n');
  const WORD = ['Harbor Lights', 'INT. TICKET OFFICE - DAWN', 'Mara counts the till.', 'MARA', 'Last run tonight.', 'EXT. DECK - NIGHT', 'Wind.'];
  const reads = async (): Promise<{ name: string; read: ReadScript; copy: string }[]> => [
    { name: 'Harbor Lights.txt', read: await readScript('Harbor Lights.txt', encode(DRAFT)), copy: 'Harbor Lights.txt' },
    { name: 'Harbor Lights.md', read: await readScript('Harbor Lights.md', encode(MARKDOWN)), copy: 'Harbor Lights.txt' },
    { name: 'Harbor Lights.docx', read: readWordScript(WORD), copy: 'Harbor Lights.txt' },
  ];

  it('keeps each with its format, its text by hash, and Save a copy as .txt', async () => {
    for (const [i, { name, read, copy }] of (await reads()).entries()) {
      if (i > 0) {
        await projectStore.getState().close();
        project = await createProject(folder.path(`Format ${String(i)}.sbd`), { driver: nodeDriver, backups: false });
        await projectStore.getState().open(project);
      }
      const format = { 'Harbor Lights.txt': 'txt', 'Harbor Lights.md': 'md', 'Harbor Lights.docx': 'docx' }[name];
      expect(read.format).toBe(format);
      expect(read.script.scenes.map((s) => s.heading)).toEqual(['INT. TICKET OFFICE - DAWN', 'EXT. DECK - NIGHT']);
      await writeImport(projectStore, project.projectId, { ...read, fileName: name });
      const fields = keptScriptFields(script()?.props ?? {});
      expect(fields).toMatchObject({ format, sourceName: name, file: await sha256(read.text), byteSize: new TextEncoder().encode(read.text).length });
      expect(await textOf(fields?.file ?? '')).toEqual({ text: read.text, mime: 'text/plain' });
      expect(scriptCopyName(name, fields?.format ?? null)).toBe(copy);
      written.length = 0;
      await saveScriptCopy(fields?.file ?? '', name, fields?.format ?? null);
      expect(written.map((w) => [w.name, new TextDecoder().decode(w.bytes)])).toEqual([[copy, read.text]]);
    }
    // The Word document's text is its paragraphs, a blank line put where Fountain needs one: never its bytes.
    expect((await reads())[2]?.read.text).toBe('Harbor Lights\n\nINT. TICKET OFFICE - DAWN\n\nMara counts the till.\n\nMARA\nLast run tonight.\n\nEXT. DECK - NIGHT\n\nWind.');
  });

  it('carries each exactly through the JSON export and import', async () => {
    for (const [i, { name, read }] of (await reads()).entries()) {
      if (i > 0) {
        await projectStore.getState().close();
        project = await createProject(folder.path(`Carried ${String(i)}.sbd`), { driver: nodeDriver, backups: false });
        await projectStore.getState().open(project);
      }
      await writeImport(projectStore, project.projectId, { ...read, fileName: name });
      const kept = script();
      const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, new Date(), undefined, undefined, 'full_archive')));
      const copy = folder.path(`Copy ${String(i)}.sbd`);
      await importProjectJson(nodeDriver, copy, data);
      const opened = await openProject(copy, { driver: nodeDriver, backups: false });
      try {
        const [row] = await opened.file.query('SELECT props FROM records WHERE id = ?', [kept?.id ?? '']);
        expect(JSON.parse(String(row?.props))).toEqual(kept?.props);
        const stored = await readOriginal(opened.file, fileOf(kept));
        expect(stored && new TextDecoder().decode(stored.bytes)).toBe(read.text);
      } finally {
        await opened.close();
      }
    }
  });

  it('keeps a format this version doesn’t know through close and open and the JSON export, reads it as Fountain, copies it as .txt', async () => {
    await writeImport(projectStore, project.projectId, { ...(await readScript('Harbor Lights.txt', encode(DRAFT))), fileName: 'Harbor Lights.rtf' });
    const id = script()?.id ?? '';
    await projectStore.getState().apply([{ kind: 'update', id, set: { format: 'rtf', ruler: 'twips' } }]);
    const props = script()?.props;
    expect(props).toMatchObject({ format: 'rtf', ruler: 'twips', source_name: 'Harbor Lights.rtf' });
    const path = project.file.path;
    await projectStore.getState().close();
    project = await openProject(path, { driver: nodeDriver, backups: false });
    await projectStore.getState().open(project);
    expect(script()?.props).toEqual(props);
    const fields = keptScriptFields(script()?.props ?? {});
    expect(fields?.format).toBeNull();
    const text = (await textOf(fields?.file ?? ''))?.text ?? '';
    expect(scriptScenesOf({ text, format: fields?.format ?? null }).map((s) => s.heading)).toEqual(['INT. TICKET OFFICE - DAWN', 'EXT. DECK - NIGHT']);
    expect(scriptCopyName(fields?.sourceName ?? '', fields?.format ?? null)).toBe('Harbor Lights.txt');

    const data = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, new Date(), undefined, undefined, 'full_archive')));
    const copy = folder.path('Unknown format.sbd');
    await importProjectJson(nodeDriver, copy, data);
    const opened = await openProject(copy, { driver: nodeDriver, backups: false });
    try {
      const [row] = await opened.file.query('SELECT props FROM records WHERE id = ?', [id]);
      expect(JSON.parse(String(row?.props))).toEqual(props);
    } finally {
      await opened.close();
    }
  });
});
