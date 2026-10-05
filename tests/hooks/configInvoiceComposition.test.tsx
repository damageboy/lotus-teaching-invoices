import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { useEffect } from 'react';
import { parseConfigYaml, serializeConfigYaml } from '../../src/lib/config/schema.js';
import type { DriveConfigPointerRead } from '../../src/lib/drive/configPointer.js';
import { DriveInvoiceStore, type FinalizationInput } from '../../src/lib/drive/invoiceStore.js';
import { currentInvoiceSourceInputKey } from '../../src/lib/invoice/rows.js';
import type { AppConfig } from '../../src/lib/types.js';
import {
  MemoryDriveApi,
  memoryFile,
  memoryFolder,
  type MemoryDriveFile,
} from '../drive/memoryDriveApi.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { appConfig, studio, teacher } from '../helpers/config-fixtures.js';
import { deferred } from '../helpers/deferred.js';

const restoreDom = installReactTestEnvironment();
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
const { useConfig } = await import('../../src/hooks/useConfig.js');
const { useDriveInvoices } = await import('../../src/hooks/useDriveInvoices.js');

const initialConfig = appConfig({
  teacher: teacher({
    address: 'Street',
    taxNumber: 'Tax',
    bankDetails: { accountOwner: 'Teacher', iban: 'DE00', bic: 'BIC' },
  }),
  studios: { Studio: studio({ address: 'Street', invoiceEmail: '' }) },
  invoiceSequenceByYear: { '2026': 7 },
});
const initialStudio = initialConfig.studios.Studio;

function configFile(config = initialConfig, version = '1'): MemoryDriveFile {
  const bytes = new TextEncoder().encode(serializeConfigYaml(config));
  return memoryFile({
    id: 'config',
    name: 'lotus-invoices-config.yaml',
    parents: ['root-folder'],
    mimeType: 'application/yaml',
    properties: { lotusConfigSchema: '1' },
    bytes,
    size: String(bytes.length),
    version,
    etag: `"config-v${version}"`,
  });
}

function fixture() {
  const api = new MemoryDriveApi([
    memoryFolder('root-folder', 'Invoices', ['root']),
    memoryFolder('final-folder', 'Final', ['root-folder']),
    configFile(),
  ]);
  const store = new DriveInvoiceStore(api, { renderFinalPdf: async () => new Uint8Array([1]) });
  return { api, store };
}

function input(month: string): FinalizationInput {
  return {
    key: { studioSlug: 'studio', monthKey: `2026-${month}` },
    invoice: {
      studioName: 'Studio',
      invoicePeriod: { from: `2026-${month}-01`, to: `2026-${month}-28` },
      generatedAt: '2026-10-05T00:00:00Z',
      issueDate: '2026-10-05',
      classes: [],
      totalClasses: 0,
      totalAmount: 0,
    },
    classes: [],
    config: initialConfig,
  };
}

function useComposedConfig(
  store: DriveInvoiceStore,
  identity = {
    authorizationIncarnation: 0,
    pointer: { kind: 'valid', raw: 'pointer', fileId: 'config' } as DriveConfigPointerRead,
  }
) {
  const drive = useDriveInvoices({
    store,
    ...identity,
    discoveryEnabled: true,
    installPointer: async (fileId) => ({ fileId, raw: fileId }),
  });
  const config = useConfig({
    remote: drive.configSnapshot,
    unconfigured: false,
    saveRemote: drive.saveConfig,
  });
  const sourceKey = currentInvoiceSourceInputKey([], config.config);
  const { setSources } = drive;
  useEffect(() => setSources([], sourceKey), [setSources, sourceKey]);
  return { config, drive };
}

const saveDraft = (current: AppConfig) => current;

const storedConfig = (api: MemoryDriveApi) =>
  parseConfigYaml(new TextDecoder().decode(api.file('config').bytes));

async function renderReady(store: DriveInvoiceStore) {
  const hook = renderHook(() => useComposedConfig(store));
  await waitFor(() => expect(hook.result.current.drive.status).toBe('ready'));
  return hook;
}

type ComposedHook = Awaited<ReturnType<typeof renderReady>>;

function editDraft(hook: Pick<ComposedHook, 'result'>, patch: Partial<AppConfig>) {
  act(() =>
    hook.result.current.config.updateConfig({ ...hook.result.current.config.config, ...patch })
  );
}

/** Starts a save without awaiting it; `outcome()` is 'saved' or the rejection message. */
function startSave(hook: Pick<ComposedHook, 'result'>, update = saveDraft) {
  let outcome: string | undefined;
  act(() => {
    void hook.result.current.config.saveUpdateOrThrow(update).then(
      () => (outcome = 'saved'),
      (error: Error) => (outcome = error.message)
    );
  });
  return () => outcome;
}

describe('configuration and invoice composition', () => {
  afterEach(async () => {
    cleanup();
    await act(async () => {});
  });
  afterAll(restoreDom);

  it('keeps invoice allocation monotonic when a dirty settings draft spans finalization', async () => {
    const { api, store } = fixture();
    const hook = await renderReady(store);
    editDraft(hook, { teacher: { ...initialConfig.teacher, name: 'Edited Teacher' } });
    // Store allocation advances the authoritative counter while the editor retains its draft.
    await act(async () => {
      expect((await store.finalize(input('08'))).entry.invoiceNumber).toBe('8/2026');
    });
    await act(() => hook.result.current.drive.refresh());
    await act(() => hook.result.current.config.saveUpdateOrThrow(saveDraft));
    expect(storedConfig(api).teacher.name).toBe('Edited Teacher');
    await act(async () => {
      expect(
        (await store.finalize({ ...input('09'), config: storedConfig(api) })).entry.invoiceNumber
      ).toBe('9/2026');
    });
  });

  it('rejects a dirty draft after another device changes business settings and refreshes', async () => {
    const { api, store } = fixture();
    const hook = await renderReady(store);
    editDraft(hook, { teacher: { ...initialConfig.teacher, name: 'My edit' } });
    api.replaceFile(configFile({ ...initialConfig, calendarName: 'Other device' }, '2'));
    await act(() => hook.result.current.drive.refresh());
    await act(async () => {
      await expect(hook.result.current.config.saveUpdateOrThrow(saveDraft)).rejects.toMatchObject({
        code: 'conflict',
      });
    });
    expect(storedConfig(api).teacher.name).toBe('Teacher');
    expect(hook.result.current.config.config.calendarName).toBe('Other device');
    expect(hook.result.current.config.saveError).toBeTruthy();
  });

  it('accepts incomplete editor input and reports validation on ordinary save without rejecting', async () => {
    const { api, store } = fixture();
    const hook = await renderReady(store);
    for (const invalid of [
      { ...initialStudio, invoiceEmail: 'a' },
      { ...initialStudio, rateTiers: [{ minStudents: 1, maxStudents: null, rate: NaN }] },
      {
        ...initialStudio,
        rateTiers: [
          { minStudents: 1, maxStudents: 4, rate: 50 },
          { minStudents: 4, maxStudents: null, rate: 60 },
        ],
      },
    ]) {
      editDraft(hook, { studios: { Studio: invalid } });
      await act(async () => {
        await expect(hook.result.current.config.save()).resolves.toBeUndefined();
      });
      expect(hook.result.current.config.saveError).toBeTruthy();
      expect(hook.result.current.config.isDirty).toBe(true);
    }
    expect(api.mutations()).toEqual([]);
    editDraft(hook, { studios: { Studio: { ...initialStudio, invoiceEmail: 'a@example.com' } } });
    await act(() => hook.result.current.config.save());
    expect(hook.result.current.config.saveError).toBeNull();
    expect(storedConfig(api).studios.Studio.invoiceEmail).toBe('a@example.com');
  });

  it.each(['authorization', 'pointer'] as const)(
    'rejects config save after %s changes during the store refresh without writing',
    async (change) => {
      const { api, store } = fixture();
      const initialIdentity = {
        authorizationIncarnation: 0,
        pointer: { kind: 'valid', raw: 'pointer', fileId: 'config' } as DriveConfigPointerRead,
      };
      const hook = renderHook((identity) => useComposedConfig(store, identity), {
        initialProps: initialIdentity,
      });
      await waitFor(() => expect(hook.result.current.drive.status).toBe('ready'));
      editDraft(hook, { calendarId: 'calendar-b' });
      // Settle the source-only rescan before counting the two authoritative config reads.
      await act(() => hook.result.current.drive.refresh());
      const blocked = deferred();
      const downloadFile = api.downloadFile.bind(api);
      let configReads = 0;
      let entered = false;
      api.downloadFile = async (request) => {
        if (request.fileId === 'config' && ++configReads === 1) {
          entered = true;
          await blocked.promise;
        }
        return downloadFile(request);
      };
      const outcome = startSave(hook);
      await waitFor(() => expect(entered).toBe(true));
      act(() =>
        hook.rerender(
          change === 'authorization'
            ? { ...initialIdentity, authorizationIncarnation: 1 }
            : { ...initialIdentity, pointer: { kind: 'absent', raw: null } }
        )
      );
      blocked.resolve();
      await waitFor(() => expect(outcome()).toBeDefined());
      expect(outcome()).not.toBe('saved');
      expect(api.mutations()).toEqual([]);
      expect(storedConfig(api).calendarId).toBe('calendar-a');
    }
  );

  it('saves a calendar selection despite the source change caused by its own draft', async () => {
    const { api, store } = fixture();
    // A real async scan gives React time to commit the newly published calendar draft.
    const listFiles = api.listFiles.bind(api);
    api.listFiles = async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return listFiles(request);
    };
    const hook = await renderReady(store);
    const outcome = startSave(hook, (current) => ({
      ...current,
      calendarId: 'calendar-b',
      calendarName: 'Calendar B',
    }));
    await waitFor(() => expect(outcome()).toBe('saved'));
    await waitFor(() => expect(hook.result.current.config.isDirty).toBe(false));
    expect(hook.result.current.config.saveError).toBeNull();
    expect(storedConfig(api).calendarId).toBe('calendar-b');
  });
});
