import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { useEffect, useRef, useState } from 'react';
import { parseConfigYaml, serializeConfigYaml } from '../../src/lib/config/schema.js';
import type { DriveConfigPointerRead } from '../../src/lib/drive/configPointer.js';
import type { DriveConfigSnapshot } from '../../src/lib/drive/configFile.js';
import { DriveInvoiceStore, type FinalizationInput } from '../../src/lib/drive/invoiceStore.js';
import { currentInvoiceSourceInputKey } from '../../src/lib/invoice/rows.js';
import type { AppConfig } from '../../src/lib/types.js';
import { MemoryDriveApi, type MemoryDriveFile } from '../drive/memoryDriveApi.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

const restoreDom = installReactTestEnvironment();
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
const { useConfig } = await import('../../src/hooks/useConfig.js');
const { useDriveInvoices } = await import('../../src/hooks/useDriveInvoices.js');

const initialConfig: AppConfig = {
  teacher: {
    name: 'Teacher',
    address: 'Street',
    taxNumber: 'Tax',
    bankDetails: { accountOwner: 'Teacher', iban: 'DE00', bic: 'BIC' },
  },
  calendarId: 'calendar-a',
  studios: {
    Studio: {
      fullName: 'Studio',
      address: 'Street',
      invoiceEmail: '',
      rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
    },
  },
  invoiceSequenceByYear: { '2026': 7 },
};

function file(id: string, name: string, parents: string[]): MemoryDriveFile {
  return {
    id,
    name,
    parents,
    mimeType: 'application/vnd.google-apps.folder',
    driveId: null,
    ownedByMe: true,
    trashed: false,
    version: '1',
    size: null,
    md5Checksum: null,
    sha256Checksum: null,
    properties: {},
    capabilities: {
      canListChildren: true,
      canAddChildren: true,
      canEdit: true,
      canDownload: false,
    },
    etag: `"${id}-v1"`,
    bytes: new Uint8Array(),
  };
}

function configFile(config = initialConfig, version = '1'): MemoryDriveFile {
  const bytes = new TextEncoder().encode(serializeConfigYaml(config));
  return {
    ...file('config', 'lotus-invoices-config.yaml', ['root-folder']),
    mimeType: 'application/yaml',
    properties: { lotusConfigSchema: '1' },
    capabilities: {
      canListChildren: false,
      canAddChildren: false,
      canEdit: true,
      canDownload: true,
    },
    bytes,
    size: String(bytes.length),
    version,
    etag: `"config-v${version}"`,
  };
}

function fixture() {
  const api = new MemoryDriveApi([
    file('root-folder', 'Invoices', ['root']),
    file('final-folder', 'Final', ['root-folder']),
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
  const driveRef = useRef<ReturnType<typeof useDriveInvoices> | null>(null);
  const [remote, setRemote] = useState<DriveConfigSnapshot | null>(null);
  const config = useConfig({
    remote,
    unconfigured: false,
    saveRemote: (next, base?: DriveConfigSnapshot | null) =>
      driveRef.current!.saveConfig(next, base),
  });
  const drive = useDriveInvoices({
    store,
    sources: [],
    sourceContextKey: currentInvoiceSourceInputKey([], config.config),
    ...identity,
    discoveryEnabled: true,
    foregroundRefreshEnabled: false,
  });
  driveRef.current = drive;
  useEffect(() => {
    if (drive.configSnapshot !== null) setRemote(drive.configSnapshot);
  }, [drive.configSnapshot]);
  return { config, drive };
}

describe('configuration and invoice composition', () => {
  afterEach(async () => {
    cleanup();
    await act(async () => {});
  });
  afterAll(restoreDom);

  it('keeps invoice allocation monotonic when a dirty settings draft spans finalization', async () => {
    const { api, store } = fixture();
    const hook = renderHook(() => useComposedConfig(store));
    await waitFor(() => expect(hook.result.current.drive.status).toBe('ready'));
    act(() =>
      hook.result.current.config.updateConfig({
        ...hook.result.current.config.config,
        teacher: { ...initialConfig.teacher, name: 'Edited Teacher' },
      })
    );
    // Store allocation advances the authoritative counter while the editor retains its draft.
    await act(async () => {
      expect((await store.finalize(input('08'))).entry.invoiceNumber).toBe('8/2026');
    });
    await act(() => hook.result.current.drive.refresh());
    await act(() => hook.result.current.config.saveOrThrow());
    expect(parseConfigYaml(new TextDecoder().decode(api.file('config').bytes)).teacher.name).toBe(
      'Edited Teacher'
    );
    await act(async () => {
      expect((await store.finalize(input('09'))).entry.invoiceNumber).toBe('9/2026');
    });
  });

  it('rejects a dirty draft after another device changes business settings and refreshes', async () => {
    const { api, store } = fixture();
    const hook = renderHook(() => useComposedConfig(store));
    await waitFor(() => expect(hook.result.current.drive.status).toBe('ready'));
    act(() =>
      hook.result.current.config.updateConfig({
        ...hook.result.current.config.config,
        teacher: { ...initialConfig.teacher, name: 'My edit' },
      })
    );
    api.replaceFile(configFile({ ...initialConfig, calendarName: 'Other device' }, '2'));
    await act(() => hook.result.current.drive.refresh());
    await act(async () => {
      await expect(hook.result.current.config.saveOrThrow()).rejects.toMatchObject({
        code: 'conflict',
      });
    });
    expect(parseConfigYaml(new TextDecoder().decode(api.file('config').bytes)).teacher.name).toBe(
      'Teacher'
    );
    expect(hook.result.current.config.config.calendarName).toBe('Other device');
    expect(hook.result.current.config.saveError).toBeTruthy();
  });

  it('accepts incomplete editor input and reports validation on ordinary save without rejecting', async () => {
    const { api, store } = fixture();
    const hook = renderHook(() => useComposedConfig(store));
    await waitFor(() => expect(hook.result.current.drive.status).toBe('ready'));
    for (const studio of [
      { ...initialConfig.studios.Studio, invoiceEmail: 'a' },
      {
        ...initialConfig.studios.Studio,
        rateTiers: [{ minStudents: 1, maxStudents: null, rate: NaN }],
      },
      {
        ...initialConfig.studios.Studio,
        rateTiers: [
          { minStudents: 1, maxStudents: 4, rate: 50 },
          { minStudents: 4, maxStudents: null, rate: 60 },
        ],
      },
    ]) {
      act(() =>
        hook.result.current.config.updateConfig({ ...initialConfig, studios: { Studio: studio } })
      );
      await act(async () => {
        await expect(hook.result.current.config.save()).resolves.toBeUndefined();
      });
      expect(hook.result.current.config.saveError).toBeTruthy();
      expect(hook.result.current.config.isDirty).toBe(true);
    }
    expect(api.mutations()).toEqual([]);
    act(() =>
      hook.result.current.config.updateConfig({
        ...initialConfig,
        studios: { Studio: { ...initialConfig.studios.Studio, invoiceEmail: 'a@example.com' } },
      })
    );
    await act(() => hook.result.current.config.save());
    expect(hook.result.current.config.saveError).toBeNull();
    expect(
      parseConfigYaml(new TextDecoder().decode(api.file('config').bytes)).studios.Studio
        .invoiceEmail
    ).toBe('a@example.com');
  });

  it.each([
    ['authorization', 'hook'],
    ['pointer', 'hook'],
    ['authorization', 'store'],
    ['pointer', 'store'],
  ] as const)(
    'rejects config save after %s changes during the %s refresh without writing',
    async (change, refresh) => {
      const { api, store } = fixture();
      const initialIdentity = {
        authorizationIncarnation: 0,
        pointer: { kind: 'valid', raw: 'pointer', fileId: 'config' } as DriveConfigPointerRead,
      };
      const hook = renderHook((identity) => useComposedConfig(store, identity), {
        initialProps: initialIdentity,
      });
      await waitFor(() => expect(hook.result.current.drive.status).toBe('ready'));
      act(() =>
        hook.result.current.config.updateConfig({
          ...hook.result.current.config.config,
          calendarId: 'calendar-b',
        })
      );
      // Settle the source-only rescan before counting the two authoritative config reads.
      await act(() => hook.result.current.drive.refresh());
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const downloadFile = api.downloadFile.bind(api);
      let configReads = 0;
      let entered = false;
      api.downloadFile = async (request) => {
        if (request.fileId === 'config' && ++configReads === (refresh === 'hook' ? 1 : 2)) {
          entered = true;
          await blocked;
        }
        return downloadFile(request);
      };
      let outcome: string | undefined;
      act(() => {
        void hook.result.current.config.saveOrThrow().then(
          () => {
            outcome = 'saved';
          },
          (error: Error) => {
            outcome = error.message;
          }
        );
      });
      await waitFor(() => expect(entered).toBe(true));
      act(() =>
        hook.rerender(
          change === 'authorization'
            ? { ...initialIdentity, authorizationIncarnation: 1 }
            : { ...initialIdentity, pointer: { kind: 'absent', raw: null } }
        )
      );
      release();
      await waitFor(() => expect(outcome).toBeDefined());
      expect(outcome).not.toBe('saved');
      expect(api.mutations()).toEqual([]);
      expect(parseConfigYaml(new TextDecoder().decode(api.file('config').bytes)).calendarId).toBe(
        'calendar-a'
      );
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
    const hook = renderHook(() => useComposedConfig(store));
    await waitFor(() => expect(hook.result.current.drive.status).toBe('ready'));
    let outcome: string | undefined;
    act(() => {
      void hook.result.current.config
        .saveUpdateOrThrow((current) => ({
          ...current,
          calendarId: 'calendar-b',
          calendarName: 'Calendar B',
        }))
        .then(
          () => {
            outcome = 'saved';
          },
          (error: Error) => {
            outcome = error.message;
          }
        );
    });
    await waitFor(() => expect(outcome).toBeDefined());
    expect(outcome).toBe('saved');
    await waitFor(() => expect(hook.result.current.config.isDirty).toBe(false));
    expect(hook.result.current.config.saveError).toBeNull();
    expect(parseConfigYaml(new TextDecoder().decode(api.file('config').bytes)).calendarId).toBe(
      'calendar-b'
    );
  });
});
