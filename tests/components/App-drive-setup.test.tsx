import { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationRequiredError } from '../../src/lib/google/mobile-authorization.js';
import type { CurrentInvoiceSource } from '../../src/lib/drive/invoiceCatalog.js';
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

// Real useDriveInvoices + DriveInvoiceStore; only token access and store I/O are stubbed.
const getAccessToken = vi.fn(async () => {
  throw new AuthorizationRequiredError('Drive access needs user action');
});
let publishReadySnapshot = false;
let publishUnconfiguredSnapshot = false;
let refreshOverride: (() => Promise<DriveStoreSnapshot>) | null = null;

vi.mock('../../src/lib/gmail/auth.js', () => ({
  getAccessToken,
  clearEphemeralAccessToken: vi.fn(async () => undefined),
}));
vi.mock('../../src/lib/drive/folders.js', () => ({
  DriveFolderService: class DriveFolderService {},
  DriveFolderError: class DriveFolderError extends Error {},
}));
vi.mock('../../src/lib/drive/invoiceCatalog.js', () => ({ scanFinalFolder: vi.fn() }));
vi.mock('../../src/components/setup/DriveFolderDialog.js', () => ({
  DriveFolderDialog: () => null,
}));

// Retry/error UI lives in the real Rates & Config Connections section.
vi.doUnmock('../../src/components/RatesTab/index.js');

const { waitFor } = await import('@testing-library/react');
const { DriveInvoiceStore, DriveStoreError } = await import('../../src/lib/drive/invoiceStore.js');
const { default: App } = await import('../../src/App.js');

const config = { ...harness.config, calendarId: 'calendar-a' };
const source = {
  key: { studioSlug: 'studio-a', monthKey: '2026-08' },
  studioName: 'Studio A',
  classes: [],
  config,
  fingerprint: { sourceSha256: 'source-a', calendarSha256: 'calendar-a' },
} as unknown as CurrentInvoiceSource;
const readySnapshot = {
  config: { file: { id: 'config-file', parents: ['root-a'] }, config },
  stagedRoot: { root: { folderId: 'root-a', driveId: null, folderName: 'Lotus invoices' } },
  scan: { entries: [], warnings: [], blockingConflicts: [] },
} as unknown as DriveStoreSnapshot;

const store = DriveInvoiceStore.prototype;
const real = {
  loadConfigByFileId: store.loadConfigByFileId,
  loadInvoicesForConfig: store.loadInvoicesForConfig,
  refresh: store.refresh,
  rescanInvoices: store.rescanInvoices,
};
const loadConfigByFileId = vi.spyOn(store, 'loadConfigByFileId').mockImplementation(function (id) {
  if (publishReadySnapshot || publishUnconfiguredSnapshot) {
    return Promise.resolve(readySnapshot.config);
  }
  return real.loadConfigByFileId.call(this, id);
});
const loadInvoicesForConfig = vi
  .spyOn(store, 'loadInvoicesForConfig')
  .mockImplementation(function (configSnapshot, sources) {
    if (publishReadySnapshot) return Promise.resolve(readySnapshot);
    if (publishUnconfiguredSnapshot) return Promise.resolve(null as never);
    return real.loadInvoicesForConfig.call(this, configSnapshot, sources);
  });
function refreshImpl(fallback: typeof real.refresh) {
  return function (this: InstanceType<typeof DriveInvoiceStore>, sources: CurrentInvoiceSource[]) {
    if (refreshOverride !== null) return refreshOverride();
    if (publishReadySnapshot) return Promise.resolve(readySnapshot);
    return fallback.call(this, sources);
  };
}
const storeRefresh = vi.spyOn(store, 'refresh').mockImplementation(refreshImpl(real.refresh));
const rescanInvoices = vi
  .spyOn(store, 'rescanInvoices')
  .mockImplementation(refreshImpl(real.rescanInvoices));
const spies = [loadConfigByFileId, loadInvoicesForConfig, storeRefresh, rescanInvoices];

const renderApp = () => render(App);

/** Ready App whose first full-source rescan stays pending until the test settles it. */
function renderWithPendingRescan() {
  const fullSourceRefresh = deferred<DriveStoreSnapshot>();
  publishReadySnapshot = true;
  refreshOverride = () => fullSourceRefresh.promise;
  harness.authorization = { ...harness.authorization, hasDrive: true, authorizationIncarnation: 1 };
  return { ...renderApp(), fullSourceRefresh };
}

function expectSingleSourceBuildAndLoad() {
  expect(harness.buildCurrentInvoiceSources).toHaveBeenCalledOnce();
  expect(loadConfigByFileId).toHaveBeenCalledOnce();
  expect(loadInvoicesForConfig).toHaveBeenCalledOnce();
}

beforeEach(() => {
  resetHarness();
  harness.config = config;
  harness.invoke.mockImplementation(async (command: string) =>
    command === 'read_drive_config_pointer'
      ? JSON.stringify({ version: 1, configFileId: 'config-file' })
      : null
  );
  harness.buildCurrentInvoiceSources.mockResolvedValue({ sources: [source], issues: [] });
});

afterEach(async () => {
  await unmountApps();
  await new Promise((resolve) => setTimeout(resolve, 0));
  getAccessToken.mockClear();
  for (const spy of spies) spy.mockClear();
  publishReadySnapshot = false;
  publishUnconfiguredSnapshot = false;
  refreshOverride = null;
});

afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  restoreEnvironment();
});

describe('App Drive setup with the real Drive hook', () => {
  it('can reopen dismissed Calendar editing authorization from Settings', async () => {
    publishReadySnapshot = true;
    harness.authorization = {
      ...harness.authorization,
      hasDrive: true,
      openCalendarEditingPrompt: () => {
        harness.authorization = { ...harness.authorization, promptOpen: true };
      },
    };
    const view = renderApp();
    await waitFor(() => expect(button('Invoices').disabled).toBe(false));
    await waitFor(() => expect(view.container.textContent).toContain('Calendar content'));
    await click(button('Rates & Config'));

    await click(button('Allow calendar editing…'));
    view.rerender();

    expect(harness.calendarPermissionOpen).toBe(true);
  });

  it('gates Invoices through real no-grant discovery, then unlocks an empty Drive', async () => {
    const { container, rerender } = renderApp();

    await waitFor(() => expect(button('Pick Drive folder…').disabled).toBe(false));
    expect(button('Invoices').disabled).toBe(true);
    await click(button('Pick Drive folder…'));
    expect(harness.authorization.allowDrive).toHaveBeenCalledOnce();

    harness.authorization = {
      ...harness.authorization,
      hasDrive: true,
      authorizationIncarnation: 1,
    };
    rerender();
    await waitFor(() =>
      expect(container.textContent).toContain('Google Drive authorization is required')
    );
    expect(getAccessToken).toHaveBeenCalledWith({ requireDrive: true, interactive: false });
    expect(button('Invoices').disabled).toBe(true);

    publishReadySnapshot = true;
    harness.authorization = { ...harness.authorization, authorizationIncarnation: 2 };
    rerender();
    await waitFor(() => expect(button('Invoices').disabled).toBe(false));
    await waitFor(() => expect(container.textContent).toContain('Calendar content'));
    await click(button('Invoices'));
    expect(container.textContent).toContain('Invoices content');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the built source context while a slow full-source refresh is pending', async () => {
    const { container, rerender, fullSourceRefresh } = renderWithPendingRescan();

    await waitFor(() => expect(rescanInvoices).toHaveBeenCalledOnce());
    expect(rescanInvoices.mock.calls[0][0][0].fingerprint.sourceSha256).toBe('source-a');
    expect(container.textContent).toContain('Calendar content');
    expect(button('Invoices').disabled).toBe(false);

    rerender();
    await act(async () => {
      fullSourceRefresh.resolve(readySnapshot);
      await fullSourceRefresh.promise;
    });
    await waitFor(() => expect(button('Invoices').disabled).toBe(false));
    expectSingleSourceBuildAndLoad();
    expect(storeRefresh).not.toHaveBeenCalled();
  });

  it('keeps setup unlocked and retryable after a transient full-source error', async () => {
    const { container, rerender, fullSourceRefresh } = renderWithPendingRescan();

    await waitFor(() => expect(rescanInvoices).toHaveBeenCalledOnce());
    await click(button('Rates & Config'));
    act(() => {
      fullSourceRefresh.reject(
        new DriveStoreError('offline', 'Google Drive is temporarily unavailable', true)
      );
    });
    await waitFor(() =>
      expect(container.textContent).toContain('Google Drive is temporarily unavailable')
    );
    expect(button('Invoices').disabled).toBe(false);
    rerender();
    expect(storeRefresh).not.toHaveBeenCalled();

    refreshOverride = () => Promise.resolve(readySnapshot);
    await click(button('Retry Google Drive'));
    await waitFor(() =>
      expect(container.textContent).not.toContain('Google Drive is temporarily unavailable')
    );
    expect(storeRefresh).toHaveBeenCalledOnce();
    expect(storeRefresh.mock.calls[0][0][0].fingerprint.sourceSha256).toBe('source-a');
    expect(button('Invoices').disabled).toBe(false);
    rerender();
    expectSingleSourceBuildAndLoad();
    expect(rescanInvoices).toHaveBeenCalledOnce();
  });

  it('clears retained setup evidence after a conclusive source refresh error', async () => {
    const { container, fullSourceRefresh } = renderWithPendingRescan();

    await waitFor(() => expect(rescanInvoices).toHaveBeenCalledOnce());
    publishReadySnapshot = false;
    publishUnconfiguredSnapshot = true;
    refreshOverride = null;
    act(() => {
      fullSourceRefresh.reject(new DriveStoreError('unconfigured', 'Drive root removed', false));
    });

    await waitFor(() => expect(button('Pick Drive folder…').disabled).toBe(false));
    expect(button('Invoices').disabled).toBe(true);
    await waitFor(() => expect(loadConfigByFileId).toHaveBeenCalledTimes(2));
    expect(container.textContent).toContain('Choose your invoice folder');
  });
});
