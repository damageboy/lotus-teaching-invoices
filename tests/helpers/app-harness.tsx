/**
 * Shared App integration-test harness. Importing this module registers mocks for
 * the hooks, tabs and Tauri plugins every App test stubs; test files add only the
 * Drive-layer mocks they need, then `await import('../../src/App.js')`.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import type { AppConfig } from '../../src/lib/types.js';
import { appConfig } from './config-fixtures.js';
import { installReactTestEnvironment } from './react-test-env.js';

export const restoreEnvironment = installReactTestEnvironment();
(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = 'test';
(globalThis as unknown as { __APP_IS_OFFICIAL__: boolean }).__APP_IS_OFFICIAL__ = false;

export interface AuthorizationStub {
  isLoading: boolean;
  isAuthorizing: boolean;
  hasCalendarWrite: boolean;
  hasDrive: boolean;
  authorizationIncarnation: number;
  promptOpen: boolean;
  error: Error | null;
  allowCalendarEditing: () => Promise<void>;
  allowDrive: () => Promise<void>;
  dismissCalendarEditingPrompt: () => Promise<void>;
  openCalendarEditingPrompt: () => void;
}

interface CalendarTabProps {
  mobileActivation?: number;
  onAddStudio?: (name: string) => void;
}

interface SourceBuild {
  inputKey: string | null;
  sources: never[];
  issues: never[];
  error: string | null;
}

export const harness = {
  config: appConfig({ calendarId: undefined }) as AppConfig,
  authorization: null as unknown as AuthorizationStub,
  compact: false,
  calendarPermissionOpen: false,
  calendarTabProps: null as CalendarTabProps | null,
  invoke: vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => null),
  buildCurrentInvoiceSources: vi.fn(
    async (..._args: unknown[]): Promise<{ sources: unknown[]; issues: unknown[] }> => ({
      sources: [],
      issues: [],
    })
  ),
};

export function resetHarness(): void {
  harness.config = appConfig({ calendarId: undefined });
  harness.authorization = {
    isLoading: false,
    isAuthorizing: false,
    hasCalendarWrite: false,
    hasDrive: false,
    authorizationIncarnation: 0,
    promptOpen: false,
    error: null,
    allowCalendarEditing: vi.fn(async () => undefined),
    allowDrive: vi.fn(async () => undefined),
    dismissCalendarEditingPrompt: vi.fn(async () => undefined),
    openCalendarEditingPrompt: vi.fn(),
  };
  harness.compact = false;
  harness.calendarPermissionOpen = false;
  harness.calendarTabProps = null;
  harness.invoke.mockReset().mockResolvedValue(null);
  harness.buildCurrentInvoiceSources.mockReset().mockResolvedValue({ sources: [], issues: [] });
}
resetHarness();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (command: string, args?: unknown) => harness.invoke(command, args),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ message: vi.fn(), confirm: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({ exit: vi.fn() }));
vi.mock('../../src/lib/logger.js', () => ({
  initRustLogListener: async () => () => {},
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
}));
vi.mock('../../src/hooks/useConfig.js', () => ({
  useConfig: () => ({
    config: harness.config,
    isDirty: false,
    isLoading: false,
    loadError: null,
    saveError: null,
    updateConfig: vi.fn(),
    save: vi.fn(async () => undefined),
    saveUpdateOrThrow: vi.fn(async () => undefined),
  }),
}));
const noClasses: never[] = [];
vi.mock('../../src/hooks/useCalendarData.js', () => ({
  useCalendarData: () => ({
    classes: noClasses,
    isLoading: false,
    error: null,
    refresh: vi.fn(),
    reloadCache: vi.fn(),
  }),
}));
vi.mock('../../src/hooks/useGoogleAuthorization.js', () => ({
  useGoogleAuthorization: () => harness.authorization,
}));
vi.mock('../../src/hooks/useCalendarEditing.js', () => ({
  useCalendarEditing: () => ({ canEdit: false }),
}));
vi.mock('../../src/hooks/useCalendarPicker.js', () => ({
  useCalendarPicker: ({ config }: { config: AppConfig }) => ({
    calendars: null,
    listOpen: false,
    loading: false,
    saving: false,
    error: null,
    selectedName: config.calendarName ?? 'Not configured',
    connectionStatus: config.calendarId?.trim() ? 'accessible' : 'missing',
    openList: vi.fn(async () => undefined),
    select: vi.fn(async () => undefined),
    closeList: vi.fn(),
    retryValidation: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../src/hooks/useCompactLayout.js', () => ({
  useCompactLayout: () => harness.compact,
}));
vi.mock('../../src/components/CalendarTab/index.js', () => ({
  CalendarTab: (props: CalendarTabProps) => {
    harness.calendarTabProps = props;
    return <div>Calendar content</div>;
  },
}));
vi.mock('../../src/components/InvoicesTab/index.js', () => ({
  InvoicesTab: ({ sourceError }: { sourceError: string | null }) => (
    <div>
      Invoices content
      {sourceError && <span>Invoice source error: {sourceError}</span>}
    </div>
  ),
}));
vi.mock('../../src/components/IncomeTab/index.js', () => ({
  IncomeTab: () => <div>Income content</div>,
}));
vi.mock('../../src/components/RatesTab/index.js', () => ({
  RatesTab: () => <div>Rates content</div>,
}));
vi.mock('../../src/components/LogPanel/index.js', () => ({ LogPanel: () => null }));
vi.mock('../../src/components/UpdateNotification.js', () => ({ UpdateNotification: () => null }));
vi.mock('../../src/components/CalendarPermissionPrompt.js', () => ({
  CalendarPermissionPrompt: ({ open }: { open: boolean }) => {
    harness.calendarPermissionOpen = open;
    return null;
  },
}));
vi.mock('../../src/lib/pdf/generatePdf.js', () => ({ renderFinalPdf: vi.fn() }));
vi.mock('../../src/lib/invoice/rows.js', () => ({
  buildCurrentInvoiceSources: (...args: unknown[]) => harness.buildCurrentInvoiceSources(...args),
  currentInvoiceSourceInputKey: () => 'fixture',
  visibleCurrentInvoiceSourceBuild: (inputKey: string, build: SourceBuild) =>
    build.inputKey === inputKey
      ? { sources: build.sources, issues: build.issues, ready: true, error: build.error }
      : { sources: [], issues: [], ready: false, error: null },
}));

export function button(name: string): HTMLButtonElement {
  const target = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (candidate) => (candidate.textContent ?? '').trim() === name
  );
  if (!target) throw new Error(`Missing button named ${name}`);
  return target;
}

export async function click(target: HTMLButtonElement): Promise<void> {
  await act(async () => {
    target.click();
    await Promise.resolve();
  });
}

const roots: Array<{ root: Root; container: HTMLElement }> = [];

/** Renders `<App />` (passed in so the dynamic import stays after the mocks). */
export function renderApp(App: () => React.ReactElement | null) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });
  act(() => root.render(<App />));
  return { container, rerender: () => act(() => root.render(<App />)) };
}

export async function unmountApps(): Promise<void> {
  for (const { root, container } of roots.splice(0)) {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    container.remove();
  }
}
