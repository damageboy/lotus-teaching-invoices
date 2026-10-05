import { describe, expect, it } from 'vitest';
import { parseStudentDescription } from '../../src/lib/calendar/edit-format.js';

describe('parseStudentDescription', () => {
  it.each([
    ['9', { studentCount: 9, ambiguous: false }],
    [' 9 ', { studentCount: 9, ambiguous: false }],
    ['9/30EUR', { studentCount: 9, rateOverride: 30, ambiguous: false }],
    [' 9 / 30.50 eur ', { studentCount: 9, rateOverride: 30.5, ambiguous: false }],
    ['0/30.123EUR', { studentCount: 0, rateOverride: 30.123, ambiguous: false }],
    ['students: 9', { studentCount: 9, ambiguous: false }],
    ['9 students at 30 euros', { studentCount: null, ambiguous: true }],
  ])('parses %j', (raw, expected) => {
    expect(parseStudentDescription(raw)).toEqual(expected);
  });
});
