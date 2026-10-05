import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { deferred } from '../helpers/deferred.js';

const listCalendars = vi.fn();

const restoreDom = installReactTestEnvironment();
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
const { useCalendarEditing } = await import('../../src/hooks/useCalendarEditing.js');

type EditingProps = Parameters<typeof useCalendarEditing>[0];
type Calendars = Array<{ id: string; summary: string; accessRole: string }>;

function calendars(accessRole: string, id = 'calendar-1'): Calendars {
  return [{ id, summary: 'Teaching', accessRole }];
}

function props(overrides: Partial<EditingProps> = {}): EditingProps {
  return {
    calendarId: 'calendar-1',
    persistedAccessRole: 'owner',
    hasCalendarWrite: true,
    authorizationLoading: false,
    loadCalendars: listCalendars,
    ...overrides,
  } as EditingProps;
}

function renderEditing(overrides: Partial<EditingProps> = {}) {
  return renderHook(() => useCalendarEditing(props(overrides)));
}

function renderWithWriteGrant() {
  return renderHook(({ hasCalendarWrite }) => useCalendarEditing(props({ hasCalendarWrite })), {
    initialProps: { hasCalendarWrite: true },
  });
}

/** Starts an initial load plus a refresh, both left pending on the given deferreds. */
async function renderWithOverlappingRefresh(
  persistedAccessRole: EditingProps['persistedAccessRole'],
  older: Promise<unknown>,
  newer: Promise<unknown>
) {
  listCalendars.mockReturnValueOnce(older).mockReturnValueOnce(newer);
  const hook = renderEditing({ persistedAccessRole });
  await waitFor(() => expect(listCalendars).toHaveBeenCalledTimes(1));
  let newerRefresh!: Promise<void>;
  act(() => {
    newerRefresh = hook.result.current.refresh();
  });
  await waitFor(() => expect(listCalendars).toHaveBeenCalledTimes(2));
  return { ...hook, newerRefresh };
}

async function renderEditable(overrides: Partial<EditingProps>) {
  listCalendars.mockResolvedValue(calendars('owner'));
  const hook = renderEditing(overrides);
  await waitFor(() => expect(hook.result.current.canEdit).toBe(true));
  return hook;
}

describe('useCalendarEditing', () => {
  beforeEach(() => {
    listCalendars.mockReset();
  });

  it.each(['owner', 'writer'] as const)(
    'enables editing only after a fresh %s role with a complete write grant',
    async (accessRole) => {
      const pending = deferred<Calendars>();
      listCalendars.mockReturnValue(pending.promise);

      const { result } = renderEditing({ persistedAccessRole: accessRole });

      expect(result.current).toMatchObject({
        status: 'roleStale',
        accessRole,
        roleFresh: false,
        canEdit: false,
      });

      await act(async () => {
        pending.resolve(calendars(accessRole));
      });

      await waitFor(() => expect(result.current.status).toBe('enabled'));
      expect(result.current).toMatchObject({ roleFresh: true, canEdit: true });
    }
  );

  it('reports a missing calendar.events grant without calling CalendarList', () => {
    const { result } = renderEditing({ hasCalendarWrite: false });

    expect(result.current.status).toBe('scopeMissing');
    expect(result.current.canEdit).toBe(false);
    expect(listCalendars).not.toHaveBeenCalled();
  });

  it.each(['reader', 'freeBusyReader', 'unknownFutureRole'])(
    'keeps a fresh %s calendar read-only',
    async (accessRole) => {
      listCalendars.mockResolvedValue(calendars(accessRole));

      const { result } = renderEditing();

      await waitFor(() => expect(result.current.status).toBe('calendarReadOnly'));
      expect(result.current.roleFresh).toBe(true);
      expect(result.current.canEdit).toBe(false);
    }
  );

  const transient = (code: string) => ({
    failure: { code, message: 'Temporary Calendar failure' },
    expected: {
      status: 'retryable',
      canEdit: true,
      accessRole: 'writer',
      error: 'Temporary Calendar failure',
    },
  });
  const permissionLoss = (code: string) => ({
    failure: { code, message: 'Calendar permission was lost' },
    expected: {
      status: 'scopeMissing',
      canEdit: false,
      accessRole: undefined,
      roleFresh: false,
      error: 'Calendar permission was lost',
    },
  });
  it.each([
    ['transient rateLimited', transient('rateLimited')],
    ['transient network', transient('network')],
    ['transient server', transient('server')],
    ['permissionDenied', permissionLoss('permissionDenied')],
    ['unauthorized', permissionLoss('unauthorized')],
    [
      'fresh reader role',
      { result: calendars('reader'), expected: { status: 'calendarReadOnly', canEdit: false } },
    ],
  ] as const)('refreshes a fresh writer role after a %s result', async (_, outcome) => {
    listCalendars.mockResolvedValueOnce(calendars('writer'));
    if ('failure' in outcome) listCalendars.mockRejectedValueOnce(outcome.failure);
    else listCalendars.mockResolvedValueOnce(outcome.result);

    // A stale persisted role must not leak into the fresh result.
    const { result } = renderEditing({ persistedAccessRole: 'reader' });
    await waitFor(() => expect(result.current.status).toBe('enabled'));
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current).toMatchObject(outcome.expected);
  });

  it('ignores an older owner response after a newer reader response', async () => {
    const older = deferred<Calendars>();
    const newer = deferred<Calendars>();
    const { result, newerRefresh } = await renderWithOverlappingRefresh(
      'owner',
      older.promise,
      newer.promise
    );

    await act(async () => {
      newer.resolve(calendars('reader'));
      await newerRefresh;
    });
    expect(result.current.status).toBe('calendarReadOnly');

    await act(async () => {
      older.resolve(calendars('owner'));
      await older.promise;
    });
    expect(result.current).toMatchObject({
      status: 'calendarReadOnly',
      accessRole: 'reader',
      refreshing: false,
    });
  });

  it('ignores an older error after a newer successful refresh', async () => {
    const older = deferred<never>();
    const newer = deferred<Calendars>();
    const { result, newerRefresh } = await renderWithOverlappingRefresh(
      'reader',
      older.promise,
      newer.promise
    );

    await act(async () => {
      newer.resolve(calendars('writer'));
      await newerRefresh;
    });
    expect(result.current.status).toBe('enabled');

    await act(async () => {
      older.reject({ code: 'rateLimited', message: 'Stale quota error' });
      await older.promise.catch(() => undefined);
    });
    expect(result.current).toMatchObject({
      status: 'enabled',
      accessRole: 'writer',
      error: null,
      refreshing: false,
    });
  });

  describe('edits', () => {
    const lesson = parsedClass({
      eventIdentity: {
        calendarId: 'calendar-1',
        eventId: 'instance-1',
        recurringEventId: 'master-1',
        etag: 'etag-1',
      },
    });
    // The hook passes preflight receipts through opaquely.
    const preflight = { receipt: 'preflight' } as never;

    /** Editable hook with a preflight returning `preflight`, an apply, and a cache reload. */
    async function renderEdit(kind: string, apply: () => Promise<unknown> = async () => ({})) {
      const deps = {
        [`preflight${kind}`]: vi.fn(async () => preflight),
        [`apply${kind}`]: vi.fn(apply),
        reloadCache: vi.fn(async () => {}),
      };
      const hook = await renderEditable(deps as Partial<EditingProps>);
      return { ...hook, deps };
    }

    it('preflights, applies, and reloads one occurrence studio change', async () => {
      const { result, deps } = await renderEdit('OccurrenceStudioEdit');

      await act(async () => {
        await result.current.reassignOccurrenceStudio(lesson, 'New Studio');
      });

      expect(deps.preflightOccurrenceStudioEdit).toHaveBeenCalledWith({
        identity: lesson.eventIdentity,
        studioName: 'New Studio',
      });
      expect(deps.applyOccurrenceStudioEdit).toHaveBeenCalledWith(preflight);
      expect(deps.reloadCache).toHaveBeenCalledOnce();
      expect(result.current.saveError).toBeNull();
    });

    it('prepares and saves one occurrence value change before reloading the cache', async () => {
      const { result, deps } = await renderEdit('OccurrenceValueEdit');

      let prepared: unknown;
      await act(async () => {
        prepared = await result.current.prepareOccurrenceValueEdit(lesson, {
          operation: 'setStudents',
          studentCount: 12,
        });
      });
      expect(deps.preflightOccurrenceValueEdit).toHaveBeenCalledWith({
        identity: lesson.eventIdentity,
        operation: 'setStudents',
        studentCount: 12,
      });

      await act(async () => {
        await result.current.saveOccurrenceValueEdit(prepared as never, false);
      });
      expect(deps.applyOccurrenceValueEdit).toHaveBeenCalledWith(preflight, false);
      expect(deps.reloadCache).toHaveBeenCalledOnce();
    });

    it('reloads the Calendar cache when an apply reports a post-save reconciliation failure', async () => {
      const failure = new Error(
        'Google Calendar was updated, but invoice status could not be updated.'
      );
      const { result, deps } = await renderEdit('OccurrenceStudioEdit', async () => {
        throw failure;
      });

      await act(async () => {
        await expect(result.current.reassignOccurrenceStudio(lesson, 'New Studio')).rejects.toBe(
          failure
        );
      });

      expect(deps.reloadCache).toHaveBeenCalledOnce();
      expect(result.current.saveError).toBe(failure.message);
    });

    it('preflights, applies, and reloads an entire recurring series', async () => {
      const { result, deps } = await renderEdit('SeriesStudioEdit', async () => ({
        reconciliationPending: false,
      }));

      let prepared: unknown;
      await act(async () => {
        prepared = await result.current.prepareSeriesStudioEdit(lesson, 'New Studio');
      });
      await act(async () => {
        expect(await result.current.saveSeriesStudioEdit(prepared as never)).toBe(false);
      });

      expect(deps.preflightSeriesStudioEdit).toHaveBeenCalledWith({
        selectedIdentity: lesson.eventIdentity,
        studioName: 'New Studio',
      });
      expect(deps.applySeriesStudioEdit).toHaveBeenCalledWith(preflight);
      expect(deps.reloadCache).toHaveBeenCalledOnce();
    });
  });

  it('ignores calendar A while calendar B is the current pending request', async () => {
    const calendarA = deferred<Calendars>();
    const calendarB = deferred<Calendars>();
    listCalendars.mockReturnValueOnce(calendarA.promise).mockReturnValueOnce(calendarB.promise);

    const { result, rerender } = renderHook(
      ({ calendarId, persistedAccessRole }) =>
        useCalendarEditing(props({ calendarId, persistedAccessRole })),
      {
        initialProps: {
          calendarId: 'calendar-a',
          persistedAccessRole: 'owner' as EditingProps['persistedAccessRole'],
        },
      }
    );
    await waitFor(() => expect(listCalendars).toHaveBeenCalledTimes(1));

    rerender({ calendarId: 'calendar-b', persistedAccessRole: 'reader' });
    await waitFor(() => expect(listCalendars).toHaveBeenCalledTimes(2));

    await act(async () => {
      calendarA.resolve(calendars('owner', 'calendar-a'));
      await calendarA.promise;
    });
    expect(result.current).toMatchObject({
      status: 'roleStale',
      accessRole: 'reader',
      refreshing: true,
    });

    await act(async () => {
      calendarB.resolve(calendars('reader', 'calendar-b'));
      await calendarB.promise;
    });
    expect(result.current).toMatchObject({
      status: 'calendarReadOnly',
      accessRole: 'reader',
      roleFresh: true,
      refreshing: false,
    });
  });

  it('invalidates an in-flight role request and clears loading after scope loss', async () => {
    const pending = deferred<Calendars>();
    listCalendars.mockReturnValue(pending.promise);
    const { result, rerender } = renderWithWriteGrant();
    await waitFor(() => expect(result.current.refreshing).toBe(true));

    rerender({ hasCalendarWrite: false });
    const lost = { status: 'scopeMissing', canEdit: false, refreshing: false };
    expect(result.current).toMatchObject(lost);

    await act(async () => {
      pending.resolve(calendars('owner'));
      await pending.promise;
    });
    expect(result.current).toMatchObject(lost);
  });

  it('requires a fresh role after scope loss and re-grant', async () => {
    const revalidation = deferred<Calendars>();
    listCalendars
      .mockResolvedValueOnce(calendars('owner'))
      .mockReturnValueOnce(revalidation.promise);
    const { result, rerender } = renderWithWriteGrant();
    await waitFor(() => expect(result.current.status).toBe('enabled'));

    rerender({ hasCalendarWrite: false });
    expect(result.current).toMatchObject({ status: 'scopeMissing', canEdit: false });

    rerender({ hasCalendarWrite: true });
    expect(result.current).toMatchObject({
      status: 'roleStale',
      roleFresh: false,
      refreshing: true,
      canEdit: false,
    });

    await act(async () => {
      revalidation.resolve(calendars('owner'));
      await revalidation.promise;
    });
    expect(result.current).toMatchObject({ status: 'enabled', roleFresh: true, canEdit: true });
  });
});

afterEach(() => cleanup());
afterAll(() => restoreDom());
