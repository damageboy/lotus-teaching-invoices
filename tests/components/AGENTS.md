# tests/components

| File                                | Purpose                                                                                                                                                           |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ConnectionsSection.test.tsx`       | Tests connection controls with real controller fields. See change: redundancy-cleanup.                                                                            |
| `InvoicesTab.test.tsx`              | Tests shared desktop/mobile unconfigured contract and desktop invoice actions; reuses typed invoice fixtures and Testing Library. See change: redundancy-cleanup. |
| `MobileCalendar.test.tsx`           | Covers mobile calendar behavior and `buildMonthGrid`; uses Testing Library render/query/cleanup. See change: cross-platform-dedup, redundancy-cleanup.            |
| `MobileCalendarNavigation.test.tsx` | Covers Calendar history, forward/back, reset and responsive cleanup; uses Testing Library render/query/cleanup. See change: redundancy-cleanup.                   |
| `MobileInvoices.test.tsx`           | Keeps mobile card/action assertions; shares invoice fixtures; removes repeated two-layout unconfigured case. See change: redundancy-cleanup.                      |
| `MobileSettings.test.tsx`           | Covers mobile settings controls and shared `VersionBadge` development status. See change: cross-platform-dedup.                                                   |
| `RatesTab-calendar-picker.test.tsx` | Tests explicit picker control using real controller fields. See change: redundancy-cleanup.                                                                       |
| `RatesTab.test.ts`                  | Tests displayed Calendar name and hidden opaque identity using real controller fields. See change: redundancy-cleanup.                                            |
| `SetupWizard.test.tsx`              | Tests setup controls, recovery and busy state; uses real opening field. See change: redundancy-cleanup.                                                           |
