import { describe, expect, it, vi } from 'vitest';
import {
  buildCurrentInvoiceSources,
  buildInvoiceRows,
  currentInvoiceSourceInputKey,
  visibleCurrentInvoiceSourceBuild,
} from '../../src/lib/invoice/rows.js';
import type { DriveInvoiceEntry } from '../../src/lib/drive/invoiceCatalog.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { appConfig, studio } from '../helpers/config-fixtures.js';
import { entry } from '../helpers/invoice-fixtures.js';
import type { ParsedClass, StudioConfig } from '../../src/lib/types.js';

function driveEntry(
  studioSlug: string,
  monthKey: string,
  overrides: Partial<DriveInvoiceEntry> = {}
): DriveInvoiceEntry {
  const filename = `42-2026-${studioSlug}-${monthKey}.pdf`;
  const base = entry();
  return entry('fresh', {
    key: { studioSlug, monthKey },
    file: { ...base.file, id: `${studioSlug}-${monthKey}`, name: filename },
    filename,
    ...overrides,
  });
}

function lesson(eventId: string, overrides: Partial<ParsedClass> = {}): ParsedClass {
  return parsedClass({
    eventIdentity: { calendarId: 'calendar-a', eventId },
    studioName: 'Alpha Studio',
    date: '2026-02-03',
    ...overrides,
  });
}

const alphaConfig = appConfig({
  studios: { 'Alpha Studio': studio({ fullName: 'Alpha Studio' }) },
});

describe('buildInvoiceRows', () => {
  describe('source build visibility', () => {
    it('does not invalidate invoice sources when only the allocation counter changes', () => {
      const classes = [parsedClass()];
      const current = appConfig();

      expect(
        currentInvoiceSourceInputKey(classes, { ...current, invoiceSequenceByYear: { '2026': 8 } })
      ).toBe(currentInvoiceSourceInputKey(classes, current));
    });

    it('synchronously masks a completed build from an older class/config input', () => {
      const source = { fingerprint: { sourceSha256: 'old' } } as any;

      expect(
        visibleCurrentInvoiceSourceBuild('new-input', {
          inputKey: 'old-input',
          sources: [source],
          issues: [],
          error: null,
        })
      ).toEqual({ sources: [], issues: [], ready: false, error: null });
    });

    it('keeps a matching failed build inactive while exposing its blocker', () => {
      const error = 'Current source is invalid';
      expect(
        visibleCurrentInvoiceSourceBuild('current-input', {
          inputKey: 'current-input',
          sources: [],
          issues: [],
          error,
        })
      ).toEqual({ sources: [], issues: [], ready: false, error });
    });

    it('ignores future classes when identifying current invoice input', () => {
      const current = parsedClass({ date: '2026-07-03' });
      const future = lesson('future-event', { date: '9999-01-03' });
      const config = appConfig();

      expect(currentInvoiceSourceInputKey([current, future], config)).toBe(
        currentInvoiceSourceInputKey([current], config)
      );
    });

    it('treats the current month by local date, not UTC', () => {
      const previousTz = process.env.TZ;
      process.env.TZ = 'Asia/Jerusalem';
      vi.useFakeTimers();
      // 00:30 local on Sept 1 is still Aug 31 in UTC.
      vi.setSystemTime(new Date('2026-08-31T21:30:00.000Z'));
      try {
        const config = appConfig();
        expect(
          currentInvoiceSourceInputKey([parsedClass({ date: '2026-09-01' })], config)
        ).not.toBe(currentInvoiceSourceInputKey([], config));
      } finally {
        vi.useRealTimers();
        process.env.TZ = previousTz;
      }
    });
  });

  it('builds unnumbered semantic sources before the first Drive scan', async () => {
    const classes = [lesson('event-a')];
    const { sources, issues } = await buildCurrentInvoiceSources(classes, alphaConfig);
    const {
      sources: [changed],
    } = await buildCurrentInvoiceSources(
      classes,
      appConfig({
        studios: {
          'Alpha Studio': studio({
            fullName: 'Alpha Studio',
            rateTiers: [{ minStudents: 1, maxStudents: null, rate: 60 }],
          }),
        },
      })
    );
    const [source] = sources;

    expect(issues).toEqual([]);
    expect(source).toMatchObject({
      key: { studioSlug: 'alpha-studio', monthKey: '2026-02' },
      studioName: 'Alpha Studio',
      fingerprint: {
        sourceSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        calendarSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
    expect(source.invoice).not.toHaveProperty('invoiceNumber');
    expect(changed.fingerprint.sourceSha256).not.toBe(source.fingerprint.sourceSha256);
  });

  it('merges current Calendar classes with authoritative Drive entries by invoice key', () => {
    const current = parsedClass({ studioName: 'Alpha Studio', date: '2026-02-03' });
    const finalized = driveEntry('alpha-studio', '2026-02');

    const rows = buildInvoiceRows([current], [finalized]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: { studioSlug: 'alpha-studio', monthKey: '2026-02' },
      studioName: 'Alpha Studio',
      monthKey: '2026-02',
      classCount: 1,
      classes: [current],
      driveEntries: [finalized],
    });
  });

  it('keeps historical Drive-only invoices visible and ignores unmapped warnings', () => {
    const historical = driveEntry('former-studio', '2025-11');
    const malformed = driveEntry('ignored', '2025-10', {
      key: null,
      filename: 'invoice.pdf',
      invoiceNumber: null,
      state: 'malformed',
      sourceSha256: null,
      pdfSha256: null,
      message: 'Malformed finalized invoice filename: invoice.pdf',
    });

    expect(buildInvoiceRows([], [historical, malformed])).toEqual([
      expect.objectContaining({
        key: { studioSlug: 'former-studio', monthKey: '2025-11' },
        studioName: 'former-studio',
        classCount: 0,
        classes: [],
        driveEntries: [historical],
      }),
    ]);
  });

  it('retains every duplicate entry so the affected row stays blocked', () => {
    const message = 'Multiple Drive files map to alpha 2026-01';
    const first = driveEntry('alpha', '2026-01', { state: 'duplicate', message });
    const second = driveEntry('alpha', '2026-01', {
      filename: '43-2026-alpha-2026-01.pdf',
      invoiceNumber: '43/2026',
      state: 'duplicate',
      message,
    });

    const [row] = buildInvoiceRows([], [first, second]);

    expect(row.driveEntries).toEqual([first, second]);
  });

  describe('current-source issue isolation', () => {
    it.each([
      {
        name: 'a missing studio',
        studioName: 'Missing Studio',
        studios: {} as Record<string, StudioConfig>,
        slug: 'missing-studio',
        reason: 'Studio configuration is unavailable.',
      },
      {
        name: 'a slug collision',
        studioName: 'Studio A',
        studios: { 'Studio A': studio(), 'Studio-A': studio() },
        slug: 'studio-a',
        reason: 'Studio slug "studio-a" matches multiple configurations: "Studio A", "Studio-A".',
      },
    ])('reports $name against only its Calendar invoice key', async (c) => {
      await expect(
        buildCurrentInvoiceSources(
          [lesson('event', { studioName: c.studioName })],
          appConfig({ studios: c.studios })
        )
      ).resolves.toEqual({
        sources: [],
        issues: [
          {
            key: { studioSlug: c.slug, monthKey: '2026-02' },
            studioName: c.studioName,
            reason: c.reason,
          },
        ],
      });
    });

    it('keeps valid sources available when another invoice key is unbillable', async () => {
      const config = appConfig({
        studios: {
          'Alpha Studio': studio({ fullName: 'Alpha Studio' }),
          'Beta Studio': studio({ fullName: 'Beta Studio' }),
        },
      });

      const result = await buildCurrentInvoiceSources(
        [
          lesson('zero-students', { studentCount: 0 }),
          lesson('valid', { studioName: 'Beta Studio', date: '2026-02-04' }),
        ],
        config
      );

      expect(result.sources).toHaveLength(1);
      expect(result.sources[0]).toMatchObject({
        key: { studioSlug: 'beta-studio', monthKey: '2026-02' },
        studioName: 'Beta Studio',
      });
      expect(result.issues).toEqual([
        {
          key: { studioSlug: 'alpha-studio', monthKey: '2026-02' },
          studioName: 'Alpha Studio',
          reason: 'Invoice input contains unbillable classes.',
        },
      ]);
    });

    it('does not report an unbillable recurring class from a future month', async () => {
      const futureLesson = lesson('future-zero-students', { date: '9999-01-03', studentCount: 0 });

      await expect(buildCurrentInvoiceSources([futureLesson], alphaConfig)).resolves.toEqual({
        sources: [],
        issues: [],
      });
    });
  });

  describe('historical studio resolution', () => {
    const formerStudio = studio({
      fullName: 'Former Studio GmbH',
      invoiceEmail: 'former@example.com',
    });
    const baseConfig = appConfig({ studios: { 'Former Studio': formerStudio } });

    it('uses the unique configured studio name for a Drive-only row', () => {
      const [row] = buildInvoiceRows([], [driveEntry('former-studio', '2025-11')], baseConfig);

      expect(row.studioName).toBe('Former Studio');
      expect(row.studioConfigReason).toBeNull();
    });

    it('keeps a missing historical mapping visible with an explicit config blocker', () => {
      const [row] = buildInvoiceRows([], [driveEntry('unknown-studio', '2025-11')], baseConfig);

      expect(row.studioName).toBe('unknown-studio');
      expect(row.studioConfigReason).toBe(
        'No configured studio matches Drive slug "unknown-studio".'
      );
    });

    it('blocks ambiguous historical mappings instead of selecting one arbitrarily', () => {
      const ambiguousConfig = appConfig({
        studios: { 'Former Studio': formerStudio, 'Former-Studio': formerStudio },
      });
      const [row] = buildInvoiceRows([], [driveEntry('former-studio', '2025-11')], ambiguousConfig);

      expect(row.studioConfigReason).toContain(
        'Drive slug "former-studio" matches multiple configured studios'
      );
    });
  });
});
