import { describe, expect, it } from 'vitest';
import {
  buildInvoiceSource,
  fingerprintInvoiceSource,
  sha256Hex,
  type BuildInvoiceSourceInput,
  type InvoiceSource,
} from '../../src/lib/invoice/sourceFingerprint.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { appConfig, studio, teacher } from '../helpers/config-fixtures.js';

type Mutation = (input: BuildInvoiceSourceInput) => void;

function sourceInput(): BuildInvoiceSourceInput {
  const studioName = 'Studio A';
  const calendarId = 'calendar-a';
  const line = { date: '2026-08-03', startTime: '09:00', endTime: '10:15', classType: 'Flow' };
  const yinLine = { date: '2026-08-10', startTime: '18:00', endTime: '19:00', classType: 'Yin' };
  return {
    classes: [
      parsedClass({
        ...line,
        eventIdentity: {
          calendarId,
          eventId: 'event-a',
          recurringEventId: 'series-a',
          originalStartTime: '2026-08-03T09:00:00+02:00',
          etag: '"event-a-v1"',
        },
        sourceSummary: 'Studio A / Flow',
        sourceDescription: '8 students',
        studioName,
        location: 'Mitte',
        studentCount: 8,
        ambiguousStudentCount: false,
      }),
      parsedClass({
        ...yinLine,
        eventIdentity: {
          calendarId,
          eventId: 'event-b',
          recurringEventId: null,
          originalStartTime: null,
          etag: '"event-b-v2"',
        },
        sourceSummary: 'Studio A / Yin',
        sourceDescription: '4 students',
        studioName,
        studentCount: 4,
      }),
    ],
    config: appConfig({
      teacher: teacher({
        name: 'Teacher Name',
        address: 'Teacher Street 1',
        taxNumber: '12/345/67890',
        bankDetails: {
          accountOwner: 'Teacher Name',
          iban: 'DE02120300000000202051',
          bic: 'BYLADEM1001',
        },
      }),
      calendarId,
      studios: {
        [studioName]: studio({
          fullName: 'Studio A GmbH',
          address: 'Studio Street 2',
          invoiceEmail: 'billing@studio.example',
          color: '#123456',
          rateTiers: [
            { minStudents: 1, maxStudents: 5, rate: 80 },
            { minStudents: 6, maxStudents: null, rate: 100 },
          ],
        }),
      },
      invoiceSequenceByYear: { '2026': 7 },
    }),
    invoice: {
      studioName,
      invoicePeriod: { from: '2026-08-01', to: '2026-08-31' },
      generatedAt: '2026-08-24T10:00:00Z',
      issueDate: '2026-08-24',
      classes: [
        { ...line, location: 'Mitte', studentCount: 8, rateApplied: 100, lineTotal: 100 },
        { ...yinLine, studentCount: 4, rateApplied: 80, lineTotal: 80 },
      ],
      totalClasses: 2,
      totalAmount: 180,
    },
    calendarId,
    invoiceNumber: '8/2026',
  };
}

async function fingerprint(mutate?: Mutation) {
  const input = sourceInput();
  mutate?.(input);
  return fingerprintInvoiceSource(buildInvoiceSource(input));
}

function reverseObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .reverse()
      .map(([key, child]) => [key, reverseObjectKeys(child)])
  );
}

const studioA = (input: BuildInvoiceSourceInput) => input.config.studios['Studio A'];
const firstClass = (input: BuildInvoiceSourceInput) => input.classes[0];

describe('invoice source fingerprints', () => {
  it('hashes bytes as lowercase SHA-256 hex', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('ignores render time while detecting business changes', async () => {
    const baseline = await fingerprint();
    const later = await fingerprint((input) => {
      input.invoice.generatedAt = '2026-08-25T10:00:00Z';
      input.invoice.issueDate = '2026-08-25';
    });
    const changed = await fingerprint((input) => {
      firstClass(input).studentCount = 9;
      input.invoice.classes[0].studentCount = 9;
    });

    expect(later).toEqual(baseline);
    expect(changed.sourceSha256).not.toBe(baseline.sourceSha256);
  });

  it('uses recursively stable object-key ordering', async () => {
    const source = buildInvoiceSource(sourceInput());
    const reordered = reverseObjectKeys(source) as InvoiceSource;

    expect(await fingerprintInvoiceSource(reordered)).toEqual(
      await fingerprintInvoiceSource(source)
    );
  });

  it('normalizes source-class and line-item order', async () => {
    const input = sourceInput();
    const first = buildInvoiceSource(input);
    const reordered = buildInvoiceSource({
      ...input,
      classes: [...input.classes].reverse(),
      invoice: { ...input.invoice, classes: [...input.invoice.classes].reverse() },
    });

    expect(reordered).toEqual(first);
  });

  it.each<[string, Mutation]>([
    ['event ID', (i) => void (firstClass(i).eventIdentity.eventId = 'event-changed')],
    ['event ETag', (i) => void (firstClass(i).eventIdentity.etag = '"event-a-v2"')],
    ['source summary', (i) => void (firstClass(i).sourceSummary = 'Studio A / Advanced Flow')],
    ['source description', (i) => void (firstClass(i).sourceDescription = '8 students, checked')],
  ])('detects a %s change in both hashes', async (_, change) => {
    const baseline = await fingerprint();
    const changed = await fingerprint(change);

    expect(changed.calendarSha256).not.toBe(baseline.calendarSha256);
    expect(changed.sourceSha256).not.toBe(baseline.sourceSha256);
  });

  it.each<[string, Mutation]>([
    ['rate tier', (i) => void (studioA(i).rateTiers[1].rate = 110)],
    ['manual euro override', (i) => void (firstClass(i).rateOverride = 110)],
    ['teacher name', (i) => void (i.config.teacher.name = 'Another Teacher')],
    ['teacher address', (i) => void (i.config.teacher.address = 'Another Street 9')],
    ['tax number', (i) => void (i.config.teacher.taxNumber = '98/765/43210')],
    ['bank owner', (i) => void (i.config.teacher.bankDetails.accountOwner = 'Another Teacher')],
    ['IBAN', (i) => void (i.config.teacher.bankDetails.iban = 'DE89370400440532013000')],
    ['BIC', (i) => void (i.config.teacher.bankDetails.bic = 'COBADEFFXXX')],
    ['studio legal name', (i) => void (studioA(i).fullName = 'Studio A UG')],
    ['studio address', (i) => void (studioA(i).address = 'New Studio Street 3')],
    ['studio invoice email', (i) => void (studioA(i).invoiceEmail = 'accounts@studio.example')],
    ['invoice number', (i) => void (i.invoiceNumber = '9/2026')],
    [
      'calendar ID',
      (i) => {
        for (const c of i.classes) c.eventIdentity.calendarId = 'calendar-b';
        i.config.calendarId = i.calendarId = 'calendar-b';
      },
    ],
    [
      'studio slug',
      (i) => {
        for (const c of i.classes) c.studioName = 'Studio Alpha';
        i.config.studios = { 'Studio Alpha': studioA(i) };
        i.invoice.studioName = 'Studio Alpha';
      },
    ],
    ['period', (i) => void (i.invoice.invoicePeriod.from = '2026-08-02')],
    [
      'normalized line item',
      (i) => {
        Object.assign(i.invoice.classes[0], { rateApplied: 105, lineTotal: 105 });
        i.invoice.totalAmount = 185;
      },
    ],
    ['normalized total', (i) => void (i.invoice.totalAmount = 185)],
  ])('detects a %s business change', async (_, change) => {
    expect((await fingerprint(change)).sourceSha256).not.toBe((await fingerprint()).sourceSha256);
  });

  it.each<[string, Mutation]>([
    ['rate tier', (i) => void (studioA(i).rateTiers[1].rate = 110)],
    ['invoice number', (i) => void (i.invoiceNumber = '9/2026')],
  ])('keeps a %s change out of the calendar hash', async (_, change) => {
    expect((await fingerprint(change)).calendarSha256).toBe((await fingerprint()).calendarSha256);
  });
});
