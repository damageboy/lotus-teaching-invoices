import { describe, it, expect } from 'vitest';
import { extractClasses } from '../../src/lib/calendar/parser.js';
import { calendarEvent } from '../helpers/calendar-fixtures.js';

const event = (
  summary: string,
  description: string,
  date = '2026-01-03',
  start = '09:00',
  end = '10:15'
) =>
  calendarEvent({
    summary,
    description,
    start: new Date(`${date}T${start}:00`),
    end: new Date(`${date}T${end}:00`),
  });

const testEvents = [
  event('Zen Yoga / Vinyasa Flow', '8'),
  event('Power House / HIIT Yoga', '6', '2026-01-07'),
  event('Zen Yoga / Hatha', '', '2026-01-15'),
  event('Unknown Studio / Mystery Class', '5', '2026-01-20'),
  event('No Separator Here', '5', '2026-01-25'),
  event('YFD / mitte / Vinyasa', '7', '2026-01-08', '17:00', '18:15'),
  event('YFD / schoeneberg / Hatha', '4', '2026-01-14', '17:00', '18:15'),
];

const knownStudios = new Map([
  ['zen yoga', 'Zen Yoga'],
  ['power house', 'Power House'],
]);

describe('extractClasses', () => {
  it('parses studio name, class type, date, and times', () => {
    const { classes } = extractClasses(testEvents, knownStudios);

    expect(classes.find((c) => c.classType === 'Vinyasa Flow')).toMatchObject({
      studioName: 'Zen Yoga',
      date: '2026-01-03',
      startTime: '09:00',
      endTime: '10:15',
      studentCount: 8,
    });
    expect(
      classes.filter((c) => c.studioName === 'Zen Yoga').every((c) => c.location === undefined)
    ).toBe(true);
  });

  it('includes unknown studio as unconfigured class (not a warning)', () => {
    const { classes, warnings } = extractClasses(testEvents, knownStudios);
    expect(warnings.some((w) => w.code === 'UNKNOWN_STUDIO')).toBe(false);
    expect(classes.some((c) => c.unconfigured && c.studioName === 'Unknown Studio')).toBe(true);
  });

  it('retains exact source identity and text for configured and unconfigured classes', () => {
    const configured = calendarEvent({
      identity: {
        calendarId: 'calendar-1',
        eventId: 'configured-1',
        recurringEventId: 'series-1',
        originalStartTime: '2026-01-03T09:00:00+01:00',
        etag: '"configured-etag"',
      },
      summary: '  Zen Yoga  /  Vinyasa Flow  ',
      description: ' students: 9 ',
    });
    const unconfigured = calendarEvent({
      identity: { calendarId: 'calendar-1', eventId: 'unconfigured-1' },
      summary: '  New Studio  /  Mystery Class  ',
      description: ' 7/45EUR ',
    });

    const { classes } = extractClasses([configured, unconfigured], knownStudios);

    expect(classes).toHaveLength(2);
    expect(classes[0]).toMatchObject({
      eventIdentity: configured.identity,
      sourceSummary: configured.summary,
      sourceDescription: configured.description,
      studioName: 'Zen Yoga',
      classType: 'Vinyasa Flow',
    });
    expect(classes[1]).toMatchObject({
      eventIdentity: unconfigured.identity,
      sourceSummary: unconfigured.summary,
      sourceDescription: unconfigured.description,
      studioName: 'New Studio',
      classType: 'Mystery Class',
      unconfigured: true,
    });
  });

  it('warns on a missing separator and a missing student count', () => {
    const codes = extractClasses(testEvents, knownStudios).warnings.map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining(['NO_SEPARATOR', 'MISSING_STUDENT_COUNT']));
  });

  it('parses multi-location events (2 slashes)', () => {
    const studios = new Map([...knownStudios, ['yfd', 'YFD']]);
    const { classes } = extractClasses(testEvents, studios);

    expect(classes.filter((c) => c.studioName === 'YFD')).toMatchObject([
      { location: 'mitte', classType: 'Vinyasa' },
      { location: 'schoeneberg', classType: 'Hatha' },
    ]);
  });

  it.each([
    ['9/30EUR', 9, 30],
    ['5 / 45.50 eur', 5, 45.5],
    ['7', 7, undefined],
    ['students: 9', 9, undefined],
    ['9 / 30.123 eur', 9, 30.123],
  ])(
    'parses description %j as %i students with rate override %s',
    (description, students, rate) => {
      const { classes, warnings } = extractClasses(
        [event('Zen Yoga / Hatha', description)],
        knownStudios
      );

      expect(classes).toHaveLength(1);
      expect(classes[0].studentCount).toBe(students);
      expect(classes[0].rateOverride).toBe(rate);
      expect(warnings).toHaveLength(0);
    }
  );
});
