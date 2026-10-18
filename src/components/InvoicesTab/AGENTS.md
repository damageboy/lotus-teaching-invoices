# src/components/InvoicesTab

| File                 | Purpose                                                                                                                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.tsx`          | Exports InvoicesTab; confirms historical imports; original reads work without Calendar inputs; retains available current totals/counts with provenance note. See change: ui-dedup, historical-pdf-import, historical-computed-values. |
| `InvoiceParts.tsx`   | Exports shared row types/actions/messages; unmanaged PDFs show Import; handles historical availability. See change: ui-dedup, historical-pdf-import.                                                                                  |
| `MobileInvoices.tsx` | Exports MobileInvoices; month cards share import action; historical rows retain available current counts. See change: ui-dedup, historical-pdf-import, historical-computed-values.                                                    |
