# src/components/setup

| File                     | Purpose                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ConnectionsSection.tsx` | Exports `ConnectionsSection`; Calendar/Drive pickers and retries; configured Calendar exposes optional editing authorization. See change: review-fixes.                                                               |
| `DriveFolderDialog.tsx`  | Exports `DriveFolderDialog`; Back via `useBackDismiss` (mobile only), focus via `useFocusTrap`; `SCAN_SUMMARY` drives count list; `showLocations` resets browse state. See change: ui-dedup.                          |
| `SetupWizard.tsx`        | Exports `SetupWizard`; Drive busy from controller opening and Drive loading; Back/focus via shared hooks; calendar list owns nested Back entry; rates tab label per layout. See change: redundancy-cleanup, ui-dedup. |
