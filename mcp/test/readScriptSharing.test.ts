import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { departmentFlagsOf } from '../../src/core/model/assistantView';
import { SCRIPT_MIME } from '../../src/core/model/keptScript';
import type { Props, SbdRecord } from '../../src/core/model/record';
import { textFileStatement } from '../../src/core/media/store';
import { apply, type Change } from '../../src/core/ops/ops';
import { nodeDriver } from '../../src/core/storage/nodeDriver';
import { createProject } from '../../src/core/storage/project';
import { makeTestFolder } from '../../src/core/storage/testFolder';
import { readProject, type ProjectData } from '../src/project';
import { readScript, SCRIPT_NOT_OPEN } from '../src/script';
import { ToolError, type ToolContext } from '../src/tools';

// read_script's refusal (D.7 part 2b; docs/MCP.md, read_script): a kept script that is Sensitive (its own value or the one
// it inherits), held back by a Sensitive folder, or in the folder of a department the project marks "may not read" is
// refused as an error answer, and the newest kept script is read over every record, so an older one, or one in the
// Trash, is never answered in its place. Made-up scripts: Harbor Lights.

const NEWER = `INT. TICKET OFFICE - DAWN

Mara counts the till.
`;
const OLDER = `EXT. DECK - NIGHT

Water.
`;

const folder = makeTestFolder();
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
let made = 0;

/** One kept script's record: the newer by default, imported later than the older. */
const script = (id: string, text: string, props: Props = {}): Omit<SbdRecord, 'parentId' | 'trashedAt' | 'trashedBy' | 'createdAt' | 'updatedAt'> => ({
  id,
  type: 'media',
  sortKey: id,
  props: { kind: 'script', file: sha(text), source_name: `${id}.fountain`, format: 'fountain', imported_at: text === NEWER ? '2026-12-10T09:00:00.000Z' : '2026-12-01T09:00:00.000Z', ...props },
});

/**
 * A project with Wardrobe's folder (W), a Sensitive folder for Camera in it (S), a folder for everybody (E), and the
 * scripts given; Wardrobe's "may not read" when `hidden`, and the scripts named in `trashed` sent to the Trash.
 */
async function projectWith(scripts: ReturnType<typeof script>[], { hidden = false, trashed = [] as string[] } = {}): Promise<ProjectData> {
  made += 1;
  const path = folder.path(`Harbor Lights ${String(made)}.sbd`);
  const project = await createProject(path, { driver: nodeDriver, backups: false });
  const p = project.projectId;
  const create = (id: string, type: SbdRecord['type'], parentId: string, props: Props): Change => ({ kind: 'create', record: { id, type, parentId, sortKey: id, props } });
  await apply(
    project.file,
    [
      create('W', 'folder', p, { name: null, department: 'wardrobe' }),
      create('S', 'folder', 'W', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['camera'] }),
      create('E', 'folder', p, { name: 'Office', sharing: 'everybody' }),
      ...(hidden ? [create('dw', 'department', p, { department: 'wardrobe', assistant_may_read: false })] : []),
      ...scripts.map((s): Change => ({ kind: 'create', record: { ...s, parentId: p } })),
    ],
    {
      alsoWrite: [NEWER, OLDER].map((text) => textFileStatement(sha(text), new TextEncoder().encode(text), SCRIPT_MIME, new Date())),
    },
  );
  if (trashed.length > 0) await apply(project.file, trashed.map((id): Change => ({ kind: 'trash', id })));
  await project.close();
  return readProject(path, { scripts: true });
}

afterAll(() => {
  folder.remove();
});

/** The tool as the server runs it: with the project's own department flags. */
const run = (data: ProjectData, args: Parameters<typeof readScript>[1] = {}) => {
  const context: ToolContext = { data, departments: departmentFlagsOf(data.records, data.projectId) };
  return readScript(context, args);
};

const refused = (data: ProjectData, args: Parameters<typeof readScript>[1] = {}) => {
  expect(() => run(data, args)).toThrow(ToolError);
  expect(() => run(data, args)).toThrow(SCRIPT_NOT_OPEN);
};

describe('read_script and the script’s sharing (D.7 part 2b)', () => {
  it('words its refusal as the draft does', () => {
    expect(SCRIPT_NOT_OPEN).toBe("The project's script isn't open to the assistant.");
  });

  it('refuses a script Sensitive by its own value', async () => {
    refused(await projectWith([script('new', NEWER, { sharing: 'sensitive', sharing_departments: ['direction'] })]));
  });

  it('refuses a script Sensitive by the value it inherits from its folder', async () => {
    refused(await projectWith([script('new', NEWER, { folder_id: 'S' })]));
  });

  it('refuses a script held back by a Sensitive folder above it, whatever its own value', async () => {
    refused(await projectWith([script('new', NEWER, { folder_id: 'S', sharing: 'everybody' })]));
  });

  it('refuses a script in the folder of a department the project marks “may not read”', async () => {
    refused(await projectWith([script('new', NEWER, { folder_id: 'W' })], { hidden: true }));
  });

  it('answers a script that is none of those: in no folder, in a folder for everybody, in a department’s folder it may read', async () => {
    for (const props of [{}, { folder_id: 'E' }, { folder_id: 'W' }, { sharing: 'everybody' }]) {
      const answer = run(await projectWith([script('new', NEWER, props)]));
      expect(answer, JSON.stringify(props)).toMatchObject({ kept: true, source_name: 'new.fountain', text: expect.stringContaining('Mara counts the till.') as string });
    }
  });

  it('never answers an older script, or one in the Trash, in place of the newest it refuses', async () => {
    const older = await projectWith([script('new', NEWER, { folder_id: 'W' }), script('old', OLDER)], { hidden: true });
    refused(older);
    refused(older, { include_trashed: true });
    const binned = await projectWith([script('new', NEWER, { folder_id: 'S' }), script('old', OLDER)], { trashed: ['old'] });
    refused(binned);
    refused(binned, { include_trashed: true });
    // With the newest in the Trash, it is left out unless asked for; asked for, it is refused all the same.
    const both = await projectWith([script('new', NEWER, { folder_id: 'S' })], { trashed: ['new'] });
    expect(run(both)).toMatchObject({ kept: false });
    refused(both, { include_trashed: true });
  });
});
