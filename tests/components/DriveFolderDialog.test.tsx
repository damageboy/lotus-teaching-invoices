import React, { act } from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DriveFolderPage,
  DriveLocation,
  StagedDriveRoot,
} from '../../src/lib/drive/folders.js';
import type { DriveInvoiceEntry, DriveInvoiceScan } from '../../src/lib/drive/invoiceCatalog.js';
import type { DriveFileRecord } from '../../src/lib/drive/types.js';
import { deferred } from '../helpers/deferred.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

const restoreDom = installReactTestEnvironment();
Object.defineProperties(window.HTMLElement.prototype, {
  attachEvent: { configurable: true, value: () => {} },
  detachEvent: { configurable: true, value: () => {} },
});
afterAll(() => restoreDom());
const { cleanup, fireEvent, render, screen, waitFor, within } =
  await import('@testing-library/react');
const userEvent = (await import('@testing-library/user-event')).default;
const { DriveFolderDialog } = await import('../../src/components/setup/DriveFolderDialog.js');

afterEach(() => cleanup());

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

function folder(
  id: string,
  name: string,
  overrides: Partial<DriveFileRecord> = {}
): DriveFileRecord {
  return {
    id,
    name,
    mimeType: 'application/vnd.google-apps.folder',
    parents: ['root'],
    driveId: null,
    ownedByMe: true,
    trashed: false,
    version: '1',
    size: null,
    md5Checksum: null,
    sha256Checksum: null,
    properties: {},
    capabilities: {
      canListChildren: true,
      canAddChildren: true,
      canEdit: true,
      canDownload: false,
    },
    etag: '"folder-etag"',
    ...overrides,
  };
}

function invoiceEntry(state: DriveInvoiceEntry['state'], id: string): DriveInvoiceEntry {
  return {
    key:
      state === 'malformed' || state === 'corrupt'
        ? null
        : { studioSlug: `studio-${id}`, monthKey: '2026-08' },
    file: {
      ...folder(id, `${id}.pdf`),
      mimeType: 'application/pdf',
      size: '4',
      capabilities: {
        canListChildren: false,
        canAddChildren: false,
        canEdit: state !== 'permission',
        canDownload: state !== 'permission',
      },
    },
    filename: `${id}.pdf`,
    invoiceNumber: state === 'malformed' ? null : '3/2026',
    state,
    sourceSha256: null,
    pdfSha256: null,
    message: state === 'fresh' ? null : `${state} invoice`,
  };
}

function scan(
  entries: DriveInvoiceEntry[] = [
    invoiceEntry('fresh', 'a'),
    invoiceEntry('fresh', 'b'),
    invoiceEntry('stale', 'c'),
  ],
  overrides: Partial<DriveInvoiceScan> = {}
): DriveInvoiceScan {
  return {
    entries,
    warnings: [],
    blockingConflicts: [],
    maxSequenceByYear: { '2026': 3 },
    ...overrides,
  };
}

const myDrive: DriveLocation = { kind: 'myDrive', id: 'root', name: 'My Drive', driveId: null };
const sharedDrive = (id: string, name: string): DriveLocation => ({
  kind: 'sharedDrive',
  id,
  name,
  driveId: id,
});
const sharedInvoices = folder('shared-invoices', '2026 Invoices', {
  parents: ['shared-a'],
  driveId: 'shared-a',
  ownedByMe: false,
});
const stagedShared: StagedDriveRoot = {
  root: { folderId: sharedInvoices.id, driveId: 'shared-a', folderName: sharedInvoices.name },
  rootFile: sharedInvoices,
  finalFolder: folder('final-a', 'Final', {
    parents: [sharedInvoices.id],
    driveId: 'shared-a',
    ownedByMe: false,
  }),
};

type DialogProps = React.ComponentProps<typeof DriveFolderDialog>;
type FolderService = DialogProps['folderService'];

function serviceDouble(overrides: Partial<FolderService> = {}): FolderService {
  return {
    listLocations: vi.fn(async () => [
      myDrive,
      sharedDrive('shared-a', 'Shared Drive A'),
      sharedDrive('shared-b', 'Shared Drive B'),
    ]),
    listChildren: vi.fn(async (location: DriveLocation, parentId: string) => ({
      folders: location.id === 'shared-a' && parentId === 'shared-a' ? [sharedInvoices] : [],
      nextPageToken: null,
    })),
    createChild: vi.fn(async () => folder('created', 'Created')),
    stageRoot: vi.fn(async () => stagedShared),
    ...overrides,
  };
}

function dialogProps(overrides: Partial<DialogProps> = {}): DialogProps {
  return {
    open: true,
    layout: 'desktop',
    currentRoot: null,
    detectedFolders: [],
    folderService: serviceDouble(),
    scanCandidate: vi.fn(async () => scan()),
    onConfirm: vi.fn(async () => {}),
    onClose: vi.fn(),
    ...overrides,
  };
}

const user = userEvent.setup({ document });

async function openLocation(name = 'My Drive'): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Create / Select folder…' }));
  await user.click(await screen.findByRole('button', { name }));
}

/** Browse to the shared candidate and press "Use this folder". */
async function useSharedCandidate(): Promise<void> {
  await openLocation('Shared Drive A');
  await user.click(await screen.findByRole('button', { name: '2026 Invoices' }));
  await user.click(button('Use this folder'));
}

/** Stage the shared candidate and wait for its default 3-invoice scan. */
async function stageSharedCandidate(): Promise<void> {
  await useSharedCandidate();
  await screen.findByText('3 recognized invoices');
}

function reopen(view: ReturnType<typeof render>, props: DialogProps): void {
  view.rerender(<DriveFolderDialog {...props} open={false} />);
  view.rerender(<DriveFolderDialog {...props} open />);
}

describe('DriveFolderDialog', () => {
  it('starts with detected Lotus folders and reviews one without opening the general browser', async () => {
    const folderService = serviceDouble();
    render(
      <DriveFolderDialog {...dialogProps({ folderService, detectedFolders: [sharedInvoices] })} />
    );

    expect(screen.getByText('Detected Lotus folders')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'My Drive' })).toBeNull();

    await user.click(button('2026 Invoices'));

    expect(await screen.findByText('3 recognized invoices')).toBeTruthy();
    expect(folderService.listLocations).not.toHaveBeenCalled();
  });

  it('stages a Shared Drive root only after explicit activation', async () => {
    const onConfirm = vi.fn(async () => {});
    render(
      <DriveFolderDialog
        {...dialogProps({
          currentRoot: { folderId: 'old-root', driveId: null, folderName: 'Old Invoices' },
          onConfirm,
        })}
      />
    );

    await stageSharedCandidate();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'Activating this folder changes the invoice view on every device signed into this Google account. Files are not moved or deleted.'
      )
    ).toBeTruthy();

    await user.click(button('Activate for all devices'));
    expect(onConfirm).toHaveBeenCalledWith(stagedShared);
  });

  it('does not present activation as cancellable after the remote confirmation starts', async () => {
    const pending = deferred();
    const onClose = vi.fn();
    render(<DriveFolderDialog {...dialogProps({ onConfirm: () => pending.promise, onClose })} />);

    await stageSharedCandidate();
    await user.click(button('Activate for all devices'));

    expect(button('Close').disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => pending.resolve());
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it.each([
    ['successful', (activation: ReturnType<typeof deferred>) => activation.resolve()],
    [
      'failed',
      (activation: ReturnType<typeof deferred>) =>
        activation.reject(new Error('old activation failed')),
    ],
  ] as const)(
    'ignores a %s activation from a closed session after reopening and confirming again',
    async (_outcome, settle) => {
      const activations = [deferred(), deferred()];
      let activationNumber = 0;
      const onConfirm = vi.fn(() => activations[activationNumber++].promise);
      const onClose = vi.fn();
      const props = dialogProps({ onConfirm, onClose });
      const view = render(<DriveFolderDialog {...props} />);

      await stageSharedCandidate();
      await user.click(button('Activate for all devices'));
      reopen(view, props);
      await stageSharedCandidate();
      await user.click(button('Activate for all devices'));
      expect(onConfirm).toHaveBeenCalledTimes(2);

      await act(async () => {
        settle(activations[0]);
        await activations[0].promise.catch(() => undefined);
      });

      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.queryByText('old activation failed')).toBeNull();
      expect(button('Activating…')).toBeTruthy();
      expect(button('Close').disabled).toBe(true);
    }
  );

  it('shows every returned Drive location and pages folder results without losing earlier folders', async () => {
    const listChildren = vi.fn(
      async (_location: DriveLocation, _parentId: string, pageToken?: string) =>
        (pageToken === 'page-2'
          ? { folders: [folder('later', 'Later invoices')], nextPageToken: null }
          : {
              folders: [folder('first', 'First invoices')],
              nextPageToken: 'page-2',
            }) satisfies DriveFolderPage
    );
    render(
      <DriveFolderDialog {...dialogProps({ folderService: serviceDouble({ listChildren }) })} />
    );

    await user.click(await screen.findByRole('button', { name: 'Create / Select folder…' }));
    for (const name of ['My Drive', 'Shared Drive A', 'Shared Drive B']) {
      expect(await screen.findByRole('button', { name })).toBeTruthy();
    }

    await user.click(button('My Drive'));
    await user.click(await screen.findByRole('button', { name: 'Load more folders' }));

    expect(button('First invoices')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Later invoices' })).toBeTruthy();
    expect(listChildren).toHaveBeenLastCalledWith(myDrive, 'root', 'page-2');
  });

  it('navigates back and through breadcrumbs using folder IDs as the service authority', async () => {
    const parent = folder('parent-id', 'Parent');
    const child = folder('child-id', 'Child', { parents: ['parent-id'] });
    const listChildren = vi.fn(async (_location: DriveLocation, parentId: string) => ({
      folders: parentId === 'root' ? [parent] : parentId === parent.id ? [child] : [],
      nextPageToken: null,
    }));
    render(
      <DriveFolderDialog {...dialogProps({ folderService: serviceDouble({ listChildren }) })} />
    );

    await openLocation();
    await user.click(await screen.findByRole('button', { name: 'Parent' }));
    await user.click(await screen.findByRole('button', { name: 'Child' }));

    const breadcrumbs = within(screen.getByRole('navigation', { name: 'Drive folder path' }));
    expect(breadcrumbs.getByRole('button', { name: 'My Drive' })).toBeTruthy();
    expect(breadcrumbs.getByRole('button', { name: 'Parent' })).toBeTruthy();
    expect(breadcrumbs.getByText('Child')).toBeTruthy();

    await user.click(button('Back'));
    expect(await screen.findByRole('button', { name: 'Child' })).toBeTruthy();
    await user.click(breadcrumbs.getByRole('button', { name: 'Drive locations' }));
    expect(await screen.findByRole('button', { name: 'Shared Drive A' })).toBeTruthy();
  });

  it('validates a new folder name before creating and opens the created folder', async () => {
    const createChild = vi.fn(async () => folder('created-id', 'August Invoices'));
    render(
      <DriveFolderDialog {...dialogProps({ folderService: serviceDouble({ createChild }) })} />
    );

    await openLocation();
    const input = screen.getByRole('textbox', { name: 'New folder name' });
    await user.type(input, '   ');
    await user.click(button('Create folder'));
    expect(screen.getByText('Enter a folder name.')).toBeTruthy();
    expect(createChild).not.toHaveBeenCalled();

    await user.type(input, '  August Invoices  ');
    await user.click(button('Create folder'));

    await waitFor(() =>
      expect(createChild).toHaveBeenCalledWith(myDrive, 'root', 'August Invoices')
    );
    expect(await screen.findByText('August Invoices')).toBeTruthy();
    expect(button('Use this folder').disabled).toBe(false);
  });

  it.each([
    'Selected Drive root contains multiple direct Final folders',
    'Selected Drive folder cannot add children',
  ])('keeps a staging blocker visible without scanning or activating: %s', async (message) => {
    const props = dialogProps({
      folderService: serviceDouble({
        stageRoot: vi.fn(async () => Promise.reject(new Error(message))),
      }),
    });
    render(<DriveFolderDialog {...props} />);

    await useSharedCandidate();

    expect((await screen.findByRole('alert')).textContent).toContain(message);
    expect(props.scanCandidate).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Activate for all devices' })).toBeNull();
  });

  it('reports scan categories and disables activation for duplicate, corrupt, and permission blockers', async () => {
    const conflict = (kind: 'duplicate' | 'permission' | 'corrupt', slug: string) => ({
      scope: 'invoice' as const,
      kind,
      key: { studioSlug: slug, monthKey: '2026-08' },
      message: `${kind} conflict`,
    });
    const result = scan(
      (['fresh', 'malformed', 'duplicate', 'permission', 'corrupt'] as const).map((state) =>
        invoiceEntry(state, state)
      ),
      {
        warnings: ['Malformed finalized invoice filename: malformed.pdf'],
        blockingConflicts: [
          conflict('duplicate', 'studio-a'),
          conflict('permission', 'studio-b'),
          conflict('corrupt', 'studio-c'),
        ],
      }
    );
    render(<DriveFolderDialog {...dialogProps({ scanCandidate: vi.fn(async () => result) })} />);

    await useSharedCandidate();

    expect(await screen.findByText('1 recognized invoice')).toBeTruthy();
    for (const text of [
      '1 malformed file',
      '1 duplicate invoice',
      '1 permission problem',
      '1 corrupt file',
      'Malformed finalized invoice filename: malformed.pdf',
    ]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(button('Activate for all devices').disabled).toBe(true);
  });

  it('refreshes the staged scan after manual copying and allows a warning-only candidate', async () => {
    const warning = 'Malformed finalized invoice filename: manual.pdf';
    const scanCandidate = vi
      .fn<() => Promise<DriveInvoiceScan>>()
      .mockResolvedValueOnce(scan([invoiceEntry('malformed', 'manual')], { warnings: [warning] }))
      .mockResolvedValueOnce(scan([invoiceEntry('fresh', 'manual'), invoiceEntry('fresh', 'b')]));
    render(<DriveFolderDialog {...dialogProps({ scanCandidate })} />);

    await useSharedCandidate();
    expect(await screen.findByText('1 malformed file')).toBeTruthy();
    expect(button('Activate for all devices').disabled).toBe(false);

    await user.click(button('Refresh scan'));
    expect(await screen.findByText('2 recognized invoices')).toBeTruthy();
    expect(screen.queryByText(warning)).toBeNull();
  });

  it('blocks activation when a staged refresh can no longer verify the candidate', async () => {
    const scanCandidate = vi
      .fn<() => Promise<DriveInvoiceScan>>()
      .mockResolvedValueOnce(scan())
      .mockRejectedValueOnce(new Error('Drive permission changed'));
    const onConfirm = vi.fn(async () => {});
    render(<DriveFolderDialog {...dialogProps({ scanCandidate, onConfirm })} />);

    await stageSharedCandidate();
    await user.click(button('Refresh scan'));

    expect((await screen.findByRole('alert')).textContent).toContain('Drive permission changed');
    expect(button('Activate for all devices').disabled).toBe(true);
    await user.click(button('Activate for all devices'));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('starts a fresh browser after cancellation interrupts folder creation', async () => {
    const pending = deferred<DriveFileRecord>();
    const props = dialogProps({
      folderService: serviceDouble({ createChild: () => pending.promise }),
    });
    const view = render(<DriveFolderDialog {...props} />);

    await openLocation();
    await user.type(screen.getByRole('textbox', { name: 'New folder name' }), 'New root');
    await user.click(button('Create folder'));
    expect(button('Creating…')).toBeTruthy();

    reopen(view, props);
    await openLocation();

    expect(button('Create folder').disabled).toBe(false);
    await act(async () => pending.resolve(folder('ignored', 'Ignored')));
  });

  it('cancels a staged root without confirming', async () => {
    const props = dialogProps();
    render(<DriveFolderDialog {...props} />);

    await stageSharedCandidate();
    await user.click(button('Cancel'));

    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('renders an accessible mobile modal with 48-pixel controls and dismisses on Escape', async () => {
    const onClose = vi.fn();
    render(<DriveFolderDialog {...dialogProps({ layout: 'mobile', onClose })} />);

    const dialog = screen.getByRole('dialog', { name: 'Choose Drive invoice folder' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(button('Close'));
    await openLocation();
    const controls = [...dialog.querySelectorAll<HTMLElement>('button, input')];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      expect(control.classList.contains('min-h-12') && control.classList.contains('min-w-12')).toBe(
        true
      );
    }

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('owns one Android Back entry only in the mobile layout', () => {
    const pushState = vi.spyOn(window.history, 'pushState');
    const props = dialogProps({ layout: 'mobile' });
    try {
      const view = render(<DriveFolderDialog {...props} layout="desktop" />);
      expect(pushState).not.toHaveBeenCalled();

      view.rerender(<DriveFolderDialog {...props} />);
      expect(pushState).toHaveBeenCalledOnce();
      fireEvent.popState(window);
      expect(props.onClose).toHaveBeenCalledOnce();
    } finally {
      pushState.mockRestore();
      window.history.replaceState(null, '');
    }
  });

  it('renders nothing while closed and does not browse Drive', () => {
    const folderService = serviceDouble();
    render(<DriveFolderDialog {...dialogProps({ open: false, folderService })} />);

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(folderService.listLocations).not.toHaveBeenCalled();
  });
});
