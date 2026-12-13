import type { AppConfig } from '../types.js';
import {
  parseConfigYaml,
  serializeConfigYaml,
  validateConfig,
  type PendingInvoices,
} from '../config/schema.js';
import type { DriveApi } from './api.js';
import {
  conflict,
  corrupt,
  escapeQueryString,
  invalidResponse,
  isNonEmptyString,
} from './guards.js';
import { DriveError, type DriveFileRecord } from './types.js';

export const DRIVE_CONFIG_NAME = 'lotus-invoices-config.yaml';
export const DRIVE_CONFIG_MIME_TYPE = 'application/yaml';
export const DRIVE_CONFIG_PROPERTY = { lotusConfigSchema: '1' } as const;

const PAGE_SIZE = 100;

export interface DriveConfigSnapshot {
  file: DriveFileRecord;
  config: AppConfig;
  pendingInvoices?: PendingInvoices;
}

/** Normalize optional settings while excluding independently allocated counters. */
export function businessSettings(config: AppConfig): string {
  const { invoiceSequenceByYear: _sequence, ...settings } = validateConfig(config);
  return JSON.stringify(settings);
}

function exactMarker(file: DriveFileRecord): boolean {
  return file.properties.lotusConfigSchema === DRIVE_CONFIG_PROPERTY.lotusConfigSchema;
}

function isCandidate(file: DriveFileRecord): boolean {
  return (
    file.name === DRIVE_CONFIG_NAME &&
    file.mimeType === DRIVE_CONFIG_MIME_TYPE &&
    exactMarker(file) &&
    !file.trashed &&
    file.capabilities.canEdit &&
    file.capabilities.canDownload
  );
}

function requireExactFile(file: DriveFileRecord, fileId: string): DriveFileRecord {
  if (file.id !== fileId || !isCandidate(file)) {
    throw invalidResponse('Drive returned a different configuration file', fileId);
  }
  if (!isNonEmptyString(file.etag)) {
    throw invalidResponse('Drive configuration response is missing an ETag', fileId);
  }
  if (file.parents.length !== 1 || !isNonEmptyString(file.parents[0])) {
    throw corrupt('Drive configuration must have exactly one parent', fileId);
  }
  return file;
}

function decodeUtf8(bytes: Uint8Array, fileId: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw corrupt('Drive configuration is not valid UTF-8', fileId);
  }
}

function queryFor(parentId?: string): string {
  const directParent =
    parentId === undefined ? '' : `'${escapeQueryString(parentId)}' in parents and `;
  return `${directParent}name = '${DRIVE_CONFIG_NAME}' and trashed = false and properties has { key='lotusConfigSchema' and value='1' }`;
}

export class DriveConfigRepository {
  constructor(private readonly api: DriveApi) {}

  private async list(parentId?: string): Promise<DriveFileRecord[]> {
    const byId = new Map<string, DriveFileRecord>();
    const seen = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = await this.api.listFiles({
        query: queryFor(parentId),
        corpora: 'user',
        ...(pageToken === undefined ? {} : { pageToken }),
        pageSize: PAGE_SIZE,
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
      });
      for (const file of page.items) {
        if (isCandidate(file) && !byId.has(file.id)) byId.set(file.id, file);
      }
      if (page.nextPageToken === null) {
        return [...byId.values()].sort((left, right) => left.id.localeCompare(right.id));
      }
      if (!isNonEmptyString(page.nextPageToken) || seen.has(page.nextPageToken)) {
        throw invalidResponse('Drive returned an invalid configuration page token');
      }
      seen.add(page.nextPageToken);
      pageToken = page.nextPageToken;
    } while (true);
  }

  async loadByFileId(fileId: string): Promise<DriveConfigSnapshot> {
    if (!isNonEmptyString(fileId)) throw invalidResponse('Drive configuration file ID is invalid');
    // The download response carries the exact metadata; validate it before trusting the bytes.
    const downloaded = await this.api.downloadFile({ fileId, supportsAllDrives: true });
    const file = requireExactFile(downloaded.file, fileId);
    try {
      const { pendingInvoices, ...config } = parseConfigYaml(decodeUtf8(downloaded.bytes, fileId));
      return { file, config, pendingInvoices };
    } catch (error) {
      if (error instanceof DriveError) throw error;
      throw corrupt(
        error instanceof Error ? error.message : 'Drive configuration is invalid',
        fileId
      );
    }
  }

  /** Every marked configuration file visible to the user. */
  discoverCandidates(): Promise<DriveFileRecord[]> {
    return this.list();
  }

  async listDirectChildren(parentId: string): Promise<DriveFileRecord[]> {
    if (!isNonEmptyString(parentId)) throw invalidResponse('Drive configuration parent is invalid');
    return this.list(parentId);
  }

  async create(parentId: string, config: AppConfig): Promise<DriveConfigSnapshot> {
    if (!isNonEmptyString(parentId)) throw invalidResponse('Drive configuration parent is invalid');
    const normalized = validateConfig(config);
    const before = await this.listDirectChildren(parentId);
    if (before.length !== 0) {
      throw conflict('A Drive configuration appeared during setup');
    }
    const ids = await this.api.generateFileIds(1);
    if (ids.length !== 1 || !isNonEmptyString(ids[0])) {
      throw invalidResponse('Drive did not return exactly one generated file ID');
    }
    const fileId = ids[0];
    await this.api.createFile({
      fileId,
      name: DRIVE_CONFIG_NAME,
      mimeType: DRIVE_CONFIG_MIME_TYPE,
      parents: [parentId],
      properties: { ...DRIVE_CONFIG_PROPERTY },
      bytes: Array.from(new TextEncoder().encode(serializeConfigYaml(normalized))),
      supportsAllDrives: true,
    });
    const after = await this.listDirectChildren(parentId);
    if (after.length !== 1 || after[0].id !== fileId) {
      throw conflict('Drive configuration creation raced with another setup', fileId);
    }
    return this.loadByFileId(fileId);
  }

  private async update(
    file: DriveFileRecord,
    parentId: string,
    config: AppConfig,
    pendingInvoices: PendingInvoices = {}
  ): Promise<DriveConfigSnapshot> {
    requireExactFile(file, file.id);
    const yaml = serializeConfigYaml({ ...config, pendingInvoices });
    await this.api.updateFile({
      fileId: file.id,
      name: DRIVE_CONFIG_NAME,
      mimeType: DRIVE_CONFIG_MIME_TYPE,
      parents: [parentId],
      properties: { ...file.properties, ...DRIVE_CONFIG_PROPERTY },
      bytes: Array.from(new TextEncoder().encode(yaml)),
      supportsAllDrives: true,
      ifMatch: file.etag!,
    });
    const verified = await this.loadByFileId(file.id);
    if (
      businessSettings(verified.config) !== businessSettings(config) ||
      Object.entries(config.invoiceSequenceByYear).some(
        ([year, sequence]) => (verified.config.invoiceSequenceByYear[year] ?? 0) < sequence
      )
    ) {
      throw corrupt('Drive configuration write did not preserve the requested content', file.id);
    }
    return verified;
  }

  async replace(
    snapshot: DriveConfigSnapshot,
    config: AppConfig,
    pendingInvoices = snapshot.pendingInvoices
  ): Promise<DriveConfigSnapshot> {
    const file = requireExactFile(snapshot.file, snapshot.file.id);
    return this.update(file, file.parents[0], config, pendingInvoices);
  }

  async move(snapshot: DriveConfigSnapshot, parentId: string): Promise<DriveConfigSnapshot> {
    if (!isNonEmptyString(parentId)) throw invalidResponse('Drive configuration parent is invalid');
    if (
      Object.values(snapshot.pendingInvoices ?? {}).some((claim) => claim.expiresAt > Date.now())
    ) {
      throw conflict(
        'An invoice is being finalized; try moving the folder again later',
        snapshot.file.id
      );
    }
    const moved = await this.update(
      snapshot.file,
      parentId,
      snapshot.config,
      snapshot.pendingInvoices
    );
    if (moved.file.id !== snapshot.file.id || moved.file.parents[0] !== parentId) {
      throw corrupt('Drive configuration move was not verified', snapshot.file.id);
    }
    return moved;
  }
}
