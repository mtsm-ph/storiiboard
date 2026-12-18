import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { SbdRecord } from '../../core/model/record';
import { apply, loadRecords } from '../../core/ops/ops';
import { readCopyMeta } from '../../core/storage/departmentCopy';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, openProject, type Project } from '../../core/storage/project';
import { COPIES_SEEN_KEY, copySeen } from '../../core/storage/settings';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { departmentCopyFormat, keptAsCameLine, scriptSwitchLine } from './departmentCopyFormat';

// Department copy… as the registry runs it (D.1 round 3, F7): a stored picture whose bytes aren't the ones its name says
// is left out of the copy, and the run's warning says so in Import project data's words, by the copy's own places.

const at = () => new Date('2026-12-07T10:00:00.000Z');

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('the Department copy format', () => {
  it('warns of a damaged picture it left out, naming only the frame that shows it missing in the copy', async () => {
    const wrong = 'c'.repeat(64);
    const now = at().toISOString();
    const bytes = new TextEncoder().encode('not the bytes its name says');
    await project.file.tx([
      {
        sql: `INSERT INTO media_files (id, sha256, mime, width, height, byte_size, color_space, created_at, updated_at, bytes)
          VALUES (?, ?, 'image/png', 0, 0, ?, 'srgb', ?, ?, ?)`,
        params: ['bad', wrong, bytes.length, now, now, bytes],
      },
    ]);
    const root = project.projectId;
    await apply(
      project.file,
      [
        { kind: 'create', record: { id: 'sc1', type: 'scene', parentId: root, sortKey: 'a', props: { number: '1' } } },
        { kind: 'create', record: { id: 's1', type: 'shot', parentId: 'sc1', sortKey: 'a', props: { number: '1A', media_id: 'p1' } } },
        { kind: 'create', record: { id: 'p1', type: 'media', parentId: 's1', sortKey: 'a', props: { kind: 'image', file: wrong, mime: 'image/png' } } },
        // The same picture on the camera board, which a Wardrobe copy leaves out: the warning never names a place the copy
        // doesn't hold (round 4: without F7's fix it said "Board · Camera" too).
        { kind: 'create', record: { id: 'cb', type: 'board', parentId: root, sortKey: 'b', props: { kind: 'board', department: 'camera', name: null } } },
        { kind: 'create', record: { id: 'bi', type: 'board_item', parentId: 'cb', sortKey: 'a', props: { kind: 'picture', x: 0, y: 0, width: 100, height: 80 } } },
        { kind: 'create', record: { id: 'bm', type: 'media', parentId: 'bi', sortKey: 'a', props: { kind: 'image', file: wrong, mime: 'image/png' } } },
      ],
      { author: 'Kevin', now: at },
    );
    const records: Record<string, SbdRecord> = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
    const result = await departmentCopyFormat.run({
      records,
      projectId: root,
      title: 'Harbor Lights',
      scope: { kind: 'project' },
      file: project.file,
      target: { label: 'Harbor Lights Wardrobe copy.sbd', write: () => Promise.reject(new Error('not written this way')) },
      progress: () => undefined,
      signal: new AbortController().signal,
      departmentCopy: {
        choice: { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false },
        driver: nodeDriver,
        path: folder.path('Harbor Lights Wardrobe copy.sbd'),
        madeBy: null,
        author: 'Kevin',
      },
    });
    expect(result).toEqual({
      what: 'a copy for Wardrobe',
      warning: 'The picture was damaged and left out. It shows as missing in: SC 01 · Frame 1A.',
    });
  });
});

describe('the computer that makes a copy (D.2)', () => {
  it('remembers the copy as described, so its own sheet never shows there', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    });
    try {
      const path = folder.path('Harbor Lights Wardrobe copy.sbd');
      await departmentCopyFormat.run({
        records: Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r])),
        projectId: project.projectId,
        title: 'Harbor Lights',
        scope: { kind: 'project' },
        file: project.file,
        target: { label: 'Harbor Lights Wardrobe copy.sbd', write: () => Promise.reject(new Error('not written this way')) },
        progress: () => undefined,
        signal: new AbortController().signal,
        departmentCopy: { choice: { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false }, driver: nodeDriver, path, madeBy: null, author: 'Kevin' },
      });
      const copy = await openProject(path, { driver: nodeDriver, backups: false });
      try {
        const meta = await readCopyMeta(copy.file);
        expect(meta).not.toBeNull();
        expect(copySeen(meta?.copy_id ?? '')).toBe(true);
        expect(JSON.parse(values.get(COPIES_SEEN_KEY) ?? '[]')).toEqual([meta?.copy_id]);
      } finally {
        await copy.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the Department copy… window’s D.7 lines (part 2a)', () => {
  it('names each file kept byte for byte, only with "Leave out contact details" on, in the draft’s words', () => {
    expect(keptAsCameLine({ keptAsCame: ['Recce.heic', 'Fittings.pdf'] }, true)).toBe(
      'These files are kept as they came and may hold where and when they were made: Recce.heic and Fittings.pdf.',
    );
    expect(keptAsCameLine({ keptAsCame: ['Recce.heic'] }, false)).toBeNull();
    expect(keptAsCameLine({ keptAsCame: [] }, true)).toBeNull();
  });

  it('says why a Sensitive script’s switch is on, what turning it off sends, and nothing otherwise', () => {
    expect(scriptSwitchLine(true, false, { departments: ['wardrobe'] })).toBe('The script is marked Sensitive. With this off, the frames’ dialogue and action go in this copy.');
    // Changed by Kevin's answer 8 (Dec 13): the window says why the switch starts on.
    expect(scriptSwitchLine(true, true, { departments: ['wardrobe'] })).toBe('On because the script is marked Sensitive and isn’t for Wardrobe.');
    expect(scriptSwitchLine(true, true, { departments: ['wardrobe', 'art'] })).toBe(
      'On because the script is marked Sensitive and isn’t for Wardrobe and Art.',
    );
    expect(scriptSwitchLine(false, true, { departments: ['wardrobe'] })).toBeNull();
    expect(scriptSwitchLine(false, false, { departments: ['wardrobe'] })).toBeNull();
  });

  it('names the departments in Spanish too', () => {
    setLocale('es');
    try {
      expect(scriptSwitchLine(true, true, { departments: ['wardrobe', 'art'] })).toBe(
        'Encendido porque el guion está marcado como confidencial y no es para Vestuario y Arte.',
      );
    } finally {
      setLocale('en');
    }
  });
});
