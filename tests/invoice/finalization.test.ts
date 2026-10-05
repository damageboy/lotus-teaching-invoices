import { describe, expect, it } from 'vitest';
import {
  studioSlug,
  previewFilename,
  finalizedFilename,
  parseFinalizedInvoiceFilename,
} from '../../src/lib/invoice/finalization.js';

describe('studioSlug', () => {
  it.each([
    ['Yoga Studio GmbH', 'yoga-studio-gmbh'],
    ['--Test--', 'test'],
    ['Bikram Yoga', 'bikram-yoga'],
    ['İ Yoga', 'i-yoga'],
    ['Crème & Co.', 'cr-me-co'],
  ])('matches the Rust cross-language fixture %j', (studio, expected) => {
    expect(studioSlug(studio)).toBe(expected);
  });
});

describe('invoice filenames', () => {
  it('builds a slug-year-month preview filename', () => {
    expect(previewFilename('Yoga Studio', '2026-01-01')).toBe('yoga-studio-2026-01.pdf');
  });

  it('encodes the invoice number at the start of a finalized filename', () => {
    expect(finalizedFilename('yogibar', '2026', '01', '8/2026')).toBe('8-2026-yogibar-2026-01.pdf');
  });
});

describe('parseFinalizedInvoiceFilename', () => {
  it.each([
    ['8-2026-studio-a-2026-08.pdf', '8/2026', 8, 2026, 'studio-a', '2026-08'],
    [
      '18-2027-yoga-studio-berlin-2026-12.pdf',
      '18/2027',
      18,
      2027,
      'yoga-studio-berlin',
      '2026-12',
    ],
  ])(
    'parses the complete finalized identity of %s',
    (filename, invoiceNumber, sequence, invoiceYear, slug, monthKey) => {
      expect(parseFinalizedInvoiceFilename(filename)).toEqual({
        invoiceNumber,
        sequence,
        invoiceYear,
        studioSlug: slug,
        monthKey,
      });
    }
  );

  it.each([
    '8-2026-studio-a-2026-00.pdf',
    '8-2026-studio-a-2026-13.pdf',
    '8-2026-studio-a-2026-8.pdf',
    'studio-a-2026-08.pdf',
    '8-26-studio-a-2026-08.pdf',
    '8-2026--2026-08.pdf',
    '8-2026-Studio-A-2026-08.pdf',
    '8-2026-studio_a-2026-08.pdf',
    '8-2026-studio-a-2026-08.pdf.bak',
  ])('rejects the invalid or non-canonical filename %s', (filename) => {
    expect(parseFinalizedInvoiceFilename(filename)).toBeNull();
  });
});
