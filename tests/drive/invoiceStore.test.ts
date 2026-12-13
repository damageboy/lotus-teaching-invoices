import { parseConfigYaml, serializeConfigYaml } from '../../src/lib/config/schema.js';
import type { StagedDriveRoot } from '../../src/lib/drive/folders.js';
import type { CurrentInvoiceSource } from '../../src/lib/drive/invoiceCatalog.js';
import { DriveInvoiceStore, type FinalizationInput } from '../../src/lib/drive/invoiceStore.js';
import { finalizedFilename } from '../../src/lib/invoice/finalization.js';
import {
  buildInvoiceSource,
  fingerprintInvoiceSource,
  sha256Hex,
} from '../../src/lib/invoice/sourceFingerprint.js';
import { DriveError } from '../../src/lib/drive/types.js';
import type { AppConfig, Invoice } from '../../src/lib/types.js';
import { appConfig, studio } from '../helpers/config-fixtures.js';
import { deferred } from '../helpers/deferred.js';
import {
  MemoryDriveApi,
  memoryFile,
  memoryFolder,
  type MemoryDriveFile,
} from './memoryDriveApi.js';

const ROOT_ID = 'invoice-root';
const FINAL_ID = 'invoice-final';
const CONFIG_ID = 'invoice-config';
const CONFIG_NAME = 'lotus-invoices-config.yaml';
const PDF_BYTES = Uint8Array.from([37, 80, 68, 70, 45, 49, 46, 55, 10, 49]);
const UPDATED_PDF_BYTES = Uint8Array.from([...PDF_BYTES, 10, 50]);

/** A root folder plus its Final child. */
function rootFolders(id: string, name: string): [MemoryDriveFile, MemoryDriveFile] {
  return [memoryFolder(id, name, ['root']), memoryFolder(`${id}-final`, 'Final', [id])];
}

function config(sequence = 8): AppConfig {
  return appConfig({
    calendarId: 'calendar-id',
    studios: { 'Studio A': studio({ fullName: 'Studio A GmbH' }) },
    invoiceSequenceByYear: sequence === 0 ? {} : { '2026': sequence },
  });
}

function configFile(value = config(), overrides: Partial<MemoryDriveFile> = {}): MemoryDriveFile {
  const bytes = new TextEncoder().encode(serializeConfigYaml(value));
  return memoryFile({
    id: CONFIG_ID,
    name: CONFIG_NAME,
    mimeType: 'application/yaml',
    parents: [ROOT_ID],
    size: String(bytes.byteLength),
    properties: { lotusConfigSchema: '1' },
    bytes,
    ...overrides,
    ...(overrides.id == null ? {} : { etag: `"${overrides.id}-v1"` }),
  });
}

function storedSequence(api: MemoryDriveApi) {
  return parseConfigYaml(new TextDecoder().decode(api.file(CONFIG_ID).bytes)).invoiceSequenceByYear;
}

function configDiscoveryRequests(api: MemoryDriveApi) {
  return api.listRequests().filter(({ query }) => query.includes(`name = '${CONFIG_NAME}'`));
}

const homeRoot = memoryFolder(ROOT_ID, 'Lotus Invoices', ['root']);
const homeFinal = memoryFolder(FINAL_ID, 'Final', [ROOT_ID]);

function staged(rootFile: MemoryDriveFile, finalFolder: MemoryDriveFile): StagedDriveRoot {
  return {
    root: { folderId: rootFile.id, driveId: null, folderName: rootFile.name },
    rootFile,
    finalFolder,
  };
}

function configuredDrive(...extraFiles: MemoryDriveFile[]): MemoryDriveFile[] {
  return [homeRoot, homeFinal, configFile(), ...extraFiles];
}

function invoice(invoiceNumber?: string): Invoice {
  return {
    studioName: 'Studio A',
    invoicePeriod: { from: '2026-08-01', to: '2026-08-31' },
    generatedAt: '2026-08-24T12:00:00.000Z',
    issueDate: '2026-08-24',
    classes: [],
    totalClasses: 0,
    totalAmount: 0,
    ...(invoiceNumber === undefined ? {} : { invoiceNumber }),
  };
}

function finalizationInput(monthKey = '2026-08'): FinalizationInput {
  const month = monthKey.slice(5);
  const lastDay = month === '09' ? '30' : '31';
  return {
    key: { studioSlug: 'studio-a', monthKey },
    invoice: {
      ...invoice(),
      invoicePeriod: { from: `${monthKey}-01`, to: `${monthKey}-${lastDay}` },
    },
    classes: [],
    config: config(),
  };
}

const finalizedInvoice = invoice('8/2026');
const SOURCE: CurrentInvoiceSource = {
  key: { studioSlug: 'studio-a', monthKey: '2026-08' },
  studioName: 'Studio A',
  invoice: finalizedInvoice,
  classes: [],
  config: config(),
  fingerprint: await fingerprintInvoiceSource(
    buildInvoiceSource({
      config: config(),
      classes: [],
      invoice: finalizedInvoice,
      calendarId: 'calendar-id',
      invoiceNumber: '8/2026',
    })
  ),
};

async function managedPdf(sourceSha256 = SOURCE.fingerprint.sourceSha256) {
  const pdfSha = await sha256Hex(PDF_BYTES);
  const properties = {
    lotusSchema: '1',
    lotusCalendarHash: SOURCE.fingerprint.calendarSha256,
    lotusStudioSlug: 'studio-a',
    lotusMonth: '2026-08',
    lotusInvoiceNumber: '8/2026',
    lotusSourceSha256: sourceSha256,
    lotusPdfSha256: pdfSha,
    lotusOperationId: 'existing-operation',
  };
  return memoryFile({
    id: 'existing-pdf',
    name: finalizedFilename('studio-a', '2026', '08', '8/2026'),
    parents: [FINAL_ID],
    size: String(PDF_BYTES.byteLength),
    sha256Checksum: pdfSha,
    properties,
    bytes: PDF_BYTES,
  });
}

function makeStore(
  api: MemoryDriveApi,
  renderFinalPdf = vi.fn(async () => new Uint8Array(PDF_BYTES))
): DriveInvoiceStore {
  return new DriveInvoiceStore(api, { renderFinalPdf, createOperationId: () => 'operation-1' });
}

describe('DriveInvoiceStore cloud configuration', () => {
  async function legacyImportSetup() {
    const original = { ...(await managedPdf()), properties: { unrelated: 'preserved' } };
    const api = new MemoryDriveApi(configuredDrive(original));
    api.replaceFile(configFile(config(61)));
    const render = vi.fn(async () => PDF_BYTES);
    const store = makeStore(api, render);
    const snapshot = await store.adoptRecoveryCandidate(CONFIG_ID, []);
    return { api, store, render, original, selected: snapshot.scan.entries[0] };
  }

  it('imports original PDF bytes without Calendar sources or allocating an invoice number', async () => {
    const { api, store, render, original, selected } = await legacyImportSetup();
    const beforeConfig = api.file(CONFIG_ID);
    const result = await store.importHistorical(selected);
    const imported = api.file(original.id);
    expect(result.entry.state).toBe('historical');
    expect(imported).toMatchObject({
      id: original.id,
      name: original.name,
      parents: original.parents,
      bytes: original.bytes,
    });
    expect(imported.properties).toMatchObject({
      unrelated: 'preserved',
      lotusInvoiceNumber: '8/2026',
    });
    expect(imported.properties.lotusSourceSha256).toBeUndefined();
    expect(imported.properties.lotusCalendarHash).toBeUndefined();
    expect(api.file(CONFIG_ID)).toEqual(beforeConfig);
    expect(render).not.toHaveBeenCalled();
    expect(api.mutations().filter((action) => !action.includes(':get:'))).toEqual([
      'pdf:patch:existing-pdf',
    ]);
    expect(await store.downloadVerified(result.entry)).toEqual(PDF_BYTES);
    await expect(store.refinalize(finalizationInput(), result.entry)).rejects.toMatchObject({
      code: 'invalidState',
    });
    const next = await store.finalize({ ...finalizationInput('2026-09'), config: config(61) });
    expect(next.entry.invoiceNumber).toBe('62/2026');
  });

  it('rejects an import when a duplicate appears after the selection', async () => {
    const { api, store, original, selected } = await legacyImportSetup();
    api.addFile({ ...original, id: 'duplicate' });
    // Reused numbers are a global sequence-ambiguity conflict, classified as corrupt.
    await expect(store.importHistorical(selected)).rejects.toMatchObject({ code: 'corrupt' });
    expect(api.file(original.id)).toEqual(original);
    expect(storedSequence(api)).toEqual({ '2026': 61 });
  });

  it('does not attach historical metadata when the PDF changes before the conditional patch', async () => {
    const { api, store, original, selected } = await legacyImportSetup();
    const patch = api.patchMetadata.bind(api);
    vi.spyOn(api, 'patchMetadata').mockImplementationOnce(async (request) => {
      api.replaceFile({
        ...original,
        version: '2',
        etag: '"changed"',
        bytes: UPDATED_PDF_BYTES,
        size: String(UPDATED_PDF_BYTES.length),
      });
      return patch(request);
    });
    await expect(store.importHistorical(selected)).rejects.toMatchObject({ code: 'conflict' });
    expect(api.file(original.id).properties).toEqual(original.properties);
    expect(api.file(original.id).bytes).toEqual(UPDATED_PDF_BYTES);
  });

  it.each(['canEdit', 'canDownload'] as const)(
    'does not import without %s permission',
    async (capability) => {
      const { api, store, original } = await legacyImportSetup();
      api.replaceFile({
        ...original,
        capabilities: { ...original.capabilities, [capability]: false },
      });
      const refreshed = await store.refresh([]);
      await expect(store.importHistorical(refreshed.scan.entries[0])).rejects.toMatchObject({
        code: 'permission',
      });
      expect(api.file(original.id).properties).toEqual(original.properties);
    }
  );

  it('rejects a caller invoice identity that disagrees with the selected file before writing', async () => {
    const { api, store, original, selected } = await legacyImportSetup();
    await expect(
      store.importHistorical({ ...selected, invoiceNumber: '9/2026' })
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(api.file(original.id)).toEqual(original);
  });

  it('does not write after the account or config selection changes during import', async () => {
    const { api, store, original, selected } = await legacyImportSetup();
    await expect(
      store.importHistorical(selected, () => {
        throw new Error('Account changed');
      })
    ).rejects.toThrow();
    expect(api.file(original.id)).toEqual(original);
  });

  it('verifies a completed import after a lost patch response without repeating the write', async () => {
    const { api, store, original, selected } = await legacyImportSetup();
    const patch = api.patchMetadata.bind(api);
    vi.spyOn(api, 'patchMetadata').mockImplementationOnce(async (request) => {
      await patch(request);
      throw new DriveError('offline', 'Response lost', true);
    });
    const result = await store.importHistorical(selected);
    expect(result.entry.state).toBe('historical');
    expect(api.file(original.id).bytes).toEqual(original.bytes);
    expect(api.mutations().filter((action) => action.startsWith('pdf:patch:'))).toHaveLength(1);
  });

  it('allocates above scanned invoices when an older settings save rolled the counter back', async () => {
    const api = new MemoryDriveApi(configuredDrive(await managedPdf()));
    api.replaceFile(configFile(config(7)));
    const store = makeStore(api);
    await store.adoptRecoveryCandidate(CONFIG_ID, []);

    const finalized = await store.finalize(finalizationInput('2026-09'));

    expect(finalized.entry.invoiceNumber).toBe('9/2026');
    expect(finalized.snapshot.config.config.invoiceSequenceByYear['2026']).toBe(9);
  });

  it('publishes an exact pointed configuration before resolving invoice folders', async () => {
    const api = new MemoryDriveApi(configuredDrive());
    const store = makeStore(api);

    const loadedConfig = await store.loadConfigByFileId(CONFIG_ID);

    expect(loadedConfig.file.id).toBe(CONFIG_ID);
    expect(loadedConfig.config.calendarId).toBe('calendar-id');
    expect(api.listRequests()).toEqual([]);

    const snapshot = await store.loadInvoicesForConfig(loadedConfig, []);

    expect(snapshot.config).toEqual(loadedConfig);
    expect(snapshot.stagedRoot.root.folderId).toBe(ROOT_ID);
  });

  it('loads the pointed configuration and root without whole-Drive discovery', async () => {
    const api = new MemoryDriveApi(
      configuredDrive(
        ...rootFolders('other-root', 'Other'),
        configFile(config(), { id: 'other-config', parents: ['other-root'] })
      )
    );

    const snapshot = await makeStore(api).adoptRecoveryCandidate(CONFIG_ID, []);

    expect(snapshot.config.file.id).toBe(CONFIG_ID);
    expect(snapshot.stagedRoot.root.folderId).toBe(ROOT_ID);
    expect(snapshot.stagedRoot.finalFolder.id).toBe(FINAL_ID);
    expect(configDiscoveryRequests(api)).toEqual([]);
  });

  it('rescans changed invoice sources without reloading config or root folders', async () => {
    const api = new MemoryDriveApi(configuredDrive(await managedPdf()));
    const store = makeStore(api);
    await store.adoptRecoveryCandidate(CONFIG_ID, []);
    api.clearListRequests();

    const rescanned = await store.rescanInvoices([SOURCE]);

    expect(rescanned.scan.entries.map(({ state }) => state)).toEqual(['fresh']);
    expect(api.listRequests()).toHaveLength(1);
    expect(api.listRequests()[0].query).toContain(`'${FINAL_ID}' in parents`);
  });

  it('refresh follows the pointed file ID across moves and unrelated configurations', async () => {
    const api = new MemoryDriveApi(configuredDrive());
    const store = makeStore(api);
    await store.adoptRecoveryCandidate(CONFIG_ID, []);
    for (const file of rootFolders('moved-root', 'Renamed Invoices')) api.addFile(file);
    api.addFile(configFile(config(), { id: 'other-config' }));
    api.replaceFile(configFile(config(23), { parents: ['moved-root'] }));

    const refreshed = await store.refresh([]);

    expect(refreshed.config.file.id).toBe(CONFIG_ID);
    expect(refreshed.config.config.invoiceSequenceByYear).toEqual({ '2026': 23 });
    expect(refreshed.stagedRoot.root.folderName).toBe('Renamed Invoices');
    expect(configDiscoveryRequests(api)).toEqual([]);
  });

  it('discovers every validated recovery candidate without selecting one', async () => {
    const api = new MemoryDriveApi([
      homeRoot,
      homeFinal,
      configFile({ ...config(), calendarName: 'Zulu Calendar' }),
      ...rootFolders('second-root', 'Alpha Invoices'),
      configFile(
        { ...config(), calendarName: 'Alpha Calendar' },
        { id: 'second-config', parents: ['second-root'] }
      ),
    ]);
    const store = makeStore(api);

    const recovery = await store.discoverRecovery();

    expect(recovery.issues).toEqual([]);
    expect(recovery.candidates).toMatchObject([
      {
        fileId: 'second-config',
        root: { folderName: 'Alpha Invoices' },
        calendarName: 'Alpha Calendar',
      },
      { fileId: CONFIG_ID, root: { folderName: 'Lotus Invoices' }, calendarName: 'Zulu Calendar' },
    ]);
    await expect(store.refresh([])).rejects.toMatchObject({ code: 'invalidState' });
  });

  it('reports invalid recovery candidates and adopts only the explicitly selected ID', async () => {
    const api = new MemoryDriveApi(
      configuredDrive(
        ...rootFolders('bad-root', 'Bad'),
        configFile(config(), {
          id: 'bad-config',
          parents: ['bad-root'],
          bytes: new TextEncoder().encode('not: [valid'),
        })
      )
    );
    const store = makeStore(api);

    const recovery = await store.discoverRecovery();
    const adopted = await store.adoptRecoveryCandidate(CONFIG_ID, []);

    expect(recovery.candidates.map(({ fileId }) => fileId)).toEqual([CONFIG_ID]);
    expect(recovery.issues).toMatchObject([{ fileId: 'bad-config' }]);
    expect(adopted.config.file.id).toBe(CONFIG_ID);
    expect((await store.refresh([])).config.file.id).toBe(CONFIG_ID);
  });

  it('creates the unified config inside a newly activated root', async () => {
    const store = makeStore(new MemoryDriveApi([homeRoot, homeFinal]));

    const snapshot = await store.activateRoot(staged(homeRoot, homeFinal), [], config(0));

    expect(snapshot.config.file.name).toBe(CONFIG_NAME);
    expect(snapshot.config.file.parents).toEqual([ROOT_ID]);
    expect(snapshot.config.config.invoiceSequenceByYear).toEqual({});
  });

  it('moves the same config file ID without changing its content', async () => {
    const [secondRoot, secondFinal] = rootFolders('second-root', 'Second Root');
    const api = new MemoryDriveApi(configuredDrive(secondRoot, secondFinal));
    const store = makeStore(api);
    const before = (await store.adoptRecoveryCandidate(CONFIG_ID, []))!.config.config;
    api.clearListRequests();

    const moved = await store.activateRoot(staged(secondRoot, secondFinal), []);

    expect(moved.config.file.id).toBe(CONFIG_ID);
    expect(moved.config.file.parents).toEqual([secondRoot.id]);
    expect(moved.config.config).toEqual(before);
    expect(configDiscoveryRequests(api)).toEqual([]);
  });
});

describe('DriveInvoiceStore finalization', () => {
  async function loadedStore(api: MemoryDriveApi, render?: Parameters<typeof makeStore>[1]) {
    const store = makeStore(api, render);
    await store.adoptRecoveryCandidate(CONFIG_ID, [SOURCE]);
    return store;
  }

  it('allocates a new number after a conditional write conflict', async () => {
    const api = new MemoryDriveApi(configuredDrive(), { generatedIds: ['generated-1'] });
    const originalUpdate = api.updateFile.bind(api);
    const conflict = new DriveError('conflict', 'stale ETag', false, 412, CONFIG_ID);
    vi.spyOn(api, 'updateFile')
      .mockImplementationOnce(async (request) => {
        await originalUpdate(request);
        throw conflict;
      })
      .mockRejectedValueOnce(conflict);
    const store = await loadedStore(api);

    const result = await store.finalize(finalizationInput());

    expect(result.entry.invoiceNumber).toBe('10/2026');
    expect(result.entry.file.id).toBe('generated-1');
    expect(result.snapshot.config.config.invoiceSequenceByYear).toEqual({ '2026': 10 });
  });

  it('reserves the number before uploading the PDF', async () => {
    const api = new MemoryDriveApi(configuredDrive(), { generatedIds: ['generated-1'] });
    const store = await loadedStore(api);

    const result = await store.finalize(finalizationInput());

    expect(result.entry).toMatchObject({ invoiceNumber: '9/2026', state: 'fresh' });
    expect(result.snapshot.config.config.invoiceSequenceByYear).toEqual({ '2026': 9 });
    const mutations = api.mutations();
    expect(mutations.indexOf('config:sequence:if-match')).toBeLessThan(
      mutations.indexOf('pdf:create:generated-1')
    );
  });

  it.each(['render', 'upload'] as const)(
    'does not reuse the reserved number when %s fails',
    async (failure) => {
      const api = new MemoryDriveApi(configuredDrive(), { generatedIds: ['reserved-pdf'] });
      const render = vi.fn(async () => new Uint8Array(PDF_BYTES));
      if (failure === 'render') render.mockRejectedValueOnce(new Error('render failed'));
      else {
        vi.spyOn(api, 'createFile').mockRejectedValueOnce(
          new DriveError('offline', 'network down', true)
        );
      }
      const store = await loadedStore(api, render);

      await expect(store.finalize(finalizationInput())).rejects.toThrow();
      expect(storedSequence(api)).toEqual({ '2026': 9 });

      const restarted = await loadedStore(api);
      const retried = await restarted.finalize(finalizationInput());
      expect(retried.entry.invoiceNumber).toBe('10/2026');
      if (failure === 'upload') expect(retried.entry.file.id).toBe('reserved-pdf');
      expect(retried.snapshot.config.config.invoiceSequenceByYear).toEqual({ '2026': 10 });
    }
  );

  it('checks the reserved file ID when a lost create response leaves no listed PDF', async () => {
    const api = new MemoryDriveApi(configuredDrive());
    const store = await loadedStore(api);
    const create = api.createFile.bind(api);
    vi.spyOn(api, 'createFile').mockImplementationOnce(async (request) => {
      const pdf = await create(request);
      api.replaceFile({ ...api.file(pdf.id), parents: [ROOT_ID] });
      throw new DriveError('offline', 'Response lost', true);
    });

    await expect(store.finalize(finalizationInput())).rejects.toMatchObject({ code: 'offline' });
    await expect(store.finalize(finalizationInput())).rejects.toMatchObject({ code: 'conflict' });
    expect(storedSequence(api)).toEqual({ '2026': 9 });
  });

  it('blocks a second device for the same studio and month while the first renders', async () => {
    const api = new MemoryDriveApi(configuredDrive());
    const rendering = deferred();
    const resume = deferred();
    const first = await loadedStore(
      api,
      vi.fn(async () => {
        rendering.resolve();
        await resume.promise;
        return PDF_BYTES;
      })
    );
    const render = vi.fn(async () => PDF_BYTES);
    const second = await loadedStore(api, render);

    const pending = first.finalize(finalizationInput());
    await rendering.promise;
    expect(storedSequence(api)).toEqual({ '2026': 9 });
    const [a, b] = await Promise.allSettled([
      pending,
      second.finalize(finalizationInput()).finally(resume.resolve),
    ]);

    expect((await second.refresh([SOURCE])).scan.entries).toMatchObject([
      { invoiceNumber: '9/2026', state: 'fresh' },
    ]);
    expect(a.status).toBe('fulfilled');
    expect(b).toMatchObject({ status: 'rejected', reason: { code: 'conflict', retryable: true } });
    expect(render).not.toHaveBeenCalled();
    expect(storedSequence(api)).toEqual({ '2026': 9 });
  });

  it('reserves distinct numbers when two devices finalize before either uploads', async () => {
    const api = new MemoryDriveApi(configuredDrive());
    const bothRendering = deferred();
    let rendering = 0;
    const render = vi.fn(async () => {
      if (++rendering === 2) bothRendering.resolve();
      await bothRendering.promise;
      return PDF_BYTES;
    });
    const stores = await Promise.all([loadedStore(api, render), loadedStore(api, render)]);

    const results = await Promise.all([
      stores[0].finalize(finalizationInput('2026-08')),
      stores[1].finalize(finalizationInput('2026-09')),
    ]);

    expect(results.map(({ entry }) => entry.invoiceNumber).sort()).toEqual(['10/2026', '9/2026']);
    expect(storedSequence(api)).toEqual({ '2026': 10 });
    expect(results.every(({ entry }) => entry.state === 'fresh')).toBe(true);
  });

  it('reuses the file ID after five minutes so a delayed create cannot add another PDF', async () => {
    const api = new MemoryDriveApi(configuredDrive(), { generatedIds: ['reserved-pdf'] });
    const first = await loadedStore(api);
    const second = await loadedStore(api);
    const uploading = deferred();
    const resume = deferred();
    const create = api.createFile.bind(api);
    vi.spyOn(api, 'createFile').mockImplementationOnce(async (request) => {
      uploading.resolve();
      await resume.promise;
      return create(request);
    });

    const delayed = first.finalize(finalizationInput());
    await uploading.promise;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000);
    const [a, b] = await Promise.allSettled([
      delayed,
      second.finalize(finalizationInput()).finally(resume.resolve),
    ]);
    clock.mockRestore();

    expect((await second.refresh([SOURCE])).scan.entries).toMatchObject([
      { file: { id: 'reserved-pdf' }, invoiceNumber: '10/2026', state: 'fresh' },
    ]);
    expect(a).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } });
    expect(b.status).toBe('fulfilled');
  });

  it('releases a verified claim despite a cleanup conflict, preserving later settings', async () => {
    const api = new MemoryDriveApi(configuredDrive());
    const first = await loadedStore(api);
    const second = await loadedStore(api);
    const create = api.createFile.bind(api);
    vi.spyOn(api, 'createFile').mockImplementationOnce(async (request) => {
      const pdf = await create(request);
      const snapshot = await second.refresh([SOURCE]);
      await second.saveConfig(snapshot, { ...config(), calendarName: 'Edited' }, [SOURCE]);
      vi.spyOn(api, 'updateFile').mockRejectedValueOnce(
        new DriveError('conflict', 'stale', false, 412)
      );
      return pdf;
    });

    const result = await first.finalize(finalizationInput());
    expect(result.entry.state).toBe('fresh');
    expect(result.snapshot.config.config.calendarName).toBe('Edited');
    expect((await second.refresh([SOURCE])).config.pendingInvoices).toBeUndefined();
  });

  it('accepts a later reservation before the first device verifies its config write', async () => {
    const api = new MemoryDriveApi(configuredDrive());
    const stores = await Promise.all([loadedStore(api), loadedStore(api)]);
    const reserved = deferred();
    const resume = deferred();
    const update = api.updateFile.bind(api);
    vi.spyOn(api, 'updateFile').mockImplementationOnce(async (request) => {
      const result = await update(request);
      reserved.resolve();
      await resume.promise;
      return result;
    });
    const first = stores[0].finalize(finalizationInput('2026-08'));
    await reserved.promise;
    const second = await stores[1].finalize(finalizationInput('2026-09')).finally(resume.resolve);

    expect((await first).entry.invoiceNumber).toBe('9/2026');
    expect(second.entry.invoiceNumber).toBe('10/2026');
    expect(storedSequence(api)).toEqual({ '2026': 10 });
  });

  it.each(['finalize', 'refinalize'] as const)(
    'rejects %s with obsolete business settings before rendering or writing',
    async (operation) => {
      const api = new MemoryDriveApi(
        configuredDrive(...(operation === 'refinalize' ? [await managedPdf('0'.repeat(64))] : []))
      );
      const render = vi.fn(async () => PDF_BYTES);
      const store = await loadedStore(api, render);
      const snapshot = await store.refresh([SOURCE]);
      const changed = { ...config(), teacher: { ...config().teacher, name: 'Updated Teacher' } };
      api.replaceFile(configFile(changed, { version: '2', etag: '"invoice-config-v2"' }));

      const result =
        operation === 'finalize'
          ? store.finalize(finalizationInput())
          : store.refinalize(finalizationInput(), snapshot.scan.entries[0]);

      await expect(result).rejects.toMatchObject({
        code: 'conflict',
        snapshot: { config: { config: { teacher: { name: 'Updated Teacher' } } } },
      });
      expect(render).not.toHaveBeenCalled();
      expect(api.mutations()).toEqual([]);
    }
  );

  it('rejects an existing studio/month before consuming another number', async () => {
    const api = new MemoryDriveApi(configuredDrive(await managedPdf()));
    const store = await loadedStore(api);

    await expect(store.finalize(finalizationInput())).rejects.toMatchObject({ code: 'duplicate' });
    expect(storedSequence(api)).toEqual({ '2026': 8 });
    expect(api.mutations()).toEqual([]);
  });

  it('re-finalizes in place without changing the sequence', async () => {
    const existing = await managedPdf('0'.repeat(64));
    const api = new MemoryDriveApi(configuredDrive(existing));
    const store = makeStore(
      api,
      vi.fn(async () => new Uint8Array(UPDATED_PDF_BYTES))
    );
    const snapshot = await store.adoptRecoveryCandidate(CONFIG_ID, [SOURCE]);
    const stale = snapshot!.scan.entries.find((entry) => entry.file.id === existing.id)!;

    const result = await store.refinalize(finalizationInput(), stale);

    expect(result.entry.file.id).toBe(existing.id);
    expect(result.entry.invoiceNumber).toBe('8/2026');
    expect(result.snapshot.config.config.invoiceSequenceByYear).toEqual({ '2026': 8 });
    expect(api.file(existing.id).bytes).toEqual(UPDATED_PDF_BYTES);
    expect(api.mutations()).toContain(`pdf:update:${existing.id}`);
  });
});
