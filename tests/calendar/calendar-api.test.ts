import { describe, it, expect, vi } from 'vitest';
import { listCalendars } from '../../src/lib/calendar/calendar-api.js';

describe('listCalendars', () => {
  it.each([
    [undefined, false],
    [{ interactive: true }, true],
  ])(
    'requests calendars from Rust and keeps only known roles and fields (options %j)',
    async (options, interactive) => {
      const calendars = ['owner', 'writer', 'reader', 'freeBusyReader'].map((accessRole) => ({
        id: `cal-${accessRole}`,
        summary: `Calendar ${accessRole}`,
        accessRole,
      }));
      const getAccessToken = vi.fn(async () => 'access-token');
      const invoke = vi
        .fn()
        .mockResolvedValue([
          ...calendars.map((calendar) => ({ ...calendar, other: 'ignored' })),
          { id: 'unknown', summary: 'Unknown role', accessRole: 'futureRole' },
          { id: 'missing', summary: 'Missing role' },
        ]);

      await expect(listCalendars({ getAccessToken, invoke }, options)).resolves.toStrictEqual([
        ...calendars,
        { id: 'unknown', summary: 'Unknown role' },
        { id: 'missing', summary: 'Missing role' },
      ]);
      expect(getAccessToken.mock.calls).toEqual([[{ interactive }]]);
      expect(invoke.mock.calls).toEqual([['list_calendars', { accessToken: 'access-token' }]]);
    }
  );

  it('returns an empty list when Rust returns no calendars', async () => {
    const invoke = vi.fn().mockResolvedValue([]);

    await expect(
      listCalendars({ getAccessToken: async () => 'access-token', invoke })
    ).resolves.toEqual([]);
  });
});
