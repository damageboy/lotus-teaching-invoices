import React, { useEffect, useMemo, useState } from 'react';
import { confirm } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import type { AppLayout } from '../../hooks/useCompactLayout.js';
import type { DriveInvoicesState } from '../../hooks/useDriveInvoices.js';
import type { DriveInvoiceConflict, DriveInvoiceEntry } from '../../lib/drive/invoiceCatalog.js';
import type { AppConfig, InvoicePeriod, ParsedClass } from '../../lib/types.js';
import { createGmailDraft } from '../../lib/gmail/drafts.js';
import { generateInvoice } from '../../lib/invoice/generator.js';
import {
  buildInvoiceRows,
  type CurrentInvoiceSourceIssue,
  type InvoiceRow,
} from '../../lib/invoice/rows.js';
import { logError, logWarn } from '../../lib/logger.js';
import { generateAndOpenPdf, openPdfBytes, type OpenPdfResult } from '../../lib/pdf/generatePdf.js';
import { errorMessage, MONTH_NAMES, toLocalDateString } from '../format.js';
import {
  InvoiceActions,
  InvoiceMessages,
  type InvoiceActionAvailability,
  type InvoiceDisplayRow,
} from './InvoiceParts.js';
import { MobileInvoices } from './MobileInvoices.js';

interface InvoiceActionDependencies {
  generateAndOpenPdf: typeof generateAndOpenPdf;
  confirm: typeof confirm;
  openPdfBytes: typeof openPdfBytes;
  createGmailDraft: typeof createGmailDraft;
}

const confirmInvoice: typeof confirm =
  import.meta.env.VITE_LOTUS_E2E === '1'
    ? async () => invoke<boolean>('e2e_confirm_invoice')
    : confirm;

const DEFAULT_DEPENDENCIES: InvoiceActionDependencies = {
  generateAndOpenPdf,
  confirm: confirmInvoice,
  openPdfBytes,
  createGmailDraft,
};

interface Props {
  layout?: AppLayout;
  classes: ParsedClass[];
  config: AppConfig;
  sourceError?: string | null;
  sourceIssues?: readonly CurrentInvoiceSourceIssue[];
  drive: DriveInvoicesState;
  dependencies?: Partial<InvoiceActionDependencies>;
}

function periodForMonthKey(monthKey: string): InvoicePeriod {
  const [year, month] = monthKey.split('-');
  const lastDay = new Date(Number(year), Number(month), 0).getDate();
  return {
    from: `${year}-${month}-01`,
    to: `${year}-${month}-${String(lastDay).padStart(2, '0')}`,
  };
}

function rowKey(row: InvoiceRow): string {
  return `${row.key.studioSlug}__${row.monthKey}`;
}

function action(reason: string | null): InvoiceActionAvailability {
  return { enabled: reason === null, reason };
}

function firstReason(...reasons: Array<string | null>): string | null {
  return reasons.find((reason): reason is string => reason !== null) ?? null;
}

function conflictAppliesToRow(conflict: DriveInvoiceConflict, row: InvoiceRow): boolean {
  return (
    conflict.scope === 'invoice' &&
    conflict.key.studioSlug === row.key.studioSlug &&
    conflict.key.monthKey === row.key.monthKey
  );
}

function driveStatusReason(drive: DriveInvoicesState): string | null {
  switch (drive.status) {
    case 'ready':
      return null;
    case 'authorizationRequired':
      return drive.error?.message ?? 'Google Drive authorization is required.';
    case 'unconfigured':
    case 'confirmationRequired':
      return 'Choose a Drive folder to use finalized invoice actions.';
    case 'loading':
      return 'Google Drive invoice status is loading.';
    case 'offline':
      return drive.error?.message ?? 'Google Drive is temporarily unavailable.';
    case 'blocked':
      return drive.error?.message ?? 'Google Drive invoice state is blocked.';
  }
}

function entryReason(entries: readonly DriveInvoiceEntry[]): string | null {
  if (entries.length > 1) {
    return entries[0]?.message ?? 'Multiple Drive files map to this studio and month.';
  }
  const entry = entries[0];
  if (entry === undefined || entry.state === 'fresh') return null;
  if (entry.state === 'stale') return entry.message ?? 'Drive invoice is out of date.';
  return entry.message ?? `Drive invoice is ${entry.state}.`;
}

function availabilityFor(
  row: InvoiceRow,
  total: number | null,
  config: AppConfig,
  drive: DriveInvoicesState,
  sourceError: string | null,
  sourceIssueReason: string | null,
  globalConflictReason: string | null,
  mutationError: string | null
): InvoiceDisplayRow['availability'] {
  const studio = config.studios[row.studioName];
  const today = toLocalDateString(new Date());
  const missingCount = row.classes.filter(
    (lesson) => lesson.studentCount === 0 && lesson.date < today
  ).length;
  const contentReason = firstReason(
    sourceIssueReason,
    row.classes.length === 0 ? 'Current Calendar invoice input is unavailable.' : null,
    row.studioConfigReason,
    studio === undefined && row.studioConfigReason === null
      ? 'Studio configuration is unavailable.'
      : null,
    missingCount > 0
      ? `${missingCount} ${missingCount === 1 ? 'class is' : 'classes are'} missing a student count.`
      : null,
    total === null ? 'Invoice total is unavailable. Check studio rates and student counts.' : null
  );
  const storageReason = firstReason(driveStatusReason(drive), globalConflictReason);
  const globalReason = firstReason(sourceError, storageReason);
  const selected = row.driveEntries.length === 1 ? row.driveEntries[0] : null;
  const remoteReason = entryReason(row.driveEntries);
  const hasFresh = selected?.state === 'fresh';
  const hasStale = selected?.state === 'stale';
  const hasHistorical = selected?.state === 'historical';
  const hasUnmanaged = selected?.state === 'unmanaged';
  const hasVerified = hasFresh || hasStale || hasHistorical;
  const editReason =
    hasStale && selected !== null && !selected.file.capabilities.canEdit
      ? 'Edit access is required to re-finalize this Drive invoice.'
      : null;
  const downloadReason =
    hasVerified && selected !== null && !selected.file.capabilities.canDownload
      ? 'Download access is required to open or email this Drive invoice.'
      : null;
  const finalizeReason = firstReason(
    globalReason,
    mutationError,
    contentReason,
    editReason,
    selected !== null && !hasStale ? 'This invoice is already finalized.' : null,
    remoteReason !== null && !hasStale ? remoteReason : null
  );
  const openReason = firstReason(
    hasHistorical ? storageReason : globalReason,
    downloadReason,
    hasVerified ? null : (remoteReason ?? 'No verified finalized Drive invoice is available.')
  );
  const draftReason = firstReason(
    openReason,
    row.studioConfigReason,
    studio?.invoiceEmail ? null : 'No invoice email configured.',
    hasHistorical || config.calendarId ? null : 'Set a calendar in Settings before drafting email.'
  );
  const importReason = firstReason(
    storageReason,
    mutationError,
    hasUnmanaged ? null : 'Only an unimported PDF can be imported.',
    selected?.file.capabilities.canEdit ? null : 'Edit access is required to import this PDF.',
    selected?.file.capabilities.canDownload
      ? null
      : 'Download access is required to import this PDF.'
  );
  const preview = action(contentReason);
  const finalize = action(finalizeReason);
  const open = action(openReason);
  const draftEmail = action(draftReason);
  const reasons = (
    hasHistorical
      ? [
          openReason,
          draftReason,
          remoteReason,
          row.classCount > 0
            ? 'Figures shown use current Calendar data and rates; the imported PDF may differ.'
            : null,
        ]
      : hasUnmanaged
        ? [importReason, remoteReason]
        : [preview.reason, finalize.reason, open.reason, draftEmail.reason, remoteReason]
  ).filter(
    (reason, index, all): reason is string => reason !== null && all.indexOf(reason) === index
  );

  let status: InvoiceDisplayRow['availability']['status'];
  let statusLabel: string;
  if (hasHistorical) {
    status = 'historical';
    statusLabel = 'Historical';
  } else if (hasUnmanaged) {
    status = 'unmanaged';
    statusLabel = 'Not imported';
  } else if (contentReason !== null) {
    status = 'attention';
    statusLabel = 'Needs attention';
  } else if (hasFresh) {
    status = 'fresh';
    statusLabel = 'Finalized';
  } else if (hasStale) {
    status = 'stale';
    statusLabel = 'Out of date';
  } else if (row.driveEntries.length > 0) {
    status = 'blocked';
    statusLabel = 'Blocked';
  } else if (globalReason !== null) {
    status = 'setup';
    statusLabel = 'Needs setup';
  } else {
    status = 'notFinalized';
    statusLabel = 'Not finalized';
  }

  return {
    status,
    statusLabel,
    reasons,
    preview,
    finalize,
    importHistorical: action(importReason),
    open,
    draftEmail,
  };
}

export function InvoicesTab(props: Props) {
  const { drive } = props;
  if (
    drive.snapshot === null &&
    (drive.status === 'authorizationRequired' || drive.status === 'unconfigured')
  ) {
    return null;
  }
  return <InvoicesTabContent {...props} />;
}

function InvoicesTabContent({
  layout = 'desktop',
  classes,
  config,
  sourceError = null,
  sourceIssues = [],
  drive,
  dependencies: dependencyOverrides,
}: Props) {
  const dependencies = { ...DEFAULT_DEPENDENCIES, ...dependencyOverrides };
  const [rowAction, setRowAction] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const driveEntries = drive.snapshot?.scan.entries ?? [];
  const rows = useMemo(() => {
    const currentMonth = toLocalDateString(new Date()).slice(0, 7);
    return buildInvoiceRows(classes, driveEntries, config).filter(
      (row) => row.monthKey <= currentMonth
    );
  }, [classes, config, driveEntries]);
  const sourceIssuesByKey = useMemo(
    () =>
      new Map(
        sourceIssues.map((issue) => [
          `${issue.key.studioSlug}\u0000${issue.key.monthKey}`,
          issue.reason,
        ])
      ),
    [sourceIssues]
  );
  const scanConflicts = drive.snapshot?.scan.blockingConflicts ?? [];
  const globalConflictReason =
    scanConflicts.find((conflict) => conflict.scope === 'global')?.message ?? null;

  const displayRows = useMemo(
    () =>
      rows.map((row): InvoiceDisplayRow => {
        let total: number | null = null;
        const studio = config.studios[row.studioName];
        if (studio !== undefined) {
          try {
            total = generateInvoice(
              row.studioName,
              row.classes,
              studio,
              periodForMonthKey(row.monthKey)
            ).invoice.totalAmount;
          } catch {
            total = null;
          }
        }
        const selected = row.driveEntries.length === 1 ? row.driveEntries[0] : null;
        return {
          row,
          rowKey: rowKey(row),
          total: selected?.state === 'historical' && row.classCount === 0 ? null : total,
          invoiceNumber: selected?.invoiceNumber ?? null,
          driveEntry: selected,
          availability: availabilityFor(
            row,
            total,
            config,
            drive,
            sourceError,
            sourceIssuesByKey.get(`${row.key.studioSlug}\u0000${row.key.monthKey}`) ?? null,
            globalConflictReason,
            scanConflicts.find((conflict) => conflictAppliesToRow(conflict, row))?.message ?? null
          ),
        };
      }),
    [config, drive, globalConflictReason, rows, scanConflicts, sourceError, sourceIssuesByKey]
  );

  function setRowError(row: InvoiceRow, message: string | null): void {
    const key = rowKey(row);
    setRowErrors((current) => {
      if (message !== null) return { ...current, [key]: message };
      const { [key]: _removed, ...remaining } = current;
      return remaining;
    });
  }

  function inputFor(row: InvoiceRow) {
    const studio = config.studios[row.studioName];
    if (studio === undefined) throw new Error(`No config for studio "${row.studioName}"`);
    const invoice = generateInvoice(
      row.studioName,
      row.classes,
      studio,
      periodForMonthKey(row.monthKey)
    ).invoice;
    return { key: row.key, invoice, classes: row.classes, config };
  }

  async function runRowAction(
    row: InvoiceRow,
    actionKey: string,
    operation: () => Promise<void>
  ): Promise<void> {
    setRowAction(`${actionKey}:${rowKey(row)}`);
    setRowError(row, null);
    try {
      await operation();
    } catch (error) {
      const message = errorMessage(error);
      logError(`Drive invoice action failed for ${row.studioName}: ${message}`);
      setRowError(row, message);
    } finally {
      setRowAction(null);
    }
  }

  async function openVerified(entry: DriveInvoiceEntry): Promise<void> {
    const bytes = await drive.downloadVerified(entry);
    const opened: OpenPdfResult = await dependencies.openPdfBytes(entry.filename, bytes);
    if (opened.status === 'failed') throw new Error(opened.message);
  }

  function handlePreview(row: InvoiceRow): void {
    void runRowAction(row, 'preview', async () => {
      const { invoice } = inputFor(row);
      await dependencies.generateAndOpenPdf(invoice, config);
    });
  }

  function handleFinalize(row: InvoiceRow): void {
    void runRowAction(row, 'finalize', async () => {
      const selected = row.driveEntries.length === 1 ? row.driveEntries[0] : null;
      const stale = selected?.state === 'stale';
      const accepted = await dependencies.confirm(
        stale
          ? `Invoice ${selected.invoiceNumber ?? ''} is out of date. Re-finalize the invoice for ${row.studioName} and preserve its number?`
          : `Finalize the invoice for ${row.studioName} for ${row.label}?`,
        {
          title: stale ? 'Re-finalize invoice' : 'Finalize invoice',
          kind: 'warning',
        }
      );
      if (!accepted) return;
      const input = inputFor(row);
      const finalized = stale
        ? await drive.refinalize(input, selected)
        : await drive.finalize(input);
      await openVerified(finalized);
    });
  }

  function handleOpen(row: InvoiceRow): void {
    void runRowAction(row, 'open', async () => {
      const selected = row.driveEntries.length === 1 ? row.driveEntries[0] : null;
      if (
        selected?.state !== 'fresh' &&
        selected?.state !== 'stale' &&
        selected?.state !== 'historical'
      ) {
        throw new Error('No verified Drive invoice is available');
      }
      await openVerified(selected);
    });
  }

  function handleImport(row: InvoiceRow): void {
    void runRowAction(row, 'import', async () => {
      const selected = row.driveEntries.length === 1 ? row.driveEntries[0] : null;
      if (selected?.state !== 'unmanaged') throw new Error('No unique unimported PDF is available');
      const accepted = await dependencies.confirm(
        `Import invoice ${selected.invoiceNumber} for ${row.studioName} (${row.label}) as historical? The original PDF and invoice number will be preserved. Its freshness against Calendar and rates will remain unknown.`,
        { title: 'Import historical invoice', kind: 'info' }
      );
      if (accepted) await drive.importHistorical(selected);
    });
  }

  function handleDraftEmail(row: InvoiceRow): void {
    void runRowAction(row, 'draft', async () => {
      const selected = row.driveEntries.length === 1 ? row.driveEntries[0] : null;
      const studio = config.studios[row.studioName];
      if (
        selected?.state !== 'fresh' &&
        selected?.state !== 'stale' &&
        selected?.state !== 'historical'
      ) {
        throw new Error('No verified Drive invoice is available');
      }
      if (!studio?.invoiceEmail) throw new Error('No invoice email configured.');
      const bytes = await drive.downloadVerified(selected);
      const [year, month] = row.monthKey.split('-');
      await dependencies.createGmailDraft({
        pdfBytes: bytes,
        to: studio.invoiceEmail,
        subject: `Invoice ${selected.invoiceNumber ?? ''} - ${config.teacher.name}`,
        body: `Please find attached the invoice for ${MONTH_NAMES[Number(month) - 1]} ${year}.`,
        pdfFilename: selected.filename,
      });
    });
  }

  const scanWarnings = drive.snapshot?.scan.warnings ?? [];
  const globalConflictMessages = scanConflicts
    .filter((conflict) => conflict.scope === 'global')
    .map((conflict) => conflict.message);
  const globalMessages = [
    sourceError,
    drive.error?.message ?? null,
    ...globalConflictMessages,
  ].filter(
    (message, index, all): message is string =>
      message !== null && message.length > 0 && all.indexOf(message) === index
  );
  const attentionMessages = [
    sourceIssues.length > 0
      ? `${sourceIssues.length} ${sourceIssues.length === 1 ? 'invoice needs' : 'invoices need'} attention.`
      : null,
    scanWarnings.length > 0
      ? `${scanWarnings.length} Drive ${scanWarnings.length === 1 ? 'file needs' : 'files need'} attention. See logs for details.`
      : null,
  ].filter((message): message is string => message !== null);
  const scanMessageSignature = JSON.stringify([scanWarnings, scanConflicts]);

  useEffect(() => {
    for (const warning of scanWarnings) logWarn(`Drive invoice scan warning: ${warning}`);
    for (const conflict of scanConflicts) {
      logError(`Drive invoice scan conflict: ${conflict.message}`);
    }
  }, [scanMessageSignature]);

  const sharedMobileProps = {
    displayRows,
    driveStatus: drive.status,
    globalMessages,
    attentionMessages,
    operationKey: drive.operationKey,
    rowAction,
    rowErrors,
    onPreview: handlePreview,
    onFinalize: handleFinalize,
    onImport: handleImport,
    onOpen: handleOpen,
    onDraftEmail: handleDraftEmail,
    onRefresh: () => void drive.refresh().catch(() => undefined),
  };

  return (
    <>
      {layout === 'mobile' ? (
        <MobileInvoices {...sharedMobileProps} />
      ) : (
        <div className="p-4 flex flex-col gap-4">
          <div>
            <button
              type="button"
              onClick={() => void drive.refresh().catch(() => undefined)}
              disabled={drive.status === 'loading' || drive.operationKey !== null}
              className="rounded border border-gray-300 px-3 py-1 text-sm disabled:opacity-40"
            >
              Refresh Drive
            </button>
          </div>

          <InvoiceMessages
            layout="desktop"
            globalMessages={globalMessages}
            attentionMessages={attentionMessages}
          />

          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs uppercase text-gray-500">
                <th className="py-2 pr-4 font-medium">Studio</th>
                <th className="py-2 pr-4 font-medium">Month</th>
                <th className="py-2 pr-4 text-right font-medium">Classes</th>
                <th className="py-2 pr-4 text-right font-medium">Total (€)</th>
                <th className="py-2 font-medium">Status</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {displayRows.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-gray-400">
                    No invoices
                  </td>
                </tr>
              )}
              {displayRows.map((displayRow, index) => {
                const { row, rowKey: key, total, invoiceNumber, availability } = displayRow;
                const startsMonth =
                  index === 0 || displayRows[index - 1]?.row.monthKey !== row.monthKey;
                return (
                  <React.Fragment key={key}>
                    {startsMonth && (
                      <tr className="border-y-2 border-indigo-200 bg-indigo-50">
                        <th
                          scope="rowgroup"
                          colSpan={6}
                          className="px-3 py-2 text-left text-sm font-bold tracking-wide text-indigo-950"
                        >
                          {row.label}
                        </th>
                      </tr>
                    )}
                    <tr
                      data-invoice-status={availability.status}
                      className="border-b border-gray-100"
                    >
                      <td className="py-2 pr-4">{row.studioName}</td>
                      <td className="py-2 pr-4">{row.label}</td>
                      <td className="py-2 pr-4 text-right">
                        {availability.status === 'historical' && row.classCount === 0
                          ? '—'
                          : row.classCount}
                      </td>
                      <td className="py-2 pr-4 text-right font-mono">
                        {total === null ? '—' : `€${total.toFixed(2)}`}
                      </td>
                      <td className="py-2 pr-4">
                        <span>{availability.statusLabel}</span>
                        {invoiceNumber && <span className="ml-2 font-mono">{invoiceNumber}</span>}
                        {availability.reasons.map((reason) => (
                          <p key={reason} className="text-xs text-amber-700">
                            {reason}
                          </p>
                        ))}
                        {rowErrors[key] && (
                          <p role="alert" className="text-xs text-red-600">
                            {rowErrors[key]}
                          </p>
                        )}
                      </td>
                      <td className="py-2 text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                          <InvoiceActions
                            layout="desktop"
                            displayRow={displayRow}
                            operationKey={drive.operationKey}
                            rowAction={rowAction}
                            onPreview={handlePreview}
                            onFinalize={handleFinalize}
                            onImport={handleImport}
                            onOpen={handleOpen}
                            onDraftEmail={handleDraftEmail}
                          />
                        </div>
                      </td>
                    </tr>
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
