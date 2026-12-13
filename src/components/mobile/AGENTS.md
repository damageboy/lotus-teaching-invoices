# src/components/mobile

| File                   | Purpose                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mobile-tab-state.ts`  | Exports `initialMobileTabState`, `selectMobileTab`; state type internal. See change: ui-dedup.                                                        |
| `MobileAppShell.tsx`   | `MobileAppShell` places update notification below safe-area header, above scrollable tab. See change: android-updater.                                |
| `MobileNavigation.tsx` | Exports `APP_TABS`, derived `AppTab`, and mobile navigation; preserves platform-specific labels in shared metadata. See change: cross-platform-dedup. |
