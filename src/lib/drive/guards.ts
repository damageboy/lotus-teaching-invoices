import {
  DriveError,
  type DriveFileRecord,
  type LotusPdfMetadata,
  type LotusPdfProperties,
} from './types.js';

export const PDF_MIME_TYPE = 'application/pdf';
export const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
export const HASH_PATTERN = /^[0-9a-f]{64}$/;
export const LOTUS_PROPERTY_KEYS = [
  'lotusSchema',
  'lotusCalendarHash',
  'lotusStudioSlug',
  'lotusMonth',
  'lotusInvoiceNumber',
  'lotusSourceSha256',
  'lotusPdfSha256',
  'lotusOperationId',
] as const satisfies readonly (keyof LotusPdfProperties)[];

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function invalidResponse(message: string, fileId?: string): DriveError {
  return new DriveError('invalidResponse', message, false, undefined, fileId);
}

export function corrupt(message: string, fileId?: string): DriveError {
  return new DriveError('corrupt', message, false, undefined, fileId);
}

export function permission(message: string, fileId: string): DriveError {
  return new DriveError('permission', message, false, 403, fileId);
}

export function conflict(message: string, fileId?: string): DriveError {
  return new DriveError('conflict', message, false, 409, fileId);
}

export function escapeQueryString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function stringMapsEqual(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>
): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
  );
}

/** Every authoritative field except the ETag. */
export function fileAuthorityEqual(left: DriveFileRecord, right: DriveFileRecord): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.mimeType === right.mimeType &&
    stringArraysEqual(left.parents, right.parents) &&
    left.driveId === right.driveId &&
    left.ownedByMe === right.ownedByMe &&
    left.trashed === right.trashed &&
    left.version === right.version &&
    left.size === right.size &&
    left.md5Checksum === right.md5Checksum &&
    left.sha256Checksum === right.sha256Checksum &&
    stringMapsEqual(left.properties, right.properties) &&
    left.capabilities.canListChildren === right.capabilities.canListChildren &&
    left.capabilities.canAddChildren === right.capabilities.canAddChildren &&
    left.capabilities.canEdit === right.capabilities.canEdit &&
    left.capabilities.canDownload === right.capabilities.canDownload
  );
}

export function exactFileEqual(left: DriveFileRecord, right: DriveFileRecord): boolean {
  return fileAuthorityEqual(left, right) && left.etag === right.etag;
}

/** Listed records carry no ETag; compare it only when both sides have one. */
export function listedFileEqual(left: DriveFileRecord, right: DriveFileRecord): boolean {
  return (
    fileAuthorityEqual(left, right) &&
    (left.etag === null || right.etag === null || left.etag === right.etag)
  );
}

export function hasLotusMarker(properties: Readonly<Record<string, string>>): boolean {
  return LOTUS_PROPERTY_KEYS.some((key) => Object.hasOwn(properties, key));
}

/** Validate generated or explicitly imported PDF metadata; throws a corrupt DriveError. */
export function requireLotusProperties(file: DriveFileRecord): LotusPdfMetadata {
  const properties = file.properties;
  const historical = properties.lotusSchema === 'historical-1';
  const requiredKeys = historical
    ? LOTUS_PROPERTY_KEYS.filter(
        (key) => key !== 'lotusCalendarHash' && key !== 'lotusSourceSha256'
      )
    : LOTUS_PROPERTY_KEYS;
  if (!requiredKeys.every((key) => typeof properties[key] === 'string')) {
    throw corrupt('Managed invoice is missing one or more Lotus properties', file.id);
  }
  const values = properties as unknown as LotusPdfMetadata;
  if (values.lotusSchema !== '1' && values.lotusSchema !== 'historical-1') {
    throw corrupt('Managed invoice has an unsupported Lotus schema', file.id);
  }
  if (historical && ('lotusCalendarHash' in properties || 'lotusSourceSha256' in properties)) {
    throw corrupt('Historical invoice must not claim source fingerprints', file.id);
  }
  if (values.lotusSchema === '1' && !HASH_PATTERN.test(values.lotusCalendarHash)) {
    throw corrupt('Managed invoice has an invalid Calendar hash', file.id);
  }
  if (!SLUG_PATTERN.test(values.lotusStudioSlug)) {
    throw corrupt('Managed invoice has an invalid studio slug', file.id);
  }
  if (!MONTH_PATTERN.test(values.lotusMonth)) {
    throw corrupt('Managed invoice has an invalid month', file.id);
  }
  if (!isNonEmptyString(values.lotusInvoiceNumber)) {
    throw corrupt('Managed invoice has an invalid invoice number', file.id);
  }
  if (values.lotusSchema === '1' && !HASH_PATTERN.test(values.lotusSourceSha256)) {
    throw corrupt('Managed invoice has an invalid source hash', file.id);
  }
  if (!HASH_PATTERN.test(values.lotusPdfSha256)) {
    throw corrupt('Managed invoice has an invalid PDF hash', file.id);
  }
  if (!isNonEmptyString(values.lotusOperationId)) {
    throw corrupt('Managed invoice has an invalid operation ID', file.id);
  }
  return { ...values };
}
