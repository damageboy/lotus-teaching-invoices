import React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { appConfig } from '../helpers/config-fixtures.js';
import { deferred } from '../helpers/deferred.js';
import type { CalendarListEntry } from '../../src/lib/calendar/calendar-api.js';
import { listCalendars } from '../../src/lib/calendar/calendar-api.js';
import type { AppConfig } from '../../src/lib/types.js';
import type { UseCalendarPickerOptions } from '../../src/hooks/useCalendarPicker.js';

const unconfiguredConfig = appConfig({ calendarId: undefined });
const configured = (overrides: Partial<AppConfig> = {}) =>
  appConfig({ calendarName: 'Teaching', ...overrides });

const dependencies = { listCalendars: vi.fn<typeof listCalendars>() };

const restoreDom = installReactTestEnvironment();
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
const { useCalendarPicker } = await import('../../src/hooks/useCalendarPicker.js');

function renderPicker(options: Partial<UseCalendarPickerOptions> = {}) {
  return renderHook(() =>
    useCalendarPicker(
      { config: unconfiguredConfig, saveConfig: vi.fn(async () => undefined), ...options },
      dependencies
    )
  );
}

/** Picker over a minimal controlled config: saves apply the update to the latest config. */
function renderControlledPicker(
  initialConfig: AppConfig,
  persist: (next: AppConfig) => Promise<void>
) {
  return renderHook(() => {
    const [config, setConfig] = React.useState(initialConfig);
    const configRef = React.useRef(initialConfig);
    configRef.current = config;
    const saveConfig = React.useCallback(
      async (update: (current: AppConfig) => AppConfig | null) => {
        const next = update(configRef.current);
        if (next === null) return;
        await persist(next);
        setConfig(next);
      },
      [persist]
    );
    return { config, setConfig, picker: useCalendarPicker({ config, saveConfig }, dependencies) };
  });
}

beforeEach(() => {
  dependencies.listCalendars.mockReset();
  dependencies.listCalendars.mockResolvedValue([]);
});

afterEach(() => cleanup());
afterAll(() => restoreDom());

describe('useCalendarPicker', () => {
  it('validates a configured Calendar non-interactively', async () => {
    dependencies.listCalendars.mockResolvedValueOnce([
      { id: 'calendar-a', summary: 'Teaching', accessRole: 'owner' },
    ]);
    const saveConfig = vi.fn(async () => undefined);
    const view = renderPicker({
      config: configured({ calendarAccessRole: 'owner' }),
      saveConfig,
      validationEnabled: true,
      authorizationIncarnation: 4,
    });

    await waitFor(() => expect(view.result.current.connectionStatus).toBe('accessible'));
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('refreshes changed Calendar metadata before marking it accessible', async () => {
    dependencies.listCalendars.mockResolvedValueOnce([
      { id: 'calendar-a', summary: 'Current Name', accessRole: 'writer' },
    ]);
    const saveConfig = vi.fn<UseCalendarPickerOptions['saveConfig']>().mockResolvedValue(undefined);
    const stale = configured({ calendarName: 'Old Name', calendarAccessRole: 'owner' });
    const view = renderPicker({ config: stale, saveConfig, validationEnabled: true });

    await waitFor(() => expect(view.result.current.connectionStatus).toBe('accessible'));

    expect(saveConfig).toHaveBeenCalledOnce();
    expect(saveConfig.mock.calls[0][0](stale)).toMatchObject({
      calendarId: 'calendar-a',
      calendarName: 'Current Name',
      calendarAccessRole: 'writer',
    });
  });

  it('marks a configured but inaccessible Calendar as missing without rewriting config', async () => {
    dependencies.listCalendars.mockResolvedValueOnce([{ id: 'other-calendar', summary: 'Other' }]);
    const saveConfig = vi.fn(async () => undefined);
    const view = renderPicker({ config: configured(), saveConfig, validationEnabled: true });

    await waitFor(() => expect(view.result.current.connectionStatus).toBe('missing'));
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('keeps transient validation unavailable until Retry succeeds', async () => {
    dependencies.listCalendars
      .mockRejectedValueOnce(new Error('Calendar temporarily unavailable'))
      .mockResolvedValueOnce([{ id: 'calendar-a', summary: 'Teaching' }]);
    const view = renderPicker({ config: configured(), validationEnabled: true });
    await waitFor(() => expect(view.result.current.connectionStatus).toBe('unavailable'));

    await act(() => view.result.current.retryValidation());

    expect(view.result.current.connectionStatus).toBe('accessible');
  });

  it('rejects validation from an older authorization incarnation', async () => {
    const first = deferred<CalendarListEntry[]>();
    const second = deferred<CalendarListEntry[]>();
    dependencies.listCalendars
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const config = configured();
    const saveConfig = vi.fn(async () => undefined);
    const view = renderHook(
      ({ authorizationIncarnation }) =>
        useCalendarPicker(
          { config, saveConfig, validationEnabled: true, authorizationIncarnation },
          dependencies
        ),
      { initialProps: { authorizationIncarnation: 1 } }
    );

    view.rerender({ authorizationIncarnation: 2 });
    await act(async () => {
      first.resolve([{ id: 'calendar-a', summary: 'Stale' }]);
      await first.promise;
    });
    expect(view.result.current.connectionStatus).toBe('checking');

    second.resolve([{ id: 'calendar-a', summary: 'Teaching' }]);
    await waitFor(() => expect(view.result.current.connectionStatus).toBe('accessible'));
  });

  it('does not publish a Calendar selection until durable save succeeds', async () => {
    const pending = deferred();
    let requested: AppConfig | null = null;
    const saveConfig = vi.fn(async (update: (current: AppConfig) => AppConfig | null) => {
      requested = update(unconfiguredConfig);
      await pending.promise;
    });
    const view = renderPicker({ saveConfig });
    await act(() => view.result.current.openList());
    let selection!: Promise<void>;
    act(() => {
      selection = view.result.current.select({
        id: 'calendar-a',
        summary: 'Teaching',
        accessRole: 'owner',
      });
    });

    expect(requested).toMatchObject({ calendarId: 'calendar-a', calendarName: 'Teaching' });
    expect(view.result.current.selectedName).toBe('Selected calendar');
    expect(view.result.current.listOpen).toBe(true);
    await act(async () => {
      pending.resolve();
      await selection;
    });
    expect(view.result.current.listOpen).toBe(false);
  });

  it('keeps the list open and reports a failed config save', async () => {
    const saveConfig = vi.fn(async () => {
      throw new Error('disk full');
    });
    const view = renderPicker({ saveConfig });
    await act(() => view.result.current.openList());
    await act(async () => {
      await expect(
        view.result.current.select({ id: 'calendar-a', summary: 'Teaching' })
      ).resolves.toBeUndefined();
    });
    expect(view.result.current.error).toBe('disk full');
    expect(view.result.current.listOpen).toBe(true);
  });

  it('removes a previously persisted access role when the selected entry has none', async () => {
    const saveConfig = vi.fn<UseCalendarPickerOptions['saveConfig']>().mockResolvedValue(undefined);
    const view = renderPicker({
      config: { ...unconfiguredConfig, calendarAccessRole: 'owner' },
      saveConfig,
    });

    await act(() => view.result.current.select({ id: 'calendar-a', summary: 'Teaching' }));

    const selected = saveConfig.mock.calls[0][0](unconfiguredConfig);
    expect(selected).not.toBeNull();
    expect(JSON.parse(JSON.stringify(selected))).not.toHaveProperty('calendarAccessRole');
    expect(selected).not.toHaveProperty('calendarAccessRole');
  });

  it.each([
    ['a failed', new Error('authorization denied'), 'authorization denied'],
    [
      'a structured',
      { code: 'rateLimited', message: 'Calendar quota exceeded' },
      'Calendar quota exceeded (rateLimited)',
    ],
  ])(
    'reports %s Calendar list error without rejecting the button promise',
    async (_, error, shown) => {
      dependencies.listCalendars.mockRejectedValueOnce(error);
      const view = renderPicker();

      await act(async () => {
        await expect(view.result.current.openList()).resolves.toBeUndefined();
      });

      expect(view.result.current.error).toBe(shown);
      expect(view.result.current.listOpen).toBe(false);
    }
  );

  it('ignores a list completion from an older close/reopen session', async () => {
    const first = deferred<CalendarListEntry[]>();
    const second = deferred<CalendarListEntry[]>();
    dependencies.listCalendars
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const view = renderPicker();
    act(() => {
      void view.result.current.openList();
    });
    act(() => view.result.current.closeList());
    act(() => {
      void view.result.current.openList();
    });
    await act(async () => {
      first.resolve([{ id: 'stale', summary: 'Stale' }]);
      await first.promise;
    });
    expect(view.result.current.calendars).toBeNull();

    second.resolve([{ id: 'current', summary: 'Current' }]);
    await waitFor(() => expect(view.result.current.calendars?.[0]?.id).toBe('current'));
  });

  it('does not let an older save close a reopened list', async () => {
    const firstWrite = deferred();
    const view = renderPicker({ saveConfig: vi.fn(() => firstWrite.promise) });
    await act(() => view.result.current.openList());
    let selection!: Promise<void>;
    act(() => {
      selection = view.result.current.select({ id: 'calendar-a', summary: 'Teaching' });
    });
    act(() => view.result.current.closeList());
    await act(() => view.result.current.openList());

    await act(async () => {
      firstWrite.resolve();
      await selection;
    });

    expect(view.result.current.listOpen).toBe(true);
    expect(view.result.current.saving).toBe(false);
  });

  it('keeps Calendar selection persistence single-flight', async () => {
    const pending = deferred();
    const persist = vi.fn(() => pending.promise);
    const view = renderControlledPicker(unconfiguredConfig, persist);
    let firstSelection!: Promise<void>;
    let secondSelection!: Promise<void>;
    act(() => {
      firstSelection = view.result.current.picker.select({ id: 'calendar-a', summary: 'A' });
      secondSelection = view.result.current.picker.select({ id: 'calendar-b', summary: 'B' });
    });

    expect(persist).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve();
      await Promise.all([firstSelection, secondSelection]);
    });
    expect(view.result.current.config.calendarId).toBe('calendar-a');
  });

  it.each([
    ['plain', undefined],
    ['React Strict Mode', React.StrictMode],
  ])('looks up the display name for a legacy Calendar ID (%s)', async (_, wrapper) => {
    dependencies.listCalendars.mockResolvedValue([
      { id: 'calendar-a', summary: 'Teaching', accessRole: 'owner' },
    ]);
    const saveConfig = vi.fn(async () => undefined);
    const view = renderHook(
      () => useCalendarPicker({ config: appConfig(), saveConfig }, dependencies),
      { wrapper }
    );

    await waitFor(() => expect(view.result.current.selectedName).toBe('Teaching'));
  });

  it('repeats legacy-name lookup after a role-only Calendar identity change', async () => {
    dependencies.listCalendars.mockResolvedValue([
      { id: 'calendar-a', summary: 'Teaching', accessRole: 'writer' },
    ]);
    const ownerConfig = appConfig({ calendarAccessRole: 'owner' });
    const view = renderControlledPicker(
      ownerConfig,
      vi.fn(async () => undefined)
    );
    await waitFor(() => expect(view.result.current.picker.selectedName).toBe('Teaching'));

    act(() => {
      view.result.current.setConfig({ ...ownerConfig, calendarAccessRole: 'writer' });
    });

    await waitFor(() => expect(view.result.current.picker.selectedName).toBe('Teaching'));
    expect(dependencies.listCalendars).toHaveBeenCalledTimes(2);
  });
});
