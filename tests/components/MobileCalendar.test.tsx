import { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { studio } from '../helpers/config-fixtures.js';
import type { ParsedClass } from '../../src/lib/types.js';
import {
  buildMonthGrid,
  initialMobileDate,
} from '../../src/components/CalendarTab/calendar-model.js';
import { lessonExpectedAmount } from '../../src/components/CalendarTab/lesson-value.js';
import { CalendarTab } from '../../src/components/CalendarTab/index.js';
import { UnconfiguredMarker } from '../../src/components/CalendarTab/UnconfiguredMarker.js';

const restoreEnvironment = installReactTestEnvironment();
Object.defineProperties(window.HTMLElement.prototype, {
  attachEvent: { configurable: true, value: () => {} },
  detachEvent: { configurable: true, value: () => {} },
});

const { render, cleanup, screen, fireEvent } = await import('@testing-library/react');
const namedButton = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const namedElement = (role: 'dialog', name: string | RegExp) => screen.getByRole(role, { name });
const lessonRowName = 'Open lesson details: Studio, Flow, 17:00, 8 students, €55.00 expected';
const markerCount = (element: Element) =>
  element.querySelectorAll('[data-unconfigured-marker="true"]').length;
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

async function pressTab(shiftKey = false) {
  const event = new window.KeyboardEvent('keydown', {
    key: 'Tab',
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    document.dispatchEvent(event);
    await Promise.resolve();
  });
  return event;
}

async function typeValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const inputConstructor = input.ownerDocument.defaultView!.HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(inputConstructor.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new input.ownerDocument.defaultView!.Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

function setTestTime(now: Date) {
  vi.useRealTimers();
  vi.useFakeTimers({ now });
}

function studioWithRate(rate: number, minStudents = 1, maxStudents: number | null = null) {
  return studio({ rateTiers: [{ minStudents, maxStudents, rate }] });
}

/** A lesson with a unique event id, required when several share one date. */
function lesson(eventId: string, overrides: Partial<ParsedClass>): ParsedClass {
  return parsedClass({ eventIdentity: { calendarId: 'fixture-calendar', eventId }, ...overrides });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
afterAll(() => restoreEnvironment());

describe('mobile calendar presentation helpers', () => {
  it('renders the shared unconfigured marker with optional date metadata', () => {
    render(<UnconfiguredMarker className="fixture-marker" dateMarker />);

    const marker = document.querySelector('svg');
    expect(marker?.getAttribute('aria-hidden')).toBe('true');
    expect(marker?.getAttribute('viewBox')).toBe('0 0 12 12');
    expect(marker?.getAttribute('data-unconfigured-marker')).toBe('true');
    expect(marker?.classList.contains('fixture-marker')).toBe(true);
    expect(marker?.querySelectorAll('circle')).toHaveLength(1);
    expect(marker?.querySelectorAll('path')).toHaveLength(1);
  });
});

describe('mobile calendar derivations', () => {
  it('selects today, then the first lesson, then the first day of the month', () => {
    const lessons = [parsedClass({ date: '2026-08-24' })];

    expect(initialMobileDate(2026, 7, lessons, new Date('2026-08-22T12:00:00+02:00'))).toBe(
      '2026-08-22'
    );
    expect(initialMobileDate(2026, 7, lessons, new Date('2026-09-01T12:00:00+02:00'))).toBe(
      '2026-08-24'
    );
    expect(initialMobileDate(2026, 7, [], new Date('2026-09-01T12:00:00+02:00'))).toBe(
      '2026-08-01'
    );
  });

  it('builds one Monday-first month model for both calendar presenters', () => {
    const configuredLesson = parsedClass({
      date: '2024-02-01',
      studioName: 'Configured',
      unconfigured: false,
    });
    const incompleteLesson = parsedClass({
      date: '2024-02-29',
      studioName: 'Missing',
      unconfigured: true,
    });

    const cells = buildMonthGrid(2024, 1, [configuredLesson, incompleteLesson], {
      Configured: studioWithRate(55),
    });

    expect(cells).toHaveLength(35);
    expect(cells.slice(0, 3)).toEqual([null, null, null]);
    expect(cells[3]).toEqual({
      day: 1,
      date: '2024-02-01',
      lessons: [configuredLesson],
      configuredLessons: [configuredLesson],
      incompleteCount: 0,
    });
    expect(cells[31]).toEqual({
      day: 29,
      date: '2024-02-29',
      lessons: [incompleteLesson],
      configuredLessons: [],
      incompleteCount: 1,
    });
    expect(cells.slice(32)).toEqual([null, null, null]);
  });

  it('uses overrides and matching tiers, and leaves unavailable amounts blank', () => {
    expect(lessonExpectedAmount(parsedClass({ studentCount: 8 }), studioWithRate(55))).toBe(55);
    expect(
      lessonExpectedAmount(parsedClass({ studentCount: 8, rateOverride: 61.5 }), studioWithRate(55))
    ).toBe(61.5);
    expect(lessonExpectedAmount(parsedClass({ studentCount: 8, rateOverride: 61.5 }))).toBe(61.5);
    expect(lessonExpectedAmount(parsedClass({ studentCount: 0 }), studioWithRate(55))).toBeNull();
    expect(
      lessonExpectedAmount(parsedClass({ studentCount: 8 }), studioWithRate(55, 1, 7))
    ).toBeNull();
  });
});

describe('CalendarTab mobile presentation', () => {
  const studios = { Studio: studioWithRate(55) };
  const classes: ParsedClass[] = [
    parsedClass({ date: '2026-08-24', studentCount: 8, startTime: '17:00' }),
    parsedClass({ date: '2026-08-18', studentCount: 6, startTime: '09:00' }),
  ];

  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-08-24T12:00:00+02:00') }));

  it('selects the first loaded lesson when an initially empty past month receives cache data', () => {
    setTestTime(new Date('2026-09-01T12:00:00+02:00'));
    const view = render(<CalendarTab layout="mobile" classes={[]} studios={studios} />);
    expect(namedButton('August 1, 2026').getAttribute('aria-pressed')).toBe('true');

    view.rerender(<CalendarTab layout="mobile" classes={classes} studios={studios} />);

    expect(namedButton('August 18, 2026').getAttribute('aria-pressed')).toBe('true');
  });

  it('does not replace a date the user selected before cache data arrives', async () => {
    setTestTime(new Date('2026-09-01T12:00:00+02:00'));
    const view = render(<CalendarTab layout="mobile" classes={[]} studios={studios} />);
    await click(namedButton('August 3, 2026'));

    view.rerender(<CalendarTab layout="mobile" classes={classes} studios={studios} />);

    expect(document.body.textContent).toContain('Monday, August 3, 2026');
  });

  it('distinguishes today by shape and gives month days 48-pixel touch targets', () => {
    render(<CalendarTab layout="mobile" classes={classes} studios={studios} />);

    const today = namedButton('August 24, 2026');
    for (const utility of ['ring-slate-900', 'underline', 'min-h-12', 'min-w-12']) {
      expect(today.className).toContain(utility);
    }
  });

  it('presents lesson editing as a sheet and keeps the shared student edit callback', async () => {
    const lesson = classes[0];
    const preflight = {
      identity: lesson.eventIdentity,
      currentDescription: lesson.sourceDescription,
      proposedDescription: '12',
      requiresConfirmation: false,
    };
    const onPrepareValueEdit = vi.fn(async () => preflight);
    const onSaveValueEdit = vi.fn(async () => {});
    render(
      <CalendarTab
        layout="mobile"
        classes={classes}
        studios={studios}
        canEdit
        onPrepareValueEdit={onPrepareValueEdit}
        onSaveValueEdit={onSaveValueEdit}
      />
    );

    await click(namedButton('August 24, 2026'));
    await click(namedButton(lessonRowName));
    const details = namedElement('dialog', 'Lesson details');
    const backdrop = namedButton('Dismiss lesson details');
    const inertCalendar = document.querySelector<HTMLElement>('[inert]');
    expect(details.getAttribute('data-presentation')).toBe('sheet');
    expect(details.getAttribute('aria-modal')).toBeNull();
    expect(details.classList.contains('z-40')).toBe(true);
    expect(details.classList.contains('bottom-[var(--mobile-navigation-height)]')).toBe(true);
    expect(details.className).not.toContain('safe-area-inset-bottom');
    expect(backdrop.classList.contains('z-30')).toBe(true);
    expect(backdrop.classList.contains('bottom-[var(--mobile-navigation-height)]')).toBe(true);
    expect(inertCalendar?.contains(document.querySelector('[aria-label="Agenda"]'))).toBe(true);
    expect(inertCalendar?.contains(details)).toBe(false);
    expect(
      [...details.querySelectorAll<HTMLButtonElement>('button')].every((button) =>
        button.classList.contains('min-h-12')
      )
    ).toBe(true);

    await click(namedButton('Set Students'));
    const studentDialog = namedElement('dialog', 'Set students');
    expect(
      [...studentDialog.querySelectorAll<HTMLButtonElement>('button')].every((button) =>
        button.className.includes('min-h-12')
      )
    ).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#lesson-students')?.className).toContain(
      'text-base'
    );
    expect(document.querySelector<HTMLInputElement>('#lesson-students')?.className).toContain(
      'min-h-12'
    );
    await typeValue(document.querySelector<HTMLInputElement>('#lesson-students')!, '12');
    await click(namedButton('Save students'));

    expect(onPrepareValueEdit).toHaveBeenCalledWith(lesson, {
      operation: 'setStudents',
      studentCount: 12,
    });
    expect(onSaveValueEdit).toHaveBeenCalledWith(preflight, false);
  });

  it('initially focuses the non-modal lesson sheet without trapping Tab', async () => {
    render(<CalendarTab layout="mobile" classes={classes} studios={studios} canEdit />);
    await click(namedButton('August 24, 2026'));
    await click(namedButton(lessonRowName));
    const details = namedElement('dialog', 'Lesson details');
    expect(document.activeElement).toBe(details);

    const backwardTab = await pressTab(true);
    expect(backwardTab.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(details);

    namedButton('Set Euros…').focus();
    const forwardTab = await pressTab();
    expect(forwardTab.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(namedButton('Set Euros…'));
  });

  it('shows the empty selected-day state while retaining month navigation', async () => {
    render(<CalendarTab layout="mobile" classes={classes} studios={studios} />);

    await click(namedButton('August 23, 2026'));
    expect(document.body.textContent).toContain('No lessons on this day');
    expect(namedButton('Previous month')).toBeTruthy();
    expect(namedButton('Next month')).toBeTruthy();
  });

  it('marks unconfigured month dates without treating them as configured studios', () => {
    const configured = lesson('configured-6', { date: '2026-08-06' });
    const view = render(
      <CalendarTab
        layout="mobile"
        classes={[
          configured,
          lesson('unconfigured-12-a', {
            date: '2026-08-12',
            studioName: 'Unknown One',
            unconfigured: true,
          }),
          lesson('unconfigured-12-b', {
            date: '2026-08-12',
            studioName: 'Unknown Two',
            unconfigured: true,
          }),
          lesson('configured-21', { date: '2026-08-21' }),
          lesson('unconfigured-21', {
            date: '2026-08-21',
            studioName: 'Unknown Three',
            unconfigured: true,
          }),
        ]}
        studios={studios}
      />
    );

    // [label, configured studio dots, incomplete markers]
    for (const [label, dots, markers] of [
      ['August 6, 2026', 1, 0],
      ['August 12, 2026, 2 incomplete classes', 0, 1],
      ['August 21, 2026, 1 incomplete class', 1, 1],
    ] as const) {
      const day = namedButton(label);
      expect(day.querySelectorAll('[style]')).toHaveLength(dots);
      expect(markerCount(day)).toBe(markers);
    }
    for (const marker of document.querySelectorAll('[data-unconfigured-marker="true"]')) {
      expect(marker.getAttribute('aria-hidden')).toBe('true');
    }

    const legend = document.querySelector('[aria-label="Studio legend"]')!;
    expect(legend.textContent).toContain('Studio');
    expect(legend.textContent).not.toContain('Unknown');
    expect(markerCount(legend)).toBe(0);
    expect(
      [...legend.querySelectorAll('span')].filter(
        (entry) => entry.textContent?.trim() === 'Unconfigured'
      )
    ).toHaveLength(1);

    view.rerender(<CalendarTab layout="mobile" classes={[configured]} studios={studios} />);
    expect(document.querySelector('[aria-label="Studio legend"]')?.textContent).not.toContain(
      'Unconfigured'
    );
  });

  it('marks past dates whose configured classes have no calculable EUR value', () => {
    const classes = [
      lesson('configured-override', { date: '2026-08-08', studentCount: 1, rateOverride: 55 }),
      lesson('missing-students', { date: '2026-08-09', studentCount: 0 }),
      lesson('ambiguous-students', {
        date: '2026-08-10',
        studentCount: 8,
        ambiguousStudentCount: true,
      }),
      lesson('missing-rate-tier', { date: '2026-08-11', studentCount: 1 }),
    ];

    render(
      <CalendarTab layout="mobile" classes={classes} studios={{ Studio: studioWithRate(55, 2) }} />
    );

    expect(markerCount(namedButton('August 8, 2026'))).toBe(0);
    for (const day of [9, 10, 11]) {
      expect(markerCount(namedButton(`August ${day}, 2026, 1 incomplete class`))).toBe(1);
    }
  });

  it('shows and announces incomplete markers only for dates before today', () => {
    const classes = [
      lesson('unconfigured-past', { date: '2026-08-23', unconfigured: true, rateOverride: 55 }),
      lesson('missing-today', { date: '2026-08-24', studentCount: 0 }),
      lesson('missing-future', { date: '2026-08-25', studentCount: 0 }),
    ];

    render(<CalendarTab layout="mobile" classes={classes} studios={studios} />);

    expect(markerCount(namedButton('August 23, 2026, 1 incomplete class'))).toBe(1);
    expect(markerCount(namedButton('August 24, 2026'))).toBe(0);
    expect(markerCount(namedButton('August 25, 2026'))).toBe(0);
  });

  it('keeps the agenda strip inside the displayed month at its end', async () => {
    setTestTime(new Date('2026-08-31T12:00:00+02:00'));
    render(<CalendarTab layout="mobile" classes={classes} studios={studios} />);
    await click(namedButton('August 31, 2026'));

    const labels = [...document.querySelectorAll('[aria-label="Date selector"] button')].map(
      (button) => button.getAttribute('aria-label')
    );
    expect(labels).toEqual([25, 26, 27, 28, 29, 30, 31].map((day) => `August ${day}, 2026`));
  });

  it('preserves a valid day when month navigation reaches a shorter month', async () => {
    setTestTime(new Date('2026-08-31T12:00:00+02:00'));
    render(<CalendarTab layout="mobile" classes={classes} studios={studios} />);

    await click(namedButton('Next month'));
    expect(document.body.textContent).toContain('September 2026');
    expect(namedButton('September 30, 2026').getAttribute('aria-pressed')).toBe('true');
  });
});
