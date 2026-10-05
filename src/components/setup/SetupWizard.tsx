import { CalendarBlank, Check, GoogleDriveLogo } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { useBackDismiss } from '../../hooks/useBackDismiss.js';
import type { AppLayout } from '../../hooks/useCompactLayout.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import type { CalendarPickerController } from '../../hooks/useCalendarPicker.js';
import type { DriveFolderController } from '../../hooks/useDriveFolderController.js';
import type { DriveInvoicesState } from '../../hooks/useDriveInvoices.js';
import type { SetupStep } from '../../lib/setup/readiness.js';
import { APP_TABS } from '../mobile/MobileNavigation.js';

export interface SetupWizardProps {
  open: boolean;
  layout: AppLayout;
  step: SetupStep;
  calendarPicker: CalendarPickerController;
  drive: Pick<
    DriveInvoicesState,
    'status' | 'error' | 'operationKey' | 'recovery' | 'confirmRecoveryCandidate'
  >;
  driveFolder: DriveFolderController;
  onDismiss(): void;
}

const TITLE_ID = 'setup-wizard-title';
const DESCRIPTION_ID = 'setup-wizard-description';
const RATES_TAB = APP_TABS.find((tab) => tab.id === 'rates')!;

interface ProgressStepProps {
  id: SetupStep;
  activeStep: SetupStep;
  label: string;
}

function ProgressStep({ id, activeStep, label }: ProgressStepProps) {
  const active = id === activeStep;
  const complete = id === 'drive' && activeStep === 'calendar';
  const pending = id === 'calendar' && activeStep === 'drive';
  const Icon = id === 'calendar' ? CalendarBlank : GoogleDriveLogo;

  return (
    <div
      data-testid={`setup-step-${id}`}
      className={`relative flex w-28 flex-col items-center gap-2 rounded-lg border-2 px-2 py-3 transition motion-reduce:transition-none ${
        active
          ? 'border-transparent ring-2 ring-indigo-600'
          : pending
            ? 'border-dashed border-gray-400'
            : 'border-solid border-emerald-500'
      }`}
    >
      <span className="relative flex h-9 w-9 items-center justify-center">
        <Icon size={32} weight={active ? 'fill' : 'regular'} aria-hidden="true" />
        {complete && (
          <span
            aria-label="Drive complete"
            className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white"
          >
            <Check size={14} weight="bold" aria-hidden="true" />
          </span>
        )}
      </span>
      <span className={`text-sm font-medium ${active ? 'text-indigo-700' : 'text-gray-600'}`}>
        {label}
      </span>
    </div>
  );
}

export function SetupWizard({
  open,
  layout,
  step,
  calendarPicker,
  drive,
  driveFolder,
  onDismiss,
}: SetupWizardProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  const calendarBusy = calendarPicker.loading || calendarPicker.saving;
  const driveBusy = driveFolder.opening || drive.status === 'loading';
  const driveError = driveFolder.error ?? drive.error?.message ?? null;
  const activeError = step === 'calendar' ? calendarPicker.error : driveError;
  const mobile = layout === 'mobile';

  const dismiss = (): void => {
    driveFolder.clearPendingNewRoot();
    onDismiss();
  };

  useBackDismiss(open && mobile, dismiss);
  useBackDismiss(open && mobile && calendarPicker.listOpen, calendarPicker.closeList);
  useFocusTrap(dialogRef, open, {
    onEscape: () => {
      if (driveFolder.dialogOpen) return;
      if (calendarPicker.listOpen) calendarPicker.closeList();
      else dismiss();
    },
  });

  useEffect(() => {
    if (!open || driveFolder.dialogOpen || calendarPicker.listOpen) return;
    dialogRef.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  }, [calendarPicker.listOpen, driveFolder.dialogOpen, open, step]);

  if (!open) return null;

  const recoveryCandidates = step === 'drive' ? (drive.recovery?.candidates ?? []) : [];
  const recoveryBusy = drive.operationKey?.startsWith('confirmRecovery:') ?? false;
  const primaryAction = step === 'calendar' ? calendarPicker.openList : driveFolder.openDialog;
  const primaryBusy = step === 'calendar' ? calendarBusy : driveBusy;

  return (
    <div
      className={`fixed inset-0 z-40 flex bg-black/40 transition motion-reduce:transition-none ${
        mobile ? 'items-stretch p-0' : 'items-center justify-center p-6'
      }`}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        aria-describedby={DESCRIPTION_ID}
        className={`flex w-full flex-col overflow-y-auto bg-white shadow-2xl transition motion-reduce:transition-none ${
          mobile
            ? 'max-h-[100dvh] min-h-[100dvh] px-5 pb-[max(env(safe-area-inset-bottom),1rem)] pt-[max(env(safe-area-inset-top),1rem)]'
            : 'max-h-[calc(100dvh-3rem)] max-w-2xl rounded-xl border border-gray-200 px-10 py-8'
        }`}
      >
        <div className="mx-auto w-full max-w-lg">
          <p className="text-center text-sm font-medium text-indigo-700">
            Step {step === 'drive' ? '1' : '2'} of 2
          </p>
          <div className="mt-3 flex items-center justify-center" aria-label="Setup progress">
            <ProgressStep id="drive" activeStep={step} label="Drive" />
            <div aria-hidden="true" className="h-px w-16 bg-gray-300 sm:w-28" />
            <ProgressStep id="calendar" activeStep={step} label="Calendar" />
          </div>
        </div>

        <div className="mx-auto mt-7 flex w-full max-w-xl flex-1 flex-col border-t border-gray-200 pt-8 text-center">
          <h2 id={TITLE_ID} className="text-3xl font-bold tracking-tight text-gray-950">
            Welcome to Lotus
          </h2>
          <h3 className="mt-8 text-xl font-semibold text-gray-950">
            {step === 'calendar' ? 'Choose your teaching calendar' : 'Choose your invoice folder'}
          </h3>
          <p id={DESCRIPTION_ID} className="mt-4 text-base leading-7 text-gray-600">
            {step === 'calendar'
              ? 'Lotus uses this calendar to find lessons and prepare invoices.'
              : 'Lotus stores finalized invoices in this Google Drive folder.'}
          </p>

          {recoveryCandidates.length === 1 && (
            <div className="mt-8 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-left">
              <p className="text-sm font-semibold text-emerald-900">
                Found existing configuration in “{recoveryCandidates[0].root.folderName}”
              </p>
              {recoveryCandidates[0].calendarName && (
                <p className="mt-2 text-sm text-gray-600">
                  Calendar: {recoveryCandidates[0].calendarName}
                </p>
              )}
            </div>
          )}

          {recoveryCandidates.length > 1 && (
            <div className="mt-8 flex flex-col gap-3 text-left">
              {recoveryCandidates.map((candidate) => (
                <div key={candidate.fileId} className="rounded-lg border border-gray-200 p-4">
                  <p className="font-semibold text-gray-950">{candidate.root.folderName}</p>
                  {candidate.calendarName && (
                    <p className="mt-1 text-sm text-gray-600">Calendar: {candidate.calendarName}</p>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void drive.confirmRecoveryCandidate(candidate.fileId).catch(() => undefined)
                    }
                    disabled={recoveryBusy}
                    className="mt-3 min-h-12 rounded-lg bg-indigo-600 px-4 py-2 font-semibold text-white disabled:opacity-40"
                  >
                    Use this configuration
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className={`${mobile ? 'mt-auto pt-10' : 'mt-8'} flex flex-col gap-3`}>
            {recoveryCandidates.length === 0 ? (
              <button
                type="button"
                onClick={() => void primaryAction()}
                disabled={primaryBusy}
                className="min-h-12 min-w-12 w-full rounded-lg bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
              >
                {step === 'calendar' ? 'Pick calendar…' : 'Pick Drive folder…'}
              </button>
            ) : recoveryCandidates.length === 1 ? (
              <button
                type="button"
                onClick={() =>
                  void drive
                    .confirmRecoveryCandidate(recoveryCandidates[0].fileId)
                    .catch(() => undefined)
                }
                disabled={recoveryBusy}
                className="min-h-12 min-w-12 w-full rounded-lg bg-indigo-600 px-5 py-3 text-base font-semibold text-white disabled:opacity-40"
              >
                Use this configuration
              </button>
            ) : null}

            {recoveryCandidates.length > 0 && (
              <button
                type="button"
                onClick={() => void driveFolder.openDialog()}
                disabled={driveBusy}
                className="min-h-12 min-w-12 w-full rounded-lg border border-indigo-200 px-5 py-3 text-base font-semibold text-indigo-700 hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-40"
              >
                Choose another folder…
              </button>
            )}

            {activeError && (
              <p role="alert" className="text-left text-sm text-red-600">
                {activeError}
              </p>
            )}

            {step === 'calendar' && calendarPicker.listOpen && calendarPicker.calendars && (
              <div className="flex max-h-60 flex-col gap-1 overflow-y-auto rounded border border-gray-200 bg-gray-50 p-2">
                {calendarPicker.calendars.map((calendar) => (
                  <button
                    type="button"
                    key={calendar.id}
                    onClick={() => void calendarPicker.select(calendar)}
                    disabled={calendarPicker.saving}
                    className={`rounded px-3 text-left text-gray-700 hover:bg-indigo-50 disabled:opacity-40 ${
                      mobile ? 'min-h-12 min-w-12 text-base' : 'py-2 text-sm'
                    }`}
                  >
                    {calendar.summary}
                  </button>
                ))}
                {calendarPicker.calendars.length === 0 && (
                  <span className="text-sm text-gray-500">No calendars found</span>
                )}
              </div>
            )}

            {step === 'calendar' && calendarPicker.connectionStatus === 'unavailable' && (
              <button
                type="button"
                onClick={() => void calendarPicker.retryValidation().catch(() => undefined)}
                disabled={calendarBusy}
                className="min-h-12 min-w-12 self-center px-3 text-base font-medium text-indigo-600 disabled:opacity-40"
              >
                Retry Google Calendar
              </button>
            )}

            {step === 'drive' && driveError && (
              <button
                type="button"
                onClick={() => void driveFolder.retry().catch(() => undefined)}
                disabled={driveBusy}
                className="min-h-12 min-w-12 self-center px-3 text-base font-medium text-indigo-600 disabled:opacity-40"
              >
                Retry Google Drive
              </button>
            )}

            <button
              type="button"
              onClick={dismiss}
              className="min-h-12 min-w-12 self-center px-4 text-base font-medium text-indigo-700 hover:underline focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              Set up later
            </button>
          </div>

          <p className="mt-8 text-base text-gray-600">
            {step === 'calendar'
              ? `You can change this later in ${mobile ? RATES_TAB.mobileLabel : RATES_TAB.desktopLabel}.`
              : 'Next: choose your teaching calendar if needed.'}
          </p>
        </div>
      </div>
    </div>
  );
}
