import { describe, expect, it } from 'vitest';
import {
  deriveSetupReadiness,
  type SetupReadinessInput,
} from '../../../src/lib/setup/readiness.js';

const base: SetupReadinessInput = {
  configLoading: false,
  calendarStatus: 'accessible',
  authorizationLoading: false,
  hasDrive: true,
  driveStatus: 'ready',
  driveSnapshot: {} as SetupReadinessInput['driveSnapshot'],
};
const readiness = (overrides: Partial<SetupReadinessInput>) =>
  deriveSetupReadiness({ ...base, ...overrides });
const noDrive = { hasDrive: false, driveSnapshot: null };
const stagedDrive = {
  driveStaged: true,
  driveSnapshot: null,
  driveStatus: 'unconfigured',
} as const;

describe('deriveSetupReadiness', () => {
  it.each(['offline', 'blocked'] as const)(
    'returns to Drive after staged activation fails as %s',
    (driveStatus) => {
      expect(readiness({ ...stagedDrive, driveStatus })).toMatchObject({
        status: 'unavailable',
        firstIncompleteStep: 'drive',
      });
    }
  );

  it.each<[string, Partial<SetupReadinessInput>, string]>([
    ['config loading', { configLoading: true }, 'checking'],
    ['authorization loading', { authorizationLoading: true }, 'checking'],
    ['Drive discovery loading', { driveStatus: 'loading', driveSnapshot: null }, 'checking'],
    [
      'initial Drive discovery offline',
      { driveStatus: 'offline', driveSnapshot: null },
      'unavailable',
    ],
    [
      'initial Drive discovery blocked',
      { driveStatus: 'blocked', driveSnapshot: null },
      'unavailable',
    ],
    ['remote root missing', { driveStatus: 'unconfigured', driveSnapshot: null }, 'incomplete'],
  ])('reports %s as %s', (_, overrides, status) => {
    expect(readiness(overrides).status).toBe(status);
  });

  it.each<[string, Partial<SetupReadinessInput>, object]>([
    [
      'Drive before a missing Calendar',
      { ...noDrive, calendarStatus: 'missing' },
      { status: 'incomplete', calendarConfigured: false, firstIncompleteStep: 'drive' },
    ],
    [
      'Drive when Calendar is accessible',
      noDrive,
      { status: 'incomplete', driveConfigured: false, firstIncompleteStep: 'drive' },
    ],
    [
      'Calendar once Drive is configured',
      { calendarStatus: 'missing' },
      {
        status: 'incomplete',
        driveConfigured: true,
        calendarConfigured: false,
        firstIncompleteStep: 'calendar',
      },
    ],
    [
      'Calendar for a staged empty Drive folder',
      { ...stagedDrive, calendarStatus: 'missing' },
      {
        status: 'incomplete',
        driveConfigured: false,
        calendarConfigured: false,
        firstIncompleteStep: 'calendar',
      },
    ],
    [
      'a staged Drive folder as not ready even with Calendar accessible',
      { ...stagedDrive, calendarStatus: 'accessible' },
      {
        status: 'checking',
        driveConfigured: false,
        calendarConfigured: false,
        firstIncompleteStep: 'calendar',
      },
    ],
    [
      'Calendar validation in progress',
      { calendarStatus: 'checking' },
      { status: 'checking', firstIncompleteStep: 'calendar' },
    ],
    [
      'unchecked Calendar as checking',
      { calendarStatus: 'unchecked' },
      { status: 'checking', firstIncompleteStep: 'calendar' },
    ],
    [
      'unavailable Calendar',
      { calendarStatus: 'unavailable' },
      { status: 'unavailable', firstIncompleteStep: 'calendar' },
    ],
    [
      'a loaded root as configured through a later transient Drive error',
      { driveStatus: 'offline' },
      { status: 'ready', driveConfigured: true, firstIncompleteStep: null },
    ],
  ])('resolves %s', (_, overrides, expected) => {
    expect(readiness(overrides)).toMatchObject(expected);
  });
});
