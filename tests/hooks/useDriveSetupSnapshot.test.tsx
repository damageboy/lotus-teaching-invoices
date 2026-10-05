import { afterAll, describe, expect, it } from 'vitest';
import type { DriveInvoicesStatus } from '../../src/hooks/useDriveInvoices.js';
import type { DriveStoreSnapshot } from '../../src/lib/drive/invoiceStore.js';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';

const restoreEnvironment = installReactTestEnvironment();
afterAll(() => restoreEnvironment());

const { renderHook } = await import('@testing-library/react');
const { useDriveSetupSnapshot } = await import('../../src/hooks/useDriveSetupSnapshot.js');

interface Fixture {
  store: object;
  authorizationIncarnation: number;
  status: DriveInvoicesStatus;
  snapshot: DriveStoreSnapshot | null;
}

function snapshot(folderId: string): DriveStoreSnapshot {
  return { stagedRoot: { root: { folderId } } } as DriveStoreSnapshot;
}

const defaultStore = {};
const confirmed = snapshot('root-a');

/** Starts from a ready, confirmed snapshot; `show` rerenders with a partial fixture. */
function renderConfirmed() {
  const view = renderHook(({ fixture }: { fixture: Fixture }) => useDriveSetupSnapshot(fixture), {
    initialProps: {
      fixture: {
        store: defaultStore,
        authorizationIncarnation: 4,
        status: 'ready',
        snapshot: confirmed,
      } as Fixture,
    },
  });
  const show = (overrides: Partial<Fixture>) => {
    view.rerender({
      fixture: {
        store: defaultStore,
        authorizationIncarnation: 4,
        status: 'loading',
        snapshot: null,
        ...overrides,
      },
    });
    return view.result.current;
  };
  return show;
}

describe('useDriveSetupSnapshot', () => {
  it('retains a remote-confirmed snapshot through transient same-identity states', () => {
    const show = renderConfirmed();

    for (const status of ['loading', 'offline', 'blocked'] as const) {
      expect(show({ status })).toBe(confirmed);
    }
  });

  it.each(['unconfigured', 'authorizationRequired', 'confirmationRequired'] as const)(
    'clears retained evidence on conclusive %s state',
    (status) => {
      const show = renderConfirmed();

      expect(show({ status })).toBeNull();
      expect(show({ status: 'loading' })).toBeNull();
    }
  );

  it('rejects retained evidence immediately when store or authorization identity changes', () => {
    const show = renderConfirmed();
    const storeB = {};
    const confirmedB = snapshot('root-b');

    expect(show({ store: storeB })).toBeNull();
    expect(show({ store: storeB, status: 'ready', snapshot: confirmedB })).toBe(confirmedB);
    expect(show({ store: storeB, authorizationIncarnation: 5 })).toBeNull();
  });
});
