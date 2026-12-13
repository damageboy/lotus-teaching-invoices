# tests/hooks

| File                                | Purpose                                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `configInvoiceComposition.test.tsx` | Verifies settings saves preserve counters; finalization uses current business configuration. See change: review-followup.                      |
| `useBackDismiss.test.tsx`           | Verifies overlay history/dismissal and exact native Android Back predicate against hook history. See change: review-fixes.                     |
| `useCalendarData.test.tsx`          | Tests cache-first sync and stale result suppression with typed cache mocks. See change: redundant-tests.                                       |
| `useCalendarPicker.test.tsx`        | Tests validation, selection and typed config updates for role changes. See change: redundant-tests.                                            |
| `useDriveInvoices.test.tsx`         | Verifies serialized store operations and obsolete-context suppression; fixture includes historical imports. See change: historical-pdf-import. |
| `useGoogleAuthorization.test.tsx`   | Verifies grants/prompts/dismissal; first desktop Drive grant offers optional editing unless dismissed. See change: review-fixes.               |
