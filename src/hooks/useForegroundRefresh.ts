import { useEffect } from 'react';

/** Refreshes Drive when the window regains focus or visibility while `enabled`. */
export function useForegroundRefresh(enabled: boolean, refresh: () => Promise<void>): void {
  useEffect(() => {
    if (!enabled) return;
    const onForeground = (): void => {
      if (document.visibilityState === 'visible') void refresh().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    return () => {
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
    };
  }, [enabled, refresh]);
}
