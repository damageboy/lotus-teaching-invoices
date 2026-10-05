import { act } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import {
  config,
  currentClass as lesson,
  entry as driveEntry,
  driveState,
  dependencies as deps,
  props as invoiceProps,
} from '../helpers/invoice-fixtures.js';
import type { AppConfig, ParsedClass } from '../../src/lib/types.js';

const restoreEnvironment = installReactTestEnvironment();
const { render, cleanup, fireEvent, screen, waitFor } = await import('@testing-library/react');
const { InvoicesTab } = await import('../../src/components/InvoicesTab/index.js');
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = async (target: HTMLElement) => {
  await act(async () => {
    fireEvent.click(target);
  });
};
const props: typeof invoiceProps = (overrides) => invoiceProps({ layout: 'mobile', ...overrides });
afterEach(cleanup);
afterAll(restoreEnvironment);

describe('mobile Drive invoice view', () => {
  it('shows the Drive invoice number and only opens verified bytes', async () => {
    const finalized = driveEntry();
    const drive = driveState('ready', { entries: [finalized] });
    const dependencies = deps();
    render(<InvoicesTab {...(props({ drive, dependencies }) as any)} />);

    expect(document.body.textContent).toContain('12/2026');
    expect(document.body.textContent).toContain('Finalized');
    await click(button('Open PDF'));
    await waitFor(() => expect(dependencies.openPdfBytes).toHaveBeenCalledOnce());
    expect(drive.downloadVerified).toHaveBeenCalledWith(finalized);
    expect(dependencies.generateAndOpenPdf).not.toHaveBeenCalled();
  });

  it('shows the exact stale reason and re-finalizes through the controller', async () => {
    const stale = driveEntry('stale', { message: 'Calendar or billing data changed' });
    const drive = driveState('ready', { entries: [stale] });
    render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(document.body.textContent).toContain('Calendar or billing data changed');
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);
    await click(button('Re-finalize PDF'));
    await waitFor(() => expect(drive.refinalize).toHaveBeenCalledOnce());
    expect(drive.refinalize).toHaveBeenCalledWith(expect.any(Object), stale);
  });

  it('keeps verified mobile read actions enabled but disables re-finalization without edit permission', async () => {
    const readOnly = driveEntry('stale', { message: 'Calendar or billing data changed' });
    readOnly.file.capabilities.canEdit = false;
    const bytes = new Uint8Array([37, 80, 68, 70]);
    const drive = driveState('ready', {
      entries: [readOnly],
      downloadVerified: vi.fn(async () => bytes),
    });
    const dependencies = deps();
    render(<InvoicesTab {...(props({ drive, dependencies }) as any)} />);

    expect(button('Re-finalize PDF').disabled).toBe(true);
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);

    await click(button('Open PDF'));
    await waitFor(() =>
      expect(dependencies.openPdfBytes).toHaveBeenCalledWith(readOnly.filename, bytes)
    );
    await click(button('Draft Email'));
    await waitFor(() => expect(dependencies.createGmailDraft).toHaveBeenCalledOnce());

    expect(drive.downloadVerified).toHaveBeenCalledTimes(2);
    expect(drive.refinalize).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Edit access is required to re-finalize');
  });

  it('shows scan warnings and blocking conflicts that have no invoice row key', () => {
    const drive = driveState('ready');
    drive.snapshot!.scan.warnings = ['Malformed finalized invoice filename: mobile-stray.pdf'];
    drive.snapshot!.scan.blockingConflicts = [
      {
        scope: 'global',
        kind: 'sequenceAmbiguity',
        message: 'Managed mobile Drive file has no invoice key',
      },
    ];

    render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(document.body.textContent).toContain(
      '1 Drive file needs attention. See logs for details.'
    );
    expect(document.body.textContent).not.toContain(
      'Malformed finalized invoice filename: mobile-stray.pdf'
    );
    expect(document.body.textContent).toContain('Managed mobile Drive file has no invoice key');
  });

  it('keeps re-finalization and verified reads available during an unrelated scoped conflict', () => {
    const drive = driveState('ready', { entries: [driveEntry('stale')] });
    drive.snapshot!.scan.blockingConflicts = [
      {
        scope: 'invoice',
        kind: 'corrupt',
        key: { studioSlug: 'studio-b', monthKey: '2026-07' },
        message: 'Unrelated managed mobile file is corrupt',
      },
    ];

    render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(document.body.textContent).not.toContain('Unrelated managed mobile file is corrupt');
    expect(button('Re-finalize PDF').disabled).toBe(false);
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);
  });

  it('blocks re-finalization for a matching scoped conflict', () => {
    const drive = driveState('ready', { entries: [driveEntry('stale')] });
    drive.snapshot!.scan.blockingConflicts = [
      {
        scope: 'invoice',
        kind: 'corrupt',
        key: { studioSlug: 'yoga', monthKey: '2026-07' },
        message: 'Matching managed mobile file is corrupt',
      },
    ];

    render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(button('Re-finalize PDF').disabled).toBe(true);
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);
  });

  it('keeps permission and conflict failures inside the affected card', () => {
    const permission = driveEntry('permission', { message: 'Cannot download Drive PDF' });
    render(
      <InvoicesTab
        {...(props({
          drive: driveState('ready', {
            entries: [permission],
            error: { code: 'conflict', message: 'Another device changed this invoice' } as any,
          }),
        }) as any)}
      />
    );

    const card = document.querySelector<HTMLElement>('article');
    expect(card?.textContent).toContain('Cannot download Drive PDF');
    expect(document.body.textContent).toContain('Another device changed this invoice');
    expect(button('Open PDF').disabled).toBe(true);
  });

  it('renders historical Drive-only invoices and refreshes the remote view', async () => {
    const historical = driveEntry('fresh', {
      key: { studioSlug: 'former-studio', monthKey: '2025-11' },
      filename: '3-2025-former-studio-2025-11.pdf',
      invoiceNumber: '3/2025',
    });
    const drive = driveState('ready', { entries: [historical] });
    render(<InvoicesTab {...(props({ classes: [], drive }) as any)} />);

    expect(document.body.textContent).toContain('former-studio');
    expect(document.body.textContent).toContain('3/2025');
    await click(button('Refresh Drive'));
    expect(drive.refresh).toHaveBeenCalledOnce();
  });

  it('summarizes source issues and keeps each reason inside only its affected card', () => {
    const betaLesson: ParsedClass = {
      ...lesson,
      eventIdentity: { calendarId: 'fixture-calendar', eventId: 'beta-event' },
      sourceSummary: 'Beta / Flow',
      studioName: 'Beta',
      date: '2026-07-04',
    };
    const betaConfig: AppConfig = {
      ...config,
      studios: {
        ...config.studios,
        Beta: {
          fullName: 'Beta Studio',
          address: 'Beta Street',
          invoiceEmail: 'beta@example.com',
          rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
        },
      },
    };
    const reason = 'Invoice input contains unbillable classes.';

    render(
      <InvoicesTab
        {...(props({
          classes: [lesson, betaLesson],
          config: betaConfig,
          sourceIssues: [
            {
              key: { studioSlug: 'yoga', monthKey: '2026-07' },
              studioName: 'Yoga',
              reason,
            },
          ],
        }) as any)}
      />
    );

    expect(document.body.textContent).toContain('1 invoice needs attention.');
    const cards = [...document.querySelectorAll<HTMLElement>('article')];
    const affectedCard = cards.find((card) => card.textContent?.includes('Yoga'))!;
    const betaCard = cards.find((card) => card.textContent?.includes('Beta'))!;
    expect(affectedCard.textContent).toContain('Needs attention');
    expect(affectedCard.textContent).toContain(reason);
    expect(betaCard.textContent).not.toContain(reason);
    expect(
      [...affectedCard.querySelectorAll<HTMLButtonElement>('button')].find(
        (candidate) => candidate.textContent === 'Finalize PDF'
      )?.disabled
    ).toBe(true);
    expect(
      [...betaCard.querySelectorAll<HTMLButtonElement>('button')].find(
        (candidate) => candidate.textContent === 'Finalize PDF'
      )?.disabled
    ).toBe(false);
  });
});
