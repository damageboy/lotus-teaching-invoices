import { act, type ComponentProps } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedClass } from '../../src/lib/types.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { studio } from '../helpers/config-fixtures.js';

const restoreEnvironment = installReactTestEnvironment();
Object.defineProperties(window.HTMLElement.prototype, {
  attachEvent: { configurable: true, value: () => {} },
  detachEvent: { configurable: true, value: () => {} },
});
afterAll(() => restoreEnvironment());

const { cleanup, fireEvent, render, screen } = await import('@testing-library/react');
const { CalendarTab } = await import('../../src/components/CalendarTab/index.js');
afterEach(() => cleanup());

const byRole = (role: string, name: string | RegExp) => screen.getByRole(role, { name });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const detailsDialog = () => document.querySelector('[role="dialog"][aria-label="Lesson details"]');

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

async function typeValue(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

/** A date inside the month CalendarTab shows by default. */
function visibleDate(): string {
  const now = new Date();
  const usePrevious = now.getDate() <= 15;
  const date = new Date(now.getFullYear(), now.getMonth() - (usePrevious ? 1 : 0), 16);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-16`;
}

const lessonAt = (overrides: Partial<ParsedClass> = {}) =>
  parsedClass({ date: visibleDate(), ...overrides });

const twoStudios = {
  'Old Studio': studio({ fullName: 'Old Studio', rateTiers: [] }),
  'New Studio': studio({ fullName: 'New Studio', rateTiers: [] }),
};

function renderTab(
  lesson: ParsedClass,
  props: Partial<ComponentProps<typeof CalendarTab>> = {}
): void {
  render(<CalendarTab classes={[lesson]} studios={{}} canEdit {...props} />);
}

const openLesson = (name: RegExp = /Studio.*Flow/i) => click(button(name));

async function pickNewStudio() {
  await openLesson(/Old Studio.*Flow/i);
  await click(button('Fix Studio'));
  await click(byRole('menuitem', 'New Studio'));
}

function valuePreflight(
  lesson: ParsedClass,
  currentDescription: string,
  proposedDescription: string,
  requiresConfirmation = false
) {
  return {
    identity: lesson.eventIdentity,
    currentDescription,
    proposedDescription,
    requiresConfirmation,
  };
}

describe('calendar occurrence editing', () => {
  it('opens a lesson card and reassigns this occurrence to a configured studio', async () => {
    const lesson = lessonAt({ studioName: 'Old Studio', sourceSummary: 'Old Studio / Flow' });
    const onReassignStudio = vi.fn(async () => {});
    renderTab(lesson, { studios: twoStudios, onReassignStudio });

    await pickNewStudio();

    expect(onReassignStudio).toHaveBeenCalledWith(lesson, 'New Studio');
    expect(detailsDialog()).toBeNull();
  });

  it('keeps the lesson card open and shows a save conflict', async () => {
    renderTab(lessonAt({ studioName: 'Old Studio' }), {
      studios: twoStudios,
      onReassignStudio: async () => {
        throw { code: 'conflict', message: 'This lesson changed. Refresh and try again.' };
      },
    });

    await pickNewStudio();

    expect(screen.getByRole('alert').textContent).toContain(
      'This lesson changed. Refresh and try again.'
    );
    expect(detailsDialog()).not.toBeNull();
  });

  it('returns focus to the lesson when the details card closes', async () => {
    renderTab(lessonAt({ studioName: 'Old Studio' }), { canEdit: false });
    const chip = button(/Old Studio.*Flow/i);

    await click(chip);
    await click(button('Close lesson details'));

    expect(document.activeElement).toBe(chip);
  });

  it('sets a positive student count and saves without warning for a supported description', async () => {
    const lesson = lessonAt({ studentCount: 5, sourceDescription: '5/30EUR' });
    const preflight = valuePreflight(lesson, '5/30EUR', '12/30EUR');
    const onPrepareValueEdit = vi.fn(async () => preflight);
    const onSaveValueEdit = vi.fn(async () => {});
    renderTab(lesson, { onPrepareValueEdit, onSaveValueEdit });

    await openLesson();
    await click(button('Set Students'));
    expect(document.activeElement).toBe(document.querySelector('#lesson-students'));
    await typeValue('#lesson-students', '12');
    await click(button('Save students'));

    expect(onPrepareValueEdit).toHaveBeenCalledWith(lesson, {
      operation: 'setStudents',
      studentCount: 12,
    });
    expect(onSaveValueEdit).toHaveBeenCalledWith(preflight, false);
  });

  it('disables euros until students are valid', async () => {
    renderTab(lessonAt({ studentCount: 0 }));
    await openLesson();

    expect(button('Set Euros…').disabled).toBe(true);
  });

  it('validates the student input in a viewport-bounded modal and returns focus when it closes', async () => {
    renderTab(lessonAt({ studentCount: 5 }));
    await openLesson();
    const opener = button('Set Students');
    await click(opener);
    const dialog = byRole('dialog', 'Set students');
    expect(dialog.className).toContain('max-h-[calc(100dvh-2rem)]');
    expect(dialog.className).toContain('overflow-y-auto');
    await typeValue('#lesson-students', '0');

    expect(button('Save students').disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('Enter a positive whole number.');
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(document.querySelector('[role="dialog"][aria-label="Set students"]')).toBeNull();
    expect(detailsDialog()).not.toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('warns before replacing an unsupported description', async () => {
    const lesson = lessonAt({ studentCount: 5, sourceDescription: 'students: 5' });
    const preflight = valuePreflight(lesson, 'students: 5', '9', true);
    const onSaveValueEdit = vi.fn(async () => {});
    renderTab(lesson, { onPrepareValueEdit: async () => preflight, onSaveValueEdit });

    await openLesson();
    await click(button('Set Students'));
    await typeValue('#lesson-students', '9');
    await click(button('Save students'));

    expect(byRole('dialog', 'Replace calendar description?').textContent).toContain('students: 5');
    expect(onSaveValueEdit).not.toHaveBeenCalled();
    await click(button('Replace description'));
    expect(onSaveValueEdit).toHaveBeenCalledWith(preflight, true);
  });

  it.each([
    [
      'sets',
      lessonAt({ studentCount: 9, sourceDescription: '9' }),
      async () => {
        await typeValue('#lesson-euros', '30.50');
        await click(button('Save euros'));
      },
      { operation: 'setEuroOverride', studentCount: 9, euroOverride: '30.50' },
    ],
    [
      'clears',
      lessonAt({ studentCount: 9, sourceDescription: '9/30.5EUR', rateOverride: 30.5 }),
      () => click(button('Use configured rate')),
      { operation: 'useConfiguredRate', studentCount: 9 },
    ],
  ])('%s the euro override for a lesson with students', async (_action, lesson, perform, edit) => {
    const onPrepareValueEdit = vi.fn(async () => valuePreflight(lesson, '', ''));
    renderTab(lesson, { onPrepareValueEdit, onSaveValueEdit: vi.fn(async () => {}) });

    await openLesson();
    await click(button('Set Euros…'));
    await perform();

    expect(onPrepareValueEdit).toHaveBeenCalledWith(lesson, edit);
  });

  it('confirms the impact before reassigning an entire recurring series', async () => {
    const lesson = lessonAt({
      studioName: 'Old Studio',
      eventIdentity: {
        calendarId: 'calendar-1',
        eventId: 'instance-1',
        recurringEventId: 'master-1',
        originalStartTime: '2026-08-16T09:00:00+02:00',
        etag: 'instance-etag',
      },
    });
    const preflight = {
      calendarId: 'calendar-1',
      selectedEventId: 'instance-1',
      masterEventId: 'master-1',
      masterEtag: 'master-etag',
      currentSummary: 'Old Studio / Flow',
      proposedSummary: 'New Studio / Flow',
      instanceCount: 4,
      titleExceptionCount: 1,
    };
    const onPrepareSeriesStudioEdit = vi.fn(async () => preflight);
    const onSaveSeriesStudioEdit = vi.fn(async () => false);
    renderTab(lesson, {
      studios: twoStudios,
      onReassignStudio: async () => {},
      onPrepareSeriesStudioEdit,
      onSaveSeriesStudioEdit,
    });

    await pickNewStudio();
    expect(byRole('dialog', 'Reassign recurring lesson')).toBeTruthy();

    await click(button('Entire series'));
    expect(onPrepareSeriesStudioEdit).toHaveBeenCalledWith(lesson, 'New Studio');
    const confirmation = byRole('dialog', 'Update entire series?').textContent;
    expect(confirmation).toContain('update 3 of 4 loaded lessons');
    expect(confirmation).toContain('1 custom title exception');

    await click(button('Update entire series'));
    expect(onSaveSeriesStudioEdit).toHaveBeenCalledWith(preflight);
  });

  it('can limit a recurring studio change to this event', async () => {
    const lesson = lessonAt({
      studioName: 'Old Studio',
      eventIdentity: {
        calendarId: 'calendar-1',
        eventId: 'instance-1',
        recurringEventId: 'master-1',
        etag: 'instance-etag',
      },
    });
    const onReassignStudio = vi.fn(async () => {});
    renderTab(lesson, { studios: twoStudios, onReassignStudio });

    await pickNewStudio();
    await click(button('This event'));

    expect(onReassignStudio).toHaveBeenCalledWith(lesson, 'New Studio');
  });
});
