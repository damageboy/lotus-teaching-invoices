import { useMemo, useEffect, useRef } from 'react';
import { LockSimple } from '@phosphor-icons/react';
import { message } from '@tauri-apps/plugin-dialog';
import { exit } from '@tauri-apps/plugin-process';
import { useConfig } from './hooks/useConfig';
import { useCalendarData } from './hooks/useCalendarData';
import { useGoogleAuthorization } from './hooks/useGoogleAuthorization';
import { useCalendarEditing } from './hooks/useCalendarEditing';
import { useDriveInvoices } from './hooks/useDriveInvoices';
import { useForegroundRefresh } from './hooks/useForegroundRefresh';
import { useDriveFolderController } from './hooks/useDriveFolderController';
import { useDriveSetupSnapshot } from './hooks/useDriveSetupSnapshot';
import { useDriveConfigPointer } from './hooks/useDriveConfigPointer';
import { useLegacyConfig, useLegacyConfigCleanup } from './hooks/useLegacyConfigMigration';
import { useInvoiceSources } from './hooks/useInvoiceSources';
import { useCalendarPicker } from './hooks/useCalendarPicker';
import { useAppTabs } from './hooks/useAppTabs';
import { useCompactLayout, type AppLayout } from './hooks/useCompactLayout';
import { CalendarTab } from './components/CalendarTab';
import { InvoicesTab } from './components/InvoicesTab';
import { IncomeTab } from './components/IncomeTab';
import { RatesTab } from './components/RatesTab';
import { LogPanel } from './components/LogPanel';
import { useAppUpdates } from './components/AppUpdates';
import { APP_IS_OFFICIAL } from './lib/version';
import { CalendarPermissionPrompt } from './components/CalendarPermissionPrompt';
import { DriveFolderDialog } from './components/setup/DriveFolderDialog';
import { SetupWizard } from './components/setup/SetupWizard';
import { MobileAppShell } from './components/mobile/MobileAppShell';
import { APP_TABS } from './components/mobile/MobileNavigation';
import { nextUnusedColor } from './lib/studioColors';
import { createTauriDriveApi } from './lib/drive/transport';
import { DriveFolderService, type StagedDriveRoot } from './lib/drive/folders';
import { scanFinalFolder, type CurrentInvoiceSource } from './lib/drive/invoiceCatalog';
import { DriveInvoiceStore } from './lib/drive/invoiceStore';
import { renderFinalPdf } from './lib/pdf/generatePdf';
import { deriveSetupReadiness } from './lib/setup/readiness';

export default function App() {
  const googleAuthorization = useGoogleAuthorization();
  const drive = useMemo(() => {
    const api = createTauriDriveApi();
    return {
      store: new DriveInvoiceStore(api, { renderFinalPdf }),
      folders: new DriveFolderService(api),
      scanCandidate: (stagedRoot: StagedDriveRoot, sources: readonly CurrentInvoiceSource[]) =>
        scanFinalFolder(api, stagedRoot, sources),
    };
  }, []);
  const legacyConfig = useLegacyConfig();
  const pointer = useDriveConfigPointer();
  const driveInvoices = useDriveInvoices({
    store: drive.store,
    authorizationIncarnation: googleAuthorization.authorizationIncarnation,
    discoveryEnabled:
      !googleAuthorization.isLoading &&
      legacyConfig.loaded &&
      pointer.loaded &&
      pointer.error === null,
    pointer: pointer.value,
    installPointer: pointer.install,
  });
  const {
    config,
    isDirty,
    isLoading: remoteConfigLoading,
    loadError: remoteConfigLoadError,
    saveError: remoteConfigSaveError,
    updateConfig,
    save,
    saveUpdateOrThrow,
  } = useConfig({
    remote: driveInvoices.configSnapshot,
    unconfigured: driveInvoices.configSnapshot === null && driveInvoices.status !== 'loading',
    legacyLocalYaml: legacyConfig.raw,
    saveRemote: driveInvoices.saveConfig,
  });
  const migrationCleanupError = useLegacyConfigCleanup(
    legacyConfig.raw,
    driveInvoices.snapshot !== null
  );
  const configLoading = remoteConfigLoading || !pointer.loaded;
  const configLoadError = pointer.error ?? legacyConfig.error ?? remoteConfigLoadError;
  const configSaveError = migrationCleanupError ?? remoteConfigSaveError;
  const {
    classes,
    isLoading: calLoading,
    error: calError,
    refresh,
    reloadCache,
  } = useCalendarData(config, !configLoading && !configLoadError);
  const calendarEditing = useCalendarEditing({
    calendarId: configLoading ? undefined : config.calendarId,
    persistedAccessRole: config.calendarAccessRole,
    hasCalendarWrite: googleAuthorization.hasCalendarWrite,
    authorizationLoading: googleAuthorization.isLoading,
    reloadCache,
  });
  const layout: AppLayout = useCompactLayout() ? 'mobile' : 'desktop';
  const setupDriveSnapshot = useDriveSetupSnapshot({
    store: drive.store,
    authorizationIncarnation: googleAuthorization.authorizationIncarnation,
    status: driveInvoices.status,
    snapshot: driveInvoices.snapshot,
  });
  const driveFolder = useDriveFolderController({
    hasDriveAuthorization: googleAuthorization.hasDrive,
    authorizationIncarnation: googleAuthorization.authorizationIncarnation,
    authorizeDrive: googleAuthorization.allowDrive,
    drive: driveInvoices,
    config,
    scanCandidate: drive.scanCandidate,
  });
  const calendarPicker = useCalendarPicker({
    config,
    saveConfig: saveUpdateOrThrow,
    validationEnabled: driveInvoices.configSnapshot !== null || driveFolder.pendingNewRoot !== null,
    authorizationIncarnation: googleAuthorization.authorizationIncarnation,
  });
  // A staged new root becomes the Drive config once its Calendar is accessible; once per pair.
  const pendingRootCompletionRef = useRef<string | null>(null);
  useEffect(() => {
    const pending = driveFolder.pendingNewRoot;
    if (pending === null) {
      pendingRootCompletionRef.current = null;
      return;
    }
    if (calendarPicker.connectionStatus !== 'accessible') return;
    const key = JSON.stringify([
      pending.root.folderId,
      pending.root.driveId,
      config.calendarId ?? null,
      config.calendarName ?? null,
      config.calendarAccessRole ?? null,
    ]);
    if (pendingRootCompletionRef.current === key) return;
    pendingRootCompletionRef.current = key;
    void driveFolder.completePendingNewRoot(config).catch(() => undefined);
  }, [calendarPicker.connectionStatus, config, driveFolder]);
  const setupReadiness = deriveSetupReadiness({
    configLoading,
    calendarStatus: calendarPicker.connectionStatus,
    authorizationLoading: googleAuthorization.isLoading,
    hasDrive: googleAuthorization.hasDrive,
    driveStatus: driveInvoices.status,
    driveSnapshot: setupDriveSnapshot,
    driveStaged: driveFolder.pendingNewRoot !== null,
  });
  const verifyingConfiguredStartup =
    driveInvoices.configSnapshot !== null &&
    driveInvoices.snapshot === null &&
    driveInvoices.status === 'loading';
  const tabs = useAppTabs(setupReadiness, verifyingConfiguredStartup);
  const invoiceSources = useInvoiceSources(
    classes,
    config,
    setupReadiness.status === 'ready',
    driveInvoices.setSources
  );
  useForegroundRefresh(
    tabs.activeTab === 'invoices' && invoiceSources.ready,
    driveInvoices.refresh
  );
  const updates = useAppUpdates(APP_IS_OFFICIAL, isDirty || driveInvoices.operationKey !== null);

  function handleAddStudio(name: string) {
    const usedHexes = Object.values(config.studios)
      .map((s) => s.color)
      .filter((c): c is string => c !== undefined);
    updateConfig({
      ...config,
      studios: {
        ...config.studios,
        [name]: {
          fullName: name,
          address: '',
          rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
          color: nextUnusedColor(usedHexes),
        },
      },
    });
    tabs.selectTab('rates');
  }

  const fatalConfigHandled = useRef(false);
  useEffect(() => {
    if (configLoading || !configLoadError || fatalConfigHandled.current) return;
    fatalConfigHandled.current = true;

    async function showFatalConfigError() {
      try {
        await message(configLoadError ?? 'The configuration file is invalid.', {
          title: 'Invalid configuration',
          kind: 'error',
          buttons: { ok: 'Quit' },
        });
      } finally {
        await exit(1);
      }
    }

    void showFatalConfigError();
  }, [configLoading, configLoadError]);

  if (tabs.initialLoading) {
    return <div className="flex items-center justify-center h-screen text-gray-500">Loading…</div>;
  }

  if (configLoadError) {
    return (
      <div className="flex items-center justify-center h-screen text-red-600">
        Invalid configuration
      </div>
    );
  }

  const tabContent = (
    <>
      {/* Tab content */}
      <div className="flex-1 overflow-auto min-h-0">
        {tabs.visibleTab === 'calendar' && (
          <CalendarTab
            layout={layout}
            mobileActivation={tabs.calendarActivation}
            classes={classes}
            studios={config.studios}
            onAddStudio={handleAddStudio}
            canEdit={calendarEditing.canEdit}
            onReassignStudio={calendarEditing.reassignOccurrenceStudio}
            onPrepareValueEdit={calendarEditing.prepareOccurrenceValueEdit}
            onSaveValueEdit={calendarEditing.saveOccurrenceValueEdit}
            onPrepareSeriesStudioEdit={calendarEditing.prepareSeriesStudioEdit}
            onSaveSeriesStudioEdit={calendarEditing.saveSeriesStudioEdit}
          />
        )}
        {tabs.visibleTab === 'invoices' && (
          <InvoicesTab
            layout={layout}
            classes={classes}
            config={config}
            drive={driveInvoices}
            sourceError={invoiceSources.error}
            sourceIssues={invoiceSources.issues}
          />
        )}
        {tabs.visibleTab === 'income' && (
          <IncomeTab layout={layout} classes={classes} config={config} />
        )}
        {tabs.visibleTab === 'rates' && (
          <RatesTab
            layout={layout}
            config={config}
            calendarPicker={calendarPicker}
            drive={driveInvoices}
            driveFolder={driveFolder}
            isDirty={isDirty}
            saveError={configSaveError}
            onUpdate={updateConfig}
            onSave={save}
            updateCheck={updates.checkButton}
            onRequestCalendarEditing={
              googleAuthorization.hasCalendarWrite
                ? undefined
                : googleAuthorization.openCalendarEditingPrompt
            }
          />
        )}
      </div>
      <LogPanel layout={layout} />
    </>
  );

  return (
    <div className="flex flex-col h-screen bg-white" inert={updates.installing}>
      {layout === 'desktop' && updates.banner}
      <CalendarPermissionPrompt
        open={
          setupReadiness.status === 'ready' && !tabs.wizardOpen && googleAuthorization.promptOpen
        }
        reason={googleAuthorization.hasCalendarWrite ? 'calendarReadOnly' : 'scopeMissing'}
        isAuthorizing={googleAuthorization.isAuthorizing}
        error={googleAuthorization.error}
        onAllow={googleAuthorization.allowCalendarEditing}
        onDismiss={googleAuthorization.dismissCalendarEditingPrompt}
      />
      {layout === 'desktop' ? (
        <>
          {/* Tab bar */}
          <div data-layout="desktop" className="flex border-b border-gray-200 bg-gray-50">
            {APP_TABS.map((tab) => (
              <button
                key={tab.id}
                disabled={tabs.disabledTabs.includes(tab.id)}
                onClick={() => tabs.selectTab(tab.id)}
                className={`px-6 py-3 text-sm font-medium transition-colors ${
                  tabs.visibleTab === tab.id
                    ? 'border-b-2 border-indigo-600 text-indigo-600'
                    : tabs.disabledTabs.includes(tab.id)
                      ? 'cursor-not-allowed text-gray-400'
                      : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {tab.desktopLabel}
                {tabs.disabledTabs.includes(tab.id) && (
                  <LockSimple data-lock className="ml-1 inline" size={12} aria-hidden="true" />
                )}
                {tab.id === 'rates' && isDirty && (
                  <span className="ml-2 text-xs text-amber-500">●</span>
                )}
              </button>
            ))}
            <div className="ml-auto flex items-center px-4 gap-3">
              {calLoading && <span className="text-xs text-gray-400">Refreshing…</span>}
              {!tabs.setupBlocked && calError && (
                <span className="text-xs text-red-500" title={calError}>
                  ⚠ Calendar error
                </span>
              )}
              <button
                onClick={refresh}
                disabled={calLoading || tabs.setupBlocked}
                className="text-xs text-gray-500 hover:text-gray-800 disabled:opacity-40"
              >
                ↺ Refresh
              </button>
            </div>
          </div>
          {tabContent}
        </>
      ) : (
        <MobileAppShell
          activeTab={tabs.visibleTab}
          notification={updates.banner}
          onSelectTab={(tab) => tabs.selectTab(tab, true)}
          disabledTabs={tabs.disabledTabs}
          calendarActionsEnabled={!tabs.setupBlocked}
          calendarLoading={calLoading}
          calendarError={calError}
          onRefresh={refresh}
        >
          {tabContent}
        </MobileAppShell>
      )}
      <SetupWizard
        open={tabs.wizardOpen}
        layout={layout}
        step={tabs.onboardingStep}
        calendarPicker={calendarPicker}
        drive={driveInvoices}
        driveFolder={driveFolder}
        onDismiss={tabs.dismissOnboarding}
      />
      <DriveFolderDialog
        open={driveFolder.dialogOpen}
        layout={layout}
        currentRoot={driveInvoices.snapshot?.stagedRoot.root ?? null}
        detectedFolders={
          driveInvoices.snapshot === null ? [] : [driveInvoices.snapshot.stagedRoot.rootFile]
        }
        folderService={drive.folders}
        scanCandidate={driveFolder.scanCandidate}
        onConfirm={async (stagedRoot) => {
          await driveFolder.confirmRoot(stagedRoot);
        }}
        onClose={driveFolder.closeDialog}
      />
    </div>
  );
}
