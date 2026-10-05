import { describe, it, expect } from 'vitest';
import { generateInvoice } from '../../src/lib/invoice/generator.js';
import { ParsedClass } from '../../src/lib/types.js';
import { studio } from '../helpers/config-fixtures.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';

const studioConfig = studio({
  rateTiers: [
    { minStudents: 1, maxStudents: 5, rate: 80 },
    { minStudents: 6, maxStudents: 10, rate: 100 },
    { minStudents: 11, maxStudents: null, rate: 120 },
  ],
});
const period = { from: '2026-01-01', to: '2026-01-31' };

const zen = (date: string, studentCount: number, overrides: Partial<ParsedClass> = {}) =>
  parsedClass({
    studioName: 'Zen Yoga',
    classType: 'Vinyasa Flow',
    date,
    studentCount,
    ...overrides,
  });

const classes = [
  zen('2026-01-03', 8),
  zen('2026-01-05', 3, { classType: 'Yin Yoga' }),
  zen('2026-01-10', 12),
];

const generate = (input: ParsedClass[] = classes, studio = 'Zen Yoga') =>
  generateInvoice(studio, input, studioConfig, period);

describe('generateInvoice', () => {
  it('builds a tier-priced invoice for the period', () => {
    const { invoice } = generate();

    expect(invoice).toMatchObject({
      studioName: 'Zen Yoga',
      invoicePeriod: period,
      totalClasses: 3,
    });
    expect(invoice.generatedAt).toBeDefined();
    expect(invoice.classes.map((line) => line.rateApplied)).toEqual([100, 80, 120]);
    expect(invoice.totalAmount).toBe(300);
    expect(invoice.classes.every((line) => line.location === undefined)).toBe(true);
  });

  it('records the current local date as the invoice issue date', () => {
    const { invoice } = generateInvoice('Zen Yoga', classes, studioConfig, period, {
      now: new Date('2026-05-26T12:34:56.000Z'),
    });

    expect(invoice.issueDate).toBe('2026-05-26');
  });

  it('handles empty classes array', () => {
    const { invoice } = generate([]);

    expect(invoice).toMatchObject({ totalClasses: 0, totalAmount: 0, classes: [] });
  });

  it('skips classes with 0 students and warns', () => {
    const { invoice, warnings } = generate([zen('2026-01-03', 8), zen('2026-01-05', 0)]);

    expect(invoice.totalClasses).toBe(1);
    expect(warnings.map((warning) => warning.code)).toEqual(['ZERO_STUDENTS']);
  });

  it('preserves location in invoice line items', () => {
    const { invoice } = generate(
      [
        zen('2026-01-08', 7, { studioName: 'YFD', classType: 'Vinyasa', location: 'mitte' }),
        zen('2026-01-14', 4, { studioName: 'YFD', classType: 'Hatha', location: 'schoeneberg' }),
      ],
      'YFD'
    );

    expect(invoice.classes).toMatchObject([
      { location: 'mitte', classType: 'Vinyasa' },
      { location: 'schoeneberg', classType: 'Hatha' },
    ]);
  });
});
