import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = { fetch: vi.fn(), invoke: vi.fn(), openUrl: vi.fn() };

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: mocks.fetch }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.openUrl }));
vi.mock('../../src/lib/logger', () => ({ logInfo: vi.fn(), logError: vi.fn(), logWarn: vi.fn() }));

const {
  buildConsentUrl,
  getAccessToken,
  isTokenExpired,
  loadCalendarEditPromptPreference,
  requiredScopes,
  saveCalendarEditPromptPreference,
} = await import('../../src/lib/gmail/auth.js');
const {
  AUTHORIZATION_SCHEMA_VERSION,
  BASE_OAUTH_SCOPES,
  CALENDAR_EDIT_OAUTH_SCOPES,
  CALENDAR_READONLY_SCOPE,
  DRIVE_SCOPE,
  GMAIL_COMPOSE_SCOPE,
  GOOGLE_CLIENT_ID,
  OAUTH_AUTH_URL,
} = await import('../../src/lib/gmail/constants.js');

type Handler = (args?: Record<string, unknown>) => unknown;

let storedRaw: string | null;
let promptRaw: string | null;

function routeInvoke(overrides: Record<string, Handler> = {}) {
  const handlers: Record<string, Handler> = {
    read_auth_tokens: () => storedRaw,
    write_auth_tokens: (args) => {
      if (args?.expectedRaw !== storedRaw) return { status: 'conflict' };
      storedRaw = args?.raw as string;
      return { status: 'durable' };
    },
    read_calendar_edit_prompt_preference: () => promptRaw,
    write_calendar_edit_prompt_preference: (args) => {
      promptRaw = args?.raw as string;
      return { status: 'durable' };
    },
    start_oauth_server: () => 12345,
    cancel_oauth_server: () => null,
    wait_oauth_code: () => ({ status: 'success', code: 'authorization-code' }),
    ...overrides,
  };
  mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    const handler = handlers[command];
    if (!handler) throw new Error(`Unexpected command: ${command}`);
    return handler(args);
  });
}

function storeRecord(
  scopes: readonly string[] = CALENDAR_EDIT_OAUTH_SCOPES,
  extra: object = {},
  indent?: number
) {
  storedRaw = JSON.stringify(
    {
      access_token: 'stored-access',
      refresh_token: 'stored-refresh',
      expires_at: Date.now() + 3_600_000,
      authorization_version: AUTHORIZATION_SCHEMA_VERSION,
      granted_scopes: [...scopes],
      ...extra,
    },
    null,
    indent
  );
  return storedRaw;
}

const storeExpiredRecord = () => storeRecord(undefined, { expires_at: Date.now() - 1 });

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  };
}

const grantResponse = (accessToken: string, scopes: readonly string[]) =>
  jsonResponse({
    access_token: accessToken,
    refresh_token: `${accessToken}-refresh`,
    expires_in: 3600,
    scope: scopes.join(' '),
  });

const tokenRequest = (call = 0) =>
  new URLSearchParams(String(mocks.fetch.mock.calls[call]?.[1]?.body ?? ''));
const openedScopes = () =>
  new URL(mocks.openUrl.mock.calls[0][0]).searchParams.get('scope')?.split(' ');

beforeEach(() => {
  vi.clearAllMocks();
  storedRaw = null;
  promptRaw = null;
  routeInvoke();
  mocks.openUrl.mockResolvedValue(undefined);
});

describe('isTokenExpired', () => {
  it.each([
    ['in the past', -1000, true],
    ['within the 60s buffer', 30_000, true],
    ['with time remaining', 120_000, false],
  ])('treats a token expiring %s as expired=%s', (_, offset, expired) => {
    expect(isTokenExpired(Date.now() + offset)).toBe(expired);
  });
});

describe('buildConsentUrl', () => {
  it('includes the base scopes and incremental authorization flag', () => {
    const url = buildConsentUrl(12345, 'oauth-state', 'test-code-challenge');

    expect(url.startsWith(OAUTH_AUTH_URL)).toBe(true);
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: 'http://127.0.0.1:12345',
      scope: BASE_OAUTH_SCOPES.join(' '),
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: 'oauth-state',
      code_challenge: 'test-code-challenge',
      code_challenge_method: 'S256',
    });
  });
});

describe('requiredScopes', () => {
  it('combines Calendar write and Drive without duplicating base scopes', () => {
    expect(requiredScopes({ requireCalendarWrite: true, requireDrive: true })).toEqual([
      GMAIL_COMPOSE_SCOPE,
      CALENDAR_READONLY_SCOPE,
      'https://www.googleapis.com/auth/calendar.events',
      DRIVE_SCOPE,
    ]);
  });
});

describe('getAccessToken', () => {
  it('keeps a legacy record usable for existing Gmail and read-only calls', async () => {
    storedRaw = JSON.stringify({
      access_token: 'legacy-access',
      refresh_token: 'legacy-refresh',
      expires_at: Date.now() + 3_600_000,
    });

    await expect(getAccessToken()).resolves.toBe('legacy-access');
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it('upgrades a base-only record only after a complete actual grant', async () => {
    storeRecord(BASE_OAUTH_SCOPES);
    mocks.fetch.mockResolvedValue(grantResponse('upgraded-access', CALENDAR_EDIT_OAUTH_SCOPES));

    await expect(getAccessToken({ requireCalendarWrite: true })).resolves.toBe('upgraded-access');

    const opened = new URL(mocks.openUrl.mock.calls[0][0]);
    expect(opened.searchParams.get('scope')?.split(' ')).toEqual(CALENDAR_EDIT_OAUTH_SCOPES);
    const codeVerifier = tokenRequest().get('code_verifier');
    expect(codeVerifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    expect(opened.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(codeVerifier!).digest('base64url')
    );
    expect(tokenRequest().get('client_secret')).toMatch(/^GOCSPX-/);
    const expectedState = mocks.invoke.mock.calls.find(
      ([command]) => command === 'start_oauth_server'
    )?.[1]?.expectedState;
    expect(expectedState).toMatch(/^[0-9a-f]{64}$/);
    expect(opened.searchParams.get('state')).toBe(expectedState);
    expect(JSON.parse(storedRaw!)).toMatchObject({
      access_token: 'upgraded-access',
      authorization_version: AUTHORIZATION_SCHEMA_VERSION,
      granted_scopes: CALENDAR_EDIT_OAUTH_SCOPES,
    });
  });

  it('does not open desktop consent when a passive Drive check needs an upgrade', async () => {
    storeRecord(BASE_OAUTH_SCOPES);

    await expect(getAccessToken({ requireDrive: true, interactive: false })).rejects.toMatchObject({
      code: 'authorizationRequired',
    });
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('does not open desktop consent after a passive refresh failure', async () => {
    storeExpiredRecord();
    mocks.fetch.mockResolvedValue(jsonResponse({ error: 'invalid_grant' }, 400));

    await expect(getAccessToken({ interactive: false })).rejects.toMatchObject({
      code: 'authorizationRequired',
    });
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it.each([
    ['access denial', { status: 'accessDenied' }],
    ['browser close or timeout', { status: 'timeout' }],
    ['malformed callback', { status: 'malformedCallback' }],
  ])('retains the previous record byte-for-byte after %s', async (_name, outcome) => {
    const before = storeRecord(BASE_OAUTH_SCOPES, {}, 4);
    routeInvoke({ wait_oauth_code: () => outcome });

    await expect(getAccessToken({ requireCalendarWrite: true })).rejects.toThrow();

    expect(storedRaw).toBe(before);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('retains the previous record byte-for-byte after a partial grant', async () => {
    const before = storeRecord(BASE_OAUTH_SCOPES, {}, 4);
    mocks.fetch.mockResolvedValue(grantResponse('partial-access', BASE_OAUTH_SCOPES));

    await expect(getAccessToken({ requireCalendarWrite: true })).rejects.toThrow('required scopes');
    expect(storedRaw).toBe(before);
  });

  it('force-refreshes exactly once while preserving version and granted scopes', async () => {
    storeRecord();
    mocks.fetch.mockResolvedValue(
      jsonResponse({ access_token: 'refreshed-access', expires_in: 3600 })
    );

    await expect(getAccessToken({ forceRefresh: true })).resolves.toBe('refreshed-access');

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(tokenRequest().get('grant_type')).toBe('refresh_token');
    expect(tokenRequest().get('client_secret')).toMatch(/^GOCSPX-/);
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(JSON.parse(storedRaw!)).toMatchObject({
      access_token: 'refreshed-access',
      authorization_version: AUTHORIZATION_SCHEMA_VERSION,
      granted_scopes: CALENDAR_EDIT_OAUTH_SCOPES,
    });
  });

  it('requests every known scope when a rejected refresh falls back to reauthorization', async () => {
    const knownScopes = [...CALENDAR_EDIT_OAUTH_SCOPES, 'scope.extra'];
    storeRecord(knownScopes);
    mocks.fetch
      .mockResolvedValueOnce(jsonResponse({ error: 'invalid_grant' }, 400))
      .mockResolvedValueOnce(grantResponse('reauthorized-access', knownScopes));

    await expect(getAccessToken({ forceRefresh: true })).resolves.toBe('reauthorized-access');
    expect(openedScopes()).toEqual(knownScopes);
  });

  it('bounds repeated CAS conflicts and leaves stored credentials unchanged', async () => {
    const originalRaw = storeRecord();
    routeInvoke({ write_auth_tokens: () => ({ status: 'conflict' }) });
    mocks.fetch.mockResolvedValue(
      jsonResponse({ access_token: 'must-be-discarded', expires_in: 3600 })
    );

    await expect(getAccessToken({ forceRefresh: true })).rejects.toThrow(
      'Authorization storage changed repeatedly'
    );

    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    expect(storedRaw).toBe(originalRaw);
    expect(mocks.openUrl).not.toHaveBeenCalled();

    await expect(getAccessToken()).resolves.toBe('stored-access');
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['an offline refresh', () => mocks.fetch.mockRejectedValue(new TypeError('offline')), true],
    [
      'a token-endpoint outage',
      () => mocks.fetch.mockResolvedValue(jsonResponse({ error: 'backend_error' }, 503)),
      false,
    ],
  ])('surfaces %s as transient without re-authorizing', async (_, failRefresh, interactive) => {
    const before = storeExpiredRecord();
    failRefresh();

    await expect(getAccessToken({ interactive })).rejects.toMatchObject({
      code: 'authorizationUnavailable',
    });
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(storedRaw).toBe(before);
  });

  it('cancels a pending listener after browser launch fails so authorization can retry', async () => {
    storeRecord(BASE_OAUTH_SCOPES);
    let listenerPending = false;
    routeInvoke({
      start_oauth_server: () => {
        if (listenerPending) throw new Error('OAuth authorization is already in progress');
        listenerPending = true;
        return 12345;
      },
      cancel_oauth_server: () => (listenerPending = false) || null,
      wait_oauth_code: () => {
        listenerPending = false;
        return { status: 'success', code: 'authorization-code' };
      },
    });
    mocks.openUrl.mockRejectedValueOnce(new Error('Browser launch failed'));
    mocks.fetch.mockResolvedValue(grantResponse('upgraded-access', CALENDAR_EDIT_OAUTH_SCOPES));

    await expect(getAccessToken({ requireCalendarWrite: true })).rejects.toThrow(
      'Browser launch failed'
    );
    await expect(getAccessToken({ requireCalendarWrite: true })).resolves.toBe('upgraded-access');
  });
});

describe('calendar edit prompt preference', () => {
  const dismissed = { dismissed_authorization_version: AUTHORIZATION_SCHEMA_VERSION };

  it('loads the separate versioned prompt preference', async () => {
    promptRaw = JSON.stringify(dismissed);

    await expect(loadCalendarEditPromptPreference()).resolves.toEqual(dismissed);
  });

  it('persists Not now separately without mutating credentials', async () => {
    const before = storeRecord(BASE_OAUTH_SCOPES, {}, 4);

    await saveCalendarEditPromptPreference(dismissed);

    expect(storedRaw).toBe(before);
    expect(JSON.parse(promptRaw!)).toEqual(dismissed);
  });
});
