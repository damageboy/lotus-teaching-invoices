import React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { appConfig, studio, teacher } from '../helpers/config-fixtures.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import type { AppConfig } from '../../src/lib/types.js';
import type { AppLayout } from '../../src/hooks/useCompactLayout.js';
import type { CalendarPickerController } from '../../src/hooks/useCalendarPicker.js';
import type { DriveFolderController } from '../../src/hooks/useDriveFolderController.js';

(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = 'test';
(globalThis as unknown as { __APP_IS_OFFICIAL__: boolean }).__APP_IS_OFFICIAL__ = false;

const restoreDom = installReactTestEnvironment();
afterAll(() => restoreDom());
const { act, cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { RatesTab } = await import('../../src/components/RatesTab/index.js');
const { VersionBadge } = await import('../../src/components/VersionBadge.js');

afterEach(() => cleanup());

const opaqueCalendarId = 'afba7cedbe03060b5a536c3637d379c891f93c3afa7b8b';

const config: AppConfig = appConfig({
  teacher: teacher({
    address: 'Street 1',
    taxNumber: '12/345/67890',
    bankDetails: { accountOwner: 'Teacher', iban: 'DE123', bic: 'ABCDEF' },
  }),
  calendarId: opaqueCalendarId,
  studios: {
    Studio: studio({
      fullName: 'Studio GmbH',
      address: 'Studio Street 2',
      invoiceEmail: 'studio@example.com',
      rateTiers: [
        { minStudents: 1, maxStudents: 4, rate: 40 },
        { minStudents: 5, maxStudents: null, rate: 50 },
      ],
    }),
  },
});

function calendarPicker(overrides: Partial<CalendarPickerController> = {}) {
  return {
    calendars: [{ id: opaqueCalendarId, summary: 'Classes', accessRole: 'owner' }],
    listOpen: false,
    loading: false,
    saving: false,
    error: null,
    selectedName: 'Classes',
    openList: vi.fn(async () => undefined),
    select: vi.fn(async () => undefined),
    closeList: vi.fn(),
    ...overrides,
  } as CalendarPickerController;
}

const driveFolder = {
  dialogOpen: false,
  opening: false,
  error: null,
  openDialog: vi.fn(async () => undefined),
  closeDialog: vi.fn(),
  scanCandidate: vi.fn(async () => ({
    entries: [],
    warnings: [],
    blockingConflicts: [],
    maxSequenceByYear: {},
  })),
  confirmRoot: vi.fn(async () => undefined),
  retry: vi.fn(async () => undefined),
} as unknown as DriveFolderController;

function renderRates(
  layout: AppLayout,
  overrides: Partial<React.ComponentProps<typeof RatesTab>> = {}
) {
  return render(
    <RatesTab
      layout={layout}
      config={config}
      calendarPicker={calendarPicker()}
      drive={{ status: 'unconfigured', snapshot: null, error: null, operationKey: null }}
      driveFolder={driveFolder}
      isDirty
      saveError={null}
      onUpdate={vi.fn()}
      onSave={vi.fn(async () => undefined)}
      {...overrides}
    />
  );
}

function expandStudio() {
  fireEvent.click(screen.getByRole('button', { expanded: false, name: /Studio/ }));
}

describe('VersionBadge', () => {
  it('shows the shared version and development status', () => {
    render(<VersionBadge />);
    expect(screen.getByTestId('version-badge').textContent).toContain('vtest');
    expect(document.body.textContent).toContain('dev');
    expect(document.body.textContent).not.toContain('dirty');
  });
});

describe('RatesTab', () => {
  it('lays mobile settings out in one touch-safe column below a sticky save bar', () => {
    const view = renderRates('mobile');
    const html = view.container.innerHTML;

    for (const section of ['Connections', 'Teacher', 'Bank details', 'Studios and rates']) {
      expect(document.body.textContent).toContain(section);
    }
    expect(html.indexOf('Connections')).toBeLessThan(html.indexOf('Teacher'));
    expect(html).toContain('Classes');
    expect(html).not.toContain(opaqueCalendarId);
    expect(document.body.textContent).not.toContain('Last invoice number');
    expect(document.body.textContent).not.toContain('output folder');
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save settings' }).className).toContain('min-h-12');
    expect(screen.getByTestId('mobile-settings-save-bar').classList.contains('sticky')).toBe(true);
    expect(
      [...view.container.querySelectorAll('input, textarea, select')].every((control) =>
        control.classList.contains('text-base')
      )
    ).toBe(true);
  });

  it('uses a semantic studio disclosure and stacks mobile tier fields', () => {
    renderRates('mobile');
    const disclosure = screen.getByRole('button', { expanded: false, name: /Studio/ });
    expect(disclosure.getAttribute('aria-controls')).toBe('studio-settings-studio');
    expect(disclosure.className).toContain('min-h-12');
    expect(screen.getByRole('button', { name: 'Delete Studio' })).toBeTruthy();

    expandStudio();
    const tiers = screen.getByTestId('mobile-rate-tiers');
    expect(tiers.classList.contains('overflow-x-auto')).toBe(false);
    expect(tiers.textContent).toContain('Min students');
    expect(tiers.textContent).toContain('Rate (€)');
    expect(screen.getByLabelText<HTMLInputElement>('Tier 1 minimum students').disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Tier 2 maximum students').disabled).toBe(true);
    expect(
      [...tiers.querySelectorAll('input')].every((input) => input.classList.contains('text-base'))
    ).toBe(true);
    expect(
      [...tiers.querySelectorAll('button')].every((button) => button.classList.contains('min-h-12'))
    ).toBe(true);
  });

  it('renders the desktop tier editor as a table under the Rates & Config heading', () => {
    renderRates('desktop');
    expect(screen.getByRole('heading', { name: 'Rates & Config' })).toBeTruthy();

    expandStudio();
    expect(screen.queryByTestId('mobile-rate-tiers')).toBeNull();
    expect(screen.getByRole('table').textContent).toContain('Max students');
    expect(screen.getByLabelText<HTMLInputElement>('Tier 1 minimum students').disabled).toBe(true);
  });

  it('opens the shared picker controller from an explicit Pick calendar tap', async () => {
    const openList = vi.fn(async () => undefined);
    renderRates('mobile', {
      config: { ...config, calendarId: undefined },
      calendarPicker: calendarPicker({ calendars: null, openList }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pick calendar…' }));
      await Promise.resolve();
    });

    await waitFor(() => expect(openList).toHaveBeenCalledOnce());
  });

  it.each(['desktop', 'mobile'] as const)(
    'shows Saving… and disables %s Save while the save is in flight',
    async (layout) => {
      let finish!: () => void;
      const onSave = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
      renderRates(layout, { onSave });

      fireEvent.click(
        screen.getByRole('button', { name: layout === 'mobile' ? 'Save settings' : 'Save' })
      );
      const saving = screen.getByRole<HTMLButtonElement>('button', { name: /Sav/ });
      expect(saving.textContent).toBe('Saving…');
      expect(saving.disabled).toBe(true);
      fireEvent.click(saving);
      expect(onSave).toHaveBeenCalledOnce();

      await act(async () => finish());
      expect(saving.textContent).toBe('Save');
      expect(saving.disabled).toBe(false);
    }
  );

  it.each(['desktop', 'mobile'] as const)('shows the %s save error message visibly', (layout) => {
    renderRates(layout, { saveError: 'Settings were changed on another device.' });
    expect(document.body.textContent).toContain('Save failed');
    expect(screen.getByRole('alert').textContent).toBe('Settings were changed on another device.');
  });
});
