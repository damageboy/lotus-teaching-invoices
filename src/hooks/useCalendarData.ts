import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { extractClasses } from '../lib/calendar/parser';
import { listCachedCalendarEvents, syncCalendar } from '../lib/calendar/cache';
import { CalendarEvent, ParsedClass, ParseWarning, AppConfig } from '../lib/types';
import { logInfo, logWarn, logError } from '../lib/logger';

export interface CalendarData {
  classes: ParsedClass[];
  warnings: ParseWarning[];
  isLoading: boolean;
  error: string | null;
  reloadCache: () => Promise<void>;
  refresh: () => Promise<void>;
}

/** Every piece of state is tagged with its calendar so a switch never shows stale data. */
interface Tagged<T> {
  calendarId: string;
  value: T;
}

const NO_CALENDAR_ERROR = 'No calendar selected. Pick one in the Rates tab.';
const EMPTY_CLASSES: ParsedClass[] = [];
const EMPTY_WARNINGS: ParseWarning[] = [];

function failureMessage(prefix: string, error: unknown): string {
  return `${prefix}: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Reads the SQLite calendar cache and triggers native syncs. When `enabled`, each calendar change
 * loads the cache and then syncs. Only the latest cache read and the latest refresh may publish.
 */
export function useCalendarData(config: AppConfig, enabled = true): CalendarData {
  const calendarId = config.calendarId;
  const [events, setEvents] = useState<Tagged<CalendarEvent[]> | null>(null);
  const [error, setError] = useState<Tagged<{ kind: 'cache' | 'sync'; message: string }> | null>(
    null
  );
  const [loadingFor, setLoadingFor] = useState<string | null>(null);
  const calendarRef = useRef<string | undefined>(undefined);
  const readRef = useRef(0);
  const refreshRef = useRef(0);

  useLayoutEffect(() => {
    calendarRef.current = calendarId;
    return () => {
      calendarRef.current = undefined;
    };
  }, [calendarId]);

  /** Loads the cache for `id`; resolves false when the read failed. */
  const loadCache = useCallback(async (id: string): Promise<boolean> => {
    const read = ++readRef.current;
    const isCurrent = () => readRef.current === read && calendarRef.current === id;
    try {
      const cached = await listCachedCalendarEvents(id);
      if (isCurrent()) {
        setEvents({ calendarId: id, value: cached });
        setError((current) => (current?.value.kind === 'cache' ? null : current));
      }
      return true;
    } catch (cause) {
      if (isCurrent()) {
        const message = failureMessage('Failed to load calendar cache', cause);
        logError(message);
        setError({ calendarId: id, value: { kind: 'cache', message } });
      }
      return false;
    }
  }, []);

  const reloadCache = useCallback(async () => {
    if (calendarRef.current) await loadCache(calendarRef.current);
  }, [loadCache]);

  const refresh = useCallback(async () => {
    const id = calendarRef.current;
    if (!id) return;
    const run = ++refreshRef.current;
    const isCurrent = () => refreshRef.current === run && calendarRef.current === id;
    setLoadingFor(id);
    setError(null);
    try {
      if (!(await loadCache(id)) || !isCurrent()) return;
      logInfo('Syncing calendar events…');
      let result: Awaited<ReturnType<typeof syncCalendar>>;
      try {
        result = await syncCalendar(id);
      } catch (cause) {
        if (isCurrent()) {
          const message = failureMessage('Failed to sync calendar', cause);
          logError(message);
          setError({ calendarId: id, value: { kind: 'sync', message } });
        }
        return;
      }
      if (!isCurrent()) return;
      logInfo(
        `Calendar sync complete: ${result.fetched} fetched, ${result.upserted} upserted, ${result.deleted} deleted`
      );
      await loadCache(id);
    } finally {
      if (refreshRef.current === run) setLoadingFor(null);
    }
  }, [loadCache]);

  useEffect(() => {
    if (enabled && calendarId) void refresh();
  }, [enabled, calendarId, refresh]);

  const studioKeys = JSON.stringify(Object.keys(config.studios).sort());
  const visibleEvents = events !== null && events.calendarId === calendarId ? events.value : null;
  const parsed = useMemo(() => {
    if (visibleEvents === null) return null;
    const knownStudios = new Map(
      (JSON.parse(studioKeys) as string[]).map((name) => [name.toLowerCase(), name])
    );
    return extractClasses(visibleEvents, knownStudios);
  }, [studioKeys, visibleEvents]);

  useEffect(() => {
    if (parsed === null) return;
    const unconfiguredCount = parsed.classes.filter((lesson) => lesson.unconfigured).length;
    logInfo(
      `Calendar loaded: ${parsed.classes.length - unconfiguredCount} classes, ${unconfiguredCount} unconfigured, ${parsed.warnings.length} warnings`
    );
    const now = new Date().toISOString().slice(0, 10);
    parsed.warnings
      .filter((warning) => !warning.date || warning.date <= now)
      .forEach((warning) =>
        logWarn(`${warning.code}: ${warning.event}${warning.date ? ` (${warning.date})` : ''}`)
      );
  }, [parsed]);

  return {
    classes: parsed?.classes ?? EMPTY_CLASSES,
    warnings: parsed?.warnings ?? EMPTY_WARNINGS,
    isLoading: calendarId !== undefined && loadingFor === calendarId,
    error: !calendarId
      ? NO_CALENDAR_ERROR
      : error?.calendarId === calendarId
        ? error.value.message
        : null,
    reloadCache,
    refresh,
  };
}
