import { useEffect, useState } from 'react';
import type { RateTier, StudioConfig } from '../../lib/types';
import type { AppLayout } from '../../hooks/useCompactLayout';
import { ColorPickerPopup } from '../ColorPickerPopup';
import { effectiveHex } from '../../lib/studioColors';
import { getRateTierValidation } from '../../lib/config/rateTiers';

type UpdateTier = (studioName: string, index: number, field: keyof RateTier, raw: string) => void;
type StudioField = 'fullName' | 'address' | 'invoiceEmail';

interface StudioCardProps {
  layout?: AppLayout;
  studioName: string;
  studio: StudioConfig;
  onRename: (oldName: string, newName: string) => void;
  onDelete: (name: string) => void;
  onUpdateTier: UpdateTier;
  onAddTier: (studioName: string) => void;
  onRemoveTier: (studioName: string, index: number) => void;
  onUpdateColor: (studioName: string, hex: string) => void;
  onUpdateField: (studioName: string, field: StudioField, value: string) => void;
}

interface RateTiersProps {
  layout: AppLayout;
  studioName: string;
  tiers: RateTier[];
  onUpdateTier: UpdateTier;
  onRemoveTier: (studioName: string, index: number) => void;
}

const TIER_COLUMNS = [
  { field: 'minStudents', label: 'Min students', aria: 'minimum students' },
  { field: 'maxStudents', label: 'Max students', aria: 'maximum students' },
  { field: 'rate', label: 'Rate (€)', aria: 'rate' },
] as const;

function blankIfNaN(value: number | null): number | '' {
  return value === null || Number.isNaN(value) ? '' : value;
}

// Mobile stacks each tier as a card; desktop renders a compact table.
function RateTiers({ layout, studioName, tiers, onUpdateTier, onRemoveTier }: RateTiersProps) {
  const mobile = layout === 'mobile';
  const validation = getRateTierValidation(tiers);

  const rows = tiers.map((tier, index) => {
    const errors = validation.tierErrors[index] ?? {};
    const isFirst = index === 0;
    const isLast = index === tiers.length - 1;
    const fields = TIER_COLUMNS.map(({ field, label, aria }) => {
      const locked = (field === 'minStudents' && isFirst) || (field === 'maxStudents' && isLast);
      const value =
        field === 'minStudents'
          ? isFirst
            ? 1
            : blankIfNaN(tier.minStudents)
          : field === 'maxStudents'
            ? isLast
              ? ''
              : blankIfNaN(tier.maxStudents)
            : blankIfNaN(tier.rate);
      const input = (
        <input
          aria-label={`Tier ${index + 1} ${aria}`}
          type="number"
          min={field === 'minStudents' ? 1 : field === 'rate' ? 0 : undefined}
          placeholder={field === 'maxStudents' ? '∞' : undefined}
          className={`w-full rounded border ${
            mobile ? 'min-h-12 min-w-0 px-2 py-2 text-base' : 'px-1.5 py-0.5'
          } ${errors[field] ? 'border-red-400 bg-red-50' : 'border-gray-200'} ${
            locked ? 'cursor-not-allowed bg-gray-100 text-gray-500' : ''
          }`}
          title={errors[field]}
          value={value}
          disabled={locked}
          onChange={(event) => onUpdateTier(studioName, index, field, event.target.value)}
        />
      );
      return mobile ? (
        <label key={field} className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-gray-500">{label}</span>
          {input}
        </label>
      ) : (
        <td key={field} className="pr-2 py-0.5">
          {input}
        </td>
      );
    });
    const remove = (
      <button
        type="button"
        aria-label={`Remove tier ${index + 1}`}
        onClick={() => onRemoveTier(studioName, index)}
        disabled={tiers.length === 1}
        className={
          mobile
            ? 'min-h-12 min-w-12 self-end justify-self-end rounded px-3 text-base text-gray-400 hover:text-red-500 disabled:opacity-30 disabled:hover:text-gray-400'
            : 'text-gray-300 hover:text-red-400 disabled:opacity-30 disabled:hover:text-gray-300'
        }
      >
        {mobile ? 'Remove' : '✕'}
      </button>
    );
    return mobile ? (
      <div
        key={index}
        className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 rounded-md bg-gray-50 p-3"
      >
        {fields}
        {remove}
      </div>
    ) : (
      <tr key={index}>
        {fields}
        <td>{remove}</td>
      </tr>
    );
  });

  if (mobile) {
    return (
      <div data-testid="mobile-rate-tiers" className="flex min-w-0 flex-col gap-3">
        {rows}
      </div>
    );
  }
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-gray-400 text-left">
          {TIER_COLUMNS.map(({ field, label }) => (
            <th key={field} className="pb-1 font-normal">
              {label}
            </th>
          ))}
          <th />
        </tr>
      </thead>
      <tbody>{rows}</tbody>
    </table>
  );
}

// Shared card content; only sizing and overflow differ between layouts.
export function StudioCard({
  layout = 'desktop',
  studioName,
  studio,
  onRename,
  onDelete,
  onUpdateTier,
  onAddTier,
  onRemoveTier,
  onUpdateField,
  onUpdateColor,
}: StudioCardProps) {
  const mobile = layout === 'mobile';
  const [draftName, setDraftName] = useState(studioName);
  const [isOpen, setIsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const tierValidation = getRateTierValidation(studio.rateTiers);
  const textSize = mobile ? 'min-h-12 py-2 text-base' : 'py-1 text-sm';

  useEffect(() => {
    setDraftName(studioName);
  }, [studioName]);

  const effectiveColor = effectiveHex(studioName, studio.color);
  const panelId = `studio-settings-${studioName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}`;

  return (
    <div className={`${mobile ? 'min-w-0 ' : ''}rounded border border-gray-200`}>
      <div className={`flex items-center gap-2 px-4 ${mobile ? 'py-2' : 'py-3'}`}>
        <div className="relative flex-shrink-0">
          <button
            type="button"
            onClick={() => setPickerOpen((open) => !open)}
            title="Change studio color"
            style={mobile ? undefined : { backgroundColor: effectiveColor }}
            className={
              mobile
                ? 'relative h-12 w-12 rounded focus:outline-none focus:ring-2 focus:ring-indigo-500'
                : 'w-4 h-4 rounded-full border border-white shadow-sm hover:scale-110 transition-transform'
            }
          >
            {mobile && (
              <span
                aria-hidden="true"
                className="absolute inset-4 rounded-full border border-white shadow-sm"
                style={{ backgroundColor: effectiveColor }}
              />
            )}
          </button>
          {pickerOpen && (
            <ColorPickerPopup
              currentColor={effectiveColor}
              onColorChange={(hex) => onUpdateColor(studioName, hex)}
              onClose={() => setPickerOpen(false)}
            />
          )}
        </div>

        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={() => setIsOpen((open) => !open)}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded text-left focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
            mobile ? 'min-h-12 text-base' : 'text-sm'
          }`}
        >
          <span aria-hidden="true" className="w-3 text-xs text-gray-400">
            {isOpen ? '▾' : '▸'}
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{draftName}</span>
        </button>
        <button
          type="button"
          aria-label={`Delete ${studioName}`}
          onClick={() => onDelete(studioName)}
          className={
            mobile
              ? 'min-h-12 px-2 text-sm text-red-500'
              : 'text-xs text-red-400 hover:text-red-600'
          }
        >
          Delete
        </button>
      </div>

      {isOpen && (
        <div
          id={panelId}
          className="px-4 pb-4 flex min-w-0 flex-col gap-3 border-t border-gray-100"
        >
          <div className="flex items-center gap-2 pt-3">
            <input
              aria-label="Studio name"
              className={`flex-1 border border-gray-200 rounded px-2 font-medium ${textSize}`}
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              onBlur={() => {
                if (draftName !== studioName) onRename(studioName, draftName);
              }}
              onClick={(event) => event.stopPropagation()}
            />
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-gray-400">Full name (for invoice)</span>
            <input
              className={`border border-gray-200 rounded px-2 ${textSize}`}
              value={studio.fullName}
              onChange={(event) => onUpdateField(studioName, 'fullName', event.target.value)}
              placeholder="e.g. Yogibar Yoga Studio GmbH"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-gray-400">Address</span>
            <textarea
              className={`border border-gray-200 rounded px-2 resize-none ${mobile ? 'py-2 text-base' : 'py-1 text-sm'}`}
              rows={2}
              value={studio.address}
              onChange={(event) => onUpdateField(studioName, 'address', event.target.value)}
              placeholder="Street, City"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-gray-400">Invoice e-mail</span>
            <input
              type="email"
              className={`border rounded px-2 ${textSize} ${
                emailError ? 'border-red-400' : 'border-gray-200'
              }`}
              value={studio.invoiceEmail ?? ''}
              onChange={(event) => {
                setEmailError(null);
                onUpdateField(studioName, 'invoiceEmail', event.target.value);
              }}
              onBlur={(event) => {
                const value = event.target.value;
                setEmailError(
                  value !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
                    ? 'Please enter a valid e-mail address'
                    : null
                );
              }}
              placeholder="studio@example.com"
            />
            {emailError && <span className="text-xs text-red-500">{emailError}</span>}
          </label>

          <RateTiers
            layout={layout}
            studioName={studioName}
            tiers={studio.rateTiers}
            onUpdateTier={onUpdateTier}
            onRemoveTier={onRemoveTier}
          />
          {!tierValidation.isValid && (
            <div className="text-xs text-red-500">
              Rate tiers must start at 1, touch without gaps, and end with no maximum.
            </div>
          )}
          <button
            type="button"
            onClick={() => onAddTier(studioName)}
            className={
              mobile
                ? 'min-h-12 self-start px-2 text-sm text-indigo-600'
                : 'text-xs text-indigo-500 hover:text-indigo-700 self-start'
            }
          >
            + Add tier
          </button>
        </div>
      )}
    </div>
  );
}
