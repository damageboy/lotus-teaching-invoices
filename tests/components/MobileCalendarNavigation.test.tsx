import { act, useState } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarTab } from '../../src/components/CalendarTab/index.js';
import { LogPanel } from '../../src/components/LogPanel/index.js';
import { MobileAppShell } from '../../src/components/mobile/MobileAppShell.js';
import {
  initialMobileTabState,
  selectMobileTab,
} from '../../src/components/mobile/mobile-tab-state.js';
import type { ParsedClass } from '../../src/lib/types.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { studio } from '../helpers/config-fixtures.js';

const restoreEnvironment = installReactTestEnvironment();
Object.defineProperties(window.HTMLElement.prototype, {
  attachEvent: { configurable: true, value: () => {} },
  detachEvent: { configurable: true, value: () => {} },
  scrollIntoView: { configurable: true, value: () => {} },
});

const baseState = { testBase: true };
let goSpy: ReturnType<typeof vi.spyOn>;
let pushSpy: ReturnType<typeof vi.spyOn>;

const studios = {
  Studio: studio({ rateTiers: [{ minStudents: 1, maxStudents: null, rate: 55 }] }),
};
const lessons: ParsedClass[] = [
  parsedClass({
    date: '2026-08-24',
    startTime: '17:00',
    studentCount: 8,
    eventIdentity: { calendarId: 'fixture-calendar', eventId: 'lesson-24' },
  }),
];
const lessonRowName = 'Open lesson details: Studio, Flow, 17:00, 8 students, €55.00 expected';

const { render, cleanup, screen, fireEvent } = await import('@testing-library/react');
const namedButton = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const namedElement = (role: 'dialog', name: string | RegExp) => screen.getByRole(role, { name });
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

async function pressEscape() {
  await act(async () => {
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await Promise.resolve();
  });
}

// Simulates the browser landing on the history entry at overlay `depth`.
async function back(depth: number) {
  await act(async () => {
    const state = depth === 0 ? baseState : { lotusOverlayDepth: depth };
    window.history.replaceState(state, '');
    window.dispatchEvent(new window.PopStateEvent('popstate', { state }));
    await Promise.resolve();
  });
}

async function openAgenda(date = 'August 24, 2026') {
  await click(namedButton(date));
}

async function openDetails() {
  await click(namedButton(lessonRowName));
}

const calendar = (layout: 'mobile' | 'desktop' = 'mobile', classes = lessons) => (
  <CalendarTab layout={layout} classes={classes} studios={studios} />
);
const detailsDialog = () => document.querySelector('[role="dialog"][aria-label="Lesson details"]');

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-08-24T12:00:00+02:00') });
  window.history.replaceState(baseState, '');
  pushSpy = vi.spyOn(window.history, 'pushState');
  goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  pushSpy.mockRestore();
  goSpy.mockRestore();
  window.history.replaceState(baseState, '');
  vi.useRealTimers();
});

afterAll(() => restoreEnvironment());

describe('mobile Calendar navigation', () => {
  it('pushes one Back entry for Agenda and one for Details, none for strip dates', async () => {
    render(calendar());
    expect(document.querySelector('[aria-label="Month calendar"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Calendar view"]')).toBeNull();

    await openAgenda();
    expect(document.body.textContent).toContain('Monday, August 24, 2026');
    expect(detailsDialog()).toBeNull();
    expect(pushSpy).toHaveBeenCalledTimes(1);

    await click(namedButton('August 23, 2026'));
    expect(document.body.textContent).toContain('No lessons on this day');
    expect(pushSpy).toHaveBeenCalledTimes(1);

    await click(namedButton('August 24, 2026'));
    await openDetails();
    expect(namedElement('dialog', 'Lesson details')).toBeTruthy();
    expect(pushSpy).toHaveBeenCalledTimes(2);
  });

  it('steps Back from Details to Agenda to Month, restoring focus at each level', async () => {
    render(calendar());
    await openAgenda();
    await openDetails();
    const row = namedButton(lessonRowName);

    await back(1);
    expect(detailsDialog()).toBeNull();
    expect(document.querySelector('[aria-label="Agenda"]')).not.toBeNull();
    expect(document.activeElement).toBe(row);

    await back(0);
    expect(document.querySelector('[aria-label="Month calendar"]')).not.toBeNull();
    expect(document.activeElement).toBe(namedButton('August 24, 2026'));
  });

  it('falls back to the Agenda heading when refreshed data removed the lesson row', async () => {
    const view = render(calendar());
    await openAgenda();
    await openDetails();

    view.rerender(calendar('mobile', []));
    await back(1);

    const heading = document.querySelector<HTMLHeadingElement>('[aria-label="Agenda"] h2');
    expect(heading).not.toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it.each(['close', 'backdrop', 'Escape'] as const)(
    'closes Details on %s and pops its own Back entry',
    async (dismissal) => {
      render(calendar());
      await openAgenda();
      await openDetails();

      if (dismissal === 'close') await click(namedButton('Close lesson details'));
      else if (dismissal === 'backdrop') await click(namedButton('Dismiss lesson details'));
      else await pressEscape();

      expect(detailsDialog()).toBeNull();
      expect(document.querySelector('[aria-label="Agenda"]')).not.toBeNull();
      expect(goSpy.mock.calls).toEqual([[-1]]);
    }
  );

  it('resets to Month from the Calendar destination and pops both entries', async () => {
    function CalendarShell() {
      const [tabState, setTabState] = useState(initialMobileTabState);
      return (
        <MobileAppShell
          activeTab={tabState.activeTab}
          onSelectTab={(tab) => setTabState((current) => selectMobileTab(current, tab))}
          calendarLoading={false}
          calendarError={null}
          onRefresh={vi.fn()}
        >
          <CalendarTab
            layout="mobile"
            mobileActivation={tabState.calendarActivation}
            classes={lessons}
            studios={studios}
          />
        </MobileAppShell>
      );
    }

    render(<CalendarShell />);
    await openAgenda();
    await openDetails();

    const calendarDestination = namedButton('Calendar');
    expect(calendarDestination.closest('[inert]')).toBeNull();
    calendarDestination.focus();
    await click(calendarDestination);

    expect(document.querySelector('[aria-label="Month calendar"]')).not.toBeNull();
    expect(detailsDialog()).toBeNull();
    expect(document.activeElement).toBe(calendarDestination);
    expect(goSpy.mock.calls).toEqual([[-2]]);
  });

  it('closes mobile navigation on desktop while preserving the displayed month', async () => {
    const septemberLessons = lessons.map((lesson) => ({ ...lesson, date: '2026-09-24' }));
    const view = render(
      <CalendarTab layout="mobile" classes={septemberLessons} studios={studios} />
    );
    await click(namedButton('Next month'));
    await openAgenda('September 24, 2026');
    await openDetails();

    view.rerender(<CalendarTab layout="desktop" classes={septemberLessons} studios={studios} />);
    await act(async () => Promise.resolve());

    expect(document.body.textContent).toContain('September 2026');
    expect(document.querySelector('[aria-label="Agenda"]')).toBeNull();
    expect(detailsDialog()).toBeNull();
    expect(goSpy.mock.calls).toEqual([[-2]]);

    await click(namedButton(/Studio, Flow/));
    expect(pushSpy).toHaveBeenCalledTimes(2);
  });

  it('clears desktop lesson details across a mobile responsive round trip', async () => {
    const view = render(calendar('desktop'));

    await click(namedButton(/Studio, Flow/));
    expect(detailsDialog()).not.toBeNull();

    view.rerender(calendar());
    view.rerender(calendar('desktop'));

    expect(detailsDialog()).toBeNull();
  });

  it('pops its entry when the mounted Calendar goes away', async () => {
    const view = render(calendar());
    await openAgenda();

    view.rerender(<div>Invoices</div>);
    await act(async () => Promise.resolve());

    expect(goSpy.mock.calls).toEqual([[-1]]);
  });

  it('lets Logs consume their Back entry before Calendar returns to Month', async () => {
    render(
      <>
        {calendar()}
        <LogPanel layout="mobile" />
      </>
    );
    await openAgenda();
    await click(namedButton('Open logs'));
    expect(namedElement('dialog', 'Application logs')).toBeTruthy();

    await back(1);
    expect(document.querySelector('[role="dialog"][aria-label="Application logs"]')).toBeNull();
    expect(document.querySelector('[aria-label="Agenda"]')).not.toBeNull();

    await back(0);
    expect(document.querySelector('[aria-label="Month calendar"]')).not.toBeNull();
  });
});
