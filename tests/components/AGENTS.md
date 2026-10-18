# tests/components

| File                       | Purpose                                                                                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `App-drive-setup.test.tsx` | Verifies Drive setup composition; Settings reopens dismissed Calendar editing authorization. See change: review-fixes.                                                                               |
| `App-setup.test.tsx`       | Verifies setup gates/navigation; failed staged activation surfaces retry without Calendar reselection. See change: review-fixes.                                                                     |
| `InvoicesTab.test.tsx`     | Verifies desktop/mobile historical import, original reads without Calendar inputs and preservation of available current calculations. See change: historical-pdf-import, historical-computed-values. |
