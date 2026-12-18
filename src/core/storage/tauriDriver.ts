import { invoke } from '@tauri-apps/api/core';
import { fillWhole, type BackupFile, type BackupStoreStatus, type BackupStoreUse, type LockHolder, type ProjectFile, type Row, type SqlDriver, type Statement, type StoreRebuild } from './driver';
import { stamp } from './backups';

/**
 * Calls a Rust command. The commands reject with a plain message string; this turns it into an Error. Bytes as the
 * arguments go over raw, as the request body (sbd_tx_raw).
 */
export async function command<T = void>(name: string, args: Record<string, unknown> | Uint8Array): Promise<T> {
  try {
    return await invoke<T>(name, args);
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * A transaction with bytes among its parameters, packed for `sbd_tx_raw` (src-tauri/src/sbd.rs): a 4-byte length,
 * the JSON header, then the bytes, each parameter pointing at its own with `{ $blob: [offset, length] }`.
 */
export function packRawTx(handle: number, statements: readonly Statement[]): Uint8Array {
  const blobs: Uint8Array[] = [];
  let offset = 0;
  const header = {
    handle,
    statements: statements.map(({ sql, params = [] }) => ({
      sql,
      params: params.map((param) => {
        if (!(param instanceof Uint8Array)) return param;
        blobs.push(param);
        const at = { $blob: [offset, param.length] };
        offset += param.length;
        return at;
      }),
    })),
  };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const body = new Uint8Array(4 + json.length + offset);
  new DataView(body.buffer).setUint32(0, json.length);
  body.set(json, 4);
  let at = 4 + json.length;
  for (const blob of blobs) {
    body.set(blob, at);
    at += blob.length;
  }
  return body;
}

function tauriFile(handle: number, path: string): ProjectFile {
  return {
    path,
    nativeHandle: handle,
    tx: async (statements, options) => {
      // Import project data: an older build's pictures as they came, through the one command without the door (sbd.rs).
      if (options?.imported) {
        await command('sbd_import_tx_raw', packRawTx(handle, statements));
        return;
      }
      // Bytes can't ride in JSON, so a transaction carrying an image goes raw; everything else stays plain.
      if (statements.some(({ params = [] }) => params.some((p) => p instanceof Uint8Array))) {
        await command('sbd_tx_raw', packRawTx(handle, statements));
        return;
      }
      await command('sbd_tx', { handle, statements: statements.map(({ sql, params = [] }) => ({ sql, params })) });
    },
    query: (sql, params = []) => command<Row[]>('sbd_query', { handle, sql, params }),
    readBlob: async (sql, params = []) => {
      const bytes = new Uint8Array(await command<ArrayBuffer>('sbd_read_blob', { handle, sql, params }));
      return bytes.length === 0 ? null : bytes;
    },
    backup: (kind, fileName) => command('sbd_backup', { handle, kind, fileName }),
    compact: () => command('sbd_compact', { handle }),
    // The page's clock as a stamp: Rust has none of its own. Left out when not given, as before.
    listBackups: (now) => command<BackupFile[]>('sbd_backups', { handle, now: now === undefined ? undefined : stamp(now) }),
    deleteBackup: (fileName) => command('sbd_delete_backup', { handle, fileName }),
    placeBackups: (nextToProject) => command<string>('sbd_place_backups', { handle, nextToProject }),
    backupsFolder: () => command<string>('sbd_backups_folder', { handle }),
    showBackups: () => command('sbd_show_backups', { handle }),
    backupStore: () => command<BackupStoreUse>('sbd_backup_store', { handle }),
    sweepBackupStore: () => command('sbd_sweep_backup_store', { handle }),
    convertBackup: () => command<boolean>('sbd_convert_backup', { handle }),
    backupStoreStatus: () => command<BackupStoreStatus>('sbd_backup_store_status', { handle }),
    saveCopy: (dest) => command('sbd_save_copy', { handle, dest }),
    keepReplaced: (fileName) => command('sbd_keep_replaced', { handle, fileName }),
    refreshLock: () => command('sbd_lock_refresh', { handle }),
    close: () => command('sbd_close', { handle }),
  };
}

/** The desktop app's driver: every call goes to src-tauri/src/sbd.rs, which holds the open connection. */
export const tauriDriver: SqlDriver = {
  create: async (path) => tauriFile(await command<number>('sbd_create', { path }), path),
  // Written under a staged name beside the path, then renamed to it without replacing anything, or removed (sbd.rs).
  createWhole: async (path, fill) => {
    const staged = await command<{ handle: number; path: string }>('sbd_create_staged', { path });
    const { handle } = staged;
    return fillWhole(
      tauriFile(handle, staged.path),
      fill,
      async () => {
        const { stagedLeft } = await command<{ stagedLeft: boolean }>('sbd_finish_staged', { handle });
        // The project is whole under its name; its hidden staged name, a second name of the same file, wouldn't go
        // (sbd.rs, remove_staged_name). Not an error to the person: the import or copy succeeded. No path in the note.
        if (stagedLeft) console.warn('The new project is whole; a hidden second name for its file was left beside it.');
      },
      () => command('sbd_abandon_staged', { handle }),
    );
  },
  open: async (path) => tauriFile(await command<number>('sbd_open', { path }), path),
  copy: async (source, dest) => {
    await command('sbd_copy', { source, dest });
  },
  copyBackup: (source, dest) => command<StoreRebuild | null>('sbd_copy', { source, dest }),
  keepCopy: (draft, dest) => command('sbd_keep_copy', { draft, dest }),
  dropCopy: (draft) => command('sbd_drop_copy', { draft }),
  lockHolder: (path) => command<LockHolder | null>('sbd_lock_holder', { path }),
  sameFile: (path, other) => command<boolean>('same_file', { path, other }),
};
