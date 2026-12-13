import { act } from 'react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

const restore = installReactTestEnvironment();
afterAll(restore);
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../../src/components/UpdateNotification.js', () => ({
  UpdateNotification: () => <span>Desktop updater</span>,
}));
const { cleanup, render, screen } = await import('@testing-library/react');
const { useAppUpdates } = await import('../../src/components/AppUpdates.js');

function App({ blocked = false, official = true }) {
  const updates = useAppUpdates(official, blocked);
  return (
    <>
      {updates.banner}
      {updates.checkButton}
    </>
  );
}

const offer = { status: 'available', version: '0.12.0', size: 28055942, needsPermission: true };
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = async (name: string) => act(async () => button(name).click());

beforeEach(() => {
  vi.stubEnv('TAURI_ENV_PLATFORM', 'android');
  invoke.mockReset().mockResolvedValue(offer);
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('chooses the native updater by platform, never running it in local builds', () => {
  const { rerender, container } = render(<App official={false} />);
  expect(container.textContent).toBe('');
  vi.stubEnv('TAURI_ENV_PLATFORM', 'macos');
  rerender(<App />);
  expect(screen.getByText('Desktop updater')).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

it('defers until work is saved, asks for install access and sends only the confirmed version', async () => {
  const { rerender } = render(<App blocked />);
  await screen.findByText(/0\.12\.0/);
  expect(button('Update').disabled).toBe(true);
  rerender(<App />);
  expect(screen.getByText(/allow.*install/i)).toBeTruthy();
  invoke.mockResolvedValueOnce({ status: 'denied' }).mockResolvedValueOnce({ status: 'cancelled' });
  await click('Update');
  expect(invoke).toHaveBeenLastCalledWith('plugin:lotus-mobile|installUpdate', {
    version: '0.12.0',
  });
  expect(screen.getByText(/permission/i)).toBeTruthy();
  await click('Update');
  expect(screen.getByText(/cancelled/i)).toBeTruthy();
  await click('Later');
  expect(screen.queryByText(/0\.12\.0/)).toBeNull();
});

it('discards a mismatched download and explains why it cannot be installed', async () => {
  render(<App />);
  await screen.findByText(/0\.12\.0/);
  invoke.mockResolvedValueOnce({ status: 'signerMismatch' });
  await click('Update');
  expect(screen.getByText(/signing key/i)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
});

it('coalesces checks, respects 24 hours across restarts and lets Settings bypass the timer', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const first = render(<App />);
  await screen.findByText(/0\.12\.0/);
  first.unmount();
  render(<App />);
  clock.mockReturnValue(now + 86400000 - 1);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(now + 86400000);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  invoke.mockResolvedValueOnce({ status: 'current' });
  await click('Check for updates');
  expect(screen.getByText(/up to date/i)).toBeTruthy();
});

it('keeps automatic failures quiet and explains failures for manual checks', async () => {
  invoke.mockResolvedValueOnce({ status: 'offline' }).mockResolvedValueOnce({ status: 'limited' });
  await act(async () => {
    render(<App />);
  });
  expect(screen.queryByText(/connection/i)).toBeNull();
  await click('Check for updates');
  expect(screen.getByText(/GitHub.*limit/i)).toBeTruthy();
});
