# Drive tests

| File                     | Purpose                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `configFile.test.ts`     | Verifies exact config lookup, explicit discovery, conditional writes and moves; no obsolete auto-selection path. See change: review-followup.          |
| `invoiceCatalog.test.ts` | Verifies PDF classification and global rejection of reused invoice numbers. See change: review-followup.                                               |
| `invoiceStore.test.ts`   | Verifies conditional number reservation across devices, failure gaps, stale business inputs and selected config recovery. See change: review-followup. |
