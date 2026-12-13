import React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { calendarController, driveController } from '../helpers/setup-fixtures.js';
import { driveSnapshot, driveState } from '../helpers/invoice-fixtures.js';
import type { ConnectionsSectionProps } from '../../src/components/setup/ConnectionsSection.js';

const restoreDom = installReactTestEnvironment();
afterAll(() => restoreDom());
const { cleanup, fireEvent, render, screen } = await import('@testing-library/react');
const { ConnectionsSection } = await import('../../src/components/setup/ConnectionsSection.js');

afterEach(() => cleanup());

function props(overrides: Partial<ConnectionsSectionProps> = {}): ConnectionsSectionProps {
  return {
    layout: 'desktop',
    calendarConfigured: false,
    calendarPicker: calendarController(),
    drive: driveState('unconfigured'),
    driveFolder: driveController(),
    ...overrides,
  };
}

describe('ConnectionsSection', () => {
  it.each(['desktop', 'mobile'] as const)('renders both Connections rows on %s', (layout) => {
    render(<ConnectionsSection {...props({ layout })} />);
    const text = document.body.textContent ?? '';
    expect(text.indexOf('Connections')).toBeGreaterThanOrEqual(0);
    expect(text).toContain('Google Calendar');
    expect(text).toContain('Google Drive');
    expect(text).toContain('Not configured');
    expect(screen.getByRole('button', { name: 'Pick calendar…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pick Drive folder…' })).toBeTruthy();
  });

  it('shows configured names, Change actions, a Drive error, and Retry', () => {
    const onRetry = vi.fn();
    render(
      <ConnectionsSection
        {...props({
          calendarConfigured: true,
          calendarPicker: calendarController({
            selectedName: 'Teaching',
            connectionStatus: 'accessible',
          }),
          drive: driveState('offline', { snapshot: driveSnapshot() }),
          driveFolder: driveController({
            error: 'Google Drive is temporarily unavailable',
            retry: onRetry,
          }),
        })}
      />
    );
    expect(document.body.textContent).toContain('Teaching');
    expect(document.body.textContent).toContain('Lotus Invoices');
    expect(document.body.textContent).toContain('Google Drive is temporarily unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry Google Drive' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('keeps mobile Calendar choices touch safe when the list is open', () => {
    render(
      <ConnectionsSection
        {...props({
          layout: 'mobile',
          calendarPicker: calendarController({
            listOpen: true,
            calendars: [{ id: 'teaching', summary: 'Teaching', accessRole: 'owner' }],
          }),
        })}
      />
    );

    const choice = screen.getByRole('button', { name: 'Teaching' });
    expect(choice.classList.contains('min-h-12')).toBe(true);
    expect(choice.classList.contains('text-base')).toBe(true);
  });
});
