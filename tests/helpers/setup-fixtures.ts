import { vi } from 'vitest';
import type { CalendarPickerController } from '../../src/hooks/useCalendarPicker.js';
import type { DriveFolderController } from '../../src/hooks/useDriveFolderController.js';

export function calendarController(
  overrides: Partial<CalendarPickerController> = {}
): CalendarPickerController {
  return {
    calendars: null,
    listOpen: false,
    loading: false,
    saving: false,
    error: null,
    selectedName: 'Not configured',
    connectionStatus: 'missing',
    openList: vi.fn(async () => undefined),
    select: vi.fn(async () => undefined),
    closeList: vi.fn(),
    retryValidation: vi.fn(async () => undefined),
    ...overrides,
  };
}

export function driveController(
  overrides: Partial<DriveFolderController> = {}
): DriveFolderController {
  return {
    dialogOpen: false,
    opening: false,
    error: null,
    pendingNewRoot: null,
    openDialog: vi.fn(async () => undefined),
    closeDialog: vi.fn(),
    scanCandidate: vi.fn(async () => ({
      entries: [],
      warnings: [],
      blockingConflicts: [],
      maxSequenceByYear: {},
    })),
    confirmRoot: vi.fn(async () => undefined),
    completePendingNewRoot: vi.fn(async () => undefined),
    clearPendingNewRoot: vi.fn(),
    retry: vi.fn(async () => undefined),
    ...overrides,
  };
}
