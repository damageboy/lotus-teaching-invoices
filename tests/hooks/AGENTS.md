# tests/hooks

| File                                | Purpose                                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `configInvoiceComposition.test.tsx` | Verifies settings saves preserve counters; finalization uses current business configuration. See change: review-followup.                      |
| `useBackDismiss.test.tsx`           | Verifies overlay history/dismissal and exact native Android Back predicate against hook history. See change: review-fixes.                     |
| `useDriveInvoices.test.tsx`         | Verifies serialized store operations and obsolete-context suppression; fixture includes historical imports. See change: historical-pdf-import. |
| `useGoogleAuthorization.test.tsx`   | Verifies grants/prompts/dismissal; first desktop Drive grant offers optional editing unless dismissed. See change: review-fixes.               |
