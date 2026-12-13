import type { ComponentProps } from 'react';
import { vi } from 'vitest';
import type { InvoicesTab } from '../../src/components/InvoicesTab/index.js';
import type { DriveInvoicesState } from '../../src/hooks/useDriveInvoices.js';
import type { DriveInvoiceEntry } from '../../src/lib/drive/invoiceCatalog.js';
import type { DriveStoreSnapshot } from '../../src/lib/drive/invoiceStore.js';
import type { AppConfig, ParsedClass } from '../../src/lib/types.js';
import { memoryFile, memoryFolder } from '../drive/memoryDriveApi.js';
import { appConfig, studio } from './config-fixtures.js';

export const config: AppConfig = appConfig({
  invoiceSequenceByYear: { '2026': 11 },
  studios: {
    Yoga: studio({ fullName: 'Yoga', invoiceEmail: 'studio@example.com' }),
  },
});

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

export function entry(
  state: DriveInvoiceEntry['state'] = 'fresh',
  overrides: Partial<DriveInvoiceEntry> = {}
): DriveInvoiceEntry {
  const filename = '12-2026-yoga-2026-07.pdf';
  return {
    key: { studioSlug: 'yoga', monthKey: '2026-07' },
    file: memoryFile({
      id: 'pdf-yoga-2026-07',
      name: filename,
      parents: ['final-folder'],
      size: '4',
      sha256Checksum: 'a'.repeat(64),
    }),
    filename,
    invoiceNumber: '12/2026',
    state,
    sourceSha256: 'b'.repeat(64),
    pdfSha256: 'a'.repeat(64),
    message: state === 'fresh' ? null : `Drive state: ${state}`,
    ...overrides,
  };
}

export function driveSnapshot(entries: DriveInvoiceEntry[] = []): DriveStoreSnapshot {
  return {
    config: {
      config,
      file: memoryFile({
        id: 'config',
        name: 'lotus-invoices-config.yaml',
        mimeType: 'application/yaml',
        parents: ['root-folder'],
        properties: { lotusConfigSchema: '1' },
      }),
    },
    stagedRoot: {
      root: { folderId: 'root-folder', driveId: null, folderName: 'Lotus Invoices' },
      rootFile: memoryFolder('root-folder', 'Lotus Invoices', ['root']),
      finalFolder: memoryFolder('final-folder', 'Final', ['root-folder']),
    },
    scan: {
      entries,
      warnings: [],
      blockingConflicts: [],
      maxSequenceByYear: {},
    },
  };
}

export function driveState(
  status: DriveInvoicesState['status'],
  { entries, ...overrides }: Partial<DriveInvoicesState> & { entries?: DriveInvoiceEntry[] } = {}
): DriveInvoicesState {
  const snapshot = overrides.snapshot ?? driveSnapshot(entries);
  return {
    status,
    configSnapshot: status === 'ready' ? snapshot.config : null,
    snapshot: status === 'ready' ? snapshot : null,
    recovery: null,
    error: null,
    operationKey: null,
    refresh: vi.fn(async () => {}),
    sources: [],
    setSources: vi.fn(),
    resolveRoot: vi.fn(async () => ({ kind: 'activated' as const, snapshot })),
    completeNewRoot: vi.fn(async () => snapshot),
    confirmRecoveryCandidate: vi.fn(async () => snapshot),
    saveConfig: vi.fn(async (next) => ({ ...snapshot.config, config: next })),
    finalize: vi.fn(async () => entry()),
    refinalize: vi.fn(async () => entry()),
    importHistorical: vi.fn(async () => entry('historical')),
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
