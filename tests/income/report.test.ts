import { describe, it, expect } from 'vitest';
import { buildIncomeReport, buildIncomeYears } from '../../src/lib/income/report.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { appConfig, studio } from '../helpers/config-fixtures.js';

const config = appConfig({
  studios: {
    Alpha: studio({
      fullName: 'Alpha',
      rateTiers: [{ minStudents: 1, maxStudents: null, rate: 100 }],
      color: '#059669',
    }),
    Beta: studio({ fullName: 'Beta', color: '#0284c7' }),
  },
});

const lesson = (studioName: string, date: string) => parsedClass({ studioName, date });
const classes = [
  lesson('Alpha', '2025-01-10'),
  lesson('Alpha', '2026-01-10'),
  lesson('Beta', '2026-01-11'),
  lesson('Beta', '2026-02-11'),
];

describe('buildIncomeReport', () => {
  it('builds monthly stacked totals by studio with YoY only where a prior year exists', () => {
    const report = buildIncomeReport(classes, config, 2026);

    expect(report.months[0]).toMatchObject({
      monthName: 'Jan',
      total: 150,
      studios: [
        { studioName: 'Alpha', total: 100, color: '#059669' },
        { studioName: 'Beta', total: 50, color: '#0284c7' },
      ],
      yoyPercent: 50,
      yoyLabel: '+50%',
    });
    expect(report.months[1]).toMatchObject({ yoyPercent: null, yoyLabel: 'n/a' });
    expect(report.yearTotal).toBe(200);
  });

  it('does not compute YoY for previous-year view', () => {
    const report = buildIncomeReport(classes, config, 2025);

    expect(report.months[0]).toMatchObject({ total: 100, yoyPercent: null, yoyLabel: 'n/a' });
  });
});

describe('buildIncomeYears', () => {
  it('returns years with historical data and excludes future recurring classes', () => {
    const years = buildIncomeYears(
      [
        ...classes,
        lesson('Alpha', '2026-07-10'),
        lesson('Alpha', '2027-01-10'),
        lesson('Alpha', '2024-05-10'),
      ],
      '2026-06-01'
    );

    expect(years).toEqual([2026, 2025, 2024]);
  });
});
