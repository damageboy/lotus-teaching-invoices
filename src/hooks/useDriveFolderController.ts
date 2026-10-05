import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StagedDriveRoot } from '../lib/drive/folders.js';
import type { CurrentInvoiceSource, DriveInvoiceScan } from '../lib/drive/invoiceCatalog.js';
import type { AppConfig } from '../lib/types.js';
import type { DriveInvoicesState } from './useDriveInvoices.js';

export interface DriveFolderController {
  dialogOpen: boolean;
  opening: boolean;
  error: string | null;
  pendingNewRoot: StagedDriveRoot | null;
  openDialog(): Promise<void>;
  closeDialog(): void;
  scanCandidate(stagedRoot: StagedDriveRoot): Promise<DriveInvoiceScan>;
  confirmRoot(stagedRoot: StagedDriveRoot): Promise<void>;
  completePendingNewRoot(config: AppConfig): Promise<void>;
  clearPendingNewRoot(): void;
  retry(): Promise<void>;
}

export interface UseDriveFolderControllerOptions {
  hasDriveAuthorization: boolean;
  authorizationIncarnation: number;
  authorizeDrive(): Promise<void>;
  drive: Pick<
    DriveInvoicesState,
    'status' | 'sources' | 'refresh' | 'resolveRoot' | 'completeNewRoot'
  >;
  config: AppConfig;
  scanCandidate(
    stagedRoot: StagedDriveRoot,
    sources: readonly CurrentInvoiceSource[]
  ): Promise<DriveInvoiceScan>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isInFolder(snapshot: { config: { file: { parents: string[] } } }, folderId: string) {
  const parents = snapshot.config.file.parents;
  return parents.length === 1 && parents[0] === folderId;
}

/**
 * Drives the folder picker dialog and new-root completion. Results are dropped after unmount, a
 * dialog session change (open/close) or, for root changes, an authorization change. Invoice
 * source changes never invalidate an operation: the Drive hook reconciles sources itself.
 */
export function useDriveFolderController(
  options: UseDriveFolderControllerOptions
): DriveFolderController {
  const latestRef = useRef(options);
  const mountedRef = useRef(false);
  const sessionRef = useRef(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingNewRoot, setPendingNewRoot] = useState<StagedDriveRoot | null>(null);

  useLayoutEffect(() => {
    latestRef.current = options;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setPendingNewRoot(null);
    setError(null);
  }, [options.authorizationIncarnation]);

  /** True while the hook is mounted and authorization has not changed since this call. */
  const sameAuthorization = useCallback(() => {
    const incarnation = latestRef.current.authorizationIncarnation;
    return () => mountedRef.current && latestRef.current.authorizationIncarnation === incarnation;
  }, []);

  const openDialog = useCallback(async (): Promise<void> => {
    const session = ++sessionRef.current;
    const isCurrent = () => mountedRef.current && sessionRef.current === session;
    setDialogOpen(false);
    setOpening(true);
    setError(null);
    try {
      const current = latestRef.current;
      if (!current.hasDriveAuthorization || current.drive.status === 'authorizationRequired') {
        await current.authorizeDrive();
        await latestRef.current.drive.refresh();
      }
      if (isCurrent()) setDialogOpen(true);
    } catch (cause) {
      if (isCurrent()) setError(errorMessage(cause));
    } finally {
      if (isCurrent()) setOpening(false);
    }
  }, []);

  const closeDialog = useCallback((): void => {
    sessionRef.current += 1;
    setDialogOpen(false);
    setOpening(false);
    setError(null);
  }, []);

  const scanCandidate = useCallback(async (stagedRoot: StagedDriveRoot) => {
    const session = sessionRef.current;
    const current = latestRef.current;
    setError(null);
    try {
      return await current.scanCandidate(stagedRoot, [...current.drive.sources]);
    } catch (cause) {
      if (mountedRef.current && sessionRef.current === session) setError(errorMessage(cause));
      throw cause;
    }
  }, []);

  /** Runs a root operation, publishing its error unless authorization changed meanwhile. */
  const track = useCallback(
    async (operation: () => Promise<void>): Promise<void> => {
      const isCurrent = sameAuthorization();
      setError(null);
      try {
        await operation();
      } catch (cause) {
        if (isCurrent()) setError(errorMessage(cause));
        throw cause;
      }
    },
    [sameAuthorization]
  );

  const confirmRoot = useCallback(
    (stagedRoot: StagedDriveRoot): Promise<void> =>
      track(async () => {
        const current = latestRef.current;
        const resolution = await current.drive.resolveRoot(stagedRoot, current.config);
        if (!mountedRef.current) return;
        setPendingNewRoot(resolution.kind === 'calendarRequired' ? resolution.stagedRoot : null);
        if (resolution.kind !== 'activated') return;
        const { stagedRoot: activated } = resolution.snapshot;
        if (
          activated.root.folderId !== stagedRoot.root.folderId ||
          activated.root.driveId !== stagedRoot.root.driveId ||
          activated.finalFolder.id !== stagedRoot.finalFolder.id ||
          !isInFolder(resolution.snapshot, stagedRoot.root.folderId)
        ) {
          throw new Error('Drive activated a different invoice folder than the selected folder');
        }
      }),
    [track]
  );

  const completeNewRoot = useCallback(
    (staged: StagedDriveRoot, config: AppConfig): Promise<void> =>
      track(async () => {
        const isCurrent = sameAuthorization();
        const activated = await latestRef.current.drive.completeNewRoot(staged, config);
        if (!isInFolder(activated, staged.root.folderId)) {
          throw new Error('Drive created configuration outside the selected folder');
        }
        if (isCurrent()) setPendingNewRoot(null);
      }),
    [sameAuthorization, track]
  );

  const completePendingNewRoot = useCallback(
    async (config: AppConfig): Promise<void> => {
      if (pendingNewRoot === null) throw new Error('No new Drive root is pending Calendar setup');
      await completeNewRoot(pendingNewRoot, config);
    },
    [completeNewRoot, pendingNewRoot]
  );

  const clearPendingNewRoot = useCallback((): void => setPendingNewRoot(null), []);

  const retry = useCallback(
    (): Promise<void> =>
      pendingNewRoot === null
        ? track(() => latestRef.current.drive.refresh())
        : completeNewRoot(pendingNewRoot, latestRef.current.config),
    [completeNewRoot, pendingNewRoot, track]
  );

  return {
    dialogOpen,
    opening,
    error,
    pendingNewRoot,
    openDialog,
    closeDialog,
    scanCandidate,
    confirmRoot,
    completePendingNewRoot,
    clearPendingNewRoot,
    retry,
  };
}
