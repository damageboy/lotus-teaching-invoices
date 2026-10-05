import { describe, expect, it } from 'vitest';
import {
  acceptAuthorizationExchange,
  calendarEditAuthorizationState,
  hasDriveAuthorization,
  hasRequiredScopes,
  mergeRefreshResponse,
  parseStoredTokenRecord,
  type LegacyStoredTokens,
  type VersionedStoredTokens,
} from '../../src/lib/gmail/auth-record';
import {
  AUTHORIZATION_SCHEMA_VERSION,
  BASE_OAUTH_SCOPES,
  CALENDAR_EDIT_OAUTH_SCOPES,
  CALENDAR_EVENTS_SCOPE,
  DRIVE_OAUTH_SCOPES,
} from '../../src/lib/gmail/constants';

const NOW = 1_700_000_000_000;

const legacy: LegacyStoredTokens = {
  access_token: 'legacy-access',
  refresh_token: 'legacy-refresh',
  expires_at: NOW + 60_000,
};

const versioned: VersionedStoredTokens = {
  access_token: 'old-access',
  refresh_token: 'old-refresh',
  expires_at: NOW + 60_000,
  authorization_version: AUTHORIZATION_SCHEMA_VERSION,
  granted_scopes: [...CALENDAR_EDIT_OAUTH_SCOPES, 'scope.extra'],
};

type ExchangeResponse = Parameters<typeof acceptAuthorizationExchange>[1];

const exchange = (
  previous: LegacyStoredTokens | VersionedStoredTokens | null,
  response: Partial<ExchangeResponse>
) =>
  acceptAuthorizationExchange(
    previous,
    { access_token: 'new-access', expires_in: 3600, ...response } as ExchangeResponse,
    CALENDAR_EDIT_OAUTH_SCOPES,
    NOW
  );

const editScope = CALENDAR_EDIT_OAUTH_SCOPES.join(' ');

describe('stored authorization records', () => {
  it('keeps a legacy token readable but never write-capable', () => {
    const parsed = parseStoredTokenRecord(JSON.stringify(legacy));

    expect(parsed).toEqual(legacy);
    for (const scopes of [BASE_OAUTH_SCOPES, [CALENDAR_EVENTS_SCOPE], DRIVE_OAUTH_SCOPES]) {
      expect(hasRequiredScopes(parsed, scopes)).toBe(false);
    }
    expect(calendarEditAuthorizationState(parsed, null)).toBe('prompt');
  });

  it('requires an explicit Drive scope in the current versioned record', () => {
    expect(hasRequiredScopes(versioned, DRIVE_OAUTH_SCOPES)).toBe(false);
    expect(hasDriveAuthorization(versioned)).toBe(false);
    const driveRecord = {
      ...versioned,
      granted_scopes: [...versioned.granted_scopes, DRIVE_OAUTH_SCOPES.at(-1)!],
    };
    expect(hasRequiredScopes(driveRecord, DRIVE_OAUTH_SCOPES)).toBe(true);
    expect(hasDriveAuthorization(driveRecord)).toBe(true);
  });

  it('records the complete grant using the actual returned scopes and current version', () => {
    const actualScopes = ['scope.extra', ...CALENDAR_EDIT_OAUTH_SCOPES];

    const accepted = exchange(legacy, {
      refresh_token: 'new-refresh',
      scope: actualScopes.join(' '),
    });

    expect(accepted).toEqual({
      access_token: 'new-access',
      refresh_token: 'new-refresh',
      expires_at: NOW + 3_600_000,
      authorization_version: AUTHORIZATION_SCHEMA_VERSION,
      granted_scopes: actualScopes,
    });
    expect(calendarEditAuthorizationState(accepted, null)).toBe('authorized');
  });

  it.each<[string, readonly string[]]>([
    ['calendar write', BASE_OAUTH_SCOPES],
    ...BASE_OAUTH_SCOPES.map((missing): [string, string[]] => [
      missing,
      CALENDAR_EDIT_OAUTH_SCOPES.filter((scope) => scope !== missing),
    ]),
  ])('rejects a grant missing %s without replacing the old record', (_, returnedScopes) => {
    const before = JSON.stringify(versioned);

    expect(
      exchange(versioned, { refresh_token: 'partial-refresh', scope: returnedScopes.join(' ') })
    ).toBeNull();
    expect(JSON.stringify(versioned)).toBe(before);
  });

  it.each([
    ['a response that omits the actual scope list', versioned, { refresh_token: 'new-refresh' }],
    ['a first authorization that supplies no refresh token', null, { scope: editScope }],
  ])('rejects %s', (_, previous, response) => {
    expect(exchange(previous, response)).toBeNull();
  });

  it('preserves the existing refresh token when the exchange omits a new one', () => {
    expect(exchange(versioned, { scope: editScope })?.refresh_token).toBe('old-refresh');
  });

  it.each([
    ['scopes and authorization version', versioned, BASE_OAUTH_SCOPES.join(' ')],
    ['a legacy record without inventing version or scopes', legacy, CALENDAR_EVENTS_SCOPE],
  ])('preserves %s across refresh', (_, record, scope) => {
    expect(
      mergeRefreshResponse(
        record,
        { access_token: 'refreshed-access', expires_in: 1800, scope },
        NOW
      )
    ).toEqual({ ...record, access_token: 'refreshed-access', expires_at: NOW + 1_800_000 });
  });

  it('suppresses a declined prompt only for the current authorization version', () => {
    const state = (version: number) =>
      calendarEditAuthorizationState(legacy, { dismissed_authorization_version: version });

    expect(state(AUTHORIZATION_SCHEMA_VERSION)).toBe('dismissed');
    expect(state(AUTHORIZATION_SCHEMA_VERSION - 1)).toBe('prompt');
  });
});
