import { useCallback, useEffect, useRef, useState } from 'react';
import { listCalendars } from '../lib/calendar/calendar-api.js';
import {
  applySeriesStudioEdit as applySeriesStudioEditCommand,
  applyOccurrenceValueEdit as applyOccurrenceValueEditCommand,
  applyOccurrenceStudioEdit as applyOccurrenceStudioEditCommand,
  preflightOccurrenceValueEdit as preflightOccurrenceValueEditCommand,
  preflightOccurrenceStudioEdit as preflightOccurrenceStudioEditCommand,
  preflightSeriesStudioEdit as preflightSeriesStudioEditCommand,
  type OccurrenceValueEditOperation,
  type OccurrenceValueEditPreflight,
  type SeriesStudioEditPreflight,
} from '../lib/calendar/calendar-update.js';
import type { CalendarAccessRole, ParsedClass } from '../lib/types.js';

export type CalendarEditingStatus =
  | 'checking'
  | 'scopeMissing'
  | 'roleStale'
  | 'calendarReadOnly'
  | 'enabled'
  | 'retryable';

export interface CalendarEditingOptions {
  calendarId?: string;
  persistedAccessRole?: CalendarAccessRole;
  hasCalendarWrite: boolean;
  authorizationLoading: boolean;
  loadCalendars?: typeof listCalendars;
  preflightOccurrenceStudioEdit?: typeof preflightOccurrenceStudioEditCommand;
  applyOccurrenceStudioEdit?: typeof applyOccurrenceStudioEditCommand;
  preflightOccurrenceValueEdit?: typeof preflightOccurrenceValueEditCommand;
  applyOccurrenceValueEdit?: typeof applyOccurrenceValueEditCommand;
  preflightSeriesStudioEdit?: typeof preflightSeriesStudioEditCommand;
  applySeriesStudioEdit?: typeof applySeriesStudioEditCommand;
  reloadCache?: () => Promise<void>;
}

interface RoleSnapshot {
  calendarId?: string;
  accessRole?: string;
  roleFresh: boolean;
  capabilityLost: boolean;
  error: string | null;
  refreshing: boolean;
}

export interface CalendarEditingState {
  status: CalendarEditingStatus;
  canEdit: boolean;
  accessRole?: string;
  roleFresh: boolean;
  refreshing: boolean;
  error: string | null;
  saving: boolean;
  saveError: string | null;
  refresh: () => Promise<void>;
  reassignOccurrenceStudio: (lesson: ParsedClass, studioName: string) => Promise<void>;
  prepareOccurrenceValueEdit: (
    lesson: ParsedClass,
    operation: OccurrenceValueEditOperation
  ) => Promise<OccurrenceValueEditPreflight>;
  saveOccurrenceValueEdit: (
    preflight: OccurrenceValueEditPreflight,
    confirmUnsupportedReplacement: boolean
  ) => Promise<void>;
  prepareSeriesStudioEdit: (
    lesson: ParsedClass,
    studioName: string
  ) => Promise<SeriesStudioEditPreflight>;
  saveSeriesStudioEdit: (preflight: SeriesStudioEditPreflight) => Promise<boolean>;
}

function isWritableRole(role: string | undefined): boolean {
  return role === 'owner' || role === 'writer';
}

function errorMessage(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : String(error);
}

function isTransientCalendarError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return error.code === 'rateLimited' || error.code === 'network' || error.code === 'server';
}

function staleSnapshot(calendarId?: string, accessRole?: string): RoleSnapshot {
  return {
    calendarId,
    accessRole,
    roleFresh: false,
    capabilityLost: false,
    error: null,
    refreshing: false,
  };
}

export function useCalendarEditing({
  calendarId,
  persistedAccessRole,
  hasCalendarWrite,
  authorizationLoading,
  loadCalendars = listCalendars,
  preflightOccurrenceStudioEdit = preflightOccurrenceStudioEditCommand,
  applyOccurrenceStudioEdit = applyOccurrenceStudioEditCommand,
  preflightOccurrenceValueEdit = preflightOccurrenceValueEditCommand,
  applyOccurrenceValueEdit = applyOccurrenceValueEditCommand,
  preflightSeriesStudioEdit = preflightSeriesStudioEditCommand,
  applySeriesStudioEdit = applySeriesStudioEditCommand,
  reloadCache = async () => {},
}: CalendarEditingOptions): CalendarEditingState {
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const [snapshot, setSnapshot] = useState(() => staleSnapshot(calendarId, persistedAccessRole));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  // A snapshot for another calendar is never shown; the persisted role stands in until refreshed.
  const current =
    snapshot.calendarId === calendarId ? snapshot : staleSnapshot(calendarId, persistedAccessRole);
  const forCalendar = useCallback(
    (previous: RoleSnapshot) =>
      previous.calendarId === calendarId
        ? previous
        : staleSnapshot(calendarId, persistedAccessRole),
    [calendarId, persistedAccessRole]
  );

  /** Re-reads the calendar's access role; only the latest request may publish. */
  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    if (!calendarId || authorizationLoading || !hasCalendarWrite) {
      setSnapshot((previous) => ({
        ...forCalendar(previous),
        refreshing: false,
        ...(hasCalendarWrite ? {} : { roleFresh: false, capabilityLost: false, error: null }),
      }));
      return;
    }
    const isCurrent = () => mountedRef.current && requestRef.current === request;
    setSnapshot((previous) => ({ ...forCalendar(previous), refreshing: true, error: null }));
    try {
      const calendars = await loadCalendars();
      if (!isCurrent()) return;
      const selected = calendars.find((calendar) => calendar.id === calendarId);
      setSnapshot({ ...staleSnapshot(calendarId, selected?.accessRole), roleFresh: true });
    } catch (refreshError) {
      if (!isCurrent()) return;
      const error = errorMessage(refreshError);
      setSnapshot((previous) =>
        isTransientCalendarError(refreshError)
          ? { ...forCalendar(previous), refreshing: false, error }
          : { ...staleSnapshot(calendarId), capabilityLost: true, error }
      );
    }
  }, [authorizationLoading, calendarId, forCalendar, hasCalendarWrite, loadCalendars]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canEdit =
    !authorizationLoading &&
    hasCalendarWrite &&
    current.roleFresh &&
    isWritableRole(current.accessRole);

  /** Runs an edit step, surfacing its error; saves also reload the cache either way. */
  const runEdit = useCallback(
    async <T>(operation: () => Promise<T>, save: boolean): Promise<T> => {
      if (!canEdit) throw new Error('Calendar editing is not available');
      if (save) setSaving(true);
      setSaveError(null);
      try {
        const result = await operation();
        if (save) await reloadCache();
        return result;
      } catch (error) {
        if (save) await Promise.allSettled([reloadCache()]);
        if (mountedRef.current) setSaveError(errorMessage(error));
        throw error;
      } finally {
        if (save && mountedRef.current) setSaving(false);
      }
    },
    [canEdit, reloadCache]
  );

  const reassignOccurrenceStudio = useCallback(
    (lesson: ParsedClass, studioName: string) =>
      runEdit(async () => {
        const preflight = await preflightOccurrenceStudioEdit({
          identity: lesson.eventIdentity,
          studioName,
        });
        await applyOccurrenceStudioEdit(preflight);
      }, true),
    [applyOccurrenceStudioEdit, preflightOccurrenceStudioEdit, runEdit]
  );

  const prepareOccurrenceValueEdit = useCallback(
    (lesson: ParsedClass, operation: OccurrenceValueEditOperation) =>
      runEdit(
        () => preflightOccurrenceValueEdit({ identity: lesson.eventIdentity, ...operation }),
        false
      ),
    [preflightOccurrenceValueEdit, runEdit]
  );

  const saveOccurrenceValueEdit = useCallback(
    (preflight: OccurrenceValueEditPreflight, confirmUnsupportedReplacement: boolean) =>
      runEdit(async () => {
        await applyOccurrenceValueEdit(preflight, confirmUnsupportedReplacement);
      }, true),
    [applyOccurrenceValueEdit, runEdit]
  );

  const prepareSeriesStudioEdit = useCallback(
    (lesson: ParsedClass, studioName: string) =>
      runEdit(
        () => preflightSeriesStudioEdit({ selectedIdentity: lesson.eventIdentity, studioName }),
        false
      ),
    [preflightSeriesStudioEdit, runEdit]
  );

  const saveSeriesStudioEdit = useCallback(
    (preflight: SeriesStudioEditPreflight) =>
      runEdit(async () => (await applySeriesStudioEdit(preflight)).reconciliationPending, true),
    [applySeriesStudioEdit, runEdit]
  );

  let status: CalendarEditingStatus;
  if (authorizationLoading) status = 'checking';
  else if (!hasCalendarWrite || current.capabilityLost) status = 'scopeMissing';
  else if (current.error) status = 'retryable';
  else if (!current.roleFresh) status = 'roleStale';
  else if (!isWritableRole(current.accessRole)) status = 'calendarReadOnly';
  else status = 'enabled';

  return {
    status,
    canEdit,
    accessRole: current.accessRole,
    roleFresh: current.roleFresh,
    refreshing: current.refreshing,
    error: current.error,
    saving,
    saveError,
    refresh,
    reassignOccurrenceStudio,
    prepareOccurrenceValueEdit,
    saveOccurrenceValueEdit,
    prepareSeriesStudioEdit,
    saveSeriesStudioEdit,
  };
}
