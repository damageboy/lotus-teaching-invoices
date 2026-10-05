import React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

const restoreDom = installReactTestEnvironment();
afterAll(() => restoreDom());
const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const userEvent = (await import('@testing-library/user-event')).default;
const { CalendarPermissionPrompt } =
  await import('../../src/components/CalendarPermissionPrompt.js');
const { LogPanel } = await import('../../src/components/LogPanel/index.js');
const { clearLog, logInfo } = await import('../../src/lib/logger.js');

type PromptProps = React.ComponentProps<typeof CalendarPermissionPrompt>;

function renderScopePrompt(overrides: Partial<PromptProps> = {}) {
  const props: PromptProps = {
    open: true,
    reason: 'scopeMissing',
    onAllow: vi.fn(),
    onDismiss: vi.fn(),
    ...overrides,
  };
  const view = render(<CalendarPermissionPrompt {...props} />);
  const rerender = (next: Partial<PromptProps>) =>
    view.rerender(<CalendarPermissionPrompt {...props} {...next} />);
  return { ...props, rerender };
}

/** A focused button outside the dialog, removed after the test. */
function focusedOpener(): HTMLButtonElement {
  const opener = document.createElement('button');
  opener.textContent = 'Opener';
  document.body.append(opener);
  opener.focus();
  return opener;
}

describe('CalendarPermissionPrompt', () => {
  it('stays scrollable within a 390-pixel dynamic viewport and wraps its actions', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    renderScopePrompt();

    const dialog = screen.getByRole('dialog');
    expect(dialog.classList.contains('max-h-[calc(100dvh-2rem)]')).toBe(true);
    expect(dialog.classList.contains('overflow-y-auto')).toBe(true);
    expect(screen.getByTestId('calendar-permission-actions').classList.contains('flex-wrap')).toBe(
      true
    );
    expect(
      [...dialog.querySelectorAll('button')].every((button) =>
        button.classList.contains('min-h-12')
      )
    ).toBe(true);
  });

  it('renders a labelled real modal and initially focuses the exact primary action', async () => {
    renderScopePrompt();

    const dialog = screen.getByRole('dialog');
    const primary = screen.getByRole('button', {
      name: 'Allow calendar editing to make changes',
    });

    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(primary));
  });

  it('keeps a retryable authorization error visible and starts OAuth only from the primary action', () => {
    const { onAllow, onDismiss } = renderScopePrompt({
      error: 'Authorization response did not include all required scopes and tokens',
    });

    expect(
      screen.getByText('Authorization response did not include all required scopes and tokens')
    ).toBeTruthy();
    const retry = screen.getByRole('button', {
      name: 'Allow calendar editing to make changes',
    });
    expect(retry.hasAttribute('disabled')).toBe(false);

    fireEvent.click(retry);
    expect(onAllow).toHaveBeenCalledOnce();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it.each([
    ['Not now', () => fireEvent.click(screen.getByRole('button', { name: 'Not now' }))],
    ['close', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ])('dismisses without starting OAuth via %s', (_label, dismiss) => {
    const { onAllow, onDismiss } = renderScopePrompt();

    dismiss();

    expect(onDismiss).toHaveBeenCalledOnce();
    expect(onAllow).not.toHaveBeenCalled();
  });

  it('returns focus to the action that opened it', async () => {
    const opener = focusedOpener();
    const view = renderScopePrompt();
    await waitFor(() => expect(document.activeElement).not.toBe(opener));

    view.rerender({ open: false });

    expect(document.activeElement).toBe(opener);
  });

  it('moves focus inside when authorizing starts and traps Tab in the enabled controls', async () => {
    const user = userEvent.setup({ document });
    const opener = focusedOpener();
    const view = renderScopePrompt({ open: false });

    view.rerender({ open: true, isAuthorizing: true });

    const close = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(document.activeElement).toBe(close));
    await user.tab();
    expect(document.activeElement).toBe(close);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(close);

    view.rerender({ open: false, isAuthorizing: true });
    expect(document.activeElement).toBe(opener);
  });

  it('explains fresh non-writable or unknown roles without offering OAuth', () => {
    renderScopePrompt({ reason: 'calendarReadOnly' });

    expect(screen.getByText('You only have read access to this calendar')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Allow calendar editing to make changes' })
    ).toBeNull();
  });
});

describe('mobile LogPanel', () => {
  const logsDialog = () => screen.queryByRole('dialog', { name: 'Application logs' });
  const backdrop = () =>
    [...document.body.querySelectorAll<HTMLElement>('div')].find((element) =>
      element.classList.contains('bg-black/40')
    );

  function openLogs() {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    const historyGo = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
    render(<LogPanel layout="mobile" />);
    const opener = screen.getByRole('button', { name: 'Open logs' });
    opener.focus();
    fireEvent.click(opener);
    return { opener, historyGo };
  }

  it('opens the modal stateful sheet above the navigation and contains focus', async () => {
    logInfo('Focus containment test');
    const { opener } = openLogs();
    const dialog = logsDialog()!;
    const clear = screen.getByRole('button', { name: 'Clear logs' });
    const close = screen.getByRole('button', { name: 'Close logs' });
    await waitFor(() => expect(document.activeElement).toBe(clear));
    expect(opener.classList.contains('z-20')).toBe(true);
    expect(backdrop()?.classList.contains('z-60')).toBe(true);
    expect(dialog.classList.contains('z-70')).toBe(true);
    expect(dialog.classList.contains('bottom-[var(--mobile-navigation-height)]')).toBe(true);

    for (const [shiftKey, expected] of [
      [true, close],
      [false, clear],
    ] as const) {
      const tab = new window.KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(document, tab);
      expect(tab.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(expected);
    }
  });

  it.each([
    ['Escape', true, () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['its backdrop', true, () => fireEvent.click(backdrop()!)],
    ['Android Back popstate', false, () => fireEvent.popState(window)],
  ])('closes the stateful sheet from %s and restores focus', async (_trigger, pops, close) => {
    const { opener, historyGo } = openLogs();
    expect(logsDialog()).toBeTruthy();

    close();

    expect(logsDialog()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
    if (pops) await waitFor(() => expect(historyGo).toHaveBeenCalledWith(-1));
  });
});

afterEach(() => {
  cleanup();
  clearLog();
  vi.restoreAllMocks();
  for (const button of document.body.querySelectorAll('button')) button.remove();
});
