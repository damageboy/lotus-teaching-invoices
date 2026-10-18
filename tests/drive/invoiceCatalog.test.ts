import type { StagedDriveRoot } from '../../src/lib/drive/folders.js';
import {
  scanFinalFolder,
  verifyDrivePdf,
  type CurrentInvoiceSource,
} from '../../src/lib/drive/invoiceCatalog.js';
import type { LotusPdfProperties } from '../../src/lib/drive/types.js';
import {
  buildInvoiceSource,
  fingerprintInvoiceSource,
  sha256Hex,
} from '../../src/lib/invoice/sourceFingerprint.js';
import type { AppConfig, Invoice } from '../../src/lib/types.js';
import { appConfig, studio, teacher } from '../helpers/config-fixtures.js';
import {
  MemoryDriveApi,
  memoryFile,
  memoryFolder,
  type MemoryDriveFile,
} from './memoryDriveApi.js';

const PDF_BYTES = Uint8Array.from([37, 80, 68, 70, 45, 49, 46, 55, 10, 37, 226, 227, 207, 211]);
const OTHER_PDF_BYTES = Uint8Array.from([...PDF_BYTES, 10, 49]);
const FINAL_FOLDER_ID = 'final-folder';
const ROOT_FOLDER_ID = 'root-folder';
const PDF_SHA = await sha256Hex(PDF_BYTES);

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return appConfig({
    calendarId: 'calendar-id',
    studios: { 'Studio A': studio({ fullName: 'Studio A GmbH' }) },
    ...overrides,
  });
}

function invoice(invoiceNumber = '8/2026'): Invoice {
  return {
    studioName: 'Studio A',
    invoicePeriod: { from: '2026-08-01', to: '2026-08-31' },
    generatedAt: '2026-08-24T12:00:00Z',
    issueDate: '2026-08-24',
    classes: [],
    totalClasses: 0,
    totalAmount: 0,
    invoiceNumber,
  };
}

const FINGERPRINT = await fingerprintInvoiceSource(
  buildInvoiceSource({
    config: config(),
    classes: [],
    invoice: invoice(),
    calendarId: 'calendar-id',
    invoiceNumber: '8/2026',
  })
);

function folder(id: string, name: string, parents: string[], driveId: string | null = null) {
  return memoryFolder(id, name, parents, { driveId, ownedByMe: driveId === null });
}

function stagedRoot(driveId: string | null = null): StagedDriveRoot {
  return {
    root: { folderId: ROOT_FOLDER_ID, driveId, folderName: 'Lotus Invoices' },
    rootFile: folder(ROOT_FOLDER_ID, 'Lotus Invoices', driveId === null ? ['root'] : [], driveId),
    finalFolder: folder(FINAL_FOLDER_ID, 'Final', [ROOT_FOLDER_ID], driveId),
  };
}

interface PdfOptions {
  id?: string;
  name?: string;
  bytes?: Uint8Array;
  driveId?: string | null;
  properties?: Record<string, string>;
  sha256Checksum?: string | null;
  mimeType?: string;
  canEdit?: boolean;
  canDownload?: boolean;
}

function manualPdf(options: PdfOptions = {}): MemoryDriveFile {
  const bytes = options.bytes ?? PDF_BYTES;
  const driveId = options.driveId ?? null;
  return memoryFile({
    id: options.id ?? 'pdf-1',
    name: options.name ?? '8-2026-studio-a-2026-08.pdf',
    mimeType: options.mimeType ?? 'application/pdf',
    parents: [FINAL_FOLDER_ID],
    driveId,
    ownedByMe: driveId === null,
    size: String(bytes.byteLength),
    sha256Checksum: options.sha256Checksum ?? null,
    properties: options.properties ?? { unrelated: 'preserved' },
    capabilities: {
      canListChildren: false,
      canAddChildren: false,
      canEdit: options.canEdit ?? true,
      canDownload: options.canDownload ?? true,
    },
    bytes,
  });
}

function managedPdf(id = 'pdf-1', options: PdfOptions = {}): MemoryDriveFile {
  const properties: LotusPdfProperties = {
    lotusSchema: '1',
    lotusCalendarHash: FINGERPRINT.calendarSha256,
    lotusStudioSlug: 'studio-a',
    lotusMonth: '2026-08',
    lotusInvoiceNumber: '8/2026',
    lotusSourceSha256: FINGERPRINT.sourceSha256,
    lotusPdfSha256: PDF_SHA,
    lotusOperationId: 'finalize-operation-1',
  };
  return manualPdf({
    ...options,
    id,
    properties: { ...properties, ...options.properties },
    sha256Checksum: options.sha256Checksum === undefined ? PDF_SHA : options.sha256Checksum,
  });
}

function withoutProperty(file: MemoryDriveFile, key: string): MemoryDriveFile {
  const { [key]: _removed, ...properties } = file.properties;
  return { ...file, properties };
}

function currentSource(overrides: Partial<CurrentInvoiceSource> = {}): CurrentInvoiceSource {
  return {
    key: { studioSlug: 'studio-a', monthKey: '2026-08' },
    studioName: 'Studio A',
    invoice: invoice(),
    classes: [],
    config: config(),
    fingerprint: FINGERPRINT,
    ...overrides,
  };
}

/** Scan a single-folder Drive holding `files` against `sources`. */
async function scan(
  files: MemoryDriveFile[] | MemoryDriveApi,
  sources = [currentSource()],
  staged = stagedRoot()
) {
  const api = files instanceof MemoryDriveApi ? files : new MemoryDriveApi(files);
  return { api, scan: await scanFinalFolder(api, staged, sources) };
}

/** Drive writes only; reads (`pdf:get:*`) are not mutations. */
function writes(api: MemoryDriveApi): string[] {
  return api.mutations().filter((entry) => !entry.includes(':get:'));
}

describe('Drive invoice catalog', () => {
  it.each([false, true])(
    'keeps imported PDFs historical with current sources present: %s',
    async (hasSource) => {
      const original = manualPdf({
        properties: {
          lotusSchema: 'historical-1',
          lotusStudioSlug: 'studio-a',
          lotusMonth: '2026-08',
          lotusInvoiceNumber: '8/2026',
          lotusPdfSha256: PDF_SHA,
          lotusOperationId: 'import-1',
        },
      });
      const { api, scan: result } = await scan([original], hasSource ? [currentSource()] : []);
      expect(result.entries[0]).toMatchObject({
        state: 'historical',
        invoiceNumber: '8/2026',
        sourceSha256: null,
        pdfSha256: PDF_SHA,
      });
      expect(result.blockingConflicts).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(api.file('pdf-1')).toEqual(original);
    }
  );

  it('rejects historical metadata whose checksum does not describe the PDF', async () => {
    const { scan: result } = await scan([
      manualPdf({
        properties: {
          lotusSchema: 'historical-1',
          lotusStudioSlug: 'studio-a',
          lotusMonth: '2026-08',
          lotusInvoiceNumber: '8/2026',
          lotusPdfSha256: '0'.repeat(64),
          lotusOperationId: 'import-1',
        },
      }),
    ]);
    expect(result.entries[0].state).toBe('corrupt');
    expect(result.blockingConflicts).toHaveLength(1);
  });

  it('blocks a reused invoice number across different months', async () => {
    const { scan: result } = await scan([
      managedPdf('august'),
      managedPdf('september', {
        name: '8-2026-studio-a-2026-09.pdf',
        properties: { lotusMonth: '2026-09' },
      }),
    ]);

    expect(result.entries.map(({ state }) => state)).toEqual(['duplicate', 'duplicate']);
    expect(result.blockingConflicts).toContainEqual({
      scope: 'global',
      kind: 'sequenceAmbiguity',
      message: expect.stringContaining('8/2026'),
    });
  });

  it('scans read-only: a manual PDF with a matching source stays unmanaged', async () => {
    const before = manualPdf();
    const { api, scan: result } = await scan([before]);

    expect(result.entries).toEqual([
      expect.objectContaining({
        file: expect.objectContaining({ id: 'pdf-1', name: before.name }),
        key: { studioSlug: 'studio-a', monthKey: '2026-08' },
        invoiceNumber: '8/2026',
        state: 'unmanaged',
        message: expect.stringContaining('freshness is unknown'),
      }),
    ]);
    expect(result.maxSequenceByYear).toEqual({ '2026': 8 });
    expect(api.mutations()).toEqual([]);
    expect(api.file('pdf-1')).toEqual(before);
  });

  it('blocks every file without writing when two filenames map to one studio and month', async () => {
    const { api, scan: result } = await scan([
      managedPdf('a'),
      manualPdf({ id: 'b', name: '9-2026-studio-a-2026-08.pdf' }),
    ]);

    expect(result.entries.map(({ file, state }) => [file.id, state])).toEqual([
      ['a', 'duplicate'],
      ['b', 'duplicate'],
    ]);
    expect(result.blockingConflicts).toEqual([
      {
        scope: 'invoice',
        kind: 'duplicate',
        key: { studioSlug: 'studio-a', monthKey: '2026-08' },
        message: expect.stringContaining('a, b'),
      },
    ]);
    expect(writes(api)).toEqual([]);
  });

  it('warns about malformed filenames without treating them as invoice actions', async () => {
    const { scan: result } = await scan([manualPdf({ name: 'invoice.pdf' })]);

    expect(result.entries[0]).toMatchObject({
      key: null,
      invoiceNumber: null,
      state: 'malformed',
      sourceSha256: null,
      pdfSha256: null,
    });
    expect(result.warnings).toEqual([expect.stringContaining('invoice.pdf')]);
    expect(result.blockingConflicts).toEqual([]);
  });

  it('blocks a parse-failed filename that contains a Lotus managed property', async () => {
    const { scan: result } = await scan([
      manualPdf({ name: 'invoice.pdf', properties: { lotusSchema: '1' } }),
    ]);

    expect(result.entries[0]).toMatchObject({ key: null, invoiceNumber: null, state: 'corrupt' });
    expect(result.warnings).toEqual([]);
    expect(result.blockingConflicts).toEqual([
      {
        scope: 'global',
        kind: 'sequenceAmbiguity',
        message: expect.stringContaining('invoice.pdf'),
      },
    ]);
  });

  it.each([
    ['no current studio source maps to it', [currentSource()], '8-2026-unknown-studio-2026-08.pdf'],
    [
      'two current sources map to its key',
      [
        currentSource(),
        currentSource({
          fingerprint: { sourceSha256: '3'.repeat(64), calendarSha256: '4'.repeat(64) },
        }),
      ],
      undefined,
    ],
  ])('leaves a manual file unmanaged when %s', async (_label, sources, name) => {
    const { api, scan: result } = await scan([manualPdf({ name })], sources);

    expect(result.entries[0]).toMatchObject({ state: 'unmanaged' });
    expect(writes(api)).toEqual([]);
  });

  it.each<[string, () => MemoryDriveFile]>([
    ['one missing property', () => withoutProperty(managedPdf(), 'lotusOperationId')],
    ['invalid schema', () => managedPdf('pdf-1', { properties: { lotusSchema: '2' } })],
    [
      'invalid calendar hash',
      () => managedPdf('pdf-1', { properties: { lotusCalendarHash: 'x' } }),
    ],
    [
      'invalid source hash',
      () => managedPdf('pdf-1', { properties: { lotusSourceSha256: 'ABC' } }),
    ],
    ['invalid PDF hash', () => managedPdf('pdf-1', { properties: { lotusPdfSha256: 'abc' } })],
    ['blank operation ID', () => managedPdf('pdf-1', { properties: { lotusOperationId: ' ' } })],
    [
      'studio slug disagreeing with filename',
      () => managedPdf('pdf-1', { properties: { lotusStudioSlug: 'studio-b' } }),
    ],
    [
      'month disagreeing with filename',
      () => managedPdf('pdf-1', { properties: { lotusMonth: '2026-09' } }),
    ],
    [
      'invoice number disagreeing with filename',
      () => managedPdf('pdf-1', { properties: { lotusInvoiceNumber: '9/2026' } }),
    ],
    ['canonical filename with a non-PDF MIME type', () => manualPdf({ mimeType: 'text/plain' })],
    ['Drive SHA-256 mismatch', () => managedPdf('pdf-1', { sha256Checksum: 'f'.repeat(64) })],
    [
      'downloaded byte corruption without a Drive SHA-256',
      () => managedPdf('pdf-1', { sha256Checksum: null, bytes: OTHER_PDF_BYTES }),
    ],
  ])('classifies %s as corrupt', async (_label, build) => {
    const { scan: result } = await scan([build()]);

    expect(result.entries[0]).toMatchObject({ state: 'corrupt' });
  });

  it('allows unrelated standard properties beside the eight Lotus properties', async () => {
    const { scan: result } = await scan([
      managedPdf('pdf-1', {
        properties: { anotherApplication: 'kept', lotusFutureHint: 'ignored' },
      }),
    ]);

    expect(result.entries[0]).toMatchObject({ state: 'fresh' });
  });

  it.each([
    [
      'downloads and hashes exact bytes when Drive has no SHA-256',
      { sha256Checksum: null },
      'fresh',
    ],
    [
      'uses Drive SHA-256 when download permission is unavailable',
      { canDownload: false },
      'permission',
    ],
  ] as const)('%s', async (_label, options, state) => {
    const file = managedPdf('pdf-1', options);
    const api = new MemoryDriveApi([file]);

    await expect(verifyDrivePdf(api, file)).resolves.toBe(PDF_SHA);
    expect((await scan(api)).scan.entries[0]).toMatchObject({ state });
  });

  it('rejects a managed fallback download that changes before fresh metadata GET', async () => {
    class RacingManagedApi extends MemoryDriveApi {
      override async downloadFile(request: Parameters<MemoryDriveApi['downloadFile']>[0]) {
        const downloaded = await super.downloadFile(request);
        await super.patchMetadata({
          fileId: request.fileId,
          properties: { external: 'changed-after-download' },
          ifMatch: downloaded.file.etag!,
          supportsAllDrives: true,
        });
        return downloaded;
      }
    }
    const api = new RacingManagedApi([managedPdf('pdf-1', { sha256Checksum: null })]);

    await expect(verifyDrivePdf(api, api.file('pdf-1'))).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('classifies a current canonical source mismatch as stale', async () => {
    const changed = config({ teacher: teacher({ name: 'Changed Teacher' }) });
    const { scan: result } = await scan([managedPdf()], [currentSource({ config: changed })]);

    expect(result.entries[0]).toMatchObject({
      state: 'stale',
      sourceSha256: FINGERPRINT.sourceSha256,
      pdfSha256: PDF_SHA,
    });
  });

  it('keeps a managed downloadable invoice verified when edit permission is absent', async () => {
    const { api, scan: result } = await scan([managedPdf('pdf-1', { canEdit: false })]);

    expect(result.entries[0]).toMatchObject({
      state: 'fresh',
      file: { capabilities: { canDownload: true, canEdit: false } },
      pdfSha256: PDF_SHA,
    });
    expect(writes(api)).toEqual([]);
  });

  it('derives first-scan freshness from the Drive entry invoice number', async () => {
    const { invoiceNumber: _invoiceNumber, ...unnumberedInvoice } = invoice();
    const source = currentSource({
      invoice: unnumberedInvoice,
      fingerprint: { sourceSha256: '9'.repeat(64), calendarSha256: '8'.repeat(64) },
    });

    const { scan: result } = await scan([managedPdf()], [source]);

    expect(result.entries[0]).toMatchObject({
      state: 'fresh',
      invoiceNumber: '8/2026',
      sourceSha256: FINGERPRINT.sourceSha256,
    });
  });

  it('keeps a historical managed file visible and integrity-checked without a current source', async () => {
    const historical = managedPdf('old', {
      name: '3-2025-old-studio-2025-02.pdf',
      sha256Checksum: null,
      properties: {
        lotusStudioSlug: 'old-studio',
        lotusMonth: '2025-02',
        lotusInvoiceNumber: '3/2025',
      },
    });

    const { api, scan: result } = await scan([historical], []);

    expect(result.entries[0]).toMatchObject({
      key: { studioSlug: 'old-studio', monthKey: '2025-02' },
      state: 'fresh',
      pdfSha256: PDF_SHA,
    });
    expect(writes(api)).toEqual([]);
  });

  it('follows every page, de-duplicates repeated IDs, and sorts deterministically', async () => {
    class RepeatingFirstItemApi extends MemoryDriveApi {
      override async listFiles(request: Parameters<MemoryDriveApi['listFiles']>[0]) {
        const page = await super.listFiles(request);
        return request.pageToken == null && page.items[0] != null
          ? { ...page, items: [page.items[0], page.items[0]] }
          : page;
      }
    }
    const api = new RepeatingFirstItemApi(
      [
        managedPdf('z', {
          name: '9-2026-studio-b-2026-09.pdf',
          properties: {
            lotusStudioSlug: 'studio-b',
            lotusMonth: '2026-09',
            lotusInvoiceNumber: '9/2026',
          },
        }),
        managedPdf('a'),
        manualPdf({ id: 'm', name: 'bad.pdf' }),
      ],
      { maxPageSize: 1 }
    );

    const { scan: result } = await scan(api);

    expect(result.entries.map((entry) => entry.file.id)).toEqual(['a', 'm', 'z']);
  });

  it('tracks the maximum safe parsed sequence independently for each year', async () => {
    const { scan: result } = await scan(
      [
        manualPdf({ id: 'one', name: '8-2026-studio-a-2026-08.pdf' }),
        manualPdf({ id: 'two', name: '12-2026-studio-b-2026-09.pdf' }),
        manualPdf({ id: 'three', name: '7-2025-studio-a-2025-01.pdf' }),
        manualPdf({ id: 'bad', name: '9007199254740992-2026-studio-c-2026-10.pdf' }),
      ],
      []
    );

    expect(result.maxSequenceByYear).toEqual({ '2025': 7, '2026': 12 });
  });

  it('scans a Shared Drive Final folder', async () => {
    const driveId = 'shared-drive-1';
    const { scan: result } = await scan(
      [managedPdf('pdf-1', { driveId })],
      [currentSource()],
      stagedRoot(driveId)
    );

    expect(result.entries[0]).toMatchObject({ state: 'fresh' });
  });

  it('rejects a staged root whose Final folder location is incoherent', async () => {
    const staged = stagedRoot();
    staged.finalFolder = { ...staged.finalFolder, parents: ['somewhere-else'] };

    await expect(scan([manualPdf()], [currentSource()], staged)).rejects.toMatchObject({
      code: 'invalidResponse',
    });
  });
});
