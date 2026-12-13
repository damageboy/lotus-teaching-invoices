# Drive tests

| File                     | Purpose                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `configFile.test.ts`     | Verifies config lookup, discovery, conditional writes, reservation validation and preservation, move conflicts. See change: review-followup, invoice-key-reservation.          |
| `invoiceCatalog.test.ts` | Verifies classification, reused-number rejection and source-independent historical checksum validation. See change: review-followup, historical-pdf-import.                    |
| `invoiceStore.test.ts`   | Tests same-key exclusion, late uploads, cleanup, config recovery and historical import integrity. See change: review-followup, historical-pdf-import, invoice-key-reservation. |
| `transport.test.ts`      | Tests Rust command shapes, nullable list and quoted exact ETags, structured `DriveError` mapping and retries. See change: redundant-tests.                                     |
