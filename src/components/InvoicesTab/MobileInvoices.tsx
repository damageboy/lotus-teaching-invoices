import type { DriveInvoicesStatus } from '../../hooks/useDriveInvoices.js';
import {
  InvoiceActions,
  InvoiceMessages,
  type InvoiceDisplayRow,
  type InvoiceRowHandlers,
} from './InvoiceParts.js';

interface Props extends InvoiceRowHandlers {
  displayRows: InvoiceDisplayRow[];
  driveStatus: DriveInvoicesStatus;
  globalMessages: readonly string[];
  attentionMessages: readonly string[];
  operationKey: string | null;
  rowAction: string | null;
  rowErrors: Readonly<Record<string, string>>;
  onRefresh: () => void;
}

function classCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'class' : 'classes'}`;
}

function groupByMonth(displayRows: InvoiceDisplayRow[]): Array<[string, InvoiceDisplayRow[]]> {
  const groups = new Map<string, InvoiceDisplayRow[]>();
  for (const displayRow of displayRows) {
    const existing = groups.get(displayRow.row.monthKey);
    if (existing) existing.push(displayRow);
    else groups.set(displayRow.row.monthKey, [displayRow]);
  }
  return [...groups.entries()];
}

function statusClasses(status: InvoiceDisplayRow['availability']['status']): string {
  if (status === 'fresh') return 'bg-emerald-50 text-emerald-700';
  if (status === 'stale' || status === 'blocked') return 'bg-red-50 text-red-700';
  return 'bg-amber-50 text-amber-800';
}

export function MobileInvoices({
  displayRows,
  driveStatus,
  globalMessages,
  attentionMessages,
  operationKey,
  rowAction,
  rowErrors,
  onPreview,
  onFinalize,
  onImport,
  onOpen,
  onDraftEmail,
  onRefresh,
}: Props) {
  const monthGroups = groupByMonth(displayRows);
  return (
    <div className="mobile-invoices p-4 flex flex-col gap-4">
      <div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={driveStatus === 'loading' || operationKey !== null}
          className="min-h-12 rounded border border-indigo-300 px-3 font-medium text-indigo-700 disabled:opacity-40"
        >
          Refresh Drive
        </button>
      </div>

      <InvoiceMessages
        layout="mobile"
        globalMessages={globalMessages}
        attentionMessages={attentionMessages}
      />

      {monthGroups.length === 0 ? (
        <p className="py-8 text-center text-gray-400">No invoices</p>
      ) : (
        monthGroups.map(([monthKey, rows]) => (
          <section
            key={monthKey}
            aria-label={`${rows[0].row.label} invoices`}
            className="overflow-hidden rounded-xl border-2 border-indigo-200 bg-indigo-50/40 shadow-sm"
          >
            <h2 className="border-b-2 border-indigo-200 bg-indigo-100 px-4 py-3 text-base font-bold text-indigo-950">
              {rows[0].row.label}
            </h2>
            <div className="flex flex-col gap-3 p-3">
              {rows.map((displayRow) => {
                const { row, rowKey, total, invoiceNumber, availability } = displayRow;
                return (
                  <article
                    key={rowKey}
                    aria-label={`${row.studioName} invoice for ${row.label}`}
                    data-invoice-status={availability.status}
                    className="rounded-xl border border-indigo-100 bg-white p-4 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="font-semibold text-gray-900">{row.studioName}</h3>
                        <p className="text-sm text-gray-500">{row.label}</p>
                      </div>
                      <span
                        className={`rounded-full px-2 py-1 text-xs font-medium ${statusClasses(availability.status)}`}
                      >
                        {availability.statusLabel}
                      </span>
                    </div>

                    <dl className="mt-4 grid grid-cols-2 gap-3 border-y border-gray-100 py-3 text-sm">
                      {invoiceNumber && (
                        <div>
                          <dt className="text-gray-500">Invoice #</dt>
                          <dd className="font-mono font-semibold text-gray-900">{invoiceNumber}</dd>
                        </div>
                      )}
                      <div>
                        <dt className="text-gray-500">Classes</dt>
                        <dd className="font-semibold text-gray-900">
                          {availability.status === 'historical' && row.classCount === 0
                            ? '—'
                            : classCountLabel(row.classCount)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-gray-500">Total</dt>
                        <dd className="font-mono font-semibold text-gray-900">
                          {total === null ? 'Unavailable' : `€${total.toFixed(2)}`}
                        </dd>
                      </div>
                    </dl>

                    <div className="mt-3 flex flex-col gap-2">
                      {availability.reasons.map((reason) => (
                        <p key={reason} className="text-sm text-amber-700">
                          {reason}
                        </p>
                      ))}
                      {rowErrors[rowKey] && (
                        <p role="alert" className="text-sm text-red-600">
                          {rowErrors[rowKey]}
                        </p>
                      )}
                      <InvoiceActions
                        layout="mobile"
                        displayRow={displayRow}
                        operationKey={operationKey}
                        rowAction={rowAction}
                        onPreview={onPreview}
                        onFinalize={onFinalize}
                        onImport={onImport}
                        onOpen={onOpen}
                        onDraftEmail={onDraftEmail}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
