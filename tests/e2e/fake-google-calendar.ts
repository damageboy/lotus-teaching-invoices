import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

export interface FakeGoogleCalendar {
  baseUrl: string;
  calendarBaseUrl: string;
  driveApiBaseUrl: string;
  driveUploadBaseUrl: string;
  gmailApiBaseUrl: string;
  controlUrl: string;
  close(): Promise<void>;
}

interface CalendarListEntry {
  id: string;
  summary: string;
  accessRole: string;
}

interface FakeEvent {
  id: string;
  etag: string;
  summary?: string;
  description?: string;
  status?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  updated?: string;
  recurringEventId?: string;
  originalStartTime?: { dateTime?: string; date?: string };
  recurrence?: string[];
  e2eMaster?: boolean;
  e2eExceptions?: Array<'summary' | 'description'>;
}

interface Fixture {
  pageSize: number;
  calendarPageSize: number;
  calendarList: CalendarListEntry[];
  events: FakeEvent[];
}

interface DriveFixtureFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  driveId: string | null;
  ownedByMe: boolean;
  properties?: Record<string, string>;
  bytesUtf8?: string;
  capabilities: {
    canListChildren: boolean;
    canAddChildren: boolean;
    canEdit: boolean;
    canDownload: boolean;
  };
}

interface DriveFixture {
  pageSize: number;
  sharedDrives: Array<{ id: string; name: string }>;
  files: DriveFixtureFile[];
}

interface FakeDriveFile extends DriveFixtureFile {
  trashed: boolean;
  version: number;
  etag: string;
  bytes: Buffer;
}

interface CapturedGmailDraft {
  id: string;
  raw: string;
  rawSha256: string;
  attachmentSha256: string | null;
}

export interface FakeGoogleRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  ifMatch?: string;
  body?: unknown;
  authPresent?: boolean;
  metadata?: unknown;
  bodySha256?: string;
  responseStatus?: number;
}

interface ConfiguredError {
  method: string;
  path: string;
  status: number;
  body: unknown;
  nthMatch: number;
  matches: number;
  remaining: number;
}

interface ArmedUploadMutation {
  fileId: string;
  properties: Record<string, string>;
  bytes: Buffer | null;
}

interface CalendarPageCursor {
  kind: 'calendars';
  offset: number;
  snapshot: CalendarListEntry[];
}

interface EventPageCursor {
  kind: 'events';
  calendarId: string;
  mode: 'full' | 'incremental';
  syncToken: string | null;
  singleEvents: 'true';
  maxResults: '250';
  revision: number;
  offset: number;
  snapshot: FakeEvent[];
}

type PageCursor = CalendarPageCursor | EventPageCursor;

const ACCESS_TOKEN = 'e2e-access-token';
const DESKTOP_TOKEN = 'e2e-desktop-token';
const ANDROID_TOKEN = 'e2e-android-token';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_PDF_OR_GMAIL_BODY_BYTES = 10 * 1024 * 1024;
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

function clone<T>(value: T): T {
  return structuredClone(value);
}

function json(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  const raw = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(raw),
    ...headers,
  });
  response.end(raw);
}

function empty(response: ServerResponse, status = 204): void {
  response.writeHead(status);
  response.end();
}

function googleError(response: ServerResponse, status: number, message: string): void {
  json(response, status, {
    error: {
      code: status,
      message,
      errors: [{ reason: status === 412 ? 'conditionNotMet' : 'invalid' }],
    },
  });
}

async function readBytes(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new Error('request body too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(request: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const bytes = await readBytes(request, maxBytes);
  if (bytes.length === 0) return null;
  return JSON.parse(bytes.toString('utf8')) as unknown;
}

function hash(algorithm: 'md5' | 'sha256', bytes: Uint8Array | string): string {
  return createHash(algorithm).update(bytes).digest('hex');
}

function driveFileFromFixture(file: DriveFixtureFile): FakeDriveFile {
  const bytes = Buffer.from(file.bytesUtf8 ?? '', 'utf8');
  return {
    ...clone(file),
    properties: { ...(file.properties ?? {}) },
    trashed: false,
    version: 1,
    etag: `"${file.id}-v1"`,
    bytes,
  };
}

function publicDriveFile(file: FakeDriveFile): Record<string, unknown> {
  const checksummed = file.bytes.length > 0 && file.mimeType !== FOLDER_MIME_TYPE;
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    parents: [...file.parents],
    driveId: file.driveId,
    ownedByMe: file.ownedByMe,
    trashed: file.trashed,
    version: String(file.version),
    size: file.mimeType === FOLDER_MIME_TYPE ? null : String(file.bytes.length),
    md5Checksum: checksummed ? hash('md5', file.bytes) : null,
    sha256Checksum: checksummed ? hash('sha256', file.bytes) : null,
    properties: { ...(file.properties ?? {}) },
    capabilities: { ...file.capabilities },
  };
}

function parseMultipart(
  contentType: string | undefined,
  body: Buffer
): { metadata: Record<string, unknown>; bytes: Buffer } {
  const match = /^multipart\/related;\s*boundary=(?:"([^"]+)"|([^;\s]+))$/i.exec(contentType ?? '');
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) throw new Error('multipart/related boundary is required');
  const opening = Buffer.from(`--${boundary}\r\n`);
  const separator = Buffer.from(`\r\n--${boundary}\r\n`);
  const closing = Buffer.from(`\r\n--${boundary}--`);
  if (!body.subarray(0, opening.length).equals(opening)) {
    throw new Error('invalid multipart opening boundary');
  }
  const secondBoundary = body.indexOf(separator, opening.length);
  const closingBoundary = body.indexOf(closing, secondBoundary + separator.length);
  if (secondBoundary < 0 || closingBoundary < 0) throw new Error('invalid multipart framing');
  const metadataPart = body.subarray(opening.length, secondBoundary);
  const metadataHeaderEnd = metadataPart.indexOf(Buffer.from('\r\n\r\n'));
  const mediaPart = body.subarray(secondBoundary + separator.length, closingBoundary);
  const mediaHeaderEnd = mediaPart.indexOf(Buffer.from('\r\n\r\n'));
  if (metadataHeaderEnd < 0 || mediaHeaderEnd < 0) throw new Error('invalid multipart headers');
  if (!metadataPart.subarray(0, metadataHeaderEnd).toString().includes('application/json')) {
    throw new Error('multipart metadata must be JSON');
  }
  const metadata = JSON.parse(
    metadataPart.subarray(metadataHeaderEnd + 4).toString('utf8')
  ) as unknown;
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    throw new Error('multipart metadata must be an object');
  }
  return {
    metadata: metadata as Record<string, unknown>,
    bytes: Buffer.from(mediaPart.subarray(mediaHeaderEnd + 4)),
  };
}

function parseV2Properties(value: unknown): Record<string, string> | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) throw new Error('Drive v2 properties must be an array');
  const properties: Record<string, string> = {};
  for (const property of value) {
    if (
      typeof property !== 'object' ||
      property === null ||
      Array.isArray(property) ||
      typeof (property as Record<string, unknown>).key !== 'string' ||
      typeof (property as Record<string, unknown>).value !== 'string' ||
      (property as Record<string, unknown>).visibility !== 'PUBLIC'
    ) {
      throw new Error('invalid Drive v2 public property');
    }
    const entry = property as { key: string; value: string };
    properties[entry.key] = entry.value;
  }
  return properties;
}

function extractAttachmentSha256(raw: string): string | null {
  try {
    const mime = Buffer.from(raw, 'base64url').toString('utf8');
    const match =
      /Content-Type: application\/pdf[^]*?Content-Transfer-Encoding: base64[^]*?\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/i.exec(
        mime
      );
    if (!match) return null;
    return hash('sha256', Buffer.from(match[1]!.replace(/\s/g, ''), 'base64'));
  } catch {
    return null;
  }
}

function decodeDriveQueryValue(value: string): string {
  return value.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
}

function driveQueryString(query: string, expression: RegExp): string | null {
  const match = expression.exec(query);
  return match ? decodeDriveQueryValue(match[1]!) : null;
}

function publicEvent(event: FakeEvent): Record<string, unknown> {
  const { e2eMaster: _master, e2eExceptions: _exceptions, ...visible } = clone(event);
  return visible;
}

function exactPatch(value: unknown): value is { summary: string } | { description: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length === 1 &&
    (entries[0]?.[0] === 'summary' || entries[0]?.[0] === 'description') &&
    typeof entries[0]?.[1] === 'string'
  );
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...expected].sort().join(',');
}

export async function startFakeGoogleCalendar(fixturePath: string): Promise<FakeGoogleCalendar> {
  const original = JSON.parse(await readFile(fixturePath, 'utf8')) as Fixture;
  const originalDrive = JSON.parse(
    await readFile(
      fileURLToPath(new URL('../fixtures/e2e-google-drive.json', import.meta.url)),
      'utf8'
    )
  ) as DriveFixture;
  if (!Number.isInteger(original.pageSize) || original.pageSize < 1) {
    throw new Error('Fake Google fixture requires a positive pageSize');
  }
  if (!Number.isInteger(original.calendarPageSize) || original.calendarPageSize < 1) {
    throw new Error('Fake Google fixture requires a positive calendarPageSize');
  }
  if (!Number.isInteger(originalDrive.pageSize) || originalDrive.pageSize < 1) {
    throw new Error('Fake Google Drive fixture requires a positive pageSize');
  }

  let fixture = clone(original);
  let events = new Map(fixture.events.map((event) => [event.id, clone(event)]));
  let revision = 1;
  let etagRevision = 1;
  let requestLog: FakeGoogleRequest[] = [];
  let nextError: ConfiguredError | null = null;
  let pageCursors = new Map<string, PageCursor>();
  let changes = new Map<number, FakeEvent[]>([
    [1, fixture.events.filter((event) => !event.e2eMaster).map(clone)],
  ]);
  let driveFiles = new Map(
    originalDrive.files.map((file) => [file.id, driveFileFromFixture(file)])
  );
  let generatedId = 0;
  let capturedDrafts: CapturedGmailDraft[] = [];
  let mutateBeforeUploadPatch: ArmedUploadMutation | null = null;

  const sendConfiguredError = (method: string, path: string, response: ServerResponse): boolean => {
    if (!nextError || nextError.method !== method || nextError.path !== path) return false;
    nextError.matches += 1;
    if (nextError.matches < nextError.nthMatch || nextError.remaining < 1) return false;
    const configured = nextError;
    configured.remaining -= 1;
    if (configured.remaining === 0) nextError = null;
    json(response, configured.status, configured.body);
    return true;
  };

  const issuePageToken = (cursor: PageCursor): string => {
    let token: string;
    do token = randomBytes(24).toString('base64url');
    while (pageCursors.has(token));
    pageCursors.set(token, clone(cursor));
    return token;
  };

  const pageCursor = (token: string, kind: PageCursor['kind']): PageCursor | null => {
    const cursor = pageCursors.get(token);
    return cursor?.kind === kind ? clone(cursor) : null;
  };

  const resetState = () => {
    fixture = clone(original);
    events = new Map(fixture.events.map((event) => [event.id, clone(event)]));
    revision = 1;
    etagRevision = 1;
    requestLog = [];
    nextError = null;
    pageCursors = new Map();
    changes = new Map([[1, fixture.events.filter((event) => !event.e2eMaster).map(clone)]]);
    driveFiles = new Map(originalDrive.files.map((file) => [file.id, driveFileFromFixture(file)]));
    generatedId = 0;
    capturedDrafts = [];
    mutateBeforeUploadPatch = null;
  };

  const recordChanges = (changed: FakeEvent[]) => {
    revision += 1;
    changes.set(revision, changed.map(clone));
  };

  const nextEtag = (id: string) => `\"${id}-v${++etagRevision}\"`;

  const hasValidAuthorization = (request: IncomingMessage): boolean =>
    [ACCESS_TOKEN, DESKTOP_TOKEN, ANDROID_TOKEN].some(
      (token) => request.headers.authorization === `Bearer ${token}`
    );

  const recordRequest = (
    request: IncomingMessage,
    method: string,
    url: URL,
    details: Pick<FakeGoogleRequest, 'body' | 'metadata' | 'bodySha256'> = {}
  ): void => {
    requestLog.push({
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      ...(request.headers['if-match'] ? { ifMatch: String(request.headers['if-match']) } : {}),
      authPresent: request.headers.authorization?.startsWith('Bearer ') === true,
      ...details,
    });
  };

  const requireDriveFile = (
    fileId: string,
    supportsAllDrives: boolean,
    response: ServerResponse,
    allowTrashed = false
  ): FakeDriveFile | null => {
    const file = driveFiles.get(fileId === 'root' ? 'my-drive-root' : fileId);
    if (!file || (!allowTrashed && file.trashed)) {
      googleError(response, 404, 'Drive file not found');
      return null;
    }
    if (file.driveId !== null && !supportsAllDrives) {
      googleError(response, 400, 'Shared Drive operation requires supportsAllDrives=true');
      return null;
    }
    return file;
  };

  const writeDriveFile = (response: ServerResponse, file: FakeDriveFile, status = 200): void =>
    json(response, status, publicDriveFile(file), { ETag: file.etag });

  const nextDriveVersion = (file: FakeDriveFile): void => {
    file.version += 1;
    file.etag = `"${file.id}-v${file.version}"`;
  };

  const server = createServer(async (request, response) => {
    try {
      const method = request.method ?? '';
      const origin = `http://${request.headers.host ?? '127.0.0.1'}`;
      const url = new URL(request.url ?? '/', origin);

      if (url.pathname.startsWith('/__e2e__/')) {
        if (method === 'GET' && url.pathname === '/__e2e__/requests' && !url.search) {
          json(response, 200, requestLog);
          return;
        }
        if (method === 'POST' && url.pathname === '/__e2e__/reset' && !url.search) {
          if ((await readJson(request)) !== null) {
            googleError(response, 400, 'reset accepts no body');
            return;
          }
          resetState();
          empty(response);
          return;
        }
        if (method === 'GET' && url.pathname === '/__e2e__/state' && !url.search) {
          json(response, 200, {
            files: [...driveFiles.values()].map((file) => ({
              ...publicDriveFile(file),
              etag: file.etag,
              bodySha256: hash('sha256', file.bytes),
              bytesBase64: file.bytes.toString('base64'),
            })),
            drafts: clone(capturedDrafts),
          });
          return;
        }
        if (
          method === 'POST' &&
          url.pathname === '/__e2e__/mutate-before-upload-patch' &&
          !url.search
        ) {
          const candidate = (await readJson(request)) as Record<string, unknown> | null;
          const patch = candidate?.patch as Record<string, unknown> | undefined;
          if (
            !candidate ||
            !hasExactKeys(candidate, ['fileId', 'patch']) ||
            typeof candidate.fileId !== 'string' ||
            !driveFiles.has(candidate.fileId) ||
            !patch ||
            Object.keys(patch).some((key) => key !== 'properties' && key !== 'bytesBase64') ||
            (patch.properties !== undefined &&
              (typeof patch.properties !== 'object' ||
                patch.properties === null ||
                Array.isArray(patch.properties) ||
                Object.values(patch.properties).some((value) => typeof value !== 'string'))) ||
            (patch.bytesBase64 !== undefined && typeof patch.bytesBase64 !== 'string')
          ) {
            googleError(response, 400, 'invalid upload pre-mutation');
            return;
          }
          mutateBeforeUploadPatch = {
            fileId: candidate.fileId,
            properties: { ...((patch.properties as Record<string, string> | undefined) ?? {}) },
            bytes:
              typeof patch.bytesBase64 === 'string'
                ? Buffer.from(patch.bytesBase64, 'base64')
                : null,
          };
          empty(response);
          return;
        }
        if (method === 'POST' && url.pathname === '/__e2e__/next-error' && !url.search) {
          const candidate = await readJson(request);
          const candidateRecord = candidate as Record<string, unknown> | null;
          const candidateKeys = candidateRecord ? Object.keys(candidateRecord) : [];
          const allowedKeys = new Set(['body', 'method', 'nthMatch', 'path', 'status', 'times']);
          if (
            typeof candidate !== 'object' ||
            candidate === null ||
            Array.isArray(candidate) ||
            !['body', 'method', 'path', 'status'].every((key) => candidateKeys.includes(key)) ||
            candidateKeys.some((key) => !allowedKeys.has(key)) ||
            typeof candidateRecord?.method !== 'string' ||
            typeof candidateRecord.path !== 'string' ||
            !Number.isInteger(candidateRecord.status) ||
            (candidateRecord.nthMatch !== undefined &&
              (!Number.isInteger(candidateRecord.nthMatch) ||
                Number(candidateRecord.nthMatch) < 1)) ||
            (candidateRecord.times !== undefined &&
              (!Number.isInteger(candidateRecord.times) || Number(candidateRecord.times) < 1))
          ) {
            googleError(response, 400, 'invalid configured error');
            return;
          }
          nextError = {
            method: candidateRecord.method,
            path: candidateRecord.path,
            status: Number(candidateRecord.status),
            body: clone(candidateRecord.body),
            nthMatch: Number(candidateRecord.nthMatch ?? 1),
            matches: 0,
            remaining: Number(candidateRecord.times ?? 1),
          };
          empty(response);
          return;
        }
        if (method === 'POST' && url.pathname === '/__e2e__/mutate' && !url.search) {
          const mutation = (await readJson(request)) as Record<string, unknown> | null;
          if (!mutation || typeof mutation !== 'object' || Array.isArray(mutation)) {
            googleError(response, 400, 'invalid mutation');
            return;
          }
          if (
            mutation.type === 'driveReset' &&
            hasExactKeys(mutation, ['type', 'unconfigured']) &&
            typeof mutation.unconfigured === 'boolean'
          ) {
            driveFiles = new Map(
              originalDrive.files
                .filter(
                  (file) => !mutation.unconfigured || file.properties?.lotusConfigSchema !== '1'
                )
                .map((file) => [file.id, driveFileFromFixture(file)])
            );
            generatedId = 0;
            capturedDrafts = [];
            empty(response);
            return;
          }
          if (
            mutation.type === 'drivePatch' &&
            hasExactKeys(mutation, ['type', 'fileId', 'patch']) &&
            typeof mutation.fileId === 'string' &&
            typeof mutation.patch === 'object' &&
            mutation.patch !== null &&
            !Array.isArray(mutation.patch)
          ) {
            const file = driveFiles.get(mutation.fileId);
            if (!file) {
              googleError(response, 404, 'Drive file not found');
              return;
            }
            const patch = mutation.patch as Record<string, unknown>;
            const allowed = new Set([
              'name',
              'properties',
              'bytesBase64',
              'capabilities',
              'trashed',
            ]);
            if (Object.keys(patch).some((key) => !allowed.has(key))) {
              googleError(response, 400, 'unsupported Drive patch');
              return;
            }
            if (typeof patch.name === 'string') file.name = patch.name;
            if (
              typeof patch.properties === 'object' &&
              patch.properties !== null &&
              !Array.isArray(patch.properties)
            ) {
              file.properties = {
                ...(file.properties ?? {}),
                ...(patch.properties as Record<string, string>),
              };
            }
            if (typeof patch.bytesBase64 === 'string') {
              file.bytes = Buffer.from(patch.bytesBase64, 'base64');
            }
            if (
              typeof patch.capabilities === 'object' &&
              patch.capabilities !== null &&
              !Array.isArray(patch.capabilities)
            ) {
              file.capabilities = {
                ...file.capabilities,
                ...(patch.capabilities as Partial<FakeDriveFile['capabilities']>),
              };
            }
            if (typeof patch.trashed === 'boolean') file.trashed = patch.trashed;
            file.version += 1;
            file.etag = `"${file.id}-v${file.version}"`;
            empty(response);
            return;
          }
          if (
            mutation.type === 'driveUpsert' &&
            hasExactKeys(mutation, ['type', 'file']) &&
            typeof mutation.file === 'object' &&
            mutation.file !== null &&
            !Array.isArray(mutation.file)
          ) {
            const candidate = mutation.file as Record<string, unknown>;
            if (
              typeof candidate.id !== 'string' ||
              typeof candidate.name !== 'string' ||
              typeof candidate.mimeType !== 'string' ||
              !Array.isArray(candidate.parents) ||
              !candidate.parents.every((parent) => typeof parent === 'string') ||
              !(candidate.driveId === null || typeof candidate.driveId === 'string') ||
              typeof candidate.ownedByMe !== 'boolean' ||
              typeof candidate.bytesBase64 !== 'string'
            ) {
              googleError(response, 400, 'invalid Drive upsert');
              return;
            }
            const prior = driveFiles.get(candidate.id);
            const version = prior ? prior.version + 1 : 1;
            driveFiles.set(candidate.id, {
              id: candidate.id,
              name: candidate.name,
              mimeType: candidate.mimeType,
              parents: [...(candidate.parents as string[])],
              driveId: candidate.driveId as string | null,
              ownedByMe: candidate.ownedByMe,
              properties: { ...((candidate.properties as Record<string, string>) ?? {}) },
              capabilities: {
                canListChildren: false,
                canAddChildren: false,
                canEdit: true,
                canDownload: true,
                ...((candidate.capabilities as Partial<FakeDriveFile['capabilities']>) ?? {}),
              },
              trashed: candidate.trashed === true,
              version,
              etag: `"${candidate.id}-v${version}"`,
              bytes: Buffer.from(candidate.bytesBase64, 'base64'),
            });
            empty(response);
            return;
          }
          if (
            mutation.type === 'patch' &&
            hasExactKeys(mutation, ['type', 'eventId', 'patch']) &&
            typeof mutation.eventId === 'string' &&
            exactPatch(mutation.patch)
          ) {
            const event = events.get(mutation.eventId);
            if (!event) {
              googleError(response, 404, 'event not found');
              return;
            }
            Object.assign(event, mutation.patch);
            event.etag = nextEtag(event.id);
            event.updated = `2026-08-01T10:00:${String(revision).padStart(2, '0')}.000Z`;
            recordChanges(event.e2eMaster ? [] : [event]);
            empty(response);
            return;
          }
          googleError(response, 400, 'unsupported mutation');
          return;
        }
        googleError(response, 404, 'unexpected control endpoint');
        return;
      }

      if (
        url.pathname.startsWith('/drive/v3/') ||
        url.pathname.startsWith('/upload/drive/v3/') ||
        url.pathname.startsWith('/drive/v2/') ||
        url.pathname.startsWith('/upload/drive/v2/') ||
        url.pathname.startsWith('/gmail/v1/')
      ) {
        if (!hasValidAuthorization(request)) {
          recordRequest(request, method, url);
          googleError(response, 401, 'invalid test authorization');
          return;
        }

        if (method === 'GET' && url.pathname === '/drive/v3/drives') {
          const allowed = new Set(['fields', 'pageSize', 'pageToken']);
          if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) {
            googleError(response, 400, 'unexpected Shared Drives query');
            return;
          }
          recordRequest(request, method, url);
          if (sendConfiguredError(method, url.pathname, response)) return;
          const pageSize = Number(url.searchParams.get('pageSize') ?? originalDrive.pageSize);
          const pageToken = url.searchParams.get('pageToken');
          const offset =
            pageToken === null ? 0 : Number(/^shared-drives:(\d+)$/.exec(pageToken)?.[1]);
          if (!Number.isSafeInteger(pageSize) || pageSize < 1 || !Number.isSafeInteger(offset)) {
            googleError(response, 400, 'invalid Shared Drives pagination');
            return;
          }
          const drives = originalDrive.sharedDrives.slice(offset, offset + pageSize).map(clone);
          const nextOffset = offset + drives.length;
          json(response, 200, {
            drives,
            ...(nextOffset < originalDrive.sharedDrives.length
              ? { nextPageToken: `shared-drives:${nextOffset}` }
              : {}),
          });
          return;
        }

        if (method === 'GET' && url.pathname === '/drive/v3/files/generateIds') {
          recordRequest(request, method, url);
          const count = Number(url.searchParams.get('count'));
          if (
            !Number.isSafeInteger(count) ||
            count < 1 ||
            url.searchParams.get('space') !== 'drive'
          ) {
            googleError(response, 400, 'invalid generated ID request');
            return;
          }
          if (sendConfiguredError(method, url.pathname, response)) return;
          const ids = Array.from({ length: count }, () => `generated-${++generatedId}`);
          json(response, 200, { ids });
          return;
        }

        if (method === 'GET' && url.pathname === '/drive/v3/files') {
          recordRequest(request, method, url);
          const corpora = url.searchParams.get('corpora');
          const includeAll = url.searchParams.get('includeItemsFromAllDrives') === 'true';
          const supportsAll = url.searchParams.get('supportsAllDrives') === 'true';
          const driveId = url.searchParams.get('driveId');
          if (
            (corpora !== 'user' && corpora !== 'drive') ||
            (corpora === 'drive' && (!driveId || !includeAll || !supportsAll))
          ) {
            googleError(response, 400, 'invalid Drive file listing flags');
            return;
          }
          if (sendConfiguredError(method, url.pathname, response)) return;
          const query = url.searchParams.get('q') ?? '';
          const parentId = driveQueryString(query, /'((?:\\'|[^'])*)' in parents/);
          const name = driveQueryString(query, /name = '((?:\\'|[^'])*)'/);
          const mimeType = driveQueryString(query, /mimeType = '((?:\\'|[^'])*)'/);
          const property =
            /properties has \{ key='((?:\\'|[^'])*)' and value='((?:\\'|[^'])*)' \}/.exec(query);
          const propertyKey = property ? decodeDriveQueryValue(property[1]!) : null;
          const propertyValue = property ? decodeDriveQueryValue(property[2]!) : null;
          const trashedMatch = /(?:^| and )trashed = (true|false)(?:$| and )/.exec(query);
          const trashed = trashedMatch ? trashedMatch[1] === 'true' : null;
          if (parentId) {
            const parent = driveFiles.get(parentId);
            if (parent && !parent.capabilities.canListChildren) {
              googleError(response, 403, 'Drive parent cannot list children');
              return;
            }
          }
          const matches = [...driveFiles.values()]
            .filter((file) => {
              if (corpora === 'drive' && file.driveId !== driveId) return false;
              if (!includeAll && file.driveId !== null) return false;
              if (parentId && !file.parents.includes(parentId)) return false;
              if (name && file.name !== name) return false;
              if (mimeType && file.mimeType !== mimeType) return false;
              if (trashed !== null && file.trashed !== trashed) return false;
              if (propertyKey && file.properties?.[propertyKey] !== propertyValue) return false;
              return true;
            })
            .sort((left, right) => left.id.localeCompare(right.id));
          const requestedPageSize = Number(
            url.searchParams.get('pageSize') ?? originalDrive.pageSize
          );
          const pageSize = Math.min(requestedPageSize, originalDrive.pageSize);
          const pageToken = url.searchParams.get('pageToken');
          const offset =
            pageToken === null ? 0 : Number(/^drive-files:(\d+)$/.exec(pageToken)?.[1]);
          if (
            !Number.isSafeInteger(requestedPageSize) ||
            requestedPageSize < 1 ||
            !Number.isSafeInteger(offset)
          ) {
            googleError(response, 400, 'invalid Drive files pagination');
            return;
          }
          const files = matches.slice(offset, offset + pageSize).map(publicDriveFile);
          const nextOffset = offset + files.length;
          json(response, 200, {
            files,
            ...(nextOffset < matches.length ? { nextPageToken: `drive-files:${nextOffset}` } : {}),
          });
          return;
        }

        if (method === 'POST' && url.pathname === '/drive/v3/files') {
          const bodyBytes = await readBytes(request);
          const body = JSON.parse(bodyBytes.toString('utf8')) as Record<string, unknown>;
          recordRequest(request, method, url, {
            metadata: clone(body),
            bodySha256: hash('sha256', bodyBytes),
          });
          if (url.searchParams.get('supportsAllDrives') !== 'true') {
            googleError(response, 400, 'create folder requires supportsAllDrives=true');
            return;
          }
          if (sendConfiguredError(method, url.pathname, response)) return;
          const parents = body.parents;
          if (
            body.mimeType !== FOLDER_MIME_TYPE ||
            typeof body.name !== 'string' ||
            !Array.isArray(parents) ||
            parents.length !== 1 ||
            typeof parents[0] !== 'string'
          ) {
            googleError(response, 400, 'invalid Drive folder metadata');
            return;
          }
          const parent = driveFiles.get(parents[0] === 'root' ? 'my-drive-root' : parents[0]);
          if (!parent || !parent.capabilities.canAddChildren) {
            googleError(response, 403, 'Drive parent cannot add children');
            return;
          }
          const id = `generated-${++generatedId}`;
          const file: FakeDriveFile = {
            id,
            name: body.name,
            mimeType: FOLDER_MIME_TYPE,
            parents: [parent.id],
            driveId: parent.driveId,
            ownedByMe: parent.driveId === null,
            properties: { ...((body.properties as Record<string, string>) ?? {}) },
            capabilities: {
              canListChildren: true,
              canAddChildren: true,
              canEdit: true,
              canDownload: false,
            },
            trashed: false,
            version: 1,
            etag: `"${id}-v1"`,
            bytes: Buffer.alloc(0),
          };
          driveFiles.set(id, file);
          writeDriveFile(response, file);
          return;
        }

        const exactFileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
        if (exactFileMatch && method === 'GET') {
          recordRequest(request, method, url);
          const fileId = decodeURIComponent(exactFileMatch[1]!);
          if (sendConfiguredError(method, url.pathname, response)) return;
          const file = requireDriveFile(
            fileId,
            url.searchParams.get('supportsAllDrives') === 'true',
            response,
            true
          );
          if (!file) return;
          if (url.searchParams.get('alt') === 'media') {
            if (!file.capabilities.canDownload) {
              googleError(response, 403, 'Drive file cannot be downloaded');
              return;
            }
            response.writeHead(200, {
              'Content-Type': file.mimeType,
              'Content-Length': file.bytes.length,
              ETag: file.etag,
            });
            response.end(file.bytes);
          } else {
            writeDriveFile(response, file);
          }
          return;
        }

        const exactV2FileMatch = /^\/drive\/v2\/files\/([^/]+)$/.exec(url.pathname);
        if (exactV2FileMatch && method === 'GET') {
          recordRequest(request, method, url);
          const fileId = decodeURIComponent(exactV2FileMatch[1]!);
          if (sendConfiguredError(method, url.pathname, response)) return;
          const file = requireDriveFile(
            fileId,
            url.searchParams.get('supportsAllDrives') === 'true',
            response,
            true
          );
          if (!file) return;
          if (url.searchParams.get('fields') !== 'etag') {
            googleError(response, 400, 'Drive v2 ETag lookup requires fields=etag');
            return;
          }
          json(response, 200, { etag: file.etag });
          return;
        }

        if (exactV2FileMatch && method === 'PATCH') {
          const bodyBytes = await readBytes(request);
          const body = JSON.parse(bodyBytes.toString('utf8')) as Record<string, unknown>;
          recordRequest(request, method, url, {
            metadata: clone(body),
            bodySha256: hash('sha256', bodyBytes),
          });
          const fileId = decodeURIComponent(exactV2FileMatch[1]!);
          const file = requireDriveFile(
            fileId,
            url.searchParams.get('supportsAllDrives') === 'true',
            response
          );
          if (!file) return;
          if (!file.capabilities.canEdit) {
            googleError(response, 403, 'Drive file cannot be edited');
            return;
          }
          if (request.headers['if-match'] !== file.etag) {
            const logged = requestLog.at(-1);
            if (logged?.method === method && logged.path === url.pathname) {
              logged.responseStatus = 412;
            }
            googleError(response, 412, 'Drive ETag conflict');
            return;
          }
          if (sendConfiguredError(method, url.pathname, response)) return;
          if (typeof body.title === 'string') file.name = body.title;
          const properties = parseV2Properties(body.properties);
          if (properties) file.properties = { ...(file.properties ?? {}), ...properties };
          const addParent = url.searchParams.get('addParents');
          const removeParent = url.searchParams.get('removeParents');
          if (addParent) file.parents = [...new Set([...file.parents, addParent])];
          if (removeParent) file.parents = file.parents.filter((parent) => parent !== removeParent);
          nextDriveVersion(file);
          json(response, 200, { etag: file.etag });
          return;
        }

        if (method === 'POST' && url.pathname === '/upload/drive/v3/files') {
          const bodyBytes = await readBytes(request, MAX_PDF_OR_GMAIL_BODY_BYTES);
          const parsed = parseMultipart(
            typeof request.headers['content-type'] === 'string'
              ? request.headers['content-type']
              : undefined,
            bodyBytes
          );
          const isPdfUpload = parsed.metadata.mimeType === 'application/pdf';
          if (!isPdfUpload && bodyBytes.length > MAX_BODY_BYTES) {
            googleError(response, 413, 'non-PDF multipart body exceeds fake service limit');
            return;
          }
          recordRequest(request, method, url, {
            metadata: clone(parsed.metadata),
            bodySha256: hash('sha256', parsed.bytes),
          });
          if (
            url.searchParams.get('uploadType') !== 'multipart' ||
            url.searchParams.get('supportsAllDrives') !== 'true'
          ) {
            googleError(response, 400, 'invalid Drive multipart flags');
            return;
          }
          if (sendConfiguredError(method, url.pathname, response)) return;
          const metadata = parsed.metadata;
          if (
            typeof metadata.id !== 'string' ||
            typeof metadata.name !== 'string' ||
            typeof metadata.mimeType !== 'string' ||
            !Array.isArray(metadata.parents) ||
            metadata.parents.length !== 1 ||
            typeof metadata.parents[0] !== 'string' ||
            driveFiles.has(metadata.id)
          ) {
            googleError(response, 400, 'invalid Drive create multipart metadata');
            return;
          }
          const parent = driveFiles.get(
            metadata.parents[0] === 'root' ? 'my-drive-root' : metadata.parents[0]
          );
          if (!parent) {
            googleError(response, 404, 'Drive parent not found');
            return;
          }
          if (!parent.capabilities.canAddChildren) {
            googleError(response, 403, 'Drive parent cannot add children');
            return;
          }
          const file: FakeDriveFile = {
            id: metadata.id,
            name: metadata.name,
            mimeType: metadata.mimeType,
            parents: [parent.id],
            driveId: parent.driveId,
            ownedByMe: parent.driveId === null,
            properties: { ...((metadata.properties as Record<string, string>) ?? {}) },
            capabilities: {
              canListChildren: false,
              canAddChildren: false,
              canEdit: true,
              canDownload: true,
            },
            trashed: false,
            version: 1,
            etag: `"${metadata.id}-v1"`,
            bytes: parsed.bytes,
          };
          driveFiles.set(file.id, file);
          writeDriveFile(response, file);
          return;
        }

        const v2UploadMatch = /^\/upload\/drive\/v2\/files\/([^/]+)$/.exec(url.pathname);
        if (v2UploadMatch && method === 'PUT') {
          const bodyBytes = await readBytes(request, MAX_PDF_OR_GMAIL_BODY_BYTES);
          const parsed = parseMultipart(
            typeof request.headers['content-type'] === 'string'
              ? request.headers['content-type']
              : undefined,
            bodyBytes
          );
          const isPdfUpload = parsed.metadata.mimeType === 'application/pdf';
          if (!isPdfUpload && bodyBytes.length > MAX_BODY_BYTES) {
            googleError(response, 413, 'non-PDF multipart body exceeds fake service limit');
            return;
          }
          recordRequest(request, method, url, {
            metadata: clone(parsed.metadata),
            bodySha256: hash('sha256', parsed.bytes),
          });
          if (
            url.searchParams.get('uploadType') !== 'multipart' ||
            url.searchParams.get('supportsAllDrives') !== 'true' ||
            url.searchParams.get('fields') !== 'etag'
          ) {
            googleError(response, 400, 'invalid Drive v2 multipart flags');
            return;
          }
          const fileId = decodeURIComponent(v2UploadMatch[1]!);
          const file = requireDriveFile(fileId, true, response);
          if (!file) return;
          if (mutateBeforeUploadPatch?.fileId === fileId) {
            const external = mutateBeforeUploadPatch;
            mutateBeforeUploadPatch = null;
            file.properties = { ...(file.properties ?? {}), ...external.properties };
            if (external.bytes !== null) file.bytes = external.bytes;
            nextDriveVersion(file);
          }
          if (!file.capabilities.canEdit) {
            googleError(response, 403, 'Drive file cannot be edited');
            return;
          }
          if (request.headers['if-match'] !== file.etag) {
            const logged = requestLog.at(-1);
            if (logged?.method === method && logged.path === url.pathname) {
              logged.responseStatus = 412;
            }
            googleError(response, 412, 'Drive ETag conflict');
            return;
          }
          if (sendConfiguredError(method, url.pathname, response)) return;
          if (typeof parsed.metadata.title === 'string') file.name = parsed.metadata.title;
          if (typeof parsed.metadata.mimeType === 'string') {
            file.mimeType = parsed.metadata.mimeType;
          }
          const properties = parseV2Properties(parsed.metadata.properties);
          if (properties) file.properties = { ...(file.properties ?? {}), ...properties };
          const addParent = url.searchParams.get('addParents');
          const removeParent = url.searchParams.get('removeParents');
          if (addParent) file.parents = [...new Set([...file.parents, addParent])];
          if (removeParent) file.parents = file.parents.filter((parent) => parent !== removeParent);
          file.bytes = parsed.bytes;
          nextDriveVersion(file);
          json(response, 200, { etag: file.etag });
          return;
        }

        if (method === 'POST' && url.pathname === '/gmail/v1/users/me/drafts') {
          const bodyBytes = await readBytes(request, MAX_PDF_OR_GMAIL_BODY_BYTES);
          const body = JSON.parse(bodyBytes.toString('utf8')) as {
            message?: { raw?: unknown };
          };
          recordRequest(request, method, url, { bodySha256: hash('sha256', bodyBytes) });
          if (sendConfiguredError(method, url.pathname, response)) return;
          const raw = body.message?.raw;
          if (typeof raw !== 'string' || raw.length === 0) {
            googleError(response, 400, 'Gmail draft raw message is required');
            return;
          }
          const draft: CapturedGmailDraft = {
            id: `draft-${capturedDrafts.length + 1}`,
            raw,
            rawSha256: hash('sha256', raw),
            attachmentSha256: extractAttachmentSha256(raw),
          };
          capturedDrafts.push(draft);
          json(response, 200, { id: draft.id, message: { id: `message-${draft.id}` } });
          return;
        }

        recordRequest(request, method, url);
        googleError(response, 404, 'unexpected fake Google Drive or Gmail endpoint');
        return;
      }

      const body = method === 'PATCH' ? await readJson(request) : undefined;
      const logged: FakeGoogleRequest = {
        method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        ...(request.headers['if-match'] ? { ifMatch: String(request.headers['if-match']) } : {}),
        ...(body === undefined ? {} : { body }),
      };
      requestLog.push({
        ...logged,
        authPresent: request.headers.authorization?.startsWith('Bearer ') === true,
      });

      if (!hasValidAuthorization(request)) {
        googleError(response, 401, 'invalid test authorization');
        return;
      }

      if (method === 'GET' && url.pathname === '/calendar/v3/users/me/calendarList') {
        const queryKeys = [...url.searchParams.keys()];
        if (
          new Set(queryKeys).size !== queryKeys.length ||
          queryKeys.some((key) => key !== 'pageToken')
        ) {
          googleError(response, 400, 'unexpected CalendarList query');
          return;
        }
        const pageToken = url.searchParams.get('pageToken');
        const cursor = pageToken === null ? null : pageCursor(pageToken, 'calendars');
        if (pageToken !== null && (!cursor || cursor.kind !== 'calendars')) {
          googleError(response, 400, 'invalid CalendarList page token');
          return;
        }
        const snapshot =
          cursor?.kind === 'calendars' ? cursor.snapshot : clone(fixture.calendarList);
        const start = cursor?.kind === 'calendars' ? cursor.offset : 0;
        if (start >= snapshot.length) {
          googleError(response, 400, 'invalid CalendarList page token');
          return;
        }
        if (sendConfiguredError(method, url.pathname, response)) return;
        if (pageToken !== null) pageCursors.delete(pageToken);
        const items = snapshot.slice(start, start + fixture.calendarPageSize);
        const nextStart = start + fixture.calendarPageSize;
        json(response, 200, {
          items,
          ...(nextStart < snapshot.length
            ? {
                nextPageToken: issuePageToken({
                  kind: 'calendars',
                  offset: nextStart,
                  snapshot,
                }),
              }
            : {}),
        });
        return;
      }

      const match = url.pathname.match(
        /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/
      );
      if (!match) {
        googleError(response, 404, 'unexpected Google Calendar endpoint');
        return;
      }
      const calendarId = decodeURIComponent(match[1]!);
      const eventId = match[2] ? decodeURIComponent(match[2]) : null;
      if (calendarId !== 'teaching@example.test') {
        googleError(response, 404, 'calendar not found');
        return;
      }

      if (method === 'GET' && eventId !== null) {
        if (url.search) {
          googleError(response, 400, 'event GET accepts no query');
          return;
        }
        const event = events.get(eventId);
        if (!event) {
          googleError(response, 404, 'event not found');
          return;
        }
        if (sendConfiguredError(method, url.pathname, response)) return;
        json(response, 200, publicEvent(event));
        return;
      }

      if (method === 'PATCH' && eventId !== null) {
        if (url.search || !exactPatch(body)) {
          googleError(response, 400, 'PATCH must contain exactly summary or description');
          return;
        }
        const event = events.get(eventId);
        if (!event) {
          googleError(response, 404, 'event not found');
          return;
        }
        if (request.headers['if-match'] !== event.etag) {
          googleError(response, 412, 'etag conflict');
          return;
        }
        if (sendConfiguredError(method, url.pathname, response)) return;
        const [field, value] = Object.entries(body)[0]! as ['summary' | 'description', string];
        event[field] = value;
        event.etag = nextEtag(event.id);
        const changed: FakeEvent[] = [];
        if (event.e2eMaster) {
          for (const instance of events.values()) {
            if (
              instance.recurringEventId === event.id &&
              !instance.e2eExceptions?.includes(field)
            ) {
              instance[field] = value;
              instance.etag = nextEtag(instance.id);
              changed.push(instance);
            }
          }
        } else {
          event.e2eExceptions = [...new Set([...(event.e2eExceptions ?? []), field])];
          changed.push(event);
        }
        recordChanges(changed);
        json(response, 200, publicEvent(event));
        return;
      }

      if (method === 'GET' && eventId === null) {
        const allowed = new Set(['singleEvents', 'maxResults', 'syncToken', 'pageToken']);
        const queryKeys = [...url.searchParams.keys()];
        if (
          new Set(queryKeys).size !== queryKeys.length ||
          queryKeys.some((key) => !allowed.has(key)) ||
          url.searchParams.get('singleEvents') !== 'true' ||
          url.searchParams.get('maxResults') !== '250'
        ) {
          googleError(response, 400, 'unexpected expanded-events query');
          return;
        }
        const requestedSyncToken = url.searchParams.get('syncToken');
        const pageToken = url.searchParams.get('pageToken');
        let cursor: EventPageCursor;
        if (pageToken !== null) {
          const stored = pageCursor(pageToken, 'events');
          if (
            !stored ||
            stored.kind !== 'events' ||
            stored.calendarId !== calendarId ||
            stored.singleEvents !== url.searchParams.get('singleEvents') ||
            stored.maxResults !== url.searchParams.get('maxResults') ||
            stored.syncToken !== requestedSyncToken
          ) {
            googleError(response, 400, 'event page token does not match its originating query');
            return;
          }
          cursor = stored;
        } else {
          const snapshotRevision = revision;
          let selected: FakeEvent[];
          if (requestedSyncToken === null) {
            selected = [...events.values()].filter(
              (event) => !event.e2eMaster && event.status !== 'cancelled'
            );
          } else {
            const tokenMatch = requestedSyncToken.match(/^sync-(\d+)$/);
            const tokenRevision = tokenMatch ? Number(tokenMatch[1]) : Number.NaN;
            if (
              !Number.isSafeInteger(tokenRevision) ||
              tokenRevision < 0 ||
              tokenRevision > snapshotRevision
            ) {
              googleError(response, 410, 'sync token expired');
              return;
            }
            const latest = new Map<string, FakeEvent>();
            for (const [changedAt, changedEvents] of changes) {
              if (changedAt <= tokenRevision || changedAt > snapshotRevision) continue;
              for (const changed of changedEvents) latest.set(changed.id, clone(changed));
            }
            selected = [...latest.values()];
          }
          cursor = {
            kind: 'events',
            calendarId,
            mode: requestedSyncToken === null ? 'full' : 'incremental',
            syncToken: requestedSyncToken,
            singleEvents: 'true',
            maxResults: '250',
            revision: snapshotRevision,
            offset: 0,
            snapshot: clone(selected),
          };
        }
        const { snapshot: selected, offset: start } = cursor;
        if (start > 0 && start >= selected.length) {
          googleError(response, 400, 'invalid event page token');
          return;
        }
        if (sendConfiguredError(method, url.pathname, response)) return;
        if (pageToken !== null) pageCursors.delete(pageToken);
        const items = selected.slice(start, start + fixture.pageSize).map(publicEvent);
        const nextStart = start + fixture.pageSize;
        json(response, 200, {
          items,
          ...(nextStart < selected.length
            ? { nextPageToken: issuePageToken({ ...cursor, offset: nextStart }) }
            : { nextSyncToken: `sync-${cursor.revision}` }),
        });
        return;
      }

      googleError(response, 404, 'unexpected method or endpoint');
    } catch (error) {
      googleError(response, 400, error instanceof Error ? error.message : 'invalid request');
    }
  });

  const sockets = new Set<Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fake server did not bind TCP');
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl: `${origin}/calendar/v3`,
    calendarBaseUrl: `${origin}/calendar/v3`,
    driveApiBaseUrl: `${origin}/drive/v3`,
    driveUploadBaseUrl: `${origin}/upload/drive/v3`,
    gmailApiBaseUrl: `${origin}/gmail/v1`,
    controlUrl: `${origin}/__e2e__`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Timed out closing fake Google server')),
          5_000
        );
        server.close((error) => {
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections?.();
        for (const socket of sockets) socket.destroy();
      });
    },
  };
}
