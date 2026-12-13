import { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationRequiredError } from '../../src/lib/google/mobile-authorization.js';
import type { CurrentInvoiceSource } from '../../src/lib/drive/invoiceCatalog.js';
import type { DriveStoreSnapshot } from '../../src/lib/drive/invoiceStore.js';
import { generateInvoice } from '../../src/lib/invoice/generator.js';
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
import { config, currentClass, driveSnapshot } from '../helpers/invoice-fixtures.js';

// Real useDriveInvoices + DriveInvoiceStore; only token access and store I/O are stubbed.
const getAccessToken = vi.fn(async () => {
  throw new AuthorizationRequiredError('Drive access needs user action');
});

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

const source: CurrentInvoiceSource = {
  key: { studioSlug: 'yoga', monthKey: '2026-07' },
  studioName: 'Yoga',
  classes: [currentClass],
  invoice: generateInvoice('Yoga', [currentClass], config.studios.Yoga, {
    from: '2026-07-01',
    to: '2026-07-31',
  }).invoice,
  config,
  fingerprint: { sourceSha256: 'source-a', calendarSha256: 'calendar-a' },
};
const readySnapshot = driveSnapshot();

const store = DriveInvoiceStore.prototype;

function mockReadyDrive() {
  vi.spyOn(store, 'loadConfigByFileId').mockResolvedValue(readySnapshot.config);
  vi.spyOn(store, 'loadInvoicesForConfig').mockResolvedValue(readySnapshot);
  vi.spyOn(store, 'refresh').mockResolvedValue(readySnapshot);
  vi.spyOn(store, 'rescanInvoices').mockResolvedValue(readySnapshot);
}

const renderApp = () => render(App);

/** Ready App whose first full-source rescan stays pending until the test settles it. */
function renderWithPendingRescan() {
  const fullSourceRefresh = deferred<DriveStoreSnapshot>();
  mockReadyDrive();
  vi.mocked(store.rescanInvoices).mockReturnValueOnce(fullSourceRefresh.promise);
  harness.authorization = { ...harness.authorization, hasDrive: true, authorizationIncarnation: 1 };
  return { ...renderApp(), fullSourceRefresh };
}

function expectSingleSourceBuildAndLoad() {
  expect(harness.buildCurrentInvoiceSources).toHaveBeenCalledOnce();
  expect(store.loadConfigByFileId).toHaveBeenCalledOnce();
  expect(store.loadInvoicesForConfig).toHaveBeenCalledOnce();
}

beforeEach(() => {
  resetHarness();
  harness.config = config;
  harness.invoke.mockImplementation(async (command: string) =>
    command === 'read_drive_config_pointer'
      ? JSON.stringify({ version: 1, configFileId: readySnapshot.config.file.id })
      : null
  );
  harness.buildCurrentInvoiceSources.mockResolvedValue({ sources: [source], issues: [] });
});

afterEach(async () => {
  await unmountApps();
  await new Promise((resolve) => setTimeout(resolve, 0));
  getAccessToken.mockClear();
  vi.restoreAllMocks();
});

afterAll(restoreEnvironment);

describe('App Drive setup with the real Drive hook', () => {
  it('can reopen dismissed Calendar editing authorization from Settings', async () => {
    mockReadyDrive();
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

    mockReadyDrive();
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

    await waitFor(() => expect(store.rescanInvoices).toHaveBeenCalledOnce());
    expect(store.rescanInvoices).toHaveBeenCalledWith([source]);
    expect(container.textContent).toContain('Calendar content');
    expect(button('Invoices').disabled).toBe(false);

    rerender();
    await act(async () => {
      fullSourceRefresh.resolve(readySnapshot);
      await fullSourceRefresh.promise;
    });
    await waitFor(() => expect(button('Invoices').disabled).toBe(false));
    expectSingleSourceBuildAndLoad();
    expect(store.refresh).not.toHaveBeenCalled();
  });

  it('keeps setup unlocked and retryable after a transient full-source error', async () => {
    const { container, rerender, fullSourceRefresh } = renderWithPendingRescan();

    await waitFor(() => expect(store.rescanInvoices).toHaveBeenCalledOnce());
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
    expect(store.refresh).not.toHaveBeenCalled();

    await click(button('Retry Google Drive'));
    await waitFor(() =>
      expect(container.textContent).not.toContain('Google Drive is temporarily unavailable')
    );
    expect(store.refresh).toHaveBeenCalledOnce();
    expect(store.refresh).toHaveBeenCalledWith([source]);
    expect(button('Invoices').disabled).toBe(false);
    rerender();
    expectSingleSourceBuildAndLoad();
    expect(store.rescanInvoices).toHaveBeenCalledOnce();
  });

  it('clears retained setup evidence after a conclusive source refresh error', async () => {
    const { container, fullSourceRefresh } = renderWithPendingRescan();

    await waitFor(() => expect(store.rescanInvoices).toHaveBeenCalledOnce());
    const removed = new DriveStoreError('unconfigured', 'Drive root removed', false);
    vi.mocked(store.loadInvoicesForConfig).mockRejectedValue(removed);
    vi.spyOn(store, 'discoverRecovery').mockResolvedValue({ candidates: [], issues: [] });
    act(() => fullSourceRefresh.reject(removed));

    await waitFor(() => expect(button('Pick Drive folder…').disabled).toBe(false));
    expect(button('Invoices').disabled).toBe(true);
    await waitFor(() => expect(store.loadConfigByFileId).toHaveBeenCalledTimes(2));
    expect(container.textContent).toContain('Choose your invoice folder');
  });
});
