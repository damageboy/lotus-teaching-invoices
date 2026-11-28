import { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DriveInvoicesState,
  UseDriveInvoicesOptions,
} from '../../src/hooks/useDriveInvoices.js';
import type { DriveStoreSnapshot } from '../../src/lib/drive/invoiceStore.js';
import {
  button,
  click,
  harness,
  renderApp as render,
  resetHarness,
  restoreEnvironment,
  unmountApps,
} from '../helpers/app-harness.js';
import { deferred } from '../helpers/deferred.js';

const candidateFolder = {
  id: 'invoice-root',
  name: 'Invoice Root',
  mimeType: 'application/vnd.google-apps.folder',
  parents: ['root'],
  driveId: null,
  ownedByMe: true,
  trashed: false,
  capabilities: { canAddChildren: true, canDownload: false, canEdit: true, canListChildren: true },
  properties: {},
  size: null,
  sha256Checksum: null,
  md5Checksum: null,
  etag: '"invoice-root"',
  version: '1',
};
const candidateRoot = {
  root: { folderId: 'invoice-root', driveId: null, folderName: 'Invoice Root' },
  rootFile: candidateFolder,
  finalFolder: { ...candidateFolder, id: 'final-root', name: 'Final', parents: ['invoice-root'] },
};
const readySnapshot = {
  stagedRoot: { root: { folderId: 'root-a', driveId: null, folderName: 'Lotus invoices' } },
} as DriveStoreSnapshot;
const readyDriveState: DriveInvoicesState = {
  status: 'ready',
  configSnapshot: null,
  snapshot: readySnapshot,
  error: null,
  operationKey: null,
  recovery: null,
  refresh: vi.fn(async () => undefined),
  sources: [],
  setSources: vi.fn(),
  resolveRoot: vi.fn(async () => ({ kind: 'activated' as const, snapshot: readySnapshot })),
  completeNewRoot: vi.fn(async () => readySnapshot),
  confirmRecoveryCandidate: vi.fn(async () => readySnapshot),
  saveConfig: vi.fn(async () => ({}) as never),
  finalize: vi.fn(),
  refinalize: vi.fn(),
  downloadVerified: vi.fn(async () => new Uint8Array()),
};
let driveState: DriveInvoicesState;
let driveOptions: UseDriveInvoicesOptions | null = null;

vi.mock('../../src/hooks/useDriveInvoices.js', () => ({
  useDriveInvoices: (options: UseDriveInvoicesOptions) => {
    driveOptions = options;
    return driveState;
  },
}));
vi.mock('../../src/lib/drive/transport.js', () => ({ createTauriDriveApi: () => ({}) }));
vi.mock('../../src/lib/drive/folders.js', () => ({
  DriveFolderService: class DriveFolderService {
    async listLocations() {
      return [{ kind: 'myDrive', id: 'root', name: 'My Drive', driveId: null }];
    }
    async listChildren(_location: unknown, parentId: string) {
      return { folders: parentId === 'root' ? [candidateFolder] : [], nextPageToken: null };
    }
    async createChild() {
      return candidateFolder;
    }
    async stageRoot() {
      return candidateRoot;
    }
  },
}));
vi.mock('../../src/lib/drive/invoiceCatalog.js', () => ({
  scanFinalFolder: vi.fn(async () => ({
    entries: [],
    warnings: [],
    blockingConflicts: [],
    maxSequenceByYear: {},
  })),
}));
vi.mock('../../src/lib/drive/invoiceStore.js', () => ({
  DriveInvoiceStore: class DriveInvoiceStore {},
}));

const { screen, waitFor } = await import('@testing-library/react');
const { default: App } = await import('../../src/App.js');

const welcome = () => screen.queryByRole('dialog', { name: 'Welcome to Lotus' });
const text = () => document.body.textContent ?? '';
const renderApp = () => render(App);

function configureCalendar() {
  harness.config = { ...harness.config, calendarId: 'calendar-a', calendarName: 'Teaching' };
}

function renderDriveStepApp() {
  configureCalendar();
  harness.authorization = { ...harness.authorization, hasDrive: true };
  driveState = { ...driveState, status: 'unconfigured', snapshot: null };
  return renderApp();
}

function renderReadyApp() {
  configureCalendar();
  harness.authorization = { ...harness.authorization, hasDrive: true };
  driveState = readyDriveState;
  return renderApp();
}

async function settleLocalPointerRead(): Promise<void> {
  await waitFor(() => expect(driveOptions?.pointer).toMatchObject({ kind: 'absent' }));
  // The pointer is observed during render; flush startup tab-selection effects before clicks.
  await act(async () => {});
}

beforeEach(() => {
  resetHarness();
  driveState = { ...readyDriveState, status: 'authorizationRequired', snapshot: null };
  driveOptions = null;
  harness.buildCurrentInvoiceSources.mockImplementation(() => new Promise(() => {}));
});

afterEach(async () => {
  await unmountApps();
  vi.restoreAllMocks();
  window.history.replaceState(null, '');
});

afterAll(() => restoreEnvironment());

describe('App startup', () => {
  it('shows failed new-root activation and retries without choosing Calendar again', async () => {
    const completeNewRoot = vi.fn(async () => {
      if (completeNewRoot.mock.calls.length === 1) {
        driveState = { ...driveState, status: 'offline' };
        throw new Error('Drive upload interrupted');
      }
      const snapshot = {
        ...readySnapshot,
        stagedRoot: candidateRoot,
        config: { file: { parents: [candidateRoot.root.folderId] } },
      } as DriveStoreSnapshot;
      driveState = { ...readyDriveState, snapshot, completeNewRoot };
      return snapshot;
    });
    harness.authorization = { ...harness.authorization, hasDrive: true };
    driveState = {
      ...driveState,
      status: 'unconfigured',
      resolveRoot: vi.fn(async () => ({ kind: 'calendarRequired', stagedRoot: candidateRoot })),
      completeNewRoot,
    };
    const view = renderApp();
    await settleLocalPointerRead();
    await click(button('Pick Drive folder…'));
    await click(button('Create / Select folder…'));
    await click(await screen.findByRole('button', { name: 'My Drive' }));
    await click(await screen.findByRole('button', { name: 'Invoice Root' }));
    await click(button('Use this folder'));
    await click(await screen.findByRole('button', { name: 'Activate for all devices' }));
    await screen.findByText('Choose your teaching calendar');
    configureCalendar();
    view.rerender();

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Drive upload interrupted'
    );
    await click(button('Retry Google Drive'));

    await waitFor(() => expect(welcome()).toBeNull());
    expect(text()).toContain('Calendar content');
    expect(completeNewRoot).toHaveBeenCalledTimes(2);
  });

  it('waits for the local pointer read before enabling Drive bootstrap', async () => {
    const pointerRead = deferred<string | null>();
    harness.invoke.mockImplementation((command: string) =>
      command === 'read_drive_config_pointer' ? pointerRead.promise : Promise.resolve(null)
    );
    renderApp();

    expect(driveOptions?.discoveryEnabled).toBe(false);
    expect(text()).toBe('Loading…');

    await act(async () => {
      pointerRead.resolve(null);
      await pointerRead.promise;
    });
    await settleLocalPointerRead();
    expect(driveOptions?.discoveryEnabled).toBe(true);
  });

  it('passes a valid local pointer to exact-file startup', async () => {
    harness.invoke.mockImplementation(async (command: string) =>
      command === 'read_drive_config_pointer'
        ? JSON.stringify({ version: 1, configFileId: 'config-file-7' })
        : null
    );
    renderReadyApp();

    await waitFor(() =>
      expect(driveOptions?.pointer).toMatchObject({ kind: 'valid', fileId: 'config-file-7' })
    );
  });

  it('removes the exact legacy YAML after a cloud config is loaded', async () => {
    const raw = 'teacher:\n  name: Legacy\nstudios: {}\n';
    harness.invoke.mockImplementation(async (command: string) =>
      command === 'read_legacy_config' ? raw : null
    );
    renderReadyApp();

    await waitFor(() =>
      expect(harness.invoke).toHaveBeenCalledWith('remove_verified_legacy_config', {
        expectedRaw: raw,
      })
    );
  });

  it('shows only loading while authorized Drive discovery is unresolved, then Calendar', async () => {
    configureCalendar();
    harness.authorization = { ...harness.authorization, hasDrive: true };
    driveState = { ...driveState, status: 'loading', snapshot: null };
    const view = renderApp();
    await settleLocalPointerRead();
    expect(text()).toBe('Loading…');
    expect(welcome()).toBeNull();

    driveState = readyDriveState;
    view.rerender();
    expect(text()).toContain('Calendar content');
  });

  it('shows cached Calendar while invoice discovery verifies an exact loaded config', async () => {
    configureCalendar();
    harness.authorization = { ...harness.authorization, hasDrive: true };
    driveState = {
      ...driveState,
      status: 'loading',
      configSnapshot: {
        file: { id: 'config-file', parents: ['root-a'] },
        config: harness.config,
      } as never,
      snapshot: null,
    };
    renderApp();
    await settleLocalPointerRead();

    expect(text()).toContain('Calendar content');
    expect(button('Calendar').disabled).toBe(false);
    expect(button('Invoices').disabled).toBe(true);
  });
});

describe('App required Google setup', () => {
  it.each([
    { compact: false, settings: 'Rates & Config' },
    { compact: true, settings: 'Settings' },
  ])('gates destinations except $settings (compact: $compact)', async ({ compact, settings }) => {
    harness.compact = compact;
    renderApp();
    await settleLocalPointerRead();
    if (!compact) expect(welcome()).toBeTruthy();
    expect(text()).toContain('Rates content');
    for (const name of ['Calendar', 'Invoices', 'Income']) {
      expect(button(name).disabled).toBe(true);
    }
    expect(button(settings).disabled).toBe(false);
  });

  it('dismisses for the session across layout changes without building invoice sources', async () => {
    const view = renderApp();
    await settleLocalPointerRead();
    await click(button('Set up later'));
    expect(welcome()).toBeNull();
    expect(text()).toContain('Rates content');

    harness.compact = true;
    view.rerender();
    expect(welcome()).toBeNull();
    expect(text()).toContain('Rates content');
    expect(harness.buildCurrentInvoiceSources).not.toHaveBeenCalled();
  });

  it('closes Welcome when a confirmed Drive configuration completes setup', async () => {
    const view = renderDriveStepApp();
    await settleLocalPointerRead();
    expect(text()).toContain('Rates content');

    driveState = readyDriveState;
    view.rerender();
    expect(welcome()).toBeNull();
    expect(text()).toContain('Calendar content');
    expect(button('Invoices').disabled).toBe(false);
  });

  it('unlocks without leaving Rates when completion came after dismissal', async () => {
    const view = renderDriveStepApp();
    await settleLocalPointerRead();
    await click(button('Set up later'));
    driveState = { ...driveState, status: 'loading', snapshot: null };
    view.rerender();
    expect(text()).toContain('Rates content');
    driveState = readyDriveState;
    view.rerender();
    expect(text()).toContain('Rates content');
  });

  it('keeps activation alive across mobile-to-desktop history transfer and closes the dialog', async () => {
    const activation = deferred<DriveStoreSnapshot>();
    const resolveRoot = vi.fn(async () => ({
      kind: 'activated' as const,
      snapshot: await activation.promise,
    }));
    configureCalendar();
    harness.authorization = { ...harness.authorization, hasDrive: true };
    harness.compact = true;
    driveState = { ...driveState, status: 'unconfigured', snapshot: null, resolveRoot };
    const historyGo = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
    const view = renderApp();
    await settleLocalPointerRead();
    const wizardHistoryState = window.history.state;

    await click(button('Pick Drive folder…'));
    expect(await screen.findByRole('dialog', { name: 'Choose Drive invoice folder' })).toBeTruthy();
    await click(button('Create / Select folder…'));
    await click(await screen.findByRole('button', { name: 'My Drive' }));
    await click(await screen.findByRole('button', { name: 'Invoice Root' }));
    await click(button('Use this folder'));
    expect(await screen.findByText('0 recognized invoices')).toBeTruthy();
    await click(button('Activate for all devices'));
    await waitFor(() => expect(resolveRoot).toHaveBeenCalledOnce());

    driveState = { ...driveState, status: 'loading', snapshot: null };
    view.rerender();
    expect(welcome()).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Choose Drive invoice folder' })).toBeTruthy();

    harness.compact = false;
    view.rerender();
    await waitFor(() => expect(historyGo).toHaveBeenCalledWith(-2));
    window.history.replaceState(wizardHistoryState, '');
    await act(async () => {
      window.dispatchEvent(new window.PopStateEvent('popstate'));
      await Promise.resolve();
    });
    expect(welcome()).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Choose Drive invoice folder' })).toBeTruthy();
    expect(window.history.state).toBe(wizardHistoryState);

    driveState = { ...readyDriveState, resolveRoot };
    view.rerender();
    await act(async () => {
      activation.resolve({
        stagedRoot: candidateRoot,
        config: { file: { parents: [candidateRoot.root.folderId] } },
      } as DriveStoreSnapshot);
      await activation.promise;
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Choose Drive invoice folder' })).toBeNull()
    );
    expect(text()).toContain('Calendar content');
    expect(historyGo).toHaveBeenCalledOnce();
  });

  it('suppresses optional Calendar editing permission until required setup closes', async () => {
    harness.authorization = { ...harness.authorization, promptOpen: true };
    const view = renderDriveStepApp();
    await settleLocalPointerRead();
    expect(harness.calendarPermissionOpen).toBe(false);

    driveState = readyDriveState;
    view.rerender();
    await waitFor(() => expect(welcome()).toBeNull());
    expect(harness.calendarPermissionOpen).toBe(true);
  });

  it('forces an active destination back to Rates if readiness becomes incomplete', async () => {
    const view = renderReadyApp();
    await settleLocalPointerRead();
    await click(button('Income'));
    expect(text()).toContain('Income content');

    harness.config = { ...harness.config, calendarId: undefined };
    view.rerender();
    expect(text()).toContain('Rates content');
    await click(button('Set up later'));

    harness.config = { ...harness.config, calendarId: 'calendar-a' };
    view.rerender();
    expect(text()).toContain('Rates content');
  });
});

describe('App invoice sources', () => {
  it('hands built sources to Drive and keeps them while Drive reconciles', async () => {
    const setSources = vi.fn();
    harness.buildCurrentInvoiceSources
      .mockResolvedValueOnce({ sources: [], issues: [] })
      .mockImplementation(() => new Promise(() => {}));
    configureCalendar();
    harness.authorization = { ...harness.authorization, hasDrive: true };
    driveState = { ...readyDriveState, setSources };
    const view = renderApp();
    await settleLocalPointerRead();

    await waitFor(() => expect(setSources).toHaveBeenLastCalledWith([], 'fixture'));
    expect(harness.buildCurrentInvoiceSources).toHaveBeenCalledOnce();

    driveState = { ...readyDriveState, setSources, status: 'loading', snapshot: null };
    view.rerender();
    expect(setSources).toHaveBeenLastCalledWith([], 'fixture');
    expect(text()).not.toBe('Loading…');
  });

  it('publishes invoice source errors only after setup is ready', async () => {
    harness.buildCurrentInvoiceSources.mockRejectedValue(new Error('Source build failed'));
    const view = renderApp();
    await settleLocalPointerRead();
    expect(harness.buildCurrentInvoiceSources).not.toHaveBeenCalled();

    configureCalendar();
    harness.authorization = { ...harness.authorization, hasDrive: true };
    driveState = readyDriveState;
    view.rerender();
    await waitFor(() => expect(harness.buildCurrentInvoiceSources).toHaveBeenCalledOnce());
    await click(button('Invoices'));
    await waitFor(() => expect(text()).toContain('Invoice source error: Source build failed'));
  });
});

describe('App mobile Calendar activation', () => {
  it('increments every mobile Calendar selection but not other App routes', async () => {
    harness.compact = true;
    const view = renderReadyApp();
    const activation = () => harness.calendarTabProps?.mobileActivation;
    await waitFor(() => expect(activation()).toBe(0));

    await click(button('Calendar'));
    expect(activation()).toBe(1);
    await click(button('Invoices'));
    await click(button('Calendar'));
    expect(activation()).toBe(2);

    harness.compact = false;
    view.rerender();
    await click(button('Calendar'));
    expect(activation()).toBe(2);

    act(() => harness.calendarTabProps?.onAddStudio?.('New Studio'));
    expect(text()).toContain('Rates content');
    expect(activation()).toBe(2);
  });
});
