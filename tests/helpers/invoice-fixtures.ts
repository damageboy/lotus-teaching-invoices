import type { ComponentProps } from 'react';
import { vi } from 'vitest';
import type { InvoicesTab } from '../../src/components/InvoicesTab/index.js';
import type { DriveInvoicesState } from '../../src/hooks/useDriveInvoices.js';
import type { DriveInvoiceEntry } from '../../src/lib/drive/invoiceCatalog.js';
import type { DriveStoreSnapshot } from '../../src/lib/drive/invoiceStore.js';
import type { DriveFileRecord } from '../../src/lib/drive/types.js';
import type { AppConfig, ParsedClass } from '../../src/lib/types.js';

export const config: AppConfig = {
  teacher: {
    name: 'Teacher',
    address: '',
    taxNumber: '',
    bankDetails: { accountOwner: '', iban: '', bic: '' },
  },
  calendarId: 'calendar-a',
  invoiceSequenceByYear: { '2026': 11 },
  studios: {
    Yoga: {
      fullName: 'Yoga',
      address: '',
      invoiceEmail: 'studio@example.com',
      rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
    },
  },
};

export const currentClass: ParsedClass = {
  eventIdentity: { calendarId: 'calendar-a', eventId: 'event-1', etag: '"event-1"' },
  sourceSummary: 'Yoga / Flow',
  sourceDescription: '2',
  studioName: 'Yoga',
  classType: 'Flow',
  date: '2026-07-03',
  startTime: '10:00',
  endTime: '11:00',
  studentCount: 2,
};

function file(id: string, name: string, mimeType: string, parents: string[]): DriveFileRecord {
  const folder = mimeType === 'application/vnd.google-apps.folder';
  return {
    id,
    name,
    mimeType,
    parents,
    driveId: null,
    ownedByMe: true,
    trashed: false,
    version: '2',
    size: folder ? null : '4',
    md5Checksum: null,
    sha256Checksum: folder ? null : 'a'.repeat(64),
    properties: {},
    etag: '"pdf-v2"',
    capabilities: {
      canListChildren: folder,
      canAddChildren: folder,
      canEdit: true,
      canDownload: !folder,
    },
  };
}

export function entry(
  state: DriveInvoiceEntry['state'] = 'fresh',
  overrides: Partial<DriveInvoiceEntry> = {}
): DriveInvoiceEntry {
  const filename = '12-2026-yoga-2026-07.pdf';
  return {
    key: { studioSlug: 'yoga', monthKey: '2026-07' },
    file: file('pdf-yoga-2026-07', filename, 'application/pdf', ['final-folder']),
    filename,
    invoiceNumber: '12/2026',
    state,
    sourceSha256: 'b'.repeat(64),
    pdfSha256: 'a'.repeat(64),
    message: state === 'fresh' ? null : `Drive state: ${state}`,
    ...overrides,
  };
}

export function driveState(
  status: DriveInvoicesState['status'],
  overrides: Partial<DriveInvoicesState> & { entries?: DriveInvoiceEntry[] } = {}
): DriveInvoicesState {
  const snapshot: DriveStoreSnapshot = {
    config: {
      config,
      file: {
        ...file('config', 'lotus-invoices-config.yaml', 'application/yaml', ['root-folder']),
        properties: { lotusConfigSchema: '1' },
      },
    },
    stagedRoot: {
      root: { folderId: 'root-folder', driveId: null, folderName: 'Lotus Invoices' },
      rootFile: file('root-folder', 'Lotus Invoices', 'application/vnd.google-apps.folder', [
        'root',
      ]),
      finalFolder: file('final-folder', 'Final', 'application/vnd.google-apps.folder', [
        'root-folder',
      ]),
    },
    scan: {
      entries: overrides.entries ?? [],
      warnings: [],
      blockingConflicts: [],
      maxSequenceByYear: {},
    },
  };
  return {
    status,
    configSnapshot: status === 'ready' ? snapshot.config : null,
    snapshot: status === 'ready' ? snapshot : null,
    recovery: null,
    error: null,
    operationKey: null,
    refresh: vi.fn(async () => {}),
    activateRoot: vi.fn(async () => snapshot),
    resolveRoot: vi.fn(async () => ({ kind: 'activated' as const, snapshot })),
    completeNewRoot: vi.fn(async () => snapshot),
    confirmRecoveryCandidate: vi.fn(async () => snapshot),
    saveConfig: vi.fn(async (next) => ({ ...snapshot.config, config: next })),
    finalize: vi.fn(async () => entry()),
    refinalize: vi.fn(async () => entry()),
    downloadVerified: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
    ...overrides,
  };
}

export function dependencies() {
  return {
    generateAndOpenPdf: vi.fn(async () => {}),
    confirm: vi.fn(async () => true),
    openPdfBytes: vi.fn(async () => ({ status: 'opened' as const })),
    createGmailDraft: vi.fn(async () => {}),
  };
}

export function props(
  overrides: Partial<ComponentProps<typeof InvoicesTab>> = {}
): ComponentProps<typeof InvoicesTab> {
  return {
    classes: [currentClass],
    config,
    drive: driveState('ready'),
    dependencies: dependencies(),
    ...overrides,
  };
}
