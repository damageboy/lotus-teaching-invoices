import { act, useRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { useFocusTrap } from '../../src/hooks/useFocusTrap.js';

const restoreDom = installReactTestEnvironment();
afterAll(() => restoreDom());

let root: Root;
let opener: HTMLButtonElement;

function Trap({
  name,
  active = true,
  onEscape,
  initial,
}: {
  name: string;
  active?: boolean;
  onEscape?: () => void;
  initial?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const initialRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(ref, active, {
    onEscape,
    initialFocus: initial ? () => initialRef.current : undefined,
  });
  return (
    <div ref={ref}>
      <button type="button">{`${name} first`}</button>
      <button type="button" disabled>
        {`${name} disabled`}
      </button>
      <button ref={initialRef} type="button">{`${name} last`}</button>
    </div>
  );
}

/** Outer and inner traps, activated in stacking order. */
function pair(outerActive: boolean, innerActive: boolean) {
  return (
    <>
      <Trap name="outer" active={outerActive} />
      <Trap name="inner" active={innerActive} />
    </>
  );
}

function render(ui: ReactNode) {
  act(() => root.render(ui));
}

function button(name: string): HTMLButtonElement {
  const match = [...document.querySelectorAll('button')].find((b) => b.textContent === name);
  if (!match) throw new Error(`Missing ${name}`);
  return match;
}

function key(key: string, shiftKey = false): KeyboardEvent {
  const event = new window.KeyboardEvent('keydown', { key, shiftKey, cancelable: true });
  act(() => {
    document.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

describe('useFocusTrap', () => {
  it('focuses the first control, wraps Tab across enabled controls, and restores focus', () => {
    render(<Trap name="a" />);
    expect(document.activeElement).toBe(button('a first'));

    expect(key('Tab', true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button('a last'));
    expect(key('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button('a first'));

    render(<Trap name="a" active={false} />);
    expect(document.activeElement).toBe(opener);
  });

  it('honours initialFocus and pulls stray focus back inside on Tab', () => {
    render(<Trap name="a" initial />);
    expect(document.activeElement).toBe(button('a last'));

    opener.focus();
    key('Tab');
    expect(document.activeElement).toBe(button('a first'));
  });

  it('routes Escape to the most recently activated trap only', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <>
        <Trap name="outer" onEscape={outer} />
        <Trap name="inner" onEscape={inner} />
      </>
    );

    expect(key('Escape').defaultPrevented).toBe(true);
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();
  });

  it('hands its restore target to a trap that outlives it', () => {
    render(<Trap name="outer" />);
    render(pair(true, true));
    expect(document.activeElement).toBe(button('inner first'));

    render(pair(false, true));
    // Outer closed while inner stays focused; inner now returns to the opener.
    expect(document.activeElement).toBe(button('inner first'));
    render(pair(false, false));
    expect(document.activeElement).toBe(opener);
  });
});
