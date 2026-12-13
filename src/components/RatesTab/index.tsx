import { useState, type ReactNode } from 'react';
import type { AppConfig, RateTier, TeacherInfo, BankDetails } from '../../lib/types';
import { nextUnusedColor } from '../../lib/studioColors';
import type { AppLayout } from '../../hooks/useCompactLayout';
import type { CalendarPickerController } from '../../hooks/useCalendarPicker';
import type { DriveFolderController } from '../../hooks/useDriveFolderController';
import type { DriveInvoicesState } from '../../hooks/useDriveInvoices';
import { ConnectionsSection } from '../setup/ConnectionsSection';
import { VersionBadge } from '../VersionBadge';
import { APP_TABS } from '../mobile/MobileNavigation';
import { StudioCard } from './StudioCard';

const RATES_TAB = APP_TABS.find((tab) => tab.id === 'rates')!;

interface FieldRow {
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  extraClass?: string;
}

interface Props {
  layout?: AppLayout;
  config: AppConfig;
  calendarPicker: CalendarPickerController;
  drive: Pick<DriveInvoicesState, 'status' | 'snapshot' | 'error' | 'operationKey'>;
  driveFolder: DriveFolderController;
  isDirty: boolean;
  saveError: string | null;
  onUpdate: (c: AppConfig) => void;
  onSave: () => Promise<void>;
  updateCheck?: ReactNode;
  onRequestCalendarEditing?: () => void;
}

export function RatesTab({
  layout = 'desktop',
  config,
  calendarPicker,
  drive,
  driveFolder,
  isDirty,
  saveError,
  onUpdate,
  onSave,
  updateCheck,
  onRequestCalendarEditing,
}: Props) {
  const [saving, setSaving] = useState(false);

  function updateTeacher(key: keyof Omit<TeacherInfo, 'bankDetails'>, value: string) {
    onUpdate({ ...config, teacher: { ...config.teacher, [key]: value } });
  }
  function updateBank(key: keyof BankDetails, value: string) {
    onUpdate({
      ...config,
      teacher: { ...config.teacher, bankDetails: { ...config.teacher.bankDetails, [key]: value } },
    });
  }
  function updateStudioName(oldName: string, newName: string) {
    const studios = Object.fromEntries(
      Object.entries(config.studios).map(([k, v]) => [k === oldName ? newName : k, v])
    );
    onUpdate({ ...config, studios });
  }

  function updateStudioField(
    studioName: string,
    field: 'fullName' | 'address' | 'invoiceEmail',
    value: string
  ) {
    onUpdate({
      ...config,
      studios: {
        ...config.studios,
        [studioName]: { ...config.studios[studioName], [field]: value },
      },
    });
  }

  function updateStudioColor(studioName: string, hex: string) {
    onUpdate({
      ...config,
      studios: {
        ...config.studios,
        [studioName]: { ...config.studios[studioName], color: hex },
      },
    });
  }

  function updateTier(studioName: string, index: number, field: keyof RateTier, raw: string) {
    const tiers = [...config.studios[studioName].rateTiers];
    tiers[index] = {
      ...tiers[index],
      [field]:
        field === 'maxStudents'
          ? raw === ''
            ? null
            : Number(raw)
          : raw === ''
            ? Number.NaN
            : Number(raw),
    };
    if (index === 0) tiers[index].minStudents = 1;
    if (index === tiers.length - 1) tiers[index].maxStudents = null;
    onUpdate({
      ...config,
      studios: {
        ...config.studios,
        [studioName]: { ...config.studios[studioName], rateTiers: tiers },
      },
    });
  }

  function addTier(studioName: string) {
    const existing = config.studios[studioName].rateTiers;
    const tiers =
      existing.length === 0
        ? [{ minStudents: 1, maxStudents: null, rate: 50 }]
        : existing.map((tier, i) =>
            i === existing.length - 1
              ? {
                  ...tier,
                  maxStudents: Math.max(tier.minStudents, tier.maxStudents ?? tier.minStudents),
                }
              : tier
          );
    const previous = tiers[tiers.length - 1];
    tiers.push({
      minStudents:
        previous.maxStudents === null || Number.isNaN(previous.maxStudents)
          ? previous.minStudents + 1
          : previous.maxStudents + 1,
      maxStudents: null,
      rate: previous.rate,
    });
    onUpdate({
      ...config,
      studios: {
        ...config.studios,
        [studioName]: { ...config.studios[studioName], rateTiers: tiers },
      },
    });
  }

  function removeTier(studioName: string, index: number) {
    const tiers = config.studios[studioName].rateTiers.filter((_, i) => i !== index);
    if (tiers[0]) tiers[0].minStudents = 1;
    if (tiers[tiers.length - 1]) tiers[tiers.length - 1].maxStudents = null;
    onUpdate({
      ...config,
      studios: {
        ...config.studios,
        [studioName]: { ...config.studios[studioName], rateTiers: tiers },
      },
    });
  }

  function addStudio() {
    const name = `New Studio ${Object.keys(config.studios).length + 1}`;
    const usedHexes = Object.values(config.studios)
      .map((s) => s.color)
      .filter((c): c is string => c !== undefined);
    onUpdate({
      ...config,
      studios: {
        ...config.studios,
        [name]: {
          fullName: '',
          address: '',
          rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
          color: nextUnusedColor(usedHexes),
        },
      },
    });
  }

  function deleteStudio(name: string) {
    if (!confirm(`Delete "${name}"?`)) return;
    const { [name]: _, ...rest } = config.studios;
    onUpdate({ ...config, studios: rest });
  }

  async function save() {
    setSaving(true);
    try {
      await onSave();
    } finally {
      setSaving(false);
    }
  }

  const mobile = layout === 'mobile';
  const box = mobile
    ? 'flex min-w-0 flex-col gap-3 rounded-lg border border-gray-200 p-4'
    : 'flex flex-col gap-3 p-4 rounded border border-gray-200';
  const status = saveError ? (
    <span className={mobile ? 'truncate text-sm text-red-600' : 'text-xs text-red-500'}>
      Save failed
    </span>
  ) : isDirty ? (
    <span className={mobile ? 'text-sm text-amber-600' : 'text-xs text-amber-500'}>
      Unsaved changes
    </span>
  ) : mobile ? (
    <span className="text-sm text-gray-500">Saved</span>
  ) : null;

  function fieldGroup(title: string, rows: readonly FieldRow[], headingClass = '') {
    const controlClass = mobile
      ? 'min-h-12 rounded border border-gray-200 px-3 py-2 text-base'
      : 'border border-gray-200 rounded px-2 py-1 text-sm';
    return (
      <>
        <h3
          className={`${mobile ? 'font-medium text-gray-800' : 'text-sm font-medium text-gray-700'} ${headingClass}`}
        >
          {title}
        </h3>
        {rows.map(({ label, value, onChange, multiline, extraClass = '' }) => (
          <label key={label} className="flex flex-col gap-1">
            <span className={mobile ? 'text-sm text-gray-600' : 'text-xs text-gray-500'}>
              {label}
            </span>
            {multiline ? (
              <textarea
                className={`${controlClass} resize-none`}
                rows={3}
                value={value}
                onChange={(e) => onChange(e.target.value)}
              />
            ) : (
              <input
                className={`${controlClass} ${extraClass}`}
                value={value}
                onChange={(e) => onChange(e.target.value)}
              />
            )}
          </label>
        ))}
      </>
    );
  }

  const { teacher } = config;
  const teacherFields = fieldGroup('Teacher', [
    { label: 'Name', value: teacher.name, onChange: (v) => updateTeacher('name', v) },
    {
      label: 'Address',
      value: teacher.address,
      onChange: (v) => updateTeacher('address', v),
      multiline: true,
    },
    {
      label: 'Tax number',
      value: teacher.taxNumber,
      onChange: (v) => updateTeacher('taxNumber', v),
    },
  ]);
  const bankFields = fieldGroup(
    'Bank details',
    [
      {
        label: 'Account owner',
        value: teacher.bankDetails.accountOwner,
        onChange: (v) => updateBank('accountOwner', v),
      },
      {
        label: 'IBAN',
        value: teacher.bankDetails.iban,
        onChange: (v) => updateBank('iban', v),
        extraClass: 'font-mono tracking-wide',
      },
      {
        label: 'BIC',
        value: teacher.bankDetails.bic,
        onChange: (v) => updateBank('bic', v),
        extraClass: 'font-mono',
      },
    ],
    mobile ? '' : 'mt-2'
  );

  // Index keys so renaming a studio doesn't unmount its card.
  const studioCards = Object.entries(config.studios).map(([studioName, studio], idx) => (
    <StudioCard
      key={idx}
      layout={layout}
      studioName={studioName}
      studio={studio}
      onRename={updateStudioName}
      onDelete={deleteStudio}
      onUpdateTier={updateTier}
      onAddTier={addTier}
      onRemoveTier={removeTier}
      onUpdateField={updateStudioField}
      onUpdateColor={updateStudioColor}
    />
  ));
  const addStudioButton = (
    <button
      type="button"
      onClick={addStudio}
      className={
        mobile
          ? 'min-h-12 rounded border border-dashed border-gray-300 px-4 text-base text-gray-600'
          : 'self-start px-4 py-1.5 rounded border border-dashed border-gray-300 text-sm text-gray-500 hover:border-indigo-400 hover:text-indigo-600'
      }
    >
      + Add studio
    </button>
  );

  return (
    <div
      className={
        mobile ? 'flex min-w-0 flex-col gap-4 px-4 pb-6' : 'p-4 flex flex-col gap-6 max-w-2xl'
      }
    >
      <div
        data-testid={mobile ? 'mobile-settings-save-bar' : undefined}
        className={
          mobile
            ? 'sticky top-0 z-20 -mx-4 flex min-h-16 items-center justify-between gap-3 border-b border-gray-200 bg-white/95 px-4 py-2 backdrop-blur'
            : 'flex items-center justify-between'
        }
      >
        <div className="flex min-w-0 flex-col">
          <h2
            className={mobile ? 'text-lg font-semibold text-gray-900' : 'text-base font-semibold'}
          >
            {mobile ? RATES_TAB.mobileLabel : RATES_TAB.desktopLabel}
          </h2>
          {mobile && status}
        </div>
        <div className="flex flex-shrink-0 items-center gap-3">
          {!mobile && status}
          <button
            type="button"
            aria-label={mobile ? 'Save settings' : undefined}
            onClick={() => void save()}
            disabled={!isDirty || saving}
            className={
              mobile
                ? 'min-h-12 rounded bg-indigo-600 px-5 text-base font-medium text-white disabled:opacity-40'
                : 'px-4 py-1.5 rounded bg-indigo-600 text-white text-sm disabled:opacity-40 hover:bg-indigo-700'
            }
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
      {saveError && (
        <p
          role="alert"
          className={`rounded border border-red-200 bg-red-50 px-3 py-2 text-red-700 ${mobile ? 'text-sm' : 'text-xs'}`}
        >
          {saveError}
        </p>
      )}

      <ConnectionsSection
        layout={layout}
        calendarConfigured={Boolean(config.calendarId?.trim())}
        calendarPicker={calendarPicker}
        drive={drive}
        driveFolder={driveFolder}
        onRequestCalendarEditing={onRequestCalendarEditing}
      />

      {mobile ? (
        <>
          <section className={box}>{teacherFields}</section>
          <section className={box}>{bankFields}</section>
          <section className="flex min-w-0 flex-col gap-3">
            <h3 className="font-medium text-gray-800">Studios and rates</h3>
            {studioCards}
            {addStudioButton}
          </section>
        </>
      ) : (
        <>
          <div className={box}>
            {teacherFields}
            {bankFields}
          </div>
          {studioCards}
          {addStudioButton}
        </>
      )}

      <div className="flex items-center justify-end pt-2">
        {updateCheck}
        <VersionBadge />
      </div>
    </div>
  );
}
