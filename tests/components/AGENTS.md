# tests/components

| File                          | Purpose                                                                                                                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `App-drive-setup.test.tsx`    | Tests real Drive hook, rescan recovery and Calendar edit reauthorization with per-test store spies. See change: review-fixes, redundant-tests.                                            |
| `App-setup.test.tsx`          | Tests setup gates, session dismissal and activation retry; waits for Calendar after cold startup. See change: review-fixes, release-0.11, redundant-tests.                                |
| `AppUpdates.test.tsx`         | Verifies platform/build gates, 24-hour checks, manual retry, unsaved edits, denial, cancellation and signer mismatch. See change: android-updater.                                        |
| `ConnectionsSection.test.tsx` | Tests picker actions, Drive retry and mobile choices with typed controllers. See change: redundant-tests.                                                                                 |
| `DriveFolderDialog.test.tsx`  | Tests browsing, scan preview and stale activation results with in-memory Drive records. See change: redundant-tests.                                                                      |
| `InvoicesTab.test.tsx`        | Tests both layouts: historical import, original reads, current totals, local vs global errors and status. See change: historical-pdf-import, historical-computed-values, redundant-tests. |
| `RatesTab.test.tsx`           | Tests rates editor, save states and Calendar picker with shared controllers. See change: redundant-tests.                                                                                 |
| `SetupWizard.test.tsx`        | Tests onboarding actions, recovery and dismissal with shared controllers. See change: redundant-tests.                                                                                    |
