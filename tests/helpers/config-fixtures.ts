import type { AppConfig, StudioConfig, TeacherInfo } from '../../src/lib/types.js';

export function teacher(overrides: Partial<TeacherInfo> = {}): TeacherInfo {
  return {
    name: 'Teacher',
    address: '',
    taxNumber: '',
    bankDetails: { accountOwner: '', iban: '', bic: '' },
    ...overrides,
  };
}

export function studio(overrides: Partial<StudioConfig> = {}): StudioConfig {
  return {
    fullName: 'Studio',
    address: '',
    rateTiers: [{ minStudents: 1, maxStudents: null, rate: 50 }],
    ...overrides,
  };
}

/** Minimal valid AppConfig; override any top-level field. */
export function appConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    teacher: teacher(),
    calendarId: 'calendar-a',
    studios: {},
    invoiceSequenceByYear: {},
    ...overrides,
  };
}
