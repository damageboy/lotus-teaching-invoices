import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

const restoreDom = installReactTestEnvironment();
const { act, cleanup, renderHook } = await import('@testing-library/react');
const { useCompactLayout } = await import('../../src/hooks/useCompactLayout.js');

afterEach(() => cleanup());
afterAll(() => restoreDom());

/** Installs a controllable `(max-width: 767px)` matchMedia; returns a match setter. */
function installMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<() => void>();
  const media = {
    get matches() {
      return matches;
    },
    addEventListener: (_type: 'change', listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: 'change', listener: () => void) => listeners.delete(listener),
  };
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => media });
  return (next: boolean) => {
    matches = next;
    for (const listener of listeners) listener();
  };
}

describe('useCompactLayout', () => {
  it('switches at the 767px media query', () => {
    const setMatches = installMatchMedia(false);
    const { result } = renderHook(() => useCompactLayout());
    expect(result.current).toBe(false);

    act(() => setMatches(true));

    expect(result.current).toBe(true);
  });
});
