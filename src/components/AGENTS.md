# src/components

| File                           | Purpose                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AppUpdates.tsx`               | `useAppUpdates` selects by platform; official Android checks daily or manually; desktop keeps `UpdateNotification`. See change: android-updater.                |
| `CalendarPermissionPrompt.tsx` | Exports `CalendarPermissionPrompt`; focus/Escape via `useFocusTrap`; refocuses Close while authorizing. See change: ui-dedup.                                   |
| `format.ts`                    | Exports `MONTH_NAMES`, `localDateString`, `toLocalDateString` (local, not UTC), `formatEuro`, `errorMessage`; single component-side copy. See change: ui-dedup. |
| `VersionBadge.tsx`             | Exports `VersionBadge`; renders shared official/dev/dirty build identity. See change: cross-platform-dedup.                                                     |
