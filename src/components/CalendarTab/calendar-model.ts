import type { ParsedClass, StudioConfig } from '../../lib/types.js';
import { localDateString } from '../format.js';
import { lessonNeedsConfiguration } from './lesson-value.js';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

interface MonthGridDay {
  day: number;
  date: string;
  lessons: ParsedClass[];
  configuredLessons: ParsedClass[];
  incompleteCount: number;
}

export function buildMonthGrid(
  year: number,
  month: number,
  classes: ParsedClass[],
  studios: Record<string, StudioConfig>
): Array<MonthGridDay | null> {
  const byDate = new Map<string, ParsedClass[]>();
  for (const lesson of classes) {
    const lessons = byDate.get(lesson.date) ?? [];
    lessons.push(lesson);
    byDate.set(lesson.date, lessons);
  }

  const firstDay = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Array<MonthGridDay | null> = [
    ...Array<null>(firstDay).fill(null),
    ...Array.from({ length: daysInMonth }, (_, index) => {
      const day = index + 1;
      const date = localDateString(year, month, day);
      const lessons = byDate.get(date) ?? [];
      return {
        day,
        date,
        lessons,
        configuredLessons: lessons.filter((lesson) => !lesson.unconfigured),
        incompleteCount: lessons.filter((lesson) =>
          lessonNeedsConfiguration(lesson, studios[lesson.studioName])
        ).length,
      };
    }),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function selectedDateForMonth(date: string, year: number, month: number): string {
  const day = Number(date.slice(-2));
  const lastDay = new Date(year, month + 1, 0).getDate();
  return localDateString(year, month, Math.min(day, lastDay));
}

export function initialMobileDate(
  year: number,
  month: number,
  classes: ParsedClass[],
  now: Date
): string {
  if (now.getFullYear() === year && now.getMonth() === month) {
    return localDateString(year, month, now.getDate());
  }

  const firstLesson = classes.map((lesson) => lesson.date).sort()[0];
  return firstLesson ?? localDateString(year, month, 1);
}
