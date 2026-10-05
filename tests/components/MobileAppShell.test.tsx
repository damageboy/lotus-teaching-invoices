import { act, type ComponentProps } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

const restoreDom = installReactTestEnvironment();
afterAll(() => restoreDom());
const { cleanup, render, screen } = await import('@testing-library/react');
const { MobileNavigation } = await import('../../src/components/mobile/MobileNavigation.js');
const { MobileAppShell } = await import('../../src/components/mobile/MobileAppShell.js');
const { initialMobileTabState, selectMobileTab } =
  await import('../../src/components/mobile/mobile-tab-state.js');
afterEach(() => cleanup());

const namedButton = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

async function click(button: HTMLButtonElement) {
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

type ShellProps = ComponentProps<typeof MobileAppShell>;
const shell = (overrides: Partial<ShellProps> = {}) => (
  <MobileAppShell
    activeTab="calendar"
    onSelectTab={vi.fn()}
    calendarLoading={false}
    calendarError={null}
    onRefresh={vi.fn()}
    {...overrides}
  >
    <div>{overrides.activeTab ?? 'calendar'} content</div>
  </MobileAppShell>
);

describe('mobile tab state', () => {
  it('increments activation for every Calendar selection and no other destination', () => {
    expect(initialMobileTabState).toEqual({ activeTab: 'calendar', calendarActivation: 0 });

    let state = initialMobileTabState;
    const visited = (['calendar', 'calendar', 'invoices', 'income', 'rates'] as const).map(
      (tab) => (state = selectMobileTab(state, tab))
    );

    expect(visited.map((next) => [next.activeTab, next.calendarActivation])).toEqual([
      ['calendar', 1],
      ['calendar', 2],
      ['invoices', 2],
      ['income', 2],
      ['rates', 2],
    ]);
  });
});

describe('MobileNavigation', () => {
  it('selects all four mobile destinations, including the active Calendar', async () => {
    const onSelect = vi.fn();
    render(<MobileNavigation activeTab="calendar" onSelect={onSelect} />);

    for (const name of ['Calendar', 'Invoices', 'Income', 'Settings']) {
      await click(namedButton(name));
    }

    expect(onSelect.mock.calls.map(([tab]) => tab)).toEqual([
      'calendar',
      'invoices',
      'income',
      'rates',
    ]);
    expect(namedButton('Calendar').getAttribute('aria-current')).toBe('page');
    expect(namedButton('Invoices').getAttribute('aria-current')).toBeNull();
    expect(namedButton('Calendar').classList.contains('font-semibold')).toBe(true);
    expect(namedButton('Invoices').classList.contains('font-semibold')).toBe(false);
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' })).toBeTruthy();
  });

  it('cannot select disabled destinations and exposes native disabled semantics', async () => {
    const onSelect = vi.fn();
    render(
      <MobileNavigation
        activeTab="rates"
        onSelect={onSelect}
        disabledTabs={['calendar', 'invoices', 'income']}
      />
    );
    for (const name of ['Calendar', 'Invoices', 'Income']) {
      const destination = namedButton(name);
      expect(destination.disabled).toBe(true);
      expect(destination.querySelector('[data-lock]')).toBeTruthy();
      await click(destination);
    }
    expect(namedButton('Settings').disabled).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('MobileAppShell', () => {
  it('retries a calendar error', async () => {
    const onRefresh = vi.fn();
    render(shell({ calendarError: 'Calendar quota exceeded', onRefresh }));

    await click(namedButton('Retry calendar sync'));

    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('suppresses Calendar refresh and Calendar errors while setup is blocked', () => {
    render(
      shell({
        activeTab: 'rates',
        disabledTabs: ['calendar', 'invoices', 'income'],
        calendarActionsEnabled: false,
        calendarError: 'No calendar configured',
      })
    );
    expect(document.body.textContent).not.toContain('No calendar configured');
    expect(namedButton('Refresh calendar').disabled).toBe(true);
  });

  it('reports syncing while keeping the active destination', () => {
    render(shell({ activeTab: 'invoices', calendarLoading: true }));

    expect(namedButton('Syncing').disabled).toBe(true);
    expect(namedButton('Invoices').getAttribute('aria-current')).toBe('page');
    expect(
      document.querySelector('svg.animate-spin')?.classList.contains('motion-reduce:animate-none')
    ).toBe(true);
  });

  it('defines one navigation height for content clearance and the persistent z-50 navigation', () => {
    render(shell());

    const root = document.querySelector<HTMLElement>('[data-layout="mobile"]')!;
    const content = root.querySelector<HTMLElement>('main')!;
    const navigation = root.querySelector<HTMLElement>('nav[aria-label="Mobile navigation"]')!;
    expect(document.documentElement.style.getPropertyValue('--mobile-navigation-height')).toBe(
      'calc(3rem + max(env(safe-area-inset-bottom), 1.5rem))'
    );
    expect(content.style.paddingBottom).toBe('var(--mobile-navigation-height)');
    expect(navigation.parentElement?.classList.contains('z-50')).toBe(true);
    expect(navigation.parentElement?.style.paddingBottom).toBe(
      'max(env(safe-area-inset-bottom), 1.5rem)'
    );
  });

  it('returns the content scroller to the top when changing destinations', () => {
    const view = render(shell());
    const content = document.querySelector('main')!;
    content.scrollTop = 240;

    view.rerender(shell({ activeTab: 'invoices' }));

    expect(content.scrollTop).toBe(0);
  });
});
