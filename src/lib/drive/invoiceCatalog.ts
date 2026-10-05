import type { DriveApi } from './api.js';
import type { StagedDriveRoot } from './folders.js';
import {
  conflict,
  corrupt,
  escapeQueryString,
  exactFileEqual,
  FOLDER_MIME_TYPE,
  HASH_PATTERN,
  hasLotusMarker,
  invalidResponse,
  isNonEmptyString,
  listedFileEqual,
  PDF_MIME_TYPE,
  permission,
  requireLotusProperties,
} from './guards.js';
import {
  DriveError,
  type DriveFileRecord,
  type InvoiceKey,
  type InvoiceSourceFingerprint,
  type LotusPdfProperties,
} from './types.js';
import {
  parseFinalizedInvoiceFilename,
  studioSlug,
  type ParsedFinalizedInvoiceFilename,
} from '../invoice/finalization.js';
import {
  buildInvoiceSource,
  fingerprintInvoiceSource,
  sha256Hex,
} from '../invoice/sourceFingerprint.js';
import type { AppConfig, Invoice, ParsedClass } from '../types.js';

const PAGE_SIZE = 100;

export type DriveInvoiceState =
  | 'fresh'
  | 'stale'
  | 'unmanaged'
  | 'duplicate'
  | 'malformed'
  | 'corrupt'
  | 'permission';

export interface DriveInvoiceEntry {
  key: InvoiceKey | null;
  file: DriveFileRecord;
  filename: string;
  invoiceNumber: string | null;
  state: DriveInvoiceState;
  sourceSha256: string | null;
  pdfSha256: string | null;
  message: string | null;
}

export interface CurrentInvoiceSource {
  key: InvoiceKey;
  studioName: string;
  invoice: Invoice;
  classes: readonly ParsedClass[];
  config: AppConfig;
  fingerprint: InvoiceSourceFingerprint;
}

export type DriveInvoiceConflict =
  | {
      scope: 'global';
      kind: 'sequenceAmbiguity';
      message: string;
    }
  | {
      scope: 'invoice';
      kind: 'duplicate' | 'corrupt' | 'permission';
      key: InvoiceKey;
      message: string;
    };

export interface DriveInvoiceScan {
  entries: DriveInvoiceEntry[];
  warnings: string[];
  blockingConflicts: DriveInvoiceConflict[];
  maxSequenceByYear: Record<string, number>;
}

/** Resolve current business input against the authoritative number parsed from a Drive file. */
export async function resolveCurrentInvoiceSource(
  source: CurrentInvoiceSource,
  invoiceNumber: string
): Promise<CurrentInvoiceSource> {
  const calendarId = source.config.calendarId;
  const invoice = { ...source.invoice, invoiceNumber };
  if (typeof calendarId !== 'string' || calendarId.length === 0) {
    throw corrupt('Current invoice source has no Calendar identity');
  }
  const canonical = buildInvoiceSource({
    config: source.config,
    classes: source.classes,
    invoice,
    calendarId,
    invoiceNumber,
  });
  return {
    ...source,
    invoice,
    fingerprint: await fingerprintInvoiceSource(canonical),
  };
}

interface ParsedFile {
  file: DriveFileRecord;
  parsed: ParsedFinalizedInvoiceFilename | null;
}

interface SourceIndexEntry {
  source: CurrentInvoiceSource | null;
  count: number;
}

function requireStagedRoot(stagedRoot: StagedDriveRoot): void {
  const { root, rootFile, finalFolder } = stagedRoot;
  if (
    !isNonEmptyString(root.folderId) ||
    !(root.driveId === null || isNonEmptyString(root.driveId)) ||
    !isNonEmptyString(rootFile.id) ||
    rootFile.id !== root.folderId ||
    rootFile.mimeType !== FOLDER_MIME_TYPE ||
    rootFile.driveId !== root.driveId ||
    rootFile.trashed ||
    !isNonEmptyString(finalFolder.id) ||
    finalFolder.mimeType !== FOLDER_MIME_TYPE ||
    finalFolder.name !== 'Final' ||
    finalFolder.trashed ||
    finalFolder.driveId !== root.driveId ||
    finalFolder.parents.length !== 1 ||
    finalFolder.parents[0] !== root.folderId
  ) {
    throw invalidResponse('Staged Drive root and Final folder are incoherent');
  }
}

async function listFinalChildren(
  api: DriveApi,
  stagedRoot: StagedDriveRoot
): Promise<DriveFileRecord[]> {
  requireStagedRoot(stagedRoot);
  const filesById = new Map<string, DriveFileRecord>();
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;

  do {
    const page = await api.listFiles({
      query: `'${escapeQueryString(stagedRoot.finalFolder.id)}' in parents and trashed = false`,
      corpora: stagedRoot.root.driveId === null ? 'user' : 'drive',
      ...(stagedRoot.root.driveId === null ? {} : { driveId: stagedRoot.root.driveId }),
      ...(pageToken === undefined ? {} : { pageToken }),
      pageSize: PAGE_SIZE,
      includeItemsFromAllDrives: true,
      supportsAllDrives: true,
    });
    for (const file of page.items) {
      if (
        file.trashed ||
        file.parents.length !== 1 ||
        file.parents[0] !== stagedRoot.finalFolder.id ||
        file.driveId !== stagedRoot.root.driveId
      ) {
        throw invalidResponse('Drive returned an invoice outside the staged Final folder', file.id);
      }
      const existing = filesById.get(file.id);
      if (existing != null && !exactFileEqual(existing, file)) {
        throw invalidResponse('Drive returned inconsistent duplicate invoice records', file.id);
      }
      if (existing == null) filesById.set(file.id, file);
    }

    if (page.nextPageToken === null) break;
    if (!isNonEmptyString(page.nextPageToken) || page.nextPageToken === pageToken) {
      throw invalidResponse('Drive returned an invalid Final-folder page token');
    }
    if (seenPageTokens.has(page.nextPageToken)) {
      throw invalidResponse('Drive repeated a Final-folder page token');
    }
    seenPageTokens.add(page.nextPageToken);
    pageToken = page.nextPageToken;
  } while (true);

  return [...filesById.values()].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  );
}

function invoiceKey(parsed: ParsedFinalizedInvoiceFilename): InvoiceKey {
  return { studioSlug: parsed.studioSlug, monthKey: parsed.monthKey };
}

function keyString(key: InvoiceKey): string {
  return `${key.studioSlug}\u0000${key.monthKey}`;
}

function sourceIndex(sources: readonly CurrentInvoiceSource[]): Map<string, SourceIndexEntry> {
  const result = new Map<string, SourceIndexEntry>();
  for (const source of sources) {
    const serialized = keyString(source.key);
    const existing = result.get(serialized);
    if (existing == null) result.set(serialized, { source, count: 1 });
    else result.set(serialized, { source: null, count: existing.count + 1 });
  }
  return result;
}

function requireManagedProperties(
  file: DriveFileRecord,
  parsed: ParsedFinalizedInvoiceFilename
): LotusPdfProperties {
  const values = requireLotusProperties(file);
  if (values.lotusInvoiceNumber !== parsed.invoiceNumber) {
    throw corrupt('Managed invoice number disagrees with its filename', file.id);
  }
  if (values.lotusStudioSlug !== parsed.studioSlug) {
    throw corrupt('Managed invoice studio disagrees with its filename', file.id);
  }
  if (values.lotusMonth !== parsed.monthKey) {
    throw corrupt('Managed invoice month disagrees with its filename', file.id);
  }
  return values;
}

function requireDownloadPermission(file: DriveFileRecord): void {
  if (!file.capabilities.canDownload) {
    throw permission('Drive invoice cannot be downloaded', file.id);
  }
}

function requirePdf(file: DriveFileRecord): void {
  if (file.mimeType !== PDF_MIME_TYPE) {
    throw corrupt('Finalized invoice does not have PDF MIME type', file.id);
  }
}

function requireDownloadedSnapshot(
  expected: DriveFileRecord,
  exact: DriveFileRecord,
  bytes: Uint8Array
): DriveFileRecord {
  if (!listedFileEqual(expected, exact)) {
    throw conflict('Drive invoice metadata changed during download', expected.id);
  }
  if (!isNonEmptyString(exact.etag)) {
    throw invalidResponse('Drive invoice download is missing an ETag', expected.id);
  }
  if (exact.size !== null && exact.size !== String(bytes.byteLength)) {
    throw corrupt('Drive invoice size does not match downloaded bytes', expected.id);
  }
  return exact;
}

export async function verifyDrivePdf(api: DriveApi, exactFile: DriveFileRecord): Promise<string> {
  requirePdf(exactFile);
  const parsed = parseFinalizedInvoiceFilename(exactFile.name);
  if (parsed == null) throw corrupt('Drive invoice filename is malformed', exactFile.id);
  const properties = requireManagedProperties(exactFile, parsed);

  if (exactFile.sha256Checksum !== null) {
    if (!HASH_PATTERN.test(exactFile.sha256Checksum)) {
      throw corrupt('Drive returned an invalid PDF SHA-256', exactFile.id);
    }
    if (exactFile.sha256Checksum !== properties.lotusPdfSha256) {
      throw corrupt('Drive PDF checksum does not match Lotus metadata', exactFile.id);
    }
    return exactFile.sha256Checksum;
  }

  requireDownloadPermission(exactFile);
  const downloaded = await api.downloadFile({
    fileId: exactFile.id,
    supportsAllDrives: true,
  });
  const downloadedFile = requireDownloadedSnapshot(exactFile, downloaded.file, downloaded.bytes);
  const actualSha256 = await sha256Hex(downloaded.bytes);
  if (actualSha256 !== properties.lotusPdfSha256) {
    throw corrupt('Downloaded PDF checksum does not match Lotus metadata', exactFile.id);
  }
  const freshFile = await api.getFile({ fileId: exactFile.id, supportsAllDrives: true });
  if (!exactFileEqual(downloadedFile, freshFile)) {
    throw conflict('Drive invoice changed after checksum verification', exactFile.id);
  }
  return actualSha256;
}

function requireMatchingSource(
  source: CurrentInvoiceSource,
  parsed: ParsedFinalizedInvoiceFilename,
  fileId: string
): void {
  if (
    source.key.studioSlug !== parsed.studioSlug ||
    source.key.monthKey !== parsed.monthKey ||
    source.invoice.invoiceNumber !== parsed.invoiceNumber ||
    source.invoice.studioName !== source.studioName ||
    studioSlug(source.studioName) !== source.key.studioSlug ||
    source.invoice.invoicePeriod.from.slice(0, 7) !== source.key.monthKey ||
    source.invoice.invoicePeriod.to.slice(0, 7) !== source.key.monthKey ||
    source.config.studios[source.studioName] == null ||
    !HASH_PATTERN.test(source.fingerprint.sourceSha256) ||
    !HASH_PATTERN.test(source.fingerprint.calendarSha256)
  ) {
    throw corrupt('Current invoice source does not match the Drive invoice identity', fileId);
  }
}

function entry(
  item: ParsedFile,
  state: DriveInvoiceState,
  message: string | null,
  values: {
    sourceSha256?: string | null;
    pdfSha256?: string | null;
  } = {}
): DriveInvoiceEntry {
  return {
    key: item.parsed == null ? null : invoiceKey(item.parsed),
    file: item.file,
    filename: item.file.name,
    invoiceNumber: item.parsed?.invoiceNumber ?? null,
    state,
    sourceSha256: values.sourceSha256 ?? null,
    pdfSha256: values.pdfSha256 ?? null,
    message,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown Drive invoice error';
}

function isLocallyClassifiableError(error: unknown): error is DriveError {
  return (
    error instanceof DriveError &&
    (error.code === 'permission' ||
      error.code === 'corrupt' ||
      error.code === 'conflict' ||
      error.code === 'invalidResponse')
  );
}

async function classifyUniqueFile(
  api: DriveApi,
  item: ParsedFile,
  source: SourceIndexEntry | undefined
): Promise<DriveInvoiceEntry> {
  const parsed = item.parsed!;
  try {
    requirePdf(item.file);
    if (hasLotusMarker(item.file.properties)) {
      const properties = requireManagedProperties(item.file, parsed);
      const pdfSha256 = await verifyDrivePdf(api, item.file);
      requireDownloadPermission(item.file);
      if (source?.count === 1 && source.source != null) {
        const resolvedSource = await resolveCurrentInvoiceSource(
          source.source,
          parsed.invoiceNumber
        );
        requireMatchingSource(resolvedSource, parsed, item.file.id);
        return entry(
          item,
          properties.lotusSourceSha256 === resolvedSource.fingerprint.sourceSha256
            ? 'fresh'
            : 'stale',
          null,
          { sourceSha256: properties.lotusSourceSha256, pdfSha256 }
        );
      }
      if (source != null && source.count > 1) {
        return entry(item, 'corrupt', 'Multiple current sources map to this invoice identity', {
          sourceSha256: properties.lotusSourceSha256,
          pdfSha256,
        });
      }
      return entry(item, 'fresh', null, {
        sourceSha256: properties.lotusSourceSha256,
        pdfSha256,
      });
    }

    if (source == null) {
      return entry(item, 'unmanaged', 'No current invoice source maps to this manual PDF');
    }
    if (source.count !== 1 || source.source == null) {
      return entry(item, 'unmanaged', 'Multiple current sources map to this manual PDF');
    }
    // Scans are read-only: a manual PDF is never adopted, so its freshness is unknown.
    return entry(item, 'unmanaged', 'Manual PDF was not created by Lotus; freshness is unknown');
  } catch (error) {
    if (!isLocallyClassifiableError(error)) throw error;
    return entry(item, error.code === 'permission' ? 'permission' : 'corrupt', errorMessage(error));
  }
}

export async function scanFinalFolder(
  api: DriveApi,
  stagedRoot: StagedDriveRoot,
  sources: readonly CurrentInvoiceSource[]
): Promise<DriveInvoiceScan> {
  const files = await listFinalChildren(api, stagedRoot);
  const parsedFiles: ParsedFile[] = files.map((file) => ({
    file,
    parsed: parseFinalizedInvoiceFilename(file.name),
  }));
  const warnings: string[] = [];
  const blockingConflicts: DriveInvoiceConflict[] = [];
  const maxSequenceByYear: Record<string, number> = {};
  const filesByKey = new Map<string, ParsedFile[]>();
  const filesByNumber = new Map<string, ParsedFile[]>();

  for (const item of parsedFiles) {
    if (item.parsed == null) continue;
    const year = String(item.parsed.invoiceYear);
    maxSequenceByYear[year] = Math.max(maxSequenceByYear[year] ?? 0, item.parsed.sequence);
    const serialized = keyString(invoiceKey(item.parsed));
    const group = filesByKey.get(serialized) ?? [];
    group.push(item);
    filesByKey.set(serialized, group);
    const numbered = filesByNumber.get(item.parsed.invoiceNumber) ?? [];
    numbered.push(item);
    filesByNumber.set(item.parsed.invoiceNumber, numbered);
  }

  for (const [number, files] of filesByNumber) {
    if (files.length > 1) {
      blockingConflicts.push({
        scope: 'global',
        kind: 'sequenceAmbiguity',
        message: `Invoice number ${number} is used by multiple Drive files`,
      });
    }
  }

  const indexedSources = sourceIndex(sources);
  const entries: DriveInvoiceEntry[] = [];
  for (const item of parsedFiles) {
    if (item.parsed == null) {
      if (hasLotusMarker(item.file.properties)) {
        const message = `Managed Drive invoice has malformed filename: ${item.file.name}`;
        blockingConflicts.push({ scope: 'global', kind: 'sequenceAmbiguity', message });
        entries.push(entry(item, 'corrupt', message));
      } else {
        const message = `Malformed finalized invoice filename: ${item.file.name}`;
        warnings.push(message);
        entries.push(entry(item, 'malformed', message));
      }
      continue;
    }

    if (filesByNumber.get(item.parsed.invoiceNumber)!.length > 1) {
      entries.push(
        entry(item, 'duplicate', `Duplicate invoice number ${item.parsed.invoiceNumber}`)
      );
      continue;
    }

    const serialized = keyString(invoiceKey(item.parsed));
    const duplicates = filesByKey.get(serialized)!;
    if (duplicates.length > 1) {
      entries.push(
        entry(
          item,
          'duplicate',
          `Multiple Drive files map to ${item.parsed.studioSlug} ${item.parsed.monthKey}`
        )
      );
      if (duplicates[0] === item) {
        blockingConflicts.push({
          scope: 'invoice',
          kind: 'duplicate',
          key: invoiceKey(item.parsed),
          message: `Duplicate invoice ${item.parsed.studioSlug} ${item.parsed.monthKey}: ${duplicates
            .map(({ file }) => file.id)
            .sort()
            .join(', ')}`,
        });
      }
      continue;
    }

    const classified = await classifyUniqueFile(api, item, indexedSources.get(serialized));
    entries.push(classified);
    if (classified.state === 'unmanaged') {
      warnings.push(`${classified.filename}: ${classified.message}`);
    } else if (classified.state === 'corrupt' || classified.state === 'permission') {
      blockingConflicts.push({
        scope: 'invoice',
        kind: classified.state,
        key: invoiceKey(item.parsed),
        message: `${classified.filename}: ${classified.message}`,
      });
    }
  }

  return { entries, warnings, blockingConflicts, maxSequenceByYear };
}
