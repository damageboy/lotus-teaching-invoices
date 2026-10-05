import { describe, it, expect, vi } from 'vitest';
import { AuthorizationRequiredError } from '../../src/lib/google/mobile-authorization.js';
import { mapCachedCalendarEvents, syncCalendar } from '../../src/lib/calendar/cache.js';

describe('syncCalendar', () => {
  it('surfaces authorizationRequired without invoking sync during passive startup', async () => {
    const authorizationRequired = new AuthorizationRequiredError();
    const getAccessToken = vi.fn().mockRejectedValueOnce(authorizationRequired);
    const invoke = vi.fn();

    await expect(syncCalendar('calendar-1', { getAccessToken, invoke })).rejects.toBe(
      authorizationRequired
    );

    expect(getAccessToken).toHaveBeenCalledWith({ interactive: false });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('mapCachedCalendarEvents', () => {
  const dto = {
    summary: 'Studio A / Flow',
    description: '8',
    start: '2026-01-10T09:00:00+01:00',
    end: '2026-01-10T10:00:00+01:00',
    status: 'confirmed',
  };

  it('converts cached Tauri DTO timestamps into CalendarEvent dates', () => {
    const identity = {
      calendarId: 'calendar-1',
      eventId: 'evt-1',
      recurringEventId: 'series-1',
      originalStartTime: '2026-01-10T09:00:00+01:00',
      etag: '"etag-1"',
    };
    const updated = '2026-01-09T12:00:00.000Z';

    expect(mapCachedCalendarEvents([{ ...dto, identity, updated }])).toEqual([
      { ...dto, identity, updated, start: new Date(dto.start), end: new Date(dto.end) },
    ]);
  });

  it('keeps legacy nullable identity fields visible without inventing an ETag', () => {
    const identity = {
      calendarId: 'legacy-calendar',
      eventId: 'legacy-event',
      recurringEventId: null,
      originalStartTime: null,
      etag: null,
    };

    const [event] = mapCachedCalendarEvents([{ ...dto, identity }]);

    expect(event.identity).toEqual(identity);
    expect(event.summary).toBe(dto.summary);
  });
});
