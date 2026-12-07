import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHANGED_ON_DISK } from '../../core/storage/driver';
import { clearNotice, noticeStore } from '../notice';
import { projectStore } from '../projectStore';
import { backUpNow } from './backUpNow';

// Back up now in Settings → Backups (BackupsPanel). Refused because a sync replaced the file, it's handled like a
// refused edit (the shell reopens the newer version), as Ctrl+S and the scheduled backups are.

type OpenProject = Parameters<typeof backUpNow>[0];

/** A project open in the shell whose hand backup answers with `run`. */
function openWith(run: () => Promise<unknown>): OpenProject {
  const project = { backups: { backUpByHand: run } } as unknown as OpenProject;
  projectStore.setState({ project, changedOnDisk: false });
  return project;
}

afterEach(() => {
  projectStore.setState({ project: null, changedOnDisk: false });
  clearNotice();
});

describe('Back up now', () => {
  it('refused because a sync replaced the file flags it for reopening, and says nothing else', async () => {
    const done = vi.fn();
    await backUpNow(openWith(() => Promise.reject(new Error(CHANGED_ON_DISK))), done);
    expect(projectStore.getState().changedOnDisk).toBe(true);
    expect(noticeStore.getState().message).toBeNull();
    expect(done).not.toHaveBeenCalled();
  });

  it('refused for any other reason says why, and reopens nothing', async () => {
    const done = vi.fn();
    await backUpNow(openWith(() => Promise.reject(new Error('The disk is full.'))), done);
    expect(projectStore.getState().changedOnDisk).toBe(false);
    expect(noticeStore.getState().message).not.toBeNull();
    expect(done).not.toHaveBeenCalled();
  });

  it('answers with the status line when it ran, and not at all for a project switched away from meanwhile', async () => {
    const done = vi.fn();
    await backUpNow(openWith(() => Promise.resolve({ kind: 'nothing' })), done);
    expect(done).toHaveBeenCalledTimes(1);

    const later = vi.fn();
    const project = openWith(() => {
      projectStore.setState({ project: null });
      return Promise.reject(new Error(CHANGED_ON_DISK));
    });
    await backUpNow(project, later);
    expect(later).not.toHaveBeenCalled();
    expect(projectStore.getState().changedOnDisk).toBe(false);
  });
});
