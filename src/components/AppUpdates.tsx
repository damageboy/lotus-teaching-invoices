import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useForegroundRefresh } from '../hooks/useForegroundRefresh';
import { UpdateNotification } from './UpdateNotification';

type Offer = { status: 'available'; version: string; size: number; needsPermission: boolean };
const messages = {
  current: 'Lotus is up to date.',
  limited: 'GitHub’s request limit was reached. Try again later.',
  offline: 'Check your connection and try again.',
  unavailable: 'No verified Android update is available. Check again later.',
  signerMismatch: 'Update blocked. The signing key differs from your installed copy of Lotus.',
  denied: 'Install permission is off. Allow Lotus to install updates in Android settings.',
  cancelled: 'Update cancelled. You can try again when ready.',
  storage: 'Free up space on this device and try again.',
  failed: 'Android could not install the update. Please try again.',
  installed: 'Update installed. Reopen Lotus to continue.',
};
type Result = { status: keyof typeof messages };
const lastCheck = 'lotus.androidUpdate.lastCheck';

export function useAppUpdates(official: boolean, blocked: boolean) {
  const android = import.meta.env.TAURI_ENV_PLATFORM === 'android';
  const enabled = android && official;
  const [offer, setOffer] = useState<Offer | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<'checking' | 'installing' | null>(null);
  const pending = useRef(false);

  const check = useCallback(async (manual = false) => {
    if (pending.current) return;
    const now = Date.now();
    const age = now - Number(window.localStorage.getItem(lastCheck));
    if (!manual && age >= 0 && age < 86400000) return;
    window.localStorage.setItem(lastCheck, String(now));
    pending.current = true;
    setBusy('checking');
    setMessage('');
    setOffer(null);
    try {
      const result = await invoke<Offer | Result>('plugin:lotus-mobile|checkForUpdate');
      if (result.status === 'available') setOffer(result);
      else if (manual) setMessage(messages[result.status]);
    } catch {
      if (manual) setMessage('Could not check for updates. Please try again.');
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    if (enabled) void check();
  }, [enabled, check]);
  useForegroundRefresh(enabled, check);

  async function install() {
    if (!offer || pending.current || blocked) return;
    pending.current = true;
    setBusy('installing');
    try {
      const { status } = await invoke<Result>('plugin:lotus-mobile|installUpdate', {
        version: offer.version,
      });
      if (['installed', 'unavailable', 'signerMismatch'].includes(status)) setOffer(null);
      setMessage(messages[status]);
    } catch {
      setMessage(messages.failed);
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  if (!android) return { banner: <UpdateNotification /> };
  if (!enabled) return {};
  const installing = busy === 'installing';
  const hint = blocked
    ? 'Save changes and finish any work in progress first.'
    : message ||
      (offer?.needsPermission
        ? 'Allow Lotus to install updates in Android settings, then return here.'
        : 'Android will ask you to confirm.');
  return {
    installing,
    checkButton: (
      <button
        type="button"
        disabled={!!busy}
        onClick={() => void check(true)}
        className="mr-auto min-h-12 text-sm font-medium text-indigo-700 disabled:opacity-50"
      >
        {busy === 'checking' ? 'Checking…' : 'Check for updates'}
      </button>
    ),
    banner: (offer || message) && (
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 border-b border-indigo-100 bg-indigo-50 px-4 py-2 text-sm text-indigo-950">
        <div role="status" className="min-w-48 flex-1 py-1">
          {offer && (
            <p className="font-semibold">
              Lotus {offer.version} · {(offer.size / 1e6).toFixed(1)} MB
            </p>
          )}
          <p>
            {installing
              ? 'Preparing update… Confirm in Android when prompted.'
              : offer
                ? hint
                : message}
          </p>
        </div>
        {!installing && (
          <div className="ml-auto flex gap-2">
            <button
              type="button"
              className="min-h-12 px-3 font-medium text-indigo-700"
              onClick={() => {
                setOffer(null);
                setMessage('');
              }}
            >
              {offer ? 'Later' : 'Dismiss'}
            </button>
            {offer && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => void install()}
                className="min-h-12 rounded bg-indigo-600 px-4 font-medium text-white disabled:opacity-40"
              >
                Update
              </button>
            )}
          </div>
        )}
      </div>
    ),
  };
}
