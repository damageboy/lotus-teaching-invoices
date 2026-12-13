import { validateConfig, type PendingInvoices } from '../config/schema.js';
import { finalizedFilename, studioSlug } from '../invoice/finalization.js';
import { sha256Hex } from '../invoice/sourceFingerprint.js';
import type { AppConfig, Invoice, ParsedClass } from '../types.js';
import type { DriveApi } from './api.js';
import { businessSettings, DriveConfigRepository, type DriveConfigSnapshot } from './configFile.js';
import {
  DriveFolderError,
  DriveFolderService,
  type DriveRoot,
  type StagedDriveRoot,
} from './folders.js';
import {
  resolveCurrentInvoiceSource,
  scanFinalFolder,
  type CurrentInvoiceSource,
  type DriveInvoiceConflict,
  type DriveInvoiceEntry,
  type DriveInvoiceScan,
} from './invoiceCatalog.js';
import {
  exactFileEqual,
  isNonEmptyString,
  listedFileEqual,
  PDF_MIME_TYPE,
  requireLotusProperties,
  stringArraysEqual,
  stringMapsEqual,
} from './guards.js';
import {
  DriveError,
  type DriveFileRecord,
  type InvoiceKey,
  type HistoricalPdfProperties,
  type LotusPdfMetadata,
  type LotusPdfProperties,
} from './types.js';

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const INVOICE_NUMBER_PATTERN = /^([1-9]\d*)\/(\d{4})$/;
const CLAIM_DURATION_MS = 5 * 60_000;
const MAX_CLAIM_RETRIES = 2;

type InvoiceClaim = PendingInvoices[string];

export interface FinalizationInput {
  key: InvoiceKey;
  invoice: Invoice;
  classes: readonly ParsedClass[];
  config: AppConfig;
}

export interface DriveStoreSnapshot {
  config: DriveConfigSnapshot;
  stagedRoot: StagedDriveRoot;
  scan: DriveInvoiceScan;
}

export interface DriveConfigCandidate {
  fileId: string;
  root: DriveRoot;
  rootFile: DriveFileRecord;
  calendarName: string | null;
}

export interface DriveRecoveryIssue {
  fileId: string;
  message: string;
}

export interface DriveRecoveryDiscovery {
  candidates: DriveConfigCandidate[];
  issues: DriveRecoveryIssue[];
}

export interface DriveMutationResult {
  entry: DriveInvoiceEntry;
  snapshot: DriveStoreSnapshot;
}

export type DriveStoreErrorCode =
  | 'authorizationRequired'
  | 'unconfigured'
  | 'offline'
  | 'permission'
  | 'conflict'
  | 'corrupt'
  | 'duplicate'
  | 'invalidState';

export class DriveStoreError extends Error {
  constructor(
    readonly code: DriveStoreErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly snapshot?: DriveStoreSnapshot
  ) {
    super(message);
    this.name = 'DriveStoreError';
  }
}

export interface DriveInvoiceStoreDependencies {
  renderFinalPdf(invoice: Invoice, config: AppConfig, invoiceNumber: string): Promise<Uint8Array>;
  createOperationId?(): string;
  generateFileId?(): Promise<string>;
}

interface ExactPdfExpectation {
  fileId: string;
  filename: string;
  parentId: string;
  driveId: string | null;
  properties: LotusPdfMetadata;
  bytes: Uint8Array;
}

function invalidState(message: string): DriveStoreError {
  return new DriveStoreError('invalidState', message, false);
}

function keyEquals(left: InvoiceKey | null, right: InvoiceKey): boolean {
  return left?.studioSlug === right.studioSlug && left.monthKey === right.monthKey;
}

function matchesClaim(current: InvoiceClaim | undefined, claim: InvoiceClaim): boolean {
  return (
    current?.fileId === claim.fileId &&
    current.operationId === claim.operationId &&
    current.sequence === claim.sequence
  );
}

function claimConflict(): DriveStoreError {
  return new DriveStoreError(
    'conflict',
    'Another device may be finalizing this invoice. Refresh and retry.',
    true
  );
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

function isEtagConflict(error: unknown): boolean {
  return error instanceof DriveError && error.code === 'conflict' && error.status === 412;
}

function isAmbiguousMoveFailure(error: unknown): boolean {
  return (
    error instanceof DriveError &&
    (error.retryable ||
      error.code === 'offline' ||
      error.code === 'rateLimited' ||
      error.code === 'server' ||
      error.code === 'invalidResponse')
  );
}

function isAmbiguousPdfUpdateFailure(error: unknown): boolean {
  return (
    error instanceof DriveError &&
    ((error.code === 'conflict' && error.status === 412) ||
      error.code === 'invalidResponse' ||
      error.code === 'corrupt')
  );
}

function mapLowerError(error: unknown): DriveStoreError {
  if (error instanceof DriveStoreError) return error;
  if (error instanceof DriveFolderError) {
    return new DriveStoreError('duplicate', 'Drive root contains duplicate Final folders', false);
  }
  if (error instanceof DriveError) {
    switch (error.code) {
      case 'authorization':
        return new DriveStoreError(
          'authorizationRequired',
          'Google Drive authorization is required',
          true
        );
      case 'offline':
      case 'rateLimited':
      case 'server':
        return new DriveStoreError('offline', 'Google Drive is temporarily unavailable', true);
      case 'permission':
        return new DriveStoreError('permission', 'Google Drive permission is insufficient', false);
      case 'conflict':
        return new DriveStoreError(
          'conflict',
          'Google Drive content changed; refresh before retrying',
          error.status === 412 || error.retryable
        );
      case 'notFound':
      case 'invalidResponse':
      case 'corrupt':
        return new DriveStoreError('corrupt', 'Google Drive invoice state is invalid', false);
    }
  }
  return invalidState('Drive invoice operation could not be completed');
}

function requirePdfRecord(
  file: DriveFileRecord,
  expectation: ExactPdfExpectation
): DriveFileRecord {
  if (
    file.id !== expectation.fileId ||
    file.name !== expectation.filename ||
    file.mimeType !== PDF_MIME_TYPE ||
    file.parents.length !== 1 ||
    file.parents[0] !== expectation.parentId ||
    file.driveId !== expectation.driveId ||
    file.trashed ||
    !isNonEmptyString(file.version) ||
    !isNonEmptyString(file.etag) ||
    file.size === null ||
    !/^\d+$/.test(file.size) ||
    !file.capabilities.canDownload ||
    !file.capabilities.canEdit ||
    !stringMapsEqual(file.properties, { ...expectation.properties })
  ) {
    throw new DriveStoreError('corrupt', 'Drive invoice upload identity is invalid', false);
  }
  requireLotusProperties(file);
  if (file.size !== String(expectation.bytes.byteLength)) {
    throw new DriveStoreError('corrupt', 'Drive invoice upload size is invalid', false);
  }
  return file;
}

function defaultOperationId(): string {
  const value = globalThis.crypto?.randomUUID?.();
  if (!isNonEmptyString(value)) {
    throw invalidState('An invoice operation ID could not be generated');
  }
  return value;
}

export class DriveInvoiceStore {
  private readonly repository: DriveConfigRepository;
  private readonly folderService: DriveFolderService;
  private readonly createOperationId: () => string;
  private readonly generateFileId: () => Promise<string>;
  private currentSources: CurrentInvoiceSource[] = [];
  private selectedConfigFileId: string | null = null;
  private currentSnapshot: DriveStoreSnapshot | null = null;

  constructor(
    private readonly api: DriveApi,
    private readonly dependencies: DriveInvoiceStoreDependencies
  ) {
    this.repository = new DriveConfigRepository(api);
    this.folderService = new DriveFolderService(api);
    this.createOperationId = dependencies.createOperationId ?? defaultOperationId;
    this.generateFileId =
      dependencies.generateFileId ??
      (async () => {
        const ids = await this.api.generateFileIds(1);
        if (ids.length !== 1 || !isNonEmptyString(ids[0])) {
          throw new DriveError('invalidResponse', 'Drive returned invalid generated IDs', false);
        }
        return ids[0];
      });
  }

  async loadConfigByFileId(fileId: string): Promise<DriveConfigSnapshot> {
    try {
      return await this.repository.loadByFileId(fileId);
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async loadInvoicesForConfig(
    config: DriveConfigSnapshot,
    sources: readonly CurrentInvoiceSource[]
  ): Promise<DriveStoreSnapshot> {
    try {
      return await this.loadConfigured(config, sources);
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async discoverRecovery(): Promise<DriveRecoveryDiscovery> {
    try {
      return await this.validateRecoveryCandidates(await this.repository.discoverCandidates());
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async inspectRecoveryFolder(parentId: string): Promise<DriveRecoveryDiscovery> {
    try {
      return await this.validateRecoveryCandidates(
        await this.repository.listDirectChildren(parentId)
      );
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async adoptRecoveryCandidate(
    fileId: string,
    sources: readonly CurrentInvoiceSource[]
  ): Promise<DriveStoreSnapshot> {
    try {
      return await this.loadConfigured(await this.repository.loadByFileId(fileId), sources);
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async saveConfig(
    snapshot: DriveStoreSnapshot,
    nextConfig: AppConfig,
    sources: readonly CurrentInvoiceSource[],
    requireOperationContext?: () => void
  ): Promise<DriveStoreSnapshot> {
    try {
      const next = validateConfig(nextConfig);
      const current = await this.refreshInternal(sources);
      const currentSequence = current.config.config.invoiceSequenceByYear;
      if (
        current.config.file.id !== snapshot.config.file.id ||
        current.config.file.driveId !== snapshot.config.file.driveId ||
        !stringArraysEqual(current.config.file.parents, snapshot.config.file.parents) ||
        businessSettings(current.config.config) !== businessSettings(snapshot.config.config)
      ) {
        throw new DriveStoreError(
          'conflict',
          'Drive configuration changed elsewhere; repeat the edit',
          false,
          current
        );
      }
      // Settings drafts never allocate or replace invoice counters.
      requireOperationContext?.();
      const saved = await this.repository.replace(current.config, {
        ...next,
        invoiceSequenceByYear: currentSequence,
      });
      return await this.loadConfigured(saved, sources);
    } catch (error) {
      if (isEtagConflict(error)) {
        const fresh = await this.refreshInternal(sources);
        throw new DriveStoreError(
          'conflict',
          'Drive configuration changed elsewhere; repeat the edit',
          false,
          fresh
        );
      }
      throw mapLowerError(error);
    }
  }

  async activateRoot(
    staged: StagedDriveRoot,
    sources: readonly CurrentInvoiceSource[],
    initialConfig?: AppConfig
  ): Promise<DriveStoreSnapshot> {
    try {
      const scan = await scanFinalFolder(this.api, staged, sources);
      this.requireScanCanActivate(scan);
      if (this.selectedConfigFileId === null) {
        if (initialConfig === undefined) {
          throw invalidState('Initial configuration is required for Drive setup');
        }
        const sequenceByYear = { ...initialConfig.invoiceSequenceByYear };
        for (const [year, sequence] of Object.entries(scan.maxSequenceByYear)) {
          sequenceByYear[year] = Math.max(sequenceByYear[year] ?? 0, sequence);
        }
        const created = await this.repository.create(staged.root.folderId, {
          ...initialConfig,
          invoiceSequenceByYear: sequenceByYear,
        });
        return await this.loadConfigured(created, sources);
      }

      const current = await this.repository.loadByFileId(this.selectedConfigFileId);
      let moved: DriveConfigSnapshot;
      try {
        moved = await this.repository.move(current, staged.root.folderId);
      } catch (error) {
        if (!isAmbiguousMoveFailure(error)) throw error;
        const reconciled = await this.repository.loadByFileId(this.selectedConfigFileId);
        if (
          reconciled.file.id !== current.file.id ||
          reconciled.file.parents.length !== 1 ||
          reconciled.file.parents[0] !== staged.root.folderId
        ) {
          throw error;
        }
        moved = reconciled;
      }
      return await this.loadConfigured(moved, sources);
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async refresh(sources: readonly CurrentInvoiceSource[]): Promise<DriveStoreSnapshot> {
    try {
      return await this.refreshInternal(sources);
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async rescanInvoices(sources: readonly CurrentInvoiceSource[]): Promise<DriveStoreSnapshot> {
    const current = this.currentSnapshot;
    if (current === null) throw invalidState('No validated Drive invoice root is available');
    try {
      return await this.rescan(current.config, current.stagedRoot, sources);
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  /** Claim the key and reserve its number in one conditional config write. */
  async finalize(input: FinalizationInput): Promise<DriveMutationResult> {
    try {
      const yearKey = String(this.requireInputYear(input));
      const key = `${input.key.studioSlug}:${input.key.monthKey}`;
      let generatedClaim: InvoiceClaim | undefined;
      for (let attempt = 0; ; attempt += 1) {
        const current = await this.refreshInternal(this.currentSources);
        this.requireCurrentSettings(input, current);
        this.requireScanCanMutate(current.scan, input.key);
        if (current.scan.entries.some((entry) => keyEquals(entry.key, input.key))) {
          throw new DriveStoreError(
            'duplicate',
            'An invoice already exists for this studio and month',
            false
          );
        }
        const pending = current.config.pendingInvoices?.[key];
        if (pending) {
          if (pending.expiresAt > Date.now() && !matchesClaim(generatedClaim, pending)) {
            throw claimConflict();
          }
          // A completed upload may not be visible in the folder listing yet.
          const existing = await this.api
            .getFile({ fileId: pending.fileId, supportsAllDrives: true })
            .catch((error: unknown) => {
              if (error instanceof DriveError && error.code === 'notFound') return null;
              throw error;
            });
          if (existing) throw claimConflict();
        }
        const { invoiceSequenceByYear } = current.config.config;
        const sequence =
          Math.max(
            invoiceSequenceByYear[yearKey] ?? 0,
            current.scan.maxSequenceByYear[yearKey] ?? 0
          ) + 1;
        if (!Number.isSafeInteger(sequence)) {
          throw new DriveStoreError('corrupt', 'Invoice sequence cannot be incremented', false);
        }
        // Reuse the ID, never the number: Drive rejects a delayed second create at this ID.
        const claim: InvoiceClaim = {
          fileId:
            pending?.fileId ?? this.requireGeneratedValue(await this.generateFileId(), 'file'),
          operationId: this.requireGeneratedValue(this.createOperationId(), 'operation'),
          sequence,
          expiresAt: Date.now() + CLAIM_DURATION_MS,
        };
        let config: DriveConfigSnapshot;
        try {
          config = await this.repository.replace(
            current.config,
            {
              ...current.config.config,
              invoiceSequenceByYear: { ...invoiceSequenceByYear, [yearKey]: sequence },
            },
            { ...current.config.pendingInvoices, [key]: claim }
          );
        } catch (error) {
          if (!isEtagConflict(error) || attempt >= MAX_CLAIM_RETRIES) throw error;
          // A 412 can follow an applied write. Only a newly generated ID identifies our attempt.
          if (!pending) generatedClaim = claim;
          continue;
        }
        if (!matchesClaim(config.pendingInvoices?.[key], claim)) throw claimConflict();
        try {
          const invoiceNumber = `${sequence}/${yearKey}`;
          const source = await this.uploadAllocated(input, current, invoiceNumber, key, claim);
          const snapshot = await this.rescan(
            config,
            current.stagedRoot,
            this.replaceSource(this.currentSources, source)
          );
          const entry = this.requireFreshResult(snapshot.scan, claim.fileId);
          snapshot.config = await this.finishClaim(config, key, claim, 'verified');
          return { entry, snapshot };
        } catch (error) {
          await this.finishClaim(config, key, claim, 'failed');
          throw error;
        }
      }
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  async refinalize(
    input: FinalizationInput,
    expectedEntry: DriveInvoiceEntry
  ): Promise<DriveMutationResult> {
    try {
      if (expectedEntry.state !== 'stale' || expectedEntry.key === null) {
        throw invalidState('Only one selected stale invoice can be re-finalized');
      }
      if (!keyEquals(expectedEntry.key, input.key) || expectedEntry.invoiceNumber === null) {
        throw invalidState('Selected invoice does not match the re-finalization input');
      }

      const current = await this.refreshInternal(this.currentSources);
      this.requireCurrentSettings(input, current);
      this.requireScanCanMutate(current.scan, input.key);
      const selected = current.scan.entries.filter(
        (entry) => entry.file.id === expectedEntry.file.id
      );
      if (
        selected.length !== 1 ||
        selected[0].state !== 'stale' ||
        !keyEquals(selected[0].key, input.key) ||
        selected[0].invoiceNumber !== expectedEntry.invoiceNumber ||
        !listedFileEqual(expectedEntry.file, selected[0].file)
      ) {
        throw new DriveStoreError('conflict', 'Selected Drive invoice changed', false);
      }

      const exact = await this.api.getFile({
        fileId: selected[0].file.id,
        supportsAllDrives: true,
      });
      if (!listedFileEqual(selected[0].file, exact) || !isNonEmptyString(exact.etag)) {
        throw new DriveStoreError('conflict', 'Selected Drive invoice changed', false);
      }
      if (!exact.capabilities.canEdit) {
        throw new DriveStoreError(
          'permission',
          'Edit access is required to re-finalize this Drive invoice',
          false
        );
      }

      const source = await this.sourceForInput(input, expectedEntry.invoiceNumber);
      const bytes = await this.render(source, expectedEntry.invoiceNumber);
      const operationId = this.requireGeneratedValue(this.createOperationId(), 'operation');
      const lotusProperties = await this.pdfProperties(
        source,
        expectedEntry.invoiceNumber,
        operationId,
        bytes
      );
      const properties = { ...exact.properties, ...lotusProperties } as LotusPdfProperties;
      const expectation: ExactPdfExpectation = {
        fileId: exact.id,
        filename: exact.name,
        parentId: current.stagedRoot.finalFolder.id,
        driveId: current.stagedRoot.root.driveId,
        properties,
        bytes,
      };
      let updated: DriveFileRecord;
      try {
        updated = await this.api.updateFile({
          fileId: exact.id,
          name: exact.name,
          mimeType: PDF_MIME_TYPE,
          parents: [current.stagedRoot.finalFolder.id],
          properties: { ...properties },
          bytes: Array.from(bytes),
          supportsAllDrives: true,
          ifMatch: exact.etag,
        });
      } catch (error) {
        if (
          !isAmbiguousPdfUpdateFailure(error) ||
          !(await this.verifyAmbiguousPdfUpdate(expectation))
        ) {
          throw error;
        }
        updated = await this.api.getFile({ fileId: exact.id, supportsAllDrives: true });
      }
      requirePdfRecord(updated, expectation);
      const snapshot = await this.rescan(
        current.config,
        current.stagedRoot,
        this.replaceSource(this.currentSources, source)
      );
      return { entry: this.requireFreshResult(snapshot.scan, exact.id), snapshot };
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  /** Import only metadata; original bytes, identity and invoice counters remain unchanged. */
  async importHistorical(
    expectedEntry: DriveInvoiceEntry,
    assertCurrent: () => void = () => {}
  ): Promise<DriveMutationResult> {
    try {
      if (
        expectedEntry.state !== 'unmanaged' ||
        expectedEntry.key === null ||
        expectedEntry.invoiceNumber === null
      ) {
        throw invalidState('Only one unimported invoice can be imported');
      }
      const current = await this.refreshInternal(this.currentSources);
      this.requireScanCanMutate(current.scan, expectedEntry.key);
      const selected = current.scan.entries.find((item) => item.file.id === expectedEntry.file.id);
      if (
        selected?.state !== 'unmanaged' ||
        !keyEquals(selected.key, expectedEntry.key) ||
        selected.invoiceNumber !== expectedEntry.invoiceNumber ||
        !listedFileEqual(expectedEntry.file, selected.file)
      ) {
        throw new DriveStoreError('conflict', 'Selected Drive invoice changed', false);
      }
      const exact = await this.api.getFile({ fileId: selected.file.id, supportsAllDrives: true });
      if (!listedFileEqual(selected.file, exact) || !isNonEmptyString(exact.etag)) {
        throw new DriveStoreError('conflict', 'Selected Drive invoice changed', false);
      }
      if (!exact.capabilities.canEdit) {
        throw new DriveStoreError(
          'permission',
          'Edit access is required to import this PDF',
          false
        );
      }
      const bytes = await this.downloadExactPdf(exact);
      const properties: HistoricalPdfProperties = {
        ...exact.properties,
        lotusSchema: 'historical-1',
        lotusStudioSlug: expectedEntry.key.studioSlug,
        lotusMonth: expectedEntry.key.monthKey,
        lotusInvoiceNumber: expectedEntry.invoiceNumber,
        lotusPdfSha256: await sha256Hex(bytes),
        lotusOperationId: this.requireGeneratedValue(this.createOperationId(), 'operation'),
      };
      const expectation: ExactPdfExpectation = {
        fileId: exact.id,
        filename: exact.name,
        parentId: current.stagedRoot.finalFolder.id,
        driveId: current.stagedRoot.root.driveId,
        properties,
        bytes,
      };
      assertCurrent();
      let updated: DriveFileRecord;
      try {
        updated = await this.api.patchMetadata({
          fileId: exact.id,
          properties: { ...properties },
          ifMatch: exact.etag,
          supportsAllDrives: true,
        });
      } catch (error) {
        if (
          !(isAmbiguousPdfUpdateFailure(error) || isAmbiguousMoveFailure(error)) ||
          !(await this.verifyAmbiguousPdfUpdate(expectation))
        )
          throw error;
        updated = await this.api.getFile({ fileId: exact.id, supportsAllDrives: true });
      }
      requirePdfRecord(updated, expectation);
      if (!bytesEqual(await this.downloadAndVerifyExact(updated), bytes)) {
        throw new DriveStoreError('corrupt', 'Imported PDF bytes changed', false);
      }
      const snapshot = await this.rescan(current.config, current.stagedRoot, this.currentSources);
      const imported = snapshot.scan.entries.find((item) => item.file.id === exact.id);
      if (imported?.state !== 'historical') {
        throw new DriveStoreError(
          'conflict',
          'Imported PDF changed; refresh before retrying',
          false
        );
      }
      return { entry: imported, snapshot };
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  /** One metadata read plus one download; the scan that produced `entry` already classified it. */
  async downloadVerified(entry: DriveInvoiceEntry): Promise<Uint8Array> {
    try {
      if (
        (entry.state !== 'fresh' && entry.state !== 'stale' && entry.state !== 'historical') ||
        entry.key === null
      ) {
        throw invalidState('Only one verified Drive invoice can be downloaded');
      }
      const exact = await this.api.getFile({ fileId: entry.file.id, supportsAllDrives: true });
      if (!listedFileEqual(entry.file, exact)) {
        throw new DriveStoreError('conflict', 'Selected Drive invoice changed', false);
      }
      return await this.downloadAndVerifyExact(exact);
    } catch (error) {
      throw mapLowerError(error);
    }
  }

  private async uploadAllocated(
    input: FinalizationInput,
    current: DriveStoreSnapshot,
    invoiceNumber: string,
    key: string,
    claim: InvoiceClaim
  ): Promise<CurrentInvoiceSource> {
    const source = await this.sourceForInput(input, invoiceNumber);
    const bytes = await this.render(source, invoiceNumber);
    const { fileId, operationId } = claim;
    const properties = await this.pdfProperties(source, invoiceNumber, operationId, bytes);
    const expectation = this.pdfExpectation(
      current.stagedRoot,
      fileId,
      invoiceNumber,
      input.key,
      properties,
      bytes
    );
    const latest = await this.repository.loadByFileId(current.config.file.id);
    if (
      !matchesClaim(latest.pendingInvoices?.[key], claim) ||
      latest.file.parents[0] !== current.stagedRoot.root.folderId
    ) {
      throw claimConflict();
    }
    this.requireCurrentSettings(input, { ...current, config: latest });
    const created = await this.api.createFile({
      fileId,
      name: expectation.filename,
      mimeType: PDF_MIME_TYPE,
      parents: [expectation.parentId],
      properties: { ...properties },
      bytes: Array.from(bytes),
      supportsAllDrives: true,
    });
    // Byte integrity is proven by the following scan (Drive SHA-256 or download vs lotusPdfSha256).
    requirePdfRecord(created, expectation);
    return source;
  }

  private async finishClaim(
    config: DriveConfigSnapshot,
    key: string,
    claim: InvoiceClaim,
    outcome: 'verified' | 'failed'
  ): Promise<DriveConfigSnapshot> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        // Try the reservation's ETag first. Only a conflicting write requires another read.
        if (attempt > 0) config = await this.repository.loadByFileId(config.file.id);
        if (!matchesClaim(config.pendingInvoices?.[key], claim)) return config;
        const pending = { ...config.pendingInvoices };
        // A failed create may still arrive. Allow immediate retry, but keep its file ID.
        if (outcome === 'verified') delete pending[key];
        else pending[key] = { ...claim, expiresAt: 0 };
        return await this.repository.replace(config, config.config, pending);
      } catch (error) {
        if (isEtagConflict(error) && attempt < MAX_CLAIM_RETRIES) continue;
        // Cleanup is best effort: an unreleased claim will expire without changing the result.
        return config;
      }
    }
  }

  private async verifyAmbiguousPdfUpdate(expectation: ExactPdfExpectation): Promise<boolean> {
    try {
      const exact = await this.api.getFile({ fileId: expectation.fileId, supportsAllDrives: true });
      const downloaded = await this.downloadAndVerifyExact(exact);
      requirePdfRecord(exact, expectation);
      return bytesEqual(downloaded, expectation.bytes);
    } catch {
      return false;
    }
  }

  private async refreshInternal(
    sources: readonly CurrentInvoiceSource[]
  ): Promise<DriveStoreSnapshot> {
    if (this.selectedConfigFileId === null) {
      throw invalidState('No Drive configuration file is selected');
    }
    return this.loadConfigured(
      await this.repository.loadByFileId(this.selectedConfigFileId),
      sources
    );
  }

  private async loadConfigured(
    config: DriveConfigSnapshot,
    sources: readonly CurrentInvoiceSource[]
  ): Promise<DriveStoreSnapshot> {
    if (config.file.parents.length !== 1) {
      throw new DriveStoreError('corrupt', 'Drive configuration must have one parent', false);
    }
    const stagedRoot = await this.folderService.resolveRootFromConfigParent(config.file.parents[0]);
    return this.rescan(config, stagedRoot, sources);
  }

  private async rescan(
    config: DriveConfigSnapshot,
    stagedRoot: StagedDriveRoot,
    sources: readonly CurrentInvoiceSource[]
  ): Promise<DriveStoreSnapshot> {
    const scan = await scanFinalFolder(this.api, stagedRoot, sources);
    const snapshot = { config, stagedRoot, scan };
    this.currentSources = [...sources];
    this.selectedConfigFileId = config.file.id;
    this.currentSnapshot = snapshot;
    return snapshot;
  }

  private async validateRecoveryCandidates(
    files: readonly DriveFileRecord[]
  ): Promise<DriveRecoveryDiscovery> {
    const candidates: DriveConfigCandidate[] = [];
    const issues: DriveRecoveryIssue[] = [];
    for (const file of files) {
      try {
        const snapshot = await this.repository.loadByFileId(file.id);
        const staged = await this.folderService.resolveRootFromConfigParent(
          snapshot.file.parents[0]
        );
        candidates.push({
          fileId: snapshot.file.id,
          root: staged.root,
          rootFile: staged.rootFile,
          calendarName: snapshot.config.calendarName ?? null,
        });
      } catch (error) {
        issues.push({
          fileId: file.id,
          message: error instanceof Error ? error.message : 'Drive configuration is invalid',
        });
      }
    }
    candidates.sort(
      (left, right) =>
        left.root.folderName.localeCompare(right.root.folderName) ||
        left.fileId.localeCompare(right.fileId)
    );
    issues.sort((left, right) => left.fileId.localeCompare(right.fileId));
    return { candidates, issues };
  }

  private throwCatalogConflicts(conflicts: readonly DriveInvoiceConflict[]): void {
    if (conflicts.length === 0) return;
    if (conflicts.some((conflict) => conflict.kind === 'duplicate')) {
      throw new DriveStoreError('duplicate', 'Drive invoice catalog contains duplicates', false);
    }
    if (conflicts.some((conflict) => conflict.kind === 'permission')) {
      throw new DriveStoreError(
        'permission',
        'Drive invoice catalog contains permission conflicts',
        false
      );
    }
    throw new DriveStoreError(
      'corrupt',
      'Drive invoice catalog contains blocking conflicts',
      false
    );
  }

  private requireScanCanActivate(scan: DriveInvoiceScan): void {
    this.throwCatalogConflicts(scan.blockingConflicts);
  }

  private requireScanCanMutate(scan: DriveInvoiceScan, key: InvoiceKey): void {
    this.throwCatalogConflicts(
      scan.blockingConflicts.filter(
        (conflict) => conflict.scope === 'global' || keyEquals(conflict.key, key)
      )
    );
  }

  private requireInputYear(input: FinalizationInput): number {
    const match = MONTH_PATTERN.exec(input.key.monthKey);
    if (match === null) throw invalidState('Invoice month key is invalid');
    return Number(match[1]);
  }

  private requireCurrentSettings(input: FinalizationInput, current: DriveStoreSnapshot): void {
    if (businessSettings(input.config) !== businessSettings(current.config.config)) {
      throw new DriveStoreError(
        'conflict',
        'Drive configuration changed; review the current settings before finalizing',
        false,
        current
      );
    }
  }

  private async sourceForInput(
    input: FinalizationInput,
    invoiceNumber: string
  ): Promise<CurrentInvoiceSource> {
    const month = MONTH_PATTERN.exec(input.key.monthKey);
    const calendarId = input.config.calendarId;
    if (
      month === null ||
      !isNonEmptyString(calendarId) ||
      studioSlug(input.invoice.studioName) !== input.key.studioSlug ||
      input.invoice.invoicePeriod.from.slice(0, 7) !== input.key.monthKey ||
      input.invoice.invoicePeriod.to.slice(0, 7) !== input.key.monthKey ||
      input.config.studios[input.invoice.studioName] === undefined ||
      input.classes.some((cls) => cls.eventIdentity.calendarId !== calendarId)
    ) {
      throw invalidState('Invoice source identity is invalid');
    }
    const number = INVOICE_NUMBER_PATTERN.exec(invoiceNumber);
    if (number === null || number[2] !== month[1]) {
      throw invalidState('Invoice number does not match its month year');
    }
    return resolveCurrentInvoiceSource(
      {
        key: { ...input.key },
        studioName: input.invoice.studioName,
        invoice: input.invoice,
        classes: [...input.classes],
        config: input.config,
        fingerprint: { sourceSha256: '', calendarSha256: '' },
      },
      invoiceNumber
    );
  }

  private replaceSource(
    sources: readonly CurrentInvoiceSource[],
    replacement: CurrentInvoiceSource
  ): CurrentInvoiceSource[] {
    return [...sources.filter((source) => !keyEquals(source.key, replacement.key)), replacement];
  }

  private requireGeneratedValue(value: string, kind: 'operation' | 'file'): string {
    if (!isNonEmptyString(value)) throw invalidState(`Generated invoice ${kind} ID is invalid`);
    return value;
  }

  private async render(source: CurrentInvoiceSource, invoiceNumber: string): Promise<Uint8Array> {
    const bytes = await this.dependencies.renderFinalPdf(
      source.invoice,
      source.config,
      invoiceNumber
    );
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw invalidState('Invoice renderer returned invalid PDF bytes');
    }
    return bytes;
  }

  private async pdfProperties(
    source: CurrentInvoiceSource,
    invoiceNumber: string,
    operationId: string,
    bytes: Uint8Array
  ): Promise<LotusPdfProperties> {
    return {
      lotusSchema: '1',
      lotusCalendarHash: source.fingerprint.calendarSha256,
      lotusStudioSlug: source.key.studioSlug,
      lotusMonth: source.key.monthKey,
      lotusInvoiceNumber: invoiceNumber,
      lotusSourceSha256: source.fingerprint.sourceSha256,
      lotusPdfSha256: await sha256Hex(bytes),
      lotusOperationId: operationId,
    };
  }

  private pdfExpectation(
    stagedRoot: StagedDriveRoot,
    fileId: string,
    invoiceNumber: string,
    key: InvoiceKey,
    properties: LotusPdfProperties,
    bytes: Uint8Array
  ): ExactPdfExpectation {
    const [periodYear, periodMonth] = key.monthKey.split('-');
    return {
      fileId,
      filename: finalizedFilename(key.studioSlug, periodYear, periodMonth, invoiceNumber),
      parentId: stagedRoot.finalFolder.id,
      driveId: stagedRoot.root.driveId,
      properties,
      bytes,
    };
  }

  private async downloadAndVerifyExact(exact: DriveFileRecord): Promise<Uint8Array> {
    const properties = requireLotusProperties(exact);
    const bytes = await this.downloadExactPdf(exact);
    if ((await sha256Hex(bytes)) !== properties.lotusPdfSha256) {
      throw new DriveStoreError(
        'corrupt',
        'Downloaded Drive invoice checksum does not match',
        false
      );
    }
    return bytes;
  }

  private async downloadExactPdf(exact: DriveFileRecord): Promise<Uint8Array> {
    if (
      exact.mimeType !== PDF_MIME_TYPE ||
      exact.trashed ||
      !exact.capabilities.canDownload ||
      !isNonEmptyString(exact.etag)
    ) {
      throw new DriveStoreError('permission', 'Drive invoice cannot be safely downloaded', false);
    }
    const downloaded = await this.api.downloadFile({ fileId: exact.id, supportsAllDrives: true });
    if (
      !(downloaded.bytes instanceof Uint8Array) ||
      !exactFileEqual(exact, downloaded.file) ||
      exact.size !== String(downloaded.bytes.byteLength)
    ) {
      throw new DriveStoreError('conflict', 'Drive invoice changed during download', false);
    }
    const actual = await sha256Hex(downloaded.bytes);
    if (exact.sha256Checksum !== null && exact.sha256Checksum !== actual) {
      throw new DriveStoreError(
        'corrupt',
        'Downloaded Drive invoice checksum does not match',
        false
      );
    }
    return downloaded.bytes;
  }

  private requireFreshResult(scan: DriveInvoiceScan, fileId: string): DriveInvoiceEntry {
    const matches = scan.entries.filter((entry) => entry.file.id === fileId);
    if (matches.length !== 1 || matches[0].state !== 'fresh') {
      throw new DriveStoreError('corrupt', 'Drive invoice did not refresh as fresh', false);
    }
    return matches[0];
  }
}
