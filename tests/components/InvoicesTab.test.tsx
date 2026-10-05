import { act } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import {
  config,
  currentClass,
  entry,
  driveState,
  dependencies,
  props,
} from '../helpers/invoice-fixtures.js';
import type { AppConfig, ParsedClass } from '../../src/lib/types.js';

const restoreEnvironment = installReactTestEnvironment();
const { render, cleanup, fireEvent, screen, waitFor } = await import('@testing-library/react');
const { InvoicesTab } = await import('../../src/components/InvoicesTab/index.js');
const { clearLog, subscribeLog } = await import('../../src/lib/logger.js');
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = async (target: HTMLElement) => {
  await act(async () => {
    fireEvent.click(target);
  });
};
afterEach(() => {
  cleanup();
  clearLog();
});
afterAll(restoreEnvironment);

describe('Drive-backed InvoicesTab', () => {
  it.each(['desktop', 'mobile'] as const)(
    'renders no invoice content when Drive is unconfigured on %s',
    (layout) => {
      const { container } = render(
        <InvoicesTab {...(props({ layout, drive: driveState('unconfigured') }) as any)} />
      );
      expect(container.innerHTML).toBe('');
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(document.querySelector('table')).toBeNull();
      expect(document.body.textContent).not.toContain('Choose Drive');
    }
  );

  it('uses verified Drive bytes for open and draft without rendering a replacement', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70]);
    const finalized = entry();
    const drive = driveState('ready', {
      entries: [finalized],
      downloadVerified: vi.fn(async () => bytes),
    });
    const deps = dependencies();
    render(<InvoicesTab {...(props({ drive, dependencies: deps }) as any)} />);

    await click(button('Open PDF'));
    await waitFor(() => expect(deps.openPdfBytes).toHaveBeenCalledOnce());
    await click(button('Draft Email'));
    await waitFor(() => expect(deps.createGmailDraft).toHaveBeenCalledOnce());

    expect(drive.downloadVerified).toHaveBeenCalledTimes(2);
    expect(deps.openPdfBytes).toHaveBeenCalledWith(finalized.filename, bytes);
    expect(deps.createGmailDraft).toHaveBeenCalledWith(
      expect.objectContaining({ pdfBytes: bytes, pdfFilename: finalized.filename })
    );
    expect(deps.generateAndOpenPdf).not.toHaveBeenCalled();
  });

  it('keeps verified read actions enabled but disables re-finalization without edit permission', async () => {
    const readOnly = entry('stale', { message: 'Calendar or billing data changed' });
    readOnly.file.capabilities.canEdit = false;
    const bytes = new Uint8Array([37, 80, 68, 70]);
    const drive = driveState('ready', {
      entries: [readOnly],
      downloadVerified: vi.fn(async () => bytes),
    });
    const deps = dependencies();
    render(<InvoicesTab {...(props({ drive, dependencies: deps }) as any)} />);

    expect(button('Re-finalize PDF').disabled).toBe(true);
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);

    await click(button('Open PDF'));
    await waitFor(() => expect(deps.openPdfBytes).toHaveBeenCalledWith(readOnly.filename, bytes));
    await click(button('Draft Email'));
    await waitFor(() => expect(deps.createGmailDraft).toHaveBeenCalledOnce());

    expect(drive.downloadVerified).toHaveBeenCalledTimes(2);
    expect(drive.refinalize).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Edit access is required to re-finalize');
  });

  it.each([
    ['duplicate', 'Multiple Drive files map to yoga 2026-07'],
    ['corrupt', 'PDF checksum does not match'],
    ['permission', 'Drive invoice cannot be downloaded'],
  ] as const)('blocks %s rows with the exact Drive reason', (state, reason) => {
    render(
      <InvoicesTab
        {...(props({
          drive: driveState('ready', { entries: [entry(state, { message: reason })] }),
        }) as any)}
      />
    );

    expect(document.body.textContent).toContain(reason);
    expect(button('Open PDF').disabled).toBe(true);
    expect(button('Draft Email').disabled).toBe(true);
  });

  it.each([
    ['offline', 'Google Drive is offline'],
    ['blocked', 'Google Drive content changed; refresh before retrying'],
  ] as const)('blocks persistent actions while globally %s', (status, reason) => {
    const drive = driveState(status, {
      error: { message: reason, code: status === 'offline' ? 'offline' : 'conflict' } as any,
    });
    render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(document.body.textContent).toContain(reason);
    expect(button('Finalize PDF').disabled).toBe(true);
    expect(button('Preview PDF').disabled).toBe(false);
  });

  it('confirms finalization, then opens only the verified returned Drive file', async () => {
    const finalized = entry();
    const drive = driveState('ready', {
      finalize: vi.fn(async () => finalized),
      downloadVerified: vi.fn(async () => new Uint8Array([1, 2, 3])),
    });
    const deps = dependencies();
    render(<InvoicesTab {...(props({ drive, dependencies: deps }) as any)} />);

    await click(button('Finalize PDF'));
    await waitFor(() => expect(deps.openPdfBytes).toHaveBeenCalledOnce());

    expect(deps.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Finalize the invoice for Yoga'),
      expect.objectContaining({ title: 'Finalize invoice' })
    );
    expect(drive.finalize).toHaveBeenCalledWith(
      expect.objectContaining({ key: { studioSlug: 'yoga', monthKey: '2026-07' } })
    );
    expect(drive.downloadVerified).toHaveBeenCalledWith(finalized);
    expect(deps.openPdfBytes).toHaveBeenCalledWith(finalized.filename, new Uint8Array([1, 2, 3]));
  });

  it('re-finalizes a stale Drive entry without allocating or changing its number', async () => {
    const stale = entry('stale');
    const refreshed = entry('fresh', { invoiceNumber: stale.invoiceNumber, file: stale.file });
    const drive = driveState('ready', {
      entries: [stale],
      refinalize: vi.fn(async () => refreshed),
    });
    const deps = dependencies();
    render(<InvoicesTab {...(props({ drive, dependencies: deps }) as any)} />);

    await click(button('Re-finalize PDF'));
    await waitFor(() => expect(drive.refinalize).toHaveBeenCalledOnce());

    expect(drive.refinalize).toHaveBeenCalledWith(expect.any(Object), stale);
    expect(drive.finalize).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('12/2026');
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);
    await click(button('Open PDF'));
    await click(button('Draft Email'));
    await waitFor(() => expect(drive.downloadVerified).toHaveBeenCalledTimes(3));
  });

  it('renders and logs unkeyed scan warnings and blocking conflicts once per scan', () => {
    const drive = driveState('ready');
    drive.snapshot!.scan.warnings = ['Malformed finalized invoice filename: stray.pdf'];
    drive.snapshot!.scan.blockingConflicts = [
      {
        scope: 'global',
        kind: 'sequenceAmbiguity',
        message: 'Managed Drive file has no canonical invoice key',
      },
    ];
    const messages: string[] = [];
    const unsubscribe = subscribeLog((entries) => {
      messages.splice(0, messages.length, ...entries.map((item) => item.msg));
    });
    const view = render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(document.body.textContent).toContain(
      '1 Drive file needs attention. See logs for details.'
    );
    expect(document.body.textContent).not.toContain(
      'Malformed finalized invoice filename: stray.pdf'
    );
    expect(document.body.textContent).toContain('Managed Drive file has no canonical invoice key');
    expect(button('Finalize PDF').disabled).toBe(true);
    act(() => view.rerender(<InvoicesTab {...(props({ drive }) as any)} />));
    expect(
      messages.filter((message) =>
        message.includes('Malformed finalized invoice filename: stray.pdf')
      )
    ).toHaveLength(1);
    expect(
      messages.filter((message) =>
        message.includes('Managed Drive file has no canonical invoice key')
      )
    ).toHaveLength(1);
    unsubscribe();
  });

  it('keeps re-finalization and verified reads available during an unrelated scoped conflict', () => {
    const drive = driveState('ready', { entries: [entry('stale')] });
    drive.snapshot!.scan.blockingConflicts = [
      {
        scope: 'invoice',
        kind: 'corrupt',
        key: { studioSlug: 'studio-b', monthKey: '2026-07' },
        message: 'Unrelated managed Drive file is corrupt',
      },
    ];

    render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(document.body.textContent).not.toContain('Unrelated managed Drive file is corrupt');
    expect(button('Re-finalize PDF').disabled).toBe(false);
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);
  });

  it('blocks re-finalization for a matching scoped conflict', () => {
    const drive = driveState('ready', { entries: [entry('stale')] });
    drive.snapshot!.scan.blockingConflicts = [
      {
        scope: 'invoice',
        kind: 'corrupt',
        key: { studioSlug: 'yoga', monthKey: '2026-07' },
        message: 'Matching managed Drive file is corrupt',
      },
    ];

    render(<InvoicesTab {...(props({ drive }) as any)} />);

    expect(button('Re-finalize PDF').disabled).toBe(true);
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);
  });

  it('shows a current-source build blocker and disables every persistent action', () => {
    const reason = 'Yoga 2026-07: invoice input contains unbillable classes';
    render(<InvoicesTab {...(props({ sourceError: reason }) as any)} />);

    expect(document.body.textContent).toContain(reason);
    expect(button('Finalize PDF').disabled).toBe(true);
    expect(button('Open PDF').disabled).toBe(true);
    expect(button('Draft Email').disabled).toBe(true);
  });

  it('summarizes source issues and keeps each reason inside only its affected row', () => {
    const betaClass: ParsedClass = {
      ...currentClass,
      eventIdentity: { calendarId: 'calendar-a', eventId: 'event-beta' },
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
          classes: [currentClass, betaClass],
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
    const rows = [...document.querySelectorAll<HTMLTableRowElement>('tbody tr')];
    const yogaRow = rows.find((row) => row.textContent?.includes('Yoga'))!;
    const betaRow = rows.find((row) => row.textContent?.includes('Beta'))!;
    expect(yogaRow.textContent).toContain('Needs attention');
    expect(yogaRow.textContent).toContain(reason);
    expect(betaRow.textContent).not.toContain(reason);
    expect(
      [...yogaRow.querySelectorAll<HTMLButtonElement>('button')].find(
        (candidate) => candidate.textContent === 'Finalize PDF'
      )?.disabled
    ).toBe(true);
    expect(
      [...betaRow.querySelectorAll<HTMLButtonElement>('button')].find(
        (candidate) => candidate.textContent === 'Finalize PDF'
      )?.disabled
    ).toBe(false);
  });

  it('shows historical Drive-only rows and refreshes the configured Drive view', async () => {
    const historical = entry('fresh', {
      key: { studioSlug: 'former-studio', monthKey: '2025-11' },
      file: { ...entry().file, id: 'historical' },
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

  it('resolves a historical Drive-only slug to one configured studio for display and email', async () => {
    const historical = entry('fresh', {
      key: { studioSlug: 'former-studio', monthKey: '2025-11' },
      file: { ...entry().file, id: 'historical-resolved' },
      filename: '3-2025-former-studio-2025-11.pdf',
      invoiceNumber: '3/2025',
    });
    const resolvedConfig: AppConfig = {
      ...config,
      studios: {
        'Former Studio': {
          fullName: 'Former Studio GmbH',
          address: '',
          invoiceEmail: 'former@example.com',
          rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
        },
      },
    };
    const deps = dependencies();
    render(
      <InvoicesTab
        {...(props({
          classes: [],
          config: resolvedConfig,
          drive: driveState('ready', { entries: [historical] }),
          dependencies: deps,
        }) as any)}
      />
    );

    expect(document.body.textContent).toContain('Former Studio');
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(false);
    await click(button('Draft Email'));
    await waitFor(() =>
      expect(deps.createGmailDraft).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'former@example.com' })
      )
    );
  });

  it('keeps verified historical bytes openable but explicitly blocks ambiguous config actions', () => {
    const historical = entry('fresh', {
      key: { studioSlug: 'former-studio', monthKey: '2025-11' },
      filename: '3-2025-former-studio-2025-11.pdf',
      invoiceNumber: '3/2025',
    });
    const studio = {
      fullName: 'Former Studio',
      address: '',
      invoiceEmail: 'former@example.com',
      rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
    };
    const ambiguousConfig: AppConfig = {
      ...config,
      studios: { 'Former Studio': studio, 'Former-Studio': studio },
    };
    render(
      <InvoicesTab
        {...(props({
          classes: [],
          config: ambiguousConfig,
          drive: driveState('ready', { entries: [historical] }),
        }) as any)}
      />
    );

    expect(document.body.textContent).toContain(
      'Drive slug "former-studio" matches multiple configured studios'
    );
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(true);
  });

  it('keeps a historical PDF openable when no studio matches and blocks only config actions', () => {
    const historical = entry('fresh', {
      key: { studioSlug: 'unknown-studio', monthKey: '2025-11' },
      filename: '3-2025-unknown-studio-2025-11.pdf',
      invoiceNumber: '3/2025',
    });
    render(
      <InvoicesTab
        {...(props({ classes: [], drive: driveState('ready', { entries: [historical] }) }) as any)}
      />
    );

    expect(document.body.textContent).toContain(
      'No configured studio matches Drive slug "unknown-studio".'
    );
    expect(button('Open PDF').disabled).toBe(false);
    expect(button('Draft Email').disabled).toBe(true);
    expect(button('Preview PDF').disabled).toBe(true);
    expect(button('Finalize PDF').disabled).toBe(true);
  });

  it('shows a row-scoped operation indicator from the controller operation key', () => {
    render(
      <InvoicesTab
        {...(props({
          drive: driveState('ready', { operationKey: 'finalize:yoga:2026-07' }),
        }) as any)}
      />
    );

    expect(document.body.textContent).toContain('Finalizing…');
    expect(button('Preview PDF').disabled).toBe(true);
  });
});
