# src/components/InvoicesTab

| File                 | Purpose                                                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.tsx`          | Exports `InvoicesTab`; builds display rows/availability; local-date today/current month; desktop table, delegates mobile to `MobileInvoices`. See change: ui-dedup.  |
| `InvoiceParts.tsx`   | Exports `InvoiceDisplayRow` types, `InvoiceMessages`, `InvoiceActions`; shared finalize label incl. `Downloading…`; layout sets order/classes. See change: ui-dedup. |
| `MobileInvoices.tsx` | Exports `MobileInvoices`; month-grouped cards using shared parts. See change: ui-dedup.                                                                              |
