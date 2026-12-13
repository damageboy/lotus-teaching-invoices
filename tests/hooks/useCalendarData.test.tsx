import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, CalendarEvent } from '../../src/lib/types.js';
import { calendarEvent } from '../helpers/calendar-fixtures.js';
import { appConfig, studio } from '../helpers/config-fixtures.js';
import { deferred } from '../helpers/deferred.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

vi.mock('../../src/lib/calendar/cache', () => ({
  listCachedCalendarEvents: vi.fn(),
  syncCalendar: vi.fn(),
}));
vi.mock('../../src/lib/logger', () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
}));

const restoreDom = installReactTestEnvironment();
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
const cacheMocks = vi.mocked(await import('../../src/lib/calendar/cache.js'));
const { useCalendarData } = await import('../../src/hooks/useCalendarData.js');

function config(calendarId?: string, studioNames: string[] = ['Studio']): AppConfig {
  return appConfig({
    calendarId,
    studios: Object.fromEntries(studioNames.map((name) => [name, studio({ fullName: name })])),
  });
}

/** Cached event `<studio> / <classType>` named by `summary`. */
function cachedEvent(calendarId: string, eventId: string, summary: string): CalendarEvent {
  return calendarEvent({ identity: { calendarId, eventId }, summary });
}

const successfulSync = { fullSync: false, fetched: 1, upserted: 1, deleted: 0 };

beforeEach(() => {
  cacheMocks.listCachedCalendarEvents.mockReset();
  cacheMocks.syncCalendar.mockReset();
  cacheMocks.syncCalendar.mockResolvedValue(successfulSync);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

afterAll(restoreDom);

/** Renders the hook with automatic refresh off unless `enabled` is passed. */
function render(value: AppConfig, enabled = false) {
  return renderHook(
    (props: { value: AppConfig; enabled: boolean }) => useCalendarData(props.value, props.enabled),
    { initialProps: { value, enabled } }
  );
}

const classTypes = (data: { classes: { classType: string }[] }) =>
  data.classes.map((lesson) => lesson.classType);

describe('useCalendarData', () => {
  it('shows the helpful error and does no I/O when no calendar is selected', async () => {
    const { result } = render(config(), true);

    await act(async () => {
      await result.current.refresh();
      await result.current.reloadCache();
    });

    expect(result.current.error).toBe('No calendar selected. Pick one in the Rates tab.');
    expect(result.current.isLoading).toBe(false);
    expect(cacheMocks.listCachedCalendarEvents).not.toHaveBeenCalled();
    expect(cacheMocks.syncCalendar).not.toHaveBeenCalled();
  });

  it('loads the cache and then syncs when enabled for a calendar', async () => {
    cacheMocks.listCachedCalendarEvents
      .mockResolvedValueOnce([cachedEvent('calendar-1', 'old', 'Studio / Cached Flow')])
      .mockResolvedValueOnce([cachedEvent('calendar-1', 'new', 'Studio / Synced Flow')]);
    const { result } = render(config('calendar-1'), true);

    await waitFor(() => expect(classTypes(result.current)).toEqual(['Synced Flow']));
    expect(cacheMocks.syncCalendar).toHaveBeenCalledWith('calendar-1');
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('waits until enabled before touching the cache', async () => {
    cacheMocks.listCachedCalendarEvents.mockResolvedValue([]);
    const view = render(config('calendar-1'));
    await act(async () => {});
    expect(cacheMocks.listCachedCalendarEvents).not.toHaveBeenCalled();

    view.rerender({ value: config('calendar-1'), enabled: true });
    await waitFor(() => expect(cacheMocks.syncCalendar).toHaveBeenCalledOnce());
  });

  it('shows cached lessons while syncing and keeps them when sync fails', async () => {
    const sync = deferred<never>();
    cacheMocks.listCachedCalendarEvents.mockResolvedValue([
      cachedEvent('calendar-1', 'cached', 'Studio / Cached Flow'),
    ]);
    cacheMocks.syncCalendar.mockReturnValue(sync.promise);
    const { result } = render(config('calendar-1'), true);

    await waitFor(() => expect(classTypes(result.current)).toEqual(['Cached Flow']));
    expect(result.current.isLoading).toBe(true);

    await act(async () => sync.reject(new Error('offline')));
    expect(classTypes(result.current)).toEqual(['Cached Flow']);
    expect(result.current.error).toBe('Failed to sync calendar: offline');
    expect(result.current.isLoading).toBe(false);
  });

  it('reports a cache failure and skips the sync', async () => {
    cacheMocks.listCachedCalendarEvents.mockRejectedValue(new Error('database unavailable'));
    const { result } = render(config('calendar-1'));

    await act(() => result.current.refresh());

    expect(result.current.error).toBe('Failed to load calendar cache: database unavailable');
    expect(result.current.isLoading).toBe(false);
    expect(cacheMocks.syncCalendar).not.toHaveBeenCalled();
  });

  it('reloads the cache on demand without syncing, clearing an earlier cache error', async () => {
    cacheMocks.listCachedCalendarEvents
      .mockRejectedValueOnce(new Error('locked'))
      .mockResolvedValueOnce([cachedEvent('calendar-1', 'edited', 'Studio / Edited Flow')]);
    const { result } = render(config('calendar-1'));

    await act(() => result.current.reloadCache());
    expect(result.current.error).toMatch(/locked/);
    await act(() => result.current.reloadCache());

    expect(result.current.error).toBeNull();
    expect(classTypes(result.current)).toEqual(['Edited Flow']);
    expect(cacheMocks.syncCalendar).not.toHaveBeenCalled();
  });

  it('lets the latest cache read win over an earlier slower one', async () => {
    const slow = deferred<CalendarEvent[]>();
    cacheMocks.listCachedCalendarEvents
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce([cachedEvent('calendar-1', 'new', 'Studio / New Flow')]);
    const { result } = render(config('calendar-1'));

    await act(async () => {
      const first = result.current.reloadCache();
      await result.current.reloadCache();
      slow.resolve([cachedEvent('calendar-1', 'old', 'Studio / Old Flow')]);
      await first;
    });

    expect(classTypes(result.current)).toEqual(['New Flow']);
  });

  it('never shows calendar A results after switching to calendar B', async () => {
    const cacheA = deferred<CalendarEvent[]>();
    cacheMocks.listCachedCalendarEvents.mockImplementation((id: string) =>
      id === 'calendar-a'
        ? cacheA.promise
        : Promise.resolve([cachedEvent('calendar-b', 'b', 'Studio / B Flow')])
    );
    const view = render(config('calendar-a'), true);
    await waitFor(() => expect(cacheMocks.listCachedCalendarEvents).toHaveBeenCalledOnce());

    view.rerender({ value: config('calendar-b'), enabled: true });
    await waitFor(() => expect(classTypes(view.result.current)).toEqual(['B Flow']));
    await act(async () => {
      cacheA.resolve([cachedEvent('calendar-a', 'a', 'Studio / A Flow')]);
    });

    expect(classTypes(view.result.current)).toEqual(['B Flow']);
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.isLoading).toBe(false);
    expect(cacheMocks.syncCalendar).not.toHaveBeenCalledWith('calendar-a');
  });

  it('does nothing after unmount while a refresh is pending', async () => {
    const cache = deferred<CalendarEvent[]>();
    cacheMocks.listCachedCalendarEvents.mockReturnValue(cache.promise);
    const { result, unmount } = render(config('calendar-1'));
    let refresh!: Promise<void>;
    act(() => {
      refresh = result.current.refresh();
    });

    unmount();
    await act(async () => {
      cache.resolve([cachedEvent('calendar-1', 'late', 'Studio / Late Flow')]);
      await refresh;
    });
    expect(cacheMocks.syncCalendar).not.toHaveBeenCalled();
  });

  it('reparses loaded events for new studios without reloading the cache', async () => {
    cacheMocks.listCachedCalendarEvents.mockResolvedValue([
      cachedEvent('calendar-1', 'x', 'New Studio / Flow'),
    ]);
    const view = render(config('calendar-1'));
    await act(() => view.result.current.reloadCache());
    expect(view.result.current.classes[0]?.unconfigured).toBe(true);

    view.rerender({ value: config('calendar-1', ['Studio', 'New Studio']), enabled: false });

    expect(view.result.current.classes[0]?.studioName).toBe('New Studio');
    expect(view.result.current.classes[0]?.unconfigured).toBeFalsy();
    expect(cacheMocks.listCachedCalendarEvents).toHaveBeenCalledOnce();
  });
});
