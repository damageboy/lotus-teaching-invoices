import { act } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { studio } from '../helpers/config-fixtures.js';
import {
  config,
  currentClass,
  entry,
  driveState,
  dependencies,
  props,
} from '../helpers/invoice-fixtures.js';
import type { DriveInvoiceEntry } from '../../src/lib/drive/invoiceCatalog.js';
import { DriveStoreError } from '../../src/lib/drive/invoiceStore.js';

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
const bodyText = () => document.body.textContent;
afterEach(() => {
  cleanup();
  clearLog();
});
afterAll(restoreEnvironment);

type Overrides = Parameters<typeof props>[0];
const layouts = ['desktop', 'mobile'] as const;
/** Desktop renders one table row per invoice; mobile renders one card. */
const invoiceItemSelector = { desktop: 'tbody tr', mobile: 'article' } as const;

function renderTab(overrides: Overrides = {}) {
  return render(<InvoicesTab {...props(overrides)} />);
}

function expectReadActions(openEnabled: boolean, draftEnabled = openEnabled) {
  expect(button('Open PDF').disabled).toBe(!openEnabled);
  expect(button('Draft Email').disabled).toBe(!draftEnabled);
}

function historical(
  studioSlug: string,
  overrides: Partial<DriveInvoiceEntry> = {}
): DriveInvoiceEntry {
  return entry('fresh', {
    key: { studioSlug, monthKey: '2025-11' },
    file: { ...entry().file, id: `historical-${studioSlug}` },
    filename: `3-2025-${studioSlug}-2025-11.pdf`,
    invoiceNumber: '3/2025',
    ...overrides,
  });
}

describe('Drive-backed InvoicesTab', () => {
  it.each(layouts)(
    'retains current class count and calculated total after import on %s',
    (layout) => {
      const initial = props({
        layout,
        drive: driveState('ready', { entries: [entry('unmanaged')] }),
      });
      const view = render(<InvoicesTab {...initial} />);
      const expectCalculatedValues = () => {
        expect(screen.getByText('€50.00')).toBeTruthy();
        expect(
          layout === 'desktop'
            ? screen.getByRole('cell', { name: '1' })
            : screen.getByText('1 class')
        ).toBeTruthy();
      };
      expectCalculatedValues();

      view.rerender(
        <InvoicesTab
          {...initial}
          drive={driveState('ready', {
            entries: [
              entry('historical', { message: 'Historical invoice; freshness is unknown.' }),
            ],
          })}
        />
      );

      expectCalculatedValues();
      expect(bodyText()).toContain('Historical');
      expect(bodyText()).toContain('freshness is unknown');
      expect(bodyText()).toContain('current Calendar data and rates');
      expectReadActions(true);
      expect(button('Finalize PDF').disabled).toBe(true);
    }
  );

  it.each(layouts)(
    'imports a legacy PDF after confirmation without Calendar input on %s',
    async (layout) => {
      const selected = entry('unmanaged');
      const drive = driveState('ready', {
        entries: [selected],
        importHistorical: vi.fn(async () => entry('historical')),
      });
      const deps = dependencies();
      renderTab({
        layout,
        classes: [],
        sourceError: 'Old Calendar input is unavailable',
        drive,
        dependencies: deps,
      });
      expect(bodyText()).toContain('Not imported');
      expect(button('Import…').disabled).toBe(false);
      await click(button('Import…'));
      await waitFor(() => expect(drive.importHistorical).toHaveBeenCalledWith(selected));
      expect(deps.confirm).toHaveBeenCalledWith(
        expect.stringContaining('freshness'),
        expect.any(Object)
      );
      expect(drive.finalize).not.toHaveBeenCalled();
      expect(drive.refinalize).not.toHaveBeenCalled();
      expect(deps.generateAndOpenPdf).not.toHaveBeenCalled();
    }
  );

  it('does not import when confirmation is cancelled', async () => {
    const drive = driveState('ready', { entries: [entry('unmanaged')], importHistorical: vi.fn() });
    const deps = dependencies();
    deps.confirm.mockResolvedValue(false);
    renderTab({ drive, dependencies: deps });
    await click(button('Import…'));
    expect(drive.importHistorical).not.toHaveBeenCalled();
  });

  it.each(layouts)(
    'opens and emails historical originals without Calendar input on %s',
    async (layout) => {
      const original = entry('historical', {
        message: 'Historical invoice; freshness is unknown.',
      });
      const drive = driveState('ready', { entries: [original] });
      const deps = dependencies();
      renderTab({
        layout,
        classes: [],
        sourceError: 'Calendar input unavailable',
        drive,
        dependencies: deps,
      });
      expect(bodyText()).toContain('Historical');
      expect(bodyText()).not.toContain('This invoice is already finalized');
      expect(bodyText()).not.toContain('€0.00');
      expectReadActions(true);
      expect(button('Finalize PDF').disabled).toBe(true);
      await click(button('Open PDF'));
      await waitFor(() =>
        expect(deps.openPdfBytes).toHaveBeenCalledWith(
          original.filename,
          new Uint8Array([37, 80, 68, 70])
        )
      );
      await click(button('Draft Email'));
      await waitFor(() =>
        expect(deps.createGmailDraft).toHaveBeenCalledWith(
          expect.objectContaining({
            pdfFilename: original.filename,
            pdfBytes: new Uint8Array([37, 80, 68, 70]),
          })
        )
      );
    }
  );

  it.each(layouts)('renders no invoice content when Drive is unconfigured on %s', (layout) => {
    const { container } = renderTab({ layout, drive: driveState('unconfigured') });
    expect(container.innerHTML).toBe('');
    expect(bodyText()).not.toContain('Choose Drive');
  });

  it.each(layouts)(
    'uses verified Drive bytes for open and draft without rendering a replacement on %s',
    async (layout) => {
      const bytes = new Uint8Array([37, 80, 68, 70]);
      const finalized = entry();
      const drive = driveState('ready', {
        entries: [finalized],
        downloadVerified: vi.fn(async () => bytes),
      });
      const deps = dependencies();
      renderTab({ layout, drive, dependencies: deps });

      const item = button('Open PDF').closest(invoiceItemSelector[layout]);
      expect(item?.textContent).toContain('12/2026');
      expect(item?.textContent).toContain('Finalized');
      await click(button('Open PDF'));
      await waitFor(() =>
        expect(deps.openPdfBytes).toHaveBeenCalledWith(finalized.filename, bytes)
      );
      await click(button('Draft Email'));
      await waitFor(() =>
        expect(deps.createGmailDraft).toHaveBeenCalledWith(
          expect.objectContaining({ pdfBytes: bytes, pdfFilename: finalized.filename })
        )
      );

      expect(drive.downloadVerified).toHaveBeenCalledWith(finalized);
      expect(deps.generateAndOpenPdf).not.toHaveBeenCalled();
    }
  );

  it.each(layouts)(
    'keeps verified read actions enabled but disables re-finalization without edit permission on %s',
    async (layout) => {
      const readOnly = entry('stale', { message: 'Calendar or billing data changed' });
      readOnly.file.capabilities.canEdit = false;
      const drive = driveState('ready', { entries: [readOnly] });
      const deps = dependencies();
      renderTab({ layout, drive, dependencies: deps });

      expect(button('Re-finalize PDF').disabled).toBe(true);
      expectReadActions(true);
      expect(bodyText()).toContain('Edit access is required to re-finalize');

      await click(button('Open PDF'));
      await waitFor(() => expect(deps.openPdfBytes).toHaveBeenCalledOnce());
      await click(button('Draft Email'));
      await waitFor(() => expect(deps.createGmailDraft).toHaveBeenCalledOnce());
      expect(drive.refinalize).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['duplicate', 'Multiple Drive files map to yoga 2026-07'],
    ['corrupt', 'PDF checksum does not match'],
  ] as const)('blocks %s rows with the exact Drive reason', (state, reason) => {
    renderTab({ drive: driveState('ready', { entries: [entry(state, { message: reason })] }) });

    expect(bodyText()).toContain(reason);
    expectReadActions(false);
  });

  it.each(layouts)('keeps permission errors local and Drive conflicts global on %s', (layout) => {
    const message = 'Cannot download Drive PDF';
    const drive = driveState('ready', { entries: [entry('permission', { message })] });
    const view = renderTab({ layout, drive });
    expectReadActions(false);

    const conflict = 'Another device changed this invoice';
    const error = new DriveStoreError('conflict', conflict, false);
    view.rerender(<InvoicesTab {...props({ layout, drive: { ...drive, error } })} />);
    const item = button('Open PDF').closest(invoiceItemSelector[layout]);
    expect(item?.textContent).toContain(message);
    expect(screen.getByText(conflict).closest(invoiceItemSelector[layout])).toBeNull();
    expectReadActions(false);
  });

  it.each([
    ['offline', new DriveStoreError('offline', 'Google Drive is offline', true)],
    [
      'blocked',
      new DriveStoreError(
        'conflict',
        'Google Drive content changed; refresh before retrying',
        false
      ),
    ],
  ] as const)('blocks persistent actions while globally %s', (status, error) => {
    renderTab({ drive: driveState(status, { error }) });

    expect(bodyText()).toContain(error.message);
    expect(button('Finalize PDF').disabled).toBe(true);
    expect(button('Preview PDF').disabled).toBe(false);
  });

  it('confirms finalization, then opens only the verified returned Drive file', async () => {
    const finalized = entry();
    const bytes = new Uint8Array([1, 2, 3]);
    const drive = driveState('ready', {
      finalize: vi.fn(async () => finalized),
      downloadVerified: vi.fn(async () => bytes),
    });
    const deps = dependencies();
    renderTab({ drive, dependencies: deps });

    await click(button('Finalize PDF'));
    await waitFor(() => expect(deps.openPdfBytes).toHaveBeenCalledWith(finalized.filename, bytes));

    expect(deps.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Finalize the invoice for Yoga'),
      expect.objectContaining({ title: 'Finalize invoice' })
    );
    expect(drive.finalize).toHaveBeenCalledWith(
      expect.objectContaining({ key: { studioSlug: 'yoga', monthKey: '2026-07' } })
    );
    expect(drive.downloadVerified).toHaveBeenCalledWith(finalized);
  });

  it.each(layouts)(
    'shows the stale reason and re-finalizes without allocating or changing its number on %s',
    async (layout) => {
      const stale = entry('stale', { message: 'Calendar or billing data changed' });
      const refreshed = entry('fresh', { invoiceNumber: stale.invoiceNumber, file: stale.file });
      const drive = driveState('ready', {
        entries: [stale],
        refinalize: vi.fn(async () => refreshed),
      });
      renderTab({ layout, drive });

      expect(bodyText()).toContain('Calendar or billing data changed');
      expectReadActions(true);
      await click(button('Re-finalize PDF'));
      await waitFor(() => expect(drive.refinalize).toHaveBeenCalledWith(expect.any(Object), stale));

      expect(drive.finalize).not.toHaveBeenCalled();
      expect(bodyText()).toContain('12/2026');
      expectReadActions(true);
    }
  );

  it.each(layouts)(
    'renders and logs unkeyed scan warnings and blocking conflicts once per scan on %s',
    (layout) => {
      const warning = 'Malformed finalized invoice filename: stray.pdf';
      const conflict = 'Managed Drive file has no canonical invoice key';
      const drive = driveState('ready');
      drive.snapshot!.scan.warnings = [warning];
      drive.snapshot!.scan.blockingConflicts = [
        { scope: 'global', kind: 'sequenceAmbiguity', message: conflict },
      ];
      const messages: string[] = [];
      const unsubscribe = subscribeLog((entries) => {
        messages.splice(0, messages.length, ...entries.map((item) => item.msg));
      });
      const view = renderTab({ layout, drive });

      expect(bodyText()).toContain('1 Drive file needs attention. See logs for details.');
      expect(bodyText()).not.toContain(warning);
      expect(bodyText()).toContain(conflict);
      expect(button('Finalize PDF').disabled).toBe(true);
      act(() => view.rerender(<InvoicesTab {...props({ layout, drive })} />));
      for (const text of [warning, conflict]) {
        expect(messages.filter((message) => message.includes(text))).toHaveLength(1);
      }
      unsubscribe();
    }
  );

  it.each(
    layouts.flatMap((layout) => [
      [layout, 'studio-b', false],
      [layout, 'yoga', true],
    ])
  )(
    '%s: a scoped conflict on %s blocks re-finalization: %s; verified reads stay available',
    (layout, studioSlug, refinalizeBlocked) => {
      const message = 'Scoped managed Drive file is corrupt';
      const drive = driveState('ready', { entries: [entry('stale')] });
      drive.snapshot!.scan.blockingConflicts = [
        { scope: 'invoice', kind: 'corrupt', key: { studioSlug, monthKey: '2026-07' }, message },
      ];

      renderTab({ layout: layout as 'desktop' | 'mobile', drive });

      if (!refinalizeBlocked) expect(bodyText()).not.toContain(message);
      expect(button('Re-finalize PDF').disabled).toBe(refinalizeBlocked);
      expectReadActions(true);
    }
  );

  it('shows a current-source build blocker and disables every persistent action', () => {
    const reason = 'Yoga 2026-07: invoice input contains unbillable classes';
    renderTab({ sourceError: reason });

    expect(bodyText()).toContain(reason);
    expect(button('Finalize PDF').disabled).toBe(true);
    expectReadActions(false);
  });

  it.each(layouts)(
    'summarizes source issues and keeps each reason inside only its affected item on %s',
    (layout) => {
      const reason = 'Invoice input contains unbillable classes.';
      renderTab({
        layout,
        classes: [
          currentClass,
          {
            ...currentClass,
            eventIdentity: { calendarId: 'calendar-a', eventId: 'event-beta' },
            sourceSummary: 'Beta / Flow',
            studioName: 'Beta',
            date: '2026-07-04',
          },
        ],
        config: {
          ...config,
          studios: { ...config.studios, Beta: studio({ fullName: 'Beta Studio' }) },
        },
        sourceIssues: [
          { key: { studioSlug: 'yoga', monthKey: '2026-07' }, studioName: 'Yoga', reason },
        ],
      });

      expect(bodyText()).toContain('1 invoice needs attention.');
      const items = [...document.querySelectorAll<HTMLElement>(invoiceItemSelector[layout])];
      const finalizeIn = (item: HTMLElement) =>
        [...item.querySelectorAll<HTMLButtonElement>('button')].find(
          (candidate) => candidate.textContent === 'Finalize PDF'
        );
      const yoga = items.find((item) => item.textContent?.includes('Yoga'))!;
      const beta = items.find((item) => item.textContent?.includes('Beta'))!;
      expect(yoga.textContent).toContain('Needs attention');
      expect(yoga.textContent).toContain(reason);
      expect(beta.textContent).not.toContain(reason);
      expect(finalizeIn(yoga)?.disabled).toBe(true);
      expect(finalizeIn(beta)?.disabled).toBe(false);
    }
  );

  it.each(layouts)(
    'shows historical Drive-only invoices and refreshes the configured Drive view on %s',
    async (layout) => {
      const drive = driveState('ready', { entries: [historical('former-studio')] });
      renderTab({ layout, classes: [], drive });

      expect(bodyText()).toContain('former-studio');
      expect(bodyText()).toContain('3/2025');
      await click(button('Refresh Drive'));
      expect(drive.refresh).toHaveBeenCalledOnce();
    }
  );

  it('resolves a historical Drive-only slug to one configured studio for display and email', async () => {
    const deps = dependencies();
    renderTab({
      classes: [],
      config: {
        ...config,
        studios: {
          'Former Studio': studio({
            fullName: 'Former Studio GmbH',
            invoiceEmail: 'former@example.com',
          }),
        },
      },
      drive: driveState('ready', { entries: [historical('former-studio')] }),
      dependencies: deps,
    });

    expect(bodyText()).toContain('Former Studio');
    expectReadActions(true);
    await click(button('Draft Email'));
    await waitFor(() =>
      expect(deps.createGmailDraft).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'former@example.com' })
      )
    );
  });

  it('keeps verified historical bytes openable but explicitly blocks ambiguous config actions', () => {
    const former = studio({ fullName: 'Former Studio', invoiceEmail: 'former@example.com' });
    renderTab({
      classes: [],
      config: { ...config, studios: { 'Former Studio': former, 'Former-Studio': former } },
      drive: driveState('ready', { entries: [historical('former-studio')] }),
    });

    expect(bodyText()).toContain('Drive slug "former-studio" matches multiple configured studios');
    expectReadActions(true, false);
  });

  it('keeps a historical PDF openable when no studio matches and blocks only config actions', () => {
    renderTab({
      classes: [],
      drive: driveState('ready', { entries: [historical('unknown-studio')] }),
    });

    expect(bodyText()).toContain('No configured studio matches Drive slug "unknown-studio".');
    expectReadActions(true, false);
    expect(button('Preview PDF').disabled).toBe(true);
    expect(button('Finalize PDF').disabled).toBe(true);
  });

  it('shows a row-scoped operation indicator from the controller operation key', () => {
    renderTab({ drive: driveState('ready', { operationKey: 'finalize:yoga:2026-07' }) });

    expect(bodyText()).toContain('Finalizing…');
    expect(button('Preview PDF').disabled).toBe(true);
  });

  it.each(layouts)('shows the Drive download indicator on %s', (layout) => {
    const fresh = entry('fresh');
    renderTab({
      layout,
      drive: driveState('ready', { entries: [fresh], operationKey: `download:${fresh.file.id}` }),
    });

    expect(button('Downloading…').disabled).toBe(true);
  });
});
