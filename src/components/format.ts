export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** `YYYY-MM-DD` for a local calendar day; `month` is zero-based. */
export function localDateString(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Local (not UTC) `YYYY-MM-DD` for `date`. */
export function toLocalDateString(date: Date): string {
  return localDateString(date.getFullYear(), date.getMonth(), date.getDate());
}

export function formatEuro(amount: number): string {
  return `€${amount.toFixed(2)}`;
}

export function errorMessage(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  return String(error);
}
