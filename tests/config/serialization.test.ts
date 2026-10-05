import { describe, it, expect } from 'vitest';
import {
  parseConfigYaml,
  parseLegacyLocalConfigYaml,
  serializeConfigYaml,
} from '../../src/lib/config/schema.js';
import { AppConfig } from '../../src/lib/types.js';
import { appConfig, studio, teacher } from '../helpers/config-fixtures.js';

const SAMPLE_CONFIG: AppConfig = appConfig({
  teacher: teacher({
    name: 'Test Teacher',
    address: '123 Main St\nCity 12345',
    taxNumber: 'DE123456789',
    bankDetails: {
      accountOwner: 'Test Teacher',
      iban: 'DE89370400440532013000',
      bic: 'COBADEFFXXX',
    },
  }),
  calendarId: 'example@group.calendar.google.com',
  calendarName: 'Teaching Schedule',
  calendarAccessRole: 'writer',
  studios: {
    Yogibar: studio({
      fullName: 'Yogibar Yoga Studio GmbH',
      address: '456 Yoga Lane\nMunich',
      rateTiers: [
        { minStudents: 1, maxStudents: 5, rate: 80 },
        { minStudents: 6, maxStudents: 10, rate: 100 },
        { minStudents: 11, maxStudents: null, rate: 120 },
      ],
    }),
    MySenses: studio({
      fullName: '',
      rateTiers: [{ minStudents: 1, maxStudents: null, rate: 60 }],
    }),
  },
  invoiceSequenceByYear: { '2026': 9 },
});

describe('config serialization', () => {
  it('round-trips multiple studios and null maxStudents losslessly', () => {
    const yaml = serializeConfigYaml(SAMPLE_CONFIG);

    expect(yaml).toContain('maxStudents: null');
    expect(parseConfigYaml(yaml)).toMatchObject(SAMPLE_CONFIG);
  });

  it('removes legacy local storage fields only through the migration parser', () => {
    const migrated = parseLegacyLocalConfigYaml(
      `${serializeConfigYaml(SAMPLE_CONFIG)}\noutputDir: /legacy\nlastInvoice: '8/2026'\n`
    );

    expect(migrated.lastInvoice).toBe('8/2026');
    expect(migrated.config).not.toHaveProperty('outputDir');
    expect(migrated.config).not.toHaveProperty('lastInvoice');
    expect(migrated.config.invoiceSequenceByYear).toEqual({});
  });

  it.each(['reservation', 'generation', 'root', 'finalFolderId', 'sequenceByYear'])(
    'rejects obsolete remote field %s',
    (field) => {
      expect(() =>
        parseConfigYaml(`${serializeConfigYaml(SAMPLE_CONFIG)}\n${field}: null\n`)
      ).toThrow(field);
    }
  );

  it.each<Record<string, number>>([
    { '26': 1 },
    { '2026': -1 },
    { '2026': 1.5 },
    { '2026': Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects invalid invoice sequence maps', (invoiceSequenceByYear) => {
    expect(() => serializeConfigYaml({ ...SAMPLE_CONFIG, invoiceSequenceByYear })).toThrow();
  });
});
