import { describe, it, expect } from 'vitest';
import { groupByStudio, filterByDateRange, filterByStudio } from '../../src/lib/invoice/grouper.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';

const classes = [
  parsedClass({ studioName: 'Zen Yoga', date: '2026-01-05', startTime: '09:00' }),
  parsedClass({ studioName: 'Power House', date: '2026-01-03', startTime: '18:00' }),
  parsedClass({ studioName: 'Zen Yoga', date: '2026-01-03', startTime: '10:00' }),
  parsedClass({ studioName: 'Power House', date: '2026-01-10', startTime: '14:00' }),
];

describe('groupByStudio', () => {
  it('groups classes by studio and sorts each group by date then time', () => {
    const groups = groupByStudio(classes);

    expect([...groups.keys()].sort()).toEqual(['Power House', 'Zen Yoga']);
    expect(groups.get('Zen Yoga')!.map((c) => c.date)).toEqual(['2026-01-03', '2026-01-05']);
    expect(groups.get('Power House')).toHaveLength(2);
  });
});

describe('filterByDateRange', () => {
  it('keeps only classes inside the inclusive range', () => {
    expect(filterByDateRange(classes, '2026-01-01', '2026-01-05')).toHaveLength(3);
    expect(filterByDateRange(classes, '2026-01-06', '2026-01-15')).toEqual([classes[3]]);
  });
});

describe('filterByStudio', () => {
  it('filters to specified studio', () => {
    expect(filterByStudio(classes, 'Zen Yoga')).toEqual([classes[0], classes[2]]);
  });
});
