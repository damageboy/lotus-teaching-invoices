import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/lib/config/defaults.js';
import type { StagedDriveRoot } from '../../src/lib/drive/folders.js';
import type { CurrentInvoiceSource } from '../../src/lib/drive/invoiceCatalog.js';
import type { DriveStoreSnapshot } from '../../src/lib/drive/invoiceStore.js';
import type { DriveInvoicesState, DriveRootResolution } from '../../src/hooks/useDriveInvoices.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { deferred } from '../helpers/deferred.js';
import { memoryFile, memoryFolder } from '../drive/memoryDriveApi.js';

const restoreDom = installReactTestEnvironment();
const { act, renderHook, waitFor } = await import('@testing-library/react');
const { useDriveFolderController } = await import('../../src/hooks/useDriveFolderController.js');

const folder = memoryFolder('invoice-root', 'Invoices', ['root']);

const stagedRoot: StagedDriveRoot = {
  root: { folderId: folder.id, driveId: null, folderName: folder.name },
  rootFile: folder,
  finalFolder: memoryFolder('final', 'Final', [folder.id]),
};

function configuredSnapshot(root: StagedDriveRoot = stagedRoot): DriveStoreSnapshot {
  return {
    config: {
      file: memoryFile({
        id: 'config-file',
        name: 'lotus-invoices-config.yaml',
        mimeType: 'application/yaml',
        parents: [root.root.folderId],
        properties: { lotusConfigSchema: '1' },
      }),
      config: DEFAULT_CONFIG,
    },
    stagedRoot: root,
    scan: emptyScan(),
  };
}

function emptyScan(): DriveStoreSnapshot['scan'] {
  return { entries: [], warnings: [], blockingConflicts: [], maxSequenceByYear: {} };
}

const otherRoot: StagedDriveRoot = {
  ...stagedRoot,
  root: { ...stagedRoot.root, folderId: 'other' },
};

function source(id: string): CurrentInvoiceSource {
  return {
    key: { studioSlug: 'studio-a', monthKey: '2026-08' },
    studioName: 'Studio A',
    fingerprint: { sourceSha256: id, calendarSha256: `calendar-${id}` },
  } as CurrentInvoiceSource;
}

function drive(status: DriveInvoicesState['status'] = 'unconfigured') {
  return {
    status,
    sources: [] as CurrentInvoiceSource[],
    refresh: vi.fn(async () => undefined),
    resolveRoot: vi.fn(
      async (): Promise<DriveRootResolution> => ({ kind: 'calendarRequired', stagedRoot })
    ),
    completeNewRoot: vi.fn(async () => configuredSnapshot()),
  };
}

type Options = Parameters<typeof useDriveFolderController>[0];

function render(overrides: Partial<Options> = {}) {
  return renderHook((props: Partial<Options>) =>
    useDriveFolderController({
      hasDriveAuthorization: true,
      authorizationIncarnation: 1,
      authorizeDrive: vi.fn(async () => undefined),
      drive: drive(),
      config: DEFAULT_CONFIG,
      scanCandidate: vi.fn(async () => emptyScan()),
      ...overrides,
      ...props,
    })
  );
}

/** Renders with `currentDrive` and stages `stagedRoot` as a new (calendar-required) root. */
async function renderStaged(currentDrive: ReturnType<typeof drive> = drive()) {
  const view = render({ drive: currentDrive });
  await act(() => view.result.current.confirmRoot(stagedRoot));
  return view;
}

describe('useDriveFolderController', () => {
  afterAll(restoreDom);

  it('opens the dialog directly when Drive is already authorized', async () => {
    const { result } = render();
    await act(() => result.current.openDialog());
    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.opening).toBe(false);
  });

  it('authorizes and waits for Drive discovery before opening the dialog', async () => {
    const discovery = deferred();
    const authorizeDrive = vi.fn(async () => undefined);
    const currentDrive = {
      ...drive('authorizationRequired'),
      refresh: vi.fn(() => discovery.promise),
    };
    const { result } = render({
      hasDriveAuthorization: false,
      authorizeDrive,
      drive: currentDrive,
    });

    act(() => {
      void result.current.openDialog();
    });
    await waitFor(() => expect(currentDrive.refresh).toHaveBeenCalledOnce());
    expect(result.current.opening).toBe(true);
    expect(result.current.dialogOpen).toBe(false);

    await act(async () => discovery.resolve());
    expect(authorizeDrive).toHaveBeenCalledOnce();
    expect(result.current.dialogOpen).toBe(true);
  });

  it('shows an authorization failure and keeps the dialog closed', async () => {
    const authorizeDrive = vi.fn(async () => Promise.reject(new Error('denied')));
    const { result } = render({ hasDriveAuthorization: false, authorizeDrive });

    await act(() => result.current.openDialog());
    expect(result.current.error).toBe('denied');
    expect(result.current.dialogOpen).toBe(false);
  });

  it('does not open a dialog that was closed while authorizing', async () => {
    const authorization = deferred();
    const { result } = render({
      hasDriveAuthorization: false,
      authorizeDrive: vi.fn(() => authorization.promise),
    });
    let opening!: Promise<void>;
    act(() => {
      opening = result.current.openDialog();
    });
    act(() => result.current.closeDialog());
    await act(async () => {
      authorization.resolve();
      await opening;
    });
    expect(result.current.dialogOpen).toBe(false);
  });

  it('scans a candidate with the current Drive sources', async () => {
    const currentDrive = { ...drive(), sources: [source('latest')] };
    const scanCandidate = vi.fn(async () => emptyScan());
    const { result } = render({ drive: currentDrive, scanCandidate });

    await act(() => result.current.scanCandidate(stagedRoot));
    expect(scanCandidate).toHaveBeenCalledWith(stagedRoot, currentDrive.sources);
  });

  it('stages an empty folder until Calendar setup completes it', async () => {
    const currentDrive = drive();
    const { result } = await renderStaged(currentDrive);
    expect(result.current.pendingNewRoot).toBe(stagedRoot);
    expect(currentDrive.completeNewRoot).not.toHaveBeenCalled();

    await act(() => result.current.completePendingNewRoot(DEFAULT_CONFIG));
    expect(currentDrive.completeNewRoot).toHaveBeenCalledWith(stagedRoot, DEFAULT_CONFIG);
    expect(result.current.pendingNewRoot).toBeNull();
  });

  it('completes a staged root even when invoice sources change during activation', async () => {
    const activation = deferred<DriveStoreSnapshot>();
    const currentDrive = { ...drive(), completeNewRoot: vi.fn(() => activation.promise) };
    const view = await renderStaged(currentDrive);

    let completion!: Promise<void>;
    act(() => {
      completion = view.result.current.completePendingNewRoot(DEFAULT_CONFIG);
    });
    view.rerender({ drive: { ...currentDrive, sources: [source('synced')] } });
    await act(async () => {
      activation.resolve(configuredSnapshot());
      await completion;
    });
    expect(view.result.current.pendingNewRoot).toBeNull();
    expect(view.result.current.error).toBeNull();
  });

  it('keeps the stage and shows the error when completion fails, then retries it', async () => {
    const currentDrive = drive();
    currentDrive.completeNewRoot.mockRejectedValueOnce(new Error('Drive offline'));
    const { result } = await renderStaged(currentDrive);

    await act(async () => {
      await expect(result.current.completePendingNewRoot(DEFAULT_CONFIG)).rejects.toThrow(
        'Drive offline'
      );
    });
    expect(result.current.error).toBe('Drive offline');
    expect(result.current.pendingNewRoot).toBe(stagedRoot);

    await act(() => result.current.retry());
    expect(currentDrive.completeNewRoot).toHaveBeenCalledTimes(2);
    expect(result.current.pendingNewRoot).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('rejects a completion that created config outside the staged folder', async () => {
    const currentDrive = drive();
    currentDrive.completeNewRoot.mockResolvedValueOnce(configuredSnapshot(otherRoot));
    const { result } = await renderStaged(currentDrive);

    await act(async () => {
      await expect(result.current.completePendingNewRoot(DEFAULT_CONFIG)).rejects.toThrow(
        'outside the selected folder'
      );
    });
    expect(result.current.pendingNewRoot).toBe(stagedRoot);
  });

  it('discards a stage explicitly and when authorization changes', async () => {
    const view = await renderStaged();
    act(() => view.result.current.clearPendingNewRoot());
    expect(view.result.current.pendingNewRoot).toBeNull();

    await act(() => view.result.current.confirmRoot(stagedRoot));
    view.rerender({ authorizationIncarnation: 2 });
    await waitFor(() => expect(view.result.current.pendingNewRoot).toBeNull());
  });

  it('accepts an activated existing root and rejects a receipt for another folder', async () => {
    const currentDrive = drive();
    currentDrive.resolveRoot
      .mockResolvedValueOnce({ kind: 'activated', snapshot: configuredSnapshot() })
      .mockResolvedValueOnce({ kind: 'activated', snapshot: configuredSnapshot(otherRoot) });
    const { result } = await renderStaged(currentDrive);
    expect(result.current.error).toBeNull();

    await act(async () => {
      await expect(result.current.confirmRoot(stagedRoot)).rejects.toThrow(
        'different invoice folder'
      );
    });
    expect(result.current.error).toMatch(/different invoice folder/);
  });

  it('retries Drive discovery when nothing is staged', async () => {
    const currentDrive = drive('offline');
    currentDrive.refresh.mockRejectedValueOnce(new Error('still offline'));
    const { result } = render({ drive: currentDrive });

    await act(async () => {
      await expect(result.current.retry()).rejects.toThrow('still offline');
    });
    expect(result.current.error).toBe('still offline');
    await act(() => result.current.retry());
    expect(result.current.error).toBeNull();
  });
});
