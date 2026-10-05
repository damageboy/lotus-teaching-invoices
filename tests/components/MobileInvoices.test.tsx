import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { entry, driveState, props } from '../helpers/invoice-fixtures.js';

// Layout-independent invoice behaviour runs for both layouts in InvoicesTab.test.tsx;
// this file covers only what the mobile card presentation adds.
const restoreEnvironment = installReactTestEnvironment();
const { render, cleanup, screen } = await import('@testing-library/react');
const { InvoicesTab } = await import('../../src/components/InvoicesTab/index.js');
afterEach(cleanup);
afterAll(restoreEnvironment);

function renderMobile(overrides: Parameters<typeof props>[0]) {
  render(<InvoicesTab {...(props({ layout: 'mobile', ...overrides }) as any)} />);
}

describe('mobile Drive invoice view', () => {
  it('shows the Drive invoice number and finalized status on the card', () => {
    renderMobile({ drive: driveState('ready', { entries: [entry()] }) });

    const card = document.querySelector<HTMLElement>('article');
    expect(card?.textContent).toContain('12/2026');
    expect(card?.textContent).toContain('Finalized');
  });

  it('keeps permission and conflict failures inside the affected card', () => {
    renderMobile({
      drive: driveState('ready', {
        entries: [entry('permission', { message: 'Cannot download Drive PDF' })],
        error: { code: 'conflict', message: 'Another device changed this invoice' } as never,
      }),
    });

    const card = document.querySelector<HTMLElement>('article');
    expect(card?.textContent).toContain('Cannot download Drive PDF');
    expect(document.body.textContent).toContain('Another device changed this invoice');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Open PDF' }).disabled).toBe(true);
  });
});
