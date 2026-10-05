/** Convert a studio name to a URL/filename-safe slug. */
export function studioSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Filename for a preview PDF.
 * e.g. "yogibar-2026-01.pdf"
 */
export function previewFilename(studioName: string, from: string): string {
  const slug = studioSlug(studioName);
  const [year, month] = from.split('-');
  return `${slug}-${year}-${month}.pdf`;
}

/**
 * Filename for a finalized PDF. Invoice number is embedded at the start
 * so it can be recovered later without a registry.
 * e.g. "8-2026-yogibar-2026-01.pdf"
 *
 * @param slug       pre-computed studio slug
 * @param periodYear "2026"
 * @param periodMonth "01"
 * @param invoiceNumber "8/2026"
 */
export function finalizedFilename(
  slug: string,
  periodYear: string,
  periodMonth: string,
  invoiceNumber: string
): string {
  const [n, year] = invoiceNumber.split('/');
  return `${n}-${year}-${slug}-${periodYear}-${periodMonth}.pdf`;
}

export interface ParsedFinalizedInvoiceFilename {
  invoiceNumber: string;
  sequence: number;
  invoiceYear: number;
  studioSlug: string;
  monthKey: string;
}

/** Parse the complete identity encoded by the canonical finalized PDF filename. */
export function parseFinalizedInvoiceFilename(
  filename: string
): ParsedFinalizedInvoiceFilename | null {
  const match = /^([1-9]\d*)-(\d{4})-([a-z0-9]+(?:-[a-z0-9]+)*)-(\d{4})-(\d{2})\.pdf$/.exec(
    filename
  );
  if (!match) return null;

  const sequence = Number(match[1]);
  const month = Number(match[5]);
  if (!Number.isSafeInteger(sequence) || month < 1 || month > 12) return null;

  return {
    invoiceNumber: `${match[1]}/${match[2]}`,
    sequence,
    invoiceYear: Number(match[2]),
    studioSlug: match[3],
    monthKey: `${match[4]}-${match[5]}`,
  };
}
