import { useEffect, useRef, type RefObject } from 'react';

export interface FocusTrapOptions {
  /** Element focused on activation; defaults to the first focusable control. */
  initialFocus?: () => HTMLElement | null | undefined;
  /** Element focused on deactivation; defaults to the element focused before activation. */
  returnFocus?: HTMLElement | null;
  onEscape?: () => void;
}

interface Trap {
  container: HTMLElement;
  restoreTo: HTMLElement | null;
  options: RefObject<FocusTrapOptions>;
}

const FOCUSABLE =
  'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])';

// Nested traps: only the most recently activated one handles keys.
const traps: Trap[] = [];

function handleKeyDown(event: KeyboardEvent): void {
  const trap = traps[traps.length - 1];
  if (trap === undefined) return;
  const { container } = trap;

  if (event.key === 'Escape') {
    const onEscape = trap.options.current.onEscape;
    if (onEscape === undefined) return;
    event.preventDefault();
    onEscape();
    return;
  }
  if (event.key !== 'Tab') return;

  const focusable = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)];
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (!container.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Keeps Tab focus inside `ref` while `active`, focuses an initial control on
 * activation, handles Escape, and restores focus on deactivation.
 */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  options: FocusTrapOptions = {}
): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const container = ref.current;
    if (!active || container === null) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const trap: Trap = {
      container,
      restoreTo: optionsRef.current.returnFocus ?? previous,
      options: optionsRef,
    };
    if (traps.length === 0) document.addEventListener('keydown', handleKeyDown, true);
    traps.push(trap);
    (
      optionsRef.current.initialFocus?.() ?? container.querySelector<HTMLElement>(FOCUSABLE)
    )?.focus();

    return () => {
      const index = traps.indexOf(trap);
      traps.splice(index, 1);
      if (traps.length === 0) document.removeEventListener('keydown', handleKeyDown, true);
      if (index === traps.length) {
        trap.restoreTo?.focus();
        return;
      }
      // A trap above outlives this one: hand over our restore target if its
      // own target lived inside this container.
      for (const above of traps.slice(index)) {
        if (above.restoreTo === null || container.contains(above.restoreTo)) {
          above.restoreTo = trap.restoreTo;
        }
      }
    };
  }, [active, ref]);
}
