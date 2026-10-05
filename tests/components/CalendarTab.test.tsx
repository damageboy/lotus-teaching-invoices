import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalendarTab } from '../../src/components/CalendarTab/index.js';
import { CalendarGrid } from '../../src/components/CalendarTab/CalendarGrid.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { studio } from '../helpers/config-fixtures.js';

(globalThis as unknown as { React: typeof React }).React = React;

/** The month CalendarTab shows by default: the previous month until the 16th. */
function visibleMonthPrefix(): string {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth() - (now.getDate() <= 15 ? 1 : 0), 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function markerCount(markup: string): number {
  return markup.match(/data-unconfigured-marker="true"/g)?.length ?? 0;
}

const studios = {
  Studio: studio({ rateTiers: [{ minStudents: 2, maxStudents: null, rate: 40 }] }),
};

function renderGrid(classes: Parameters<typeof parsedClass>[0][]): string {
  return renderToStaticMarkup(
    <CalendarGrid
      year={2026}
      month={7}
      classes={classes.map(parsedClass)}
      studios={studios}
      colorMap={{}}
    />
  );
}

describe('CalendarTab', () => {
  afterEach(() => vi.useRealTimers());

  it('marks each past desktop day containing an unconfigured or valueless class', () => {
    vi.useFakeTimers({ now: new Date('2026-08-24T12:00:00+02:00') });
    const markup = renderGrid([
      { date: '2026-08-06', studentCount: 1, rateOverride: 55 },
      { date: '2026-08-10', studentCount: 0 },
      { date: '2026-08-11', studentCount: 1 },
      {
        date: '2026-08-12',
        studentCount: 8,
        eventIdentity: { calendarId: 'fixture-calendar', eventId: 'configured-mixed' },
      },
      {
        date: '2026-08-12',
        studioName: 'Unknown Studio',
        studentCount: 8,
        rateOverride: 55,
        unconfigured: true,
        eventIdentity: { calendarId: 'fixture-calendar', eventId: 'unconfigured-mixed' },
      },
    ]);

    expect(markerCount(markup)).toBe(3);
  });

  it('does not mark incomplete desktop days today or in the future', () => {
    vi.useFakeTimers({ now: new Date('2026-08-24T12:00:00+02:00') });
    const markup = renderGrid([
      { date: '2026-08-24', studentCount: 0 },
      { date: '2026-08-25', studentCount: 0 },
    ]);

    expect(markerCount(markup)).toBe(0);
  });

  it('renders when a visible class has no matching rate tier', () => {
    const studios = {
      eddy: studio({
        fullName: 'eddy',
        rateTiers: [
          { minStudents: 2, maxStudents: 7, rate: 30 },
          { minStudents: 8, maxStudents: null, rate: 40 },
        ],
      }),
    };
    const classes = [
      parsedClass({ studioName: 'eddy', date: `${visibleMonthPrefix()}-26`, studentCount: 1 }),
    ];

    expect(() =>
      renderToStaticMarkup(React.createElement(CalendarTab, { classes, studios }))
    ).not.toThrow();
  });
});
