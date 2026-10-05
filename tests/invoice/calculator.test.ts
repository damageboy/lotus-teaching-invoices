import { describe, it, expect } from 'vitest';
import { findRate, computeStudioStats } from '../../src/lib/invoice/calculator.js';
import { RateTier } from '../../src/lib/types.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';

const tiers: RateTier[] = [
  { minStudents: 1, maxStudents: 5, rate: 80 },
  { minStudents: 6, maxStudents: 10, rate: 100 },
  { minStudents: 11, maxStudents: null, rate: 120 },
];

const withStudents = (...counts: number[]) =>
  counts.map((studentCount, day) =>
    parsedClass({ studioName: 'Zen Yoga', date: `2026-01-${10 + day}`, studentCount })
  );

describe('findRate', () => {
  it.each([
    [1, 80],
    [5, 80],
    [6, 100],
    [10, 100],
    [11, 120],
    [100, 120],
  ])('prices %i students at %i', (students, rate) => {
    expect(findRate(tiers, students)).toBe(rate);
  });

  it('throws for 0 students (below all tiers)', () => {
    expect(() => findRate(tiers, 0)).toThrow('No matching rate tier');
  });
});

describe('computeStudioStats', () => {
  it('sums rates, counts classes, and averages', () => {
    expect(computeStudioStats(withStudents(8, 3, 12), tiers)).toMatchObject({
      totalAmount: 300,
      classCount: 3,
      avgPerClass: 100,
    });
  });

  it('skips zero-student classes', () => {
    expect(computeStudioStats(withStudents(8, 3, 12, 0), tiers)).toMatchObject({
      totalAmount: 300,
      classCount: 3,
    });
  });

  it('skips classes with no matching rate tier', () => {
    const tiersFromTwo = [{ ...tiers[0], minStudents: 2 }, ...tiers.slice(1)];

    expect(computeStudioStats(withStudents(8, 3, 12, 1), tiersFromTwo)).toMatchObject({
      totalAmount: 300,
      classCount: 3,
    });
  });

  it('returns zeros for empty input', () => {
    expect(computeStudioStats([], tiers)).toMatchObject({
      totalAmount: 0,
      classCount: 0,
      avgPerClass: 0,
    });
  });
});
