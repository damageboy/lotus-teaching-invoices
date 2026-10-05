# src/components/CalendarTab

| File                             | Purpose                                                                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `calendar-model.ts`              | Exports `WEEKDAYS`, `buildMonthGrid`, `selectedDateForMonth`, `initialMobileDate`; renamed from `mobile-calendar.ts`; month names live in `../format.ts`. See change: cross-platform-dedup, ui-dedup. |
| `CalendarGrid.tsx`               | Exports desktop `CalendarGrid`; consumes shared `buildMonthGrid` model and preserves chronological lesson rendering. See change: cross-platform-dedup.                                                |
| `EventDetailsCard.tsx`           | Exports `EventDetailsCard`; sheet focuses once on mount, not per `onClose` identity. See change: ui-dedup.                                                                                            |
| `index.tsx`                      | Exports `CalendarTab`; owns shared month selection/stats and switches desktop/mobile presenters. See change: cross-platform-dedup.                                                                    |
| `MobileCalendar.tsx`             | Exports mobile calendar presenter; consumes shared month names and month-grid children. See change: cross-platform-dedup.                                                                             |
| `MobileMonthGrid.tsx`            | Exports touch calendar grid; incomplete marker and label only for past days. See change: cross-platform-dedup, ui-dedup.                                                                              |
| `ModalDialog.tsx`                | Exports `ModalDialog`; focus trap/Escape/return focus via `useFocusTrap` (mount-only, inline `onClose` safe). See change: ui-dedup.                                                                   |
| `useMobileCalendarNavigation.ts` | Exports `useMobileCalendarNavigation`; month → agenda → details; one `useBackDismiss` per level above month. See change: ui-dedup.                                                                    |
