# Test helpers

| File                  | Purpose                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app-harness.tsx`     | Exports `harness`, `renderApp`, `unmountApps`; stubs Calendar status via shared controller. See change: redundant-tests.                                          |
| `invoice-fixtures.ts` | Supplies invoice UI fixtures; `driveSnapshot`, `driveState` share Drive records and historical import action. See change: historical-pdf-import, redundant-tests. |
| `setup-fixtures.ts`   | Builds fresh typed `calendarController` and `driveController` mocks per render. See change: redundant-tests.                                                      |
