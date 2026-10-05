import { useEffect, useRef } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface Props {
  open: boolean;
  reason: 'scopeMissing' | 'calendarReadOnly';
  isAuthorizing?: boolean;
  error?: string | null;
  onAllow: () => void | Promise<void>;
  onDismiss: () => void | Promise<void>;
}

const TITLE_ID = 'calendar-permission-title';
const DESCRIPTION_ID = 'calendar-permission-description';

export function CalendarPermissionPrompt({
  open,
  reason,
  isAuthorizing = false,
  error = null,
  onAllow,
  onDismiss,
}: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const initialFocus = () =>
    reason === 'scopeMissing' && !isAuthorizing ? primaryRef.current : closeRef.current;
  useFocusTrap(dialogRef, open, { initialFocus, onEscape: () => void onDismiss() });

  // The primary action disables while authorizing; keep focus inside the dialog.
  useEffect(() => {
    if (open && isAuthorizing) closeRef.current?.focus();
  }, [isAuthorizing, open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        aria-describedby={DESCRIPTION_ID}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-lg border border-gray-200 bg-white p-5 shadow-xl"
      >
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h2 id={TITLE_ID} className="text-base font-semibold text-gray-900">
              Calendar editing
            </h2>
            <p id={DESCRIPTION_ID} className="mt-2 text-sm text-gray-600">
              {reason === 'scopeMissing'
                ? 'Lotus needs additional Google Calendar permission before it can change lessons.'
                : 'You only have read access to this calendar'}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            onClick={() => void onDismiss()}
            className="min-h-12 min-w-12 rounded px-2 py-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            ×
          </button>
        </div>

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <div
          data-testid="calendar-permission-actions"
          className="mt-5 flex flex-wrap justify-end gap-2"
        >
          {reason === 'scopeMissing' && (
            <>
              <button
                type="button"
                onClick={() => void onDismiss()}
                disabled={isAuthorizing}
                className="min-h-12 rounded px-3 py-2 text-sm text-gray-600 hover:bg-gray-100 disabled:opacity-40 max-md:text-base"
              >
                Not now
              </button>
              <button
                ref={primaryRef}
                type="button"
                onClick={() => void onAllow()}
                disabled={isAuthorizing}
                className="min-h-12 rounded bg-indigo-600 px-3 py-2 text-sm text-white hover:bg-indigo-700 disabled:opacity-40 max-md:text-base"
              >
                {isAuthorizing ? 'Waiting for Google…' : 'Allow calendar editing to make changes'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
