import { act, type ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { useBackDismiss } from '../../src/hooks/useBackDismiss.js';

const restoreDom = installReactTestEnvironment();
afterAll(() => restoreDom());

let root: Root;
let pushSpy: ReturnType<typeof vi.spyOn>;
let goSpy: ReturnType<typeof vi.spyOn>;

function Overlay({ open, onDismiss }: { open: boolean; onDismiss: () => void }) {
  useBackDismiss(open, onDismiss);
  return null;
}

/** Outer and inner overlays, rendered in stacking order. */
function pair(outerOpen: boolean, innerOpen: boolean, outer = vi.fn(), inner = vi.fn()) {
  return (
    <>
      <Overlay open={outerOpen} onDismiss={outer} />
      <Overlay open={innerOpen} onDismiss={inner} />
    </>
  );
}

async function render(ui: ReactNode) {
  await act(async () => {
    root.render(ui);
    await Promise.resolve();
  });
}

// Simulates the browser arriving at the history entry for overlay `depth`.
function back(depth: number) {
  act(() => {
    window.dispatchEvent(
      new window.PopStateEvent('popstate', {
        state: depth === 0 ? null : { lotusOverlayDepth: depth },
      })
    );
  });
}

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  pushSpy = vi.spyOn(window.history, 'pushState');
  goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  vi.restoreAllMocks();
  window.history.replaceState(null, '');
});

describe('useBackDismiss', () => {
  it('marks open overlays for the exact native Android Back predicate', async () => {
    const activity = readFileSync(
      new URL(
        '../../src-tauri/gen/android/app/src/main/java/com/houmus/teaching_invoices/MainActivity.kt',
        import.meta.url
      ),
      'utf8'
    );
    const javascript = activity.match(/"""([\s\S]*?)"""\.trimIndent\(\)/)![1];
    const ownsOverlay = new Function('window', `return (${javascript.trim()});`);
    await render(pair(true, true));

    expect(ownsOverlay(window)).toBe(true);
    window.history.replaceState({ lotusOverlayDepth: 1 }, '');
    expect(ownsOverlay(window)).toBe(true);
    for (const state of [null, { lotusOverlayDepth: 0 }]) {
      window.history.replaceState(state, '');
      expect(ownsOverlay(window)).toBe(false);
    }
  });

  it('pushes one entry per open overlay and dismisses nested overlays top-first', async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    await render(pair(true, true, outer, inner));
    expect(pushSpy).toHaveBeenCalledTimes(2);
    expect(window.history.state).toEqual({ lotusOverlayDepth: 2 });

    back(1);
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();

    back(0);
    expect(outer).toHaveBeenCalledOnce();
    expect(inner).toHaveBeenCalledOnce();
  });

  it('pops its own entry when closed programmatically and ignores the resulting popstate', async () => {
    const onDismiss = vi.fn();
    await render(<Overlay open onDismiss={onDismiss} />);
    await render(<Overlay open={false} onDismiss={onDismiss} />);

    expect(goSpy.mock.calls).toEqual([[-1]]);
    back(0);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('keeps a closed buried entry while the overlay above stays open', async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    await render(pair(true, true, outer, inner));
    await render(pair(false, true, outer, inner));
    expect(goSpy).not.toHaveBeenCalled();

    back(1);
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();

    await render(pair(false, false, outer, inner));
    // Back landed on the closed outer entry, so it is traversed too.
    expect(goSpy.mock.calls).toEqual([[-1]]);
  });

  it('pops a closed buried entry together with the overlay above it', async () => {
    await render(pair(true, true));
    await render(pair(false, true));
    await render(pair(false, false));
    expect(goSpy.mock.calls).toEqual([[-2]]);
  });

  it('coalesces overlays closing together into one traversal', async () => {
    await render(pair(true, true));
    await render(null);

    expect(goSpy.mock.calls).toEqual([[-2]]);
  });

  it('reuses the entry of an overlay replaced in the same commit', async () => {
    await render(<Overlay key="a" open onDismiss={vi.fn()} />);
    await render(<Overlay key="b" open onDismiss={vi.fn()} />);

    expect(pushSpy).toHaveBeenCalledOnce();
    expect(goSpy).not.toHaveBeenCalled();
  });
});
