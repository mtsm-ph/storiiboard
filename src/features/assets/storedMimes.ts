import { useEffect, useState } from 'react';
import { projectStore, useProject } from '../../app/projectStore';
import type { SbdRecord } from '../../core/model/record';
import { unchangedToken } from '../../core/model/recordIndex';
import { storedMimes } from '../../core/storage/fileSizes';

// The stored type of every file Assets keeps (D.7 review, L1 and L2): the `media_files` row's, written from the bytes'
// signature, read again only when the media records change. Open is offered for a stored PDF by it, and a department's
// copy names the files kept as they came by it.

/** The SHA-256s of the `file` and `pdf` media records, the Trash's included. */
export function storedFileHashes(records: Readonly<Record<string, SbdRecord>>): string[] {
  return Object.values(records).flatMap((r) =>
    r.type === 'media' && (r.props.kind === 'file' || r.props.kind === 'pdf') && typeof r.props.file === 'string' && /^[0-9a-f]{64}$/.test(r.props.file) ? [r.props.file] : [],
  );
}

/** The open project's stored types by SHA-256; null until read. */
export function useStoredMimes(): ReadonlyMap<string, string> | null {
  const project = useProject((s) => s.project);
  const media = useProject((s) => unchangedToken(s.records, 'assets.storedMimes', ['media']));
  const [mimes, setMimes] = useState<{ project: unknown; map: ReadonlyMap<string, string> } | null>(null);
  useEffect(() => {
    if (!project) return;
    let live = true;
    storedMimes(project.file, storedFileHashes(projectStore.getState().records))
      .then((map) => {
        if (live) setMimes({ project, map });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [project, media]);
  return mimes && mimes.project === project ? mimes.map : null;
}
