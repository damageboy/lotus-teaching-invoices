import type { AppLayout } from '../../hooks/useCompactLayout.js';
import type { DriveInvoiceEntry } from '../../lib/drive/invoiceCatalog.js';
import type { InvoiceRow } from '../../lib/invoice/rows.js';

export interface InvoiceActionAvailability {
  enabled: boolean;
  reason: string | null;
}

export interface InvoiceDisplayRow {
  row: InvoiceRow;
  rowKey: string;
  total: number | null;
  invoiceNumber: string | null;
  driveEntry: DriveInvoiceEntry | null;
  availability: {
    status:
      | 'notFinalized'
      | 'fresh'
      | 'stale'
      | 'historical'
      | 'unmanaged'
      | 'setup'
      | 'attention'
      | 'blocked';
    statusLabel: string;
    reasons: string[];
    preview: InvoiceActionAvailability;
    finalize: InvoiceActionAvailability;
    importHistorical: InvoiceActionAvailability;
    open: InvoiceActionAvailability;
    draftEmail: InvoiceActionAvailability;
  };
}

export interface InvoiceRowHandlers {
  onPreview: (row: InvoiceRow) => void;
  onFinalize: (row: InvoiceRow) => void;
  onImport: (row: InvoiceRow) => void;
  onOpen: (row: InvoiceRow) => void;
  onDraftEmail: (row: InvoiceRow) => void;
}

interface MessagesProps {
  layout: AppLayout;
  globalMessages: readonly string[];
  attentionMessages: readonly string[];
}

export function InvoiceMessages({ layout, globalMessages, attentionMessages }: MessagesProps) {
  const padding = layout === 'mobile' ? 'p-3' : 'p-2';
  return (
    <>
      {globalMessages.map((message) => (
        <p
          key={message}
          role="alert"
          className={`rounded border border-red-200 bg-red-50 ${padding} text-sm text-red-700`}
        >
          {message}
        </p>
      ))}
      {attentionMessages.map((message) => (
        <p
          key={message}
          role="status"
          className={`rounded border border-amber-200 bg-amber-50 ${padding} text-sm text-amber-800`}
        >
          {message}
        </p>
      ))}
    </>
  );
}

function finalizeLabel(
  row: InvoiceRow,
  entry: DriveInvoiceEntry | null,
  operationKey: string | null
): string {
  if (operationKey === `finalize:${row.key.studioSlug}:${row.key.monthKey}`) return 'Finalizing…';
  if (entry !== null && operationKey === `refinalize:${entry.file.id}`) return 'Re-finalizing…';
  if (entry !== null && operationKey === `download:${entry.file.id}`) return 'Downloading…';
  return entry?.state === 'stale' ? 'Re-finalize PDF' : 'Finalize PDF';
}

interface ActionsProps extends InvoiceRowHandlers {
  layout: AppLayout;
  displayRow: InvoiceDisplayRow;
  operationKey: string | null;
  rowAction: string | null;
}

// Mobile leads with Finalize as a full-width primary action; desktop keeps a compact row.
export function InvoiceActions({
  layout,
  displayRow: { row, rowKey, driveEntry, availability },
  operationKey,
  rowAction,
  onPreview,
  onFinalize,
  onImport,
  onOpen,
  onDraftEmail,
}: ActionsProps) {
  const mobile = layout === 'mobile';
  const busy = operationKey !== null || rowAction !== null;
  const importing = driveEntry?.state === 'unmanaged';
  const actions = [
    {
      key: 'finalize',
      availability: importing ? availability.importHistorical : availability.finalize,
      onClick: importing ? onImport : onFinalize,
      label: importing
        ? operationKey === `import:${driveEntry.file.id}`
          ? 'Importing…'
          : 'Import…'
        : finalizeLabel(row, driveEntry, operationKey),
      mobileClass: 'bg-indigo-600 text-white',
      desktopClass: 'bg-indigo-50 text-indigo-700',
    },
    {
      key: 'preview',
      availability: availability.preview,
      onClick: onPreview,
      label: rowAction === `preview:${rowKey}` ? 'Generating…' : 'Preview PDF',
      mobileClass: 'border border-indigo-300 text-indigo-700',
      desktopClass: 'bg-indigo-50 text-indigo-700',
    },
    {
      key: 'open',
      availability: availability.open,
      onClick: onOpen,
      label: rowAction === `open:${rowKey}` ? 'Opening…' : 'Open PDF',
      mobileClass: 'border border-emerald-300 text-emerald-800',
      desktopClass: 'bg-emerald-50 text-emerald-700',
    },
    {
      key: 'draft',
      availability: availability.draftEmail,
      onClick: onDraftEmail,
      label: rowAction === `draft:${rowKey}` ? 'Drafting…' : 'Draft Email',
      mobileClass: 'border border-amber-300 text-amber-800',
      desktopClass: 'bg-amber-50 text-amber-700',
    },
  ];
  if (!mobile) [actions[0], actions[1]] = [actions[1], actions[0]];

  return actions.map((action) => (
    <button
      key={action.key}
      type="button"
      onClick={() => action.onClick(row)}
      disabled={!action.availability.enabled || busy}
      title={action.availability.reason ?? undefined}
      className={`rounded disabled:opacity-40 ${
        mobile
          ? `min-h-12 w-full px-4 text-sm font-semibold ${action.mobileClass}`
          : `px-3 py-1 text-xs ${action.desktopClass}`
      }`}
    >
      {action.label}
    </button>
  ));
}
