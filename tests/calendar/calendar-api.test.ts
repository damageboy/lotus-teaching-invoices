import { describe, it, expect, vi } from 'vitest';
import { listCalendars, mapCalendarListResponse } from '../../src/lib/calendar/calendar-api.js';

const item = (accessRole?: string) => ({ id: 'calendar-1', summary: 'Calendar', accessRole });

describe('mapCalendarListResponse', () => {
  it('extracts id, summary, and access role from items array', () => {
    expect(
      mapCalendarListResponse({
        kind: 'calendar#calendarList',
        items: [{ ...item('owner'), other: 'ignored' }],
      })
    ).toEqual([item('owner')]);
  });

  it.each(['owner', 'writer', 'reader', 'freeBusyReader'] as const)(
    'retains the exact %s access role',
    (accessRole) => {
      expect(mapCalendarListResponse({ items: [item(accessRole)] })).toEqual([item(accessRole)]);
    }
  );

  it.each([['futureRole'], [undefined]])(
    'drops an unsupported or missing access role: %s',
    (accessRole) => {
      expect(mapCalendarListResponse({ items: [item(accessRole)] })).toStrictEqual([
        { id: 'calendar-1', summary: 'Calendar' },
      ]);
    }
  );

  it.each([{ items: [] }, {}])('returns empty array for %j', (data) => {
    expect(mapCalendarListResponse(data)).toEqual([]);
  });
});

describe('listCalendars', () => {
  it.each([
    [undefined, false],
    [{ interactive: true }, true],
  ])(
    'routes CalendarList reads through the Rust command (options %j)',
    async (options, interactive) => {
      const calendars = [{ id: 'calendar-1', summary: 'Teaching Calendar', accessRole: 'writer' }];
      const getAccessToken = vi.fn(async () => 'access-token');
      const invoke = vi.fn(async (command: string): Promise<any> => {
        if (command === 'list_calendars') return calendars;
        throw new Error(`Unexpected command: ${command}`);
      });

      await expect(listCalendars({ getAccessToken, invoke }, options)).resolves.toEqual(calendars);
      expect(getAccessToken).toHaveBeenCalledWith({ interactive });
      expect(invoke).toHaveBeenCalledWith('list_calendars', { accessToken: 'access-token' });
    }
  );

  it('runtime-validates roles returned by the Rust command', async () => {
    const invoke = vi.fn().mockResolvedValue([item('futureRole')]);

    await expect(
      listCalendars({ getAccessToken: async () => 'access-token', invoke })
    ).resolves.toStrictEqual([{ id: 'calendar-1', summary: 'Calendar' }]);
  });
});
