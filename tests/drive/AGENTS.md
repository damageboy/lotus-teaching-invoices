# Drive tests

| File                     | Purpose                                                                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `configFile.test.ts`     | Verifies exact config lookup, explicit discovery, conditional writes and moves; no obsolete auto-selection path. See change: review-followup.                                                   |
| `invoiceCatalog.test.ts` | Verifies classification, reused-number rejection and source-independent historical checksum validation. See change: review-followup, historical-pdf-import.                                     |
| `invoiceStore.test.ts`   | Verifies allocation/config recovery; historical imports preserve bytes/counters, reject conflicts/permission loss, verify ambiguous writes. See change: review-followup, historical-pdf-import. |
