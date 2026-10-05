import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

export interface LegacyConfig {
  loaded: boolean;
  /** Raw pre-Drive local YAML, when one exists. */
  raw?: string;
  error: string | null;
}

/** Reads the pre-Drive local config YAML once; it seeds the first Drive config draft. */
export function useLegacyConfig(): LegacyConfig {
  const [legacy, setLegacy] = useState<LegacyConfig>({ loaded: false, error: null });
  useEffect(() => {
    let cancelled = false;
    invoke<string | null>('read_legacy_config').then(
      (raw) => {
        if (!cancelled) setLegacy({ loaded: true, ...(raw === null ? {} : { raw }), error: null });
      },
      (cause) => {
        if (!cancelled) setLegacy({ loaded: true, error: String(cause) });
      }
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return legacy;
}

/**
 * Removes the exact legacy YAML once a Drive config is verified. Returns the cleanup error, if any.
 */
export function useLegacyConfigCleanup(raw: string | undefined, driveVerified: boolean) {
  const [error, setError] = useState<string | null>(null);
  const cleanedRef = useRef<string | null>(null);
  useEffect(() => {
    if (raw === undefined || !driveVerified || cleanedRef.current === raw) return;
    cleanedRef.current = raw;
    setError(null);
    invoke('remove_verified_legacy_config', { expectedRaw: raw }).catch((cause) => {
      setError(`Cloud migration succeeded, but local config cleanup failed: ${cause}`);
    });
  }, [driveVerified, raw]);
  return error;
}
