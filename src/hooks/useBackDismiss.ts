import { useEffect, useRef } from 'react';

// One history entry per open overlay. Entries are positional: the history state
// records its overlay depth, so a popstate dismisses every overlay above the
// destination depth (top first). A closed overlay that is not on top becomes a
// tombstone until everything above it closes, keeping depths aligned.
type Entry = { dismiss: () => void } | null;

const DEPTH_KEY = 'lotusOverlayDepth';
const stack: Entry[] = [];
let pendingBack = 0;
let flushQueued = false;

function depthOf(state: unknown): number {
  const depth = (state as Record<string, unknown> | null)?.[DEPTH_KEY];
  return typeof depth === 'number' ? depth : 0;
}

function handlePopState(event: PopStateEvent): void {
  const depth = depthOf(event.state);
  while (stack.length > depth) stack.pop()?.dismiss();
  popTombstones(0);
}

// Drops closed entries left on top and traverses past their history entries.
function popTombstones(steps: number): void {
  while (stack.length > 0 && stack[stack.length - 1] === null) {
    stack.pop();
    steps += 1;
  }
  if (stack.length === 0) window.removeEventListener('popstate', handlePopState);
  if (steps === 0) return;
  pendingBack += steps;
  if (!flushQueued) {
    flushQueued = true;
    queueMicrotask(flush);
  }
}

function flush(): void {
  flushQueued = false;
  if (pendingBack === 0) return;
  const steps = pendingBack;
  pendingBack = 0;
  window.history.go(-steps);
}

function pushEntry(entry: NonNullable<Entry>): void {
  if (stack.length === 0) window.addEventListener('popstate', handlePopState);
  stack.push(entry);
  // Reuse an entry a just-closed overlay is about to traverse away from.
  if (pendingBack > 0) {
    pendingBack -= 1;
    return;
  }
  const current = window.history.state;
  const base = typeof current === 'object' && current !== null ? current : {};
  window.history.pushState({ ...base, [DEPTH_KEY]: stack.length }, '');
}

function release(entry: NonNullable<Entry>): void {
  const index = stack.indexOf(entry);
  if (index < 0) return;
  if (index < stack.length - 1) {
    stack[index] = null;
    return;
  }
  stack.pop();
  popTombstones(1);
}

/**
 * Lets the Android Back button (popstate) dismiss an overlay while `open`.
 * Closing programmatically pops the overlay's own history entry.
 */
export function useBackDismiss(open: boolean, onDismiss: () => void): void {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    const entry = { dismiss: () => dismissRef.current() };
    pushEntry(entry);
    return () => release(entry);
  }, [open]);
}
