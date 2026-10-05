import { describe, expect, it } from 'vitest';
import { getRateTierValidation } from '../../src/lib/config/rateTiers.js';
import { RateTier } from '../../src/lib/types.js';

const tier = (minStudents: number, maxStudents: number | null, rate = 80): RateTier => ({
  minStudents,
  maxStudents,
  rate,
});

describe('getRateTierValidation', () => {
  it.each([
    ['contiguous tiers that start at 1 and end unbounded', [tier(1, 5), tier(6, null)]],
    ['decimal rates', [tier(1, null, 32.5)]],
  ])('accepts %s', (_, tiers) => {
    expect(getRateTierValidation(tiers).isValid).toBe(true);
  });

  it.each([
    [
      'first tier minStudents above 1',
      [tier(2, 5), tier(6, null)],
      [[0, 'minStudents', 'First tier']],
    ],
    ['bounded last tiers', [tier(1, 5)], [[0, 'maxStudents', 'Last tier']]],
    [
      'mid-tier gaps and overlaps on the touching min input',
      [tier(1, 5), tier(7, 10), tier(10, null)],
      [
        [1, 'minStudents', '6'],
        [2, 'minStudents', '11'],
      ],
    ],
    [
      'incomplete numeric fields',
      [tier(Number.NaN, 5), tier(6, null, Number.NaN)],
      [
        [0, 'minStudents', 'required'],
        [1, 'rate', 'required'],
      ],
    ],
  ] as const)('rejects %s', (_, tiers, errors) => {
    const validation = getRateTierValidation([...tiers]);

    expect(validation.isValid).toBe(false);
    for (const [index, field, message] of errors) {
      expect(validation.tierErrors[index][field]).toContain(message);
    }
  });
});
