import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/lib/config/defaults.js';
import type {
  CurrentInvoiceSource,
  DriveInvoiceEntry,
} from '../../src/lib/drive/invoiceCatalog.js';
import {
  DriveStoreError,
  type DriveConfigCandidate,
  type DriveStoreSnapshot,
  type FinalizationInput,
} from '../../src/lib/drive/invoiceStore.js';
import type { DriveConfigSnapshot } from '../../src/lib/drive/configFile.js';
import type { DriveConfigPointerRead } from '../../src/lib/drive/configPointer.js';
import type { StagedDriveRoot } from '../../src/lib/drive/folders.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { deferred } from '../helpers/deferred.js';

const restoreDom = installReactTestEnvironment();
const { act, renderHook, waitFor } = await import('@testing-library/react');
const { useDriveInvoices } = await import('../../src/hooks/useDriveInvoices.js');
const { useForegroundRefresh } = await import('../../src/hooks/useForegroundRefresh.js');

type Options = Parameters<typeof useDriveInvoices>[0];

function snapshot(rootId = 'invoice-root'): DriveStoreSnapshot {
  return {
    config: {
      file: { id: 'config-file', parents: [rootId], etag: '"config-v1"' },
      config: DEFAULT_CONFIG,
    },
    stagedRoot: {
      root: { folderId: rootId, driveId: null, folderName: 'Invoices' },
      rootFile: {},
      finalFolder: { id: 'final' },
    },
    scan: { entries: [], warnings: [], blockingConflicts: [], maxSequenceByYear: {} },
  } as unknown as DriveStoreSnapshot;
}

const entry = (id = 'invoice-pdf') => ({ file: { id } }) as DriveInvoiceEntry;
const finalization = { key: { studioSlug: 'studio-a', monthKey: '2026-08' } } as FinalizationInput;

function candidate(fileId = 'config-2'): DriveConfigCandidate {
  return {
    fileId,
    root: { folderId: `root-${fileId}`, driveId: null, folderName: 'Invoices' },
    rootFile: { id: `root-${fileId}` } as never,
    calendarName: 'Teaching',
  };
}

function source(id: string): CurrentInvoiceSource {
  return {
    key: { studioSlug: 'studio-a', monthKey: '2026-08' },
    studioName: 'Studio A',
    fingerprint: { sourceSha256: id, calendarSha256: `calendar-${id}` },
  } as CurrentInvoiceSource;
}

function store() {
  return {
    loadConfigByFileId: vi.fn(async (): Promise<DriveConfigSnapshot> => snapshot().config),
    loadInvoicesForConfig: vi.fn(async (): Promise<DriveStoreSnapshot> => snapshot()),
    discoverRecovery: vi.fn(async () => ({
      candidates: [] as DriveConfigCandidate[],
      issues: [] as { fileId: string; message: string }[],
    })),
    inspectRecoveryFolder: vi.fn(async () => ({
      candidates: [] as DriveConfigCandidate[],
      issues: [],
    })),
    adoptRecoveryCandidate: vi.fn(async () => snapshot()),
    refresh: vi.fn(async (_sources: readonly CurrentInvoiceSource[]) => snapshot()),
    rescanInvoices: vi.fn(async (_sources: readonly CurrentInvoiceSource[]) => snapshot()),
    activateRoot: vi.fn(async () => snapshot()),
    saveConfig: vi.fn(async () => snapshot()),
    finalize: vi.fn(async () => ({ entry: entry(), snapshot: snapshot() })),
    refinalize: vi.fn(async () => ({ entry: entry(), snapshot: snapshot() })),
    importHistorical: vi.fn(async () => ({ entry: entry(), snapshot: snapshot() })),
    downloadVerified: vi.fn(async () => new Uint8Array([1])),
  };
}

const validPointer: DriveConfigPointerRead = {
  kind: 'valid',
  raw: '{"version":1,"configFileId":"config-file"}',
  fileId: 'config-file',
};
const absentPointer: DriveConfigPointerRead = { kind: 'absent', raw: null };

function render(currentStore: ReturnType<typeof store>, overrides: Partial<Options> = {}) {
  const installPointer = vi.fn(async (fileId: string) => ({ fileId, raw: `raw-${fileId}` }));
  const view = renderHook((props: Partial<Options>) => {
    const drive = useDriveInvoices({
      store: currentStore,
      authorizationIncarnation: 1,
      discoveryEnabled: true,
      pointer: validPointer,
      installPointer,
      ...overrides,
      ...props,
    });
    useForegroundRefresh(true, drive.refresh);
    return drive;
  });
  return { ...view, installPointer };
}

/** Holds the next finalize open until the returned resolver is called. */
function holdFinalize(currentStore: ReturnType<typeof store>) {
  const pending = deferred<{ entry: DriveInvoiceEntry; snapshot: DriveStoreSnapshot }>();
  currentStore.finalize.mockImplementationOnce(() => pending.promise);
  return () => act(async () => pending.resolve({ entry: entry(), snapshot: snapshot() }));
}

async function renderReady(currentStore = store(), overrides: Partial<Options> = {}) {
  const view = render(currentStore, overrides);
  await waitFor(() => expect(view.result.current.status).toBe('ready'));
  return view;
}

/** Empty pointer with one recovery candidate, rendered up to the confirmation prompt. */
async function renderConfirming(currentStore = store(), overrides: Partial<Options> = {}) {
  currentStore.discoverRecovery.mockResolvedValue({ candidates: [candidate()], issues: [] });
  const view = render(currentStore, { pointer: absentPointer, ...overrides });
  await waitFor(() => expect(view.result.current.status).toBe('confirmationRequired'));
  return view;
}

describe('useDriveInvoices', () => {
  afterAll(restoreDom);

  it('waits for the pointer, then loads its config and invoices without recovery', async () => {
    const currentStore = store();
    const view = render(currentStore, { pointer: null });
    await act(async () => {});
    expect(currentStore.loadConfigByFileId).not.toHaveBeenCalled();

    view.rerender({ pointer: validPointer });
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    expect(currentStore.loadConfigByFileId).toHaveBeenCalledWith('config-file');
    expect(currentStore.discoverRecovery).not.toHaveBeenCalled();
    expect(view.result.current.snapshot?.config.file.id).toBe('config-file');
  });

  it('publishes the pointed config early and rescans sources changed during discovery', async () => {
    const currentStore = store();
    const invoices = deferred<DriveStoreSnapshot>();
    currentStore.loadInvoicesForConfig.mockImplementationOnce(() => invoices.promise);
    const { result } = render(currentStore);

    await waitFor(() => expect(result.current.configSnapshot?.file.id).toBe('config-file'));
    expect(result.current.status).toBe('loading');

    const latest = [source('latest')];
    act(() => result.current.setSources(latest, 'current-invoices'));
    await act(async () => invoices.resolve(snapshot()));
    expect(result.current.status).toBe('ready');

    await waitFor(() => expect(currentStore.rescanInvoices).toHaveBeenCalledWith(latest));
    expect(currentStore.loadConfigByFileId).toHaveBeenCalledOnce();
    expect(result.current.sources).toBe(latest);
  });

  it('stays ready while rescanning changed sources and ignores an unchanged signature', async () => {
    const currentStore = store();
    const { result } = await renderReady(currentStore);
    const rescan = deferred<DriveStoreSnapshot>();
    currentStore.rescanInvoices.mockImplementationOnce(() => rescan.promise);

    act(() => result.current.setSources([source('a')], 'key'));
    await waitFor(() => expect(currentStore.rescanInvoices).toHaveBeenCalledOnce());
    expect(result.current.status).toBe('ready');
    expect(result.current.snapshot).not.toBeNull();
    await act(async () => rescan.resolve(snapshot()));

    act(() => result.current.setSources([source('a')], 'key'));
    await act(async () => {});
    expect(currentStore.rescanInvoices).toHaveBeenCalledOnce();
    expect(currentStore.refresh).not.toHaveBeenCalled();
  });

  it('keeps retryable pointed failures out of recovery', async () => {
    const currentStore = store();
    currentStore.loadConfigByFileId.mockRejectedValueOnce(
      new DriveStoreError('offline', 'temporarily unavailable', true)
    );
    const { result } = render(currentStore);

    await waitFor(() => expect(result.current.status).toBe('offline'));
    expect(result.current.recovery).toBeNull();
    expect(currentStore.discoverRecovery).not.toHaveBeenCalled();
  });

  it('enters recovery after a definitive pointed failure, keeping the old pointer', async () => {
    const currentStore = store();
    currentStore.loadConfigByFileId.mockRejectedValueOnce(
      new DriveStoreError('corrupt', 'selected file is dead', false)
    );
    currentStore.discoverRecovery.mockResolvedValueOnce({
      candidates: [candidate()],
      issues: [{ fileId: 'config-file', message: 'Invalid configuration' }],
    });
    const { result } = render(currentStore);

    await waitFor(() => expect(result.current.status).toBe('confirmationRequired'));
    expect(result.current.recovery?.previousPointerRaw).toBe(validPointer.raw);
    expect(result.current.error?.code).toBe('corrupt');
  });

  it('reports an empty Drive as unconfigured', async () => {
    const { result } = render(store(), { pointer: absentPointer });

    await waitFor(() => expect(result.current.status).toBe('unconfigured'));
    expect(result.current.recovery).toEqual({
      candidates: [],
      issues: [],
      previousPointerRaw: null,
    });
  });

  it('adopts a confirmed candidate only after installing its pointer', async () => {
    const currentStore = store();
    const { result, installPointer } = await renderConfirming(currentStore);
    expect(installPointer).not.toHaveBeenCalled();

    await act(() => result.current.confirmRecoveryCandidate('config-2'));

    expect(currentStore.adoptRecoveryCandidate).toHaveBeenCalledWith('config-2', []);
    expect(installPointer).toHaveBeenCalledWith('config-2', null);
    expect(result.current.status).toBe('ready');
  });

  it('does not publish an adopted candidate when installing its pointer fails', async () => {
    const installPointer = vi.fn(async () => Promise.reject(new Error('local write failed')));
    const { result } = await renderConfirming(store(), { installPointer });

    await act(async () => {
      await expect(result.current.confirmRecoveryCandidate('config-2')).rejects.toThrow(
        'local write failed'
      );
    });
    expect(result.current.snapshot).toBeNull();
    expect(result.current.status).toBe('blocked');
  });

  it('rejects a confirmation that completes after authorization changed', async () => {
    const currentStore = store();
    const adoption = deferred<DriveStoreSnapshot>();
    currentStore.adoptRecoveryCandidate.mockImplementationOnce(() => adoption.promise);
    const view = await renderConfirming(currentStore);

    let confirmation!: Promise<DriveStoreSnapshot>;
    act(() => {
      confirmation = view.result.current.confirmRecoveryCandidate('config-2');
    });
    await waitFor(() => expect(currentStore.adoptRecoveryCandidate).toHaveBeenCalled());
    view.rerender({ authorizationIncarnation: 2 });

    await act(async () => {
      adoption.resolve(snapshot());
      await expect(confirmation).rejects.toThrow(/authorization changed/);
    });
    expect(view.installPointer).not.toHaveBeenCalled();
  });

  it('drops a refresh result that arrives after authorization changed', async () => {
    const currentStore = store();
    const stale = deferred<DriveConfigSnapshot>();
    currentStore.loadConfigByFileId.mockImplementationOnce(() => stale.promise);
    const view = render(currentStore);
    await waitFor(() => expect(currentStore.loadConfigByFileId).toHaveBeenCalledOnce());

    view.rerender({ authorizationIncarnation: 2 });
    await act(async () => stale.resolve({ ...snapshot().config, etag: 'stale' } as never));

    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    expect(currentStore.loadConfigByFileId).toHaveBeenCalledTimes(2);
    expect(currentStore.loadInvoicesForConfig).toHaveBeenCalledOnce();
  });

  it('resolves a new empty root as calendar-required, then completes it', async () => {
    const currentStore = store();
    currentStore.discoverRecovery.mockResolvedValueOnce({ candidates: [], issues: [] });
    const { result, installPointer } = render(currentStore, { pointer: absentPointer });
    await waitFor(() => expect(result.current.status).toBe('unconfigured'));
    const staged = snapshot('new-root').stagedRoot as StagedDriveRoot;

    const resolution = await act(() => result.current.resolveRoot(staged, DEFAULT_CONFIG));
    expect(resolution).toEqual({ kind: 'calendarRequired', stagedRoot: staged });
    await act(() => result.current.completeNewRoot(staged, DEFAULT_CONFIG));

    expect(currentStore.activateRoot).toHaveBeenCalledWith(staged, [], DEFAULT_CONFIG);
    expect(installPointer).toHaveBeenCalledWith('config-file', null);
    expect(result.current.status).toBe('ready');
  });

  it('saves configuration against the current snapshot with an identity guard', async () => {
    const currentStore = store();
    const { result } = await renderReady(currentStore);
    const next = { ...DEFAULT_CONFIG, calendarName: 'Teaching' };

    await act(() => result.current.saveConfig(next));

    expect(currentStore.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({ config: snapshot().config }),
      next,
      [],
      expect.any(Function)
    );
  });

  it('serializes a focus refresh behind a running finalize', async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    const currentStore = store();
    const view = await renderReady(currentStore);
    const release = holdFinalize(currentStore);

    act(() => {
      void view.result.current.finalize(finalization);
    });
    await waitFor(() => expect(currentStore.finalize).toHaveBeenCalledOnce());
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {});
    expect(currentStore.refresh).not.toHaveBeenCalled();

    await release();
    await waitFor(() => expect(currentStore.refresh).toHaveBeenCalledOnce());
  });

  it('exposes a running finalize, keeps its result across a source change, then rescans', async () => {
    const currentStore = store();
    const { result } = await renderReady(currentStore);
    const release = holdFinalize(currentStore);

    let finalized!: Promise<DriveInvoiceEntry>;
    act(() => {
      finalized = result.current.finalize(finalization);
    });
    await waitFor(() => expect(result.current.operationKey).toBe('finalize:studio-a:2026-08'));
    const latest = [source('latest')];
    act(() => result.current.setSources(latest, 'current-invoices'));
    await act(async () => {});
    expect(currentStore.rescanInvoices).not.toHaveBeenCalled();

    await release();
    await expect(finalized).resolves.toEqual(entry());
    expect(result.current.operationKey).toBeNull();
    await waitFor(() => expect(currentStore.rescanInvoices).toHaveBeenCalledWith(latest));
  });

  it('publishes a mutation failure as the visible Drive error', async () => {
    const currentStore = store();
    const { result } = await renderReady(currentStore);
    currentStore.finalize.mockRejectedValueOnce(
      new DriveStoreError('duplicate', 'already finalized', false)
    );

    await act(async () => {
      await expect(result.current.finalize(finalization)).rejects.toThrow('already finalized');
    });
    expect(result.current.status).toBe('blocked');
    expect(result.current.snapshot).not.toBeNull();
  });
});
