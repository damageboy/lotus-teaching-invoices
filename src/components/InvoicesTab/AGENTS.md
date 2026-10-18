# src/components/InvoicesTab

| File                 | Purpose                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.tsx`          | Exports InvoicesTab; confirms historical imports; keeps original reads independent of Calendar input; hides unverified historical totals/counts. See change: ui-dedup, historical-pdf-import. |
| `InvoiceParts.tsx`   | Exports shared row types/actions/messages; unmanaged PDFs show Import; handles historical availability. See change: ui-dedup, historical-pdf-import.                                          |
| `MobileInvoices.tsx` | Exports MobileInvoices; month cards share import action; historical counts stay unknown. See change: ui-dedup, historical-pdf-import.                                                         |
