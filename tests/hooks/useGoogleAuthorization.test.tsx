import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReactTestEnvironment } from '../helpers/react-test-env.js';
import { deferred } from '../helpers/deferred.js';
import {
  AUTHORIZATION_SCHEMA_VERSION,
  BASE_OAUTH_SCOPES,
  CALENDAR_EDIT_OAUTH_SCOPES,
  DRIVE_OAUTH_SCOPES,
} from '../../src/lib/gmail/constants.js';

const restoreDom = installReactTestEnvironment();
const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
const { useGoogleAuthorization } = await import('../../src/hooks/useGoogleAuthorization.js');

const mocks = {
  readAuthTokens: vi.fn(),
  getAccessToken: vi.fn(),
  loadPreference: vi.fn(),
  savePreference: vi.fn(),
  isAndroid: vi.fn(),
};

const currentVersionDismissal = { dismissed_authorization_version: AUTHORIZATION_SCHEMA_VERSION };

function authorizationRecord(scopes: readonly string[]) {
  return JSON.stringify({
    access_token: 'access-token',
    refresh_token: 'refresh-token',
    expires_at: Date.now() + 3_600_000,
    authorization_version: AUTHORIZATION_SCHEMA_VERSION,
    granted_scopes: [...scopes],
  });
}

/** Renders over a durable desktop record and waits for the initial load to finish. */
async function renderWithRecord(scopes: readonly string[]) {
  mocks.readAuthTokens.mockResolvedValue(authorizationRecord(scopes));
  const view = renderHook(() => useGoogleAuthorization(mocks));
  await waitFor(() => expect(view.result.current.isLoading).toBe(false));
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isAndroid.mockReturnValue(false);
  mocks.loadPreference.mockResolvedValue(null);
  mocks.savePreference.mockResolvedValue(undefined);
});

describe('useGoogleAuthorization Drive state', () => {
  it.each([null, currentVersionDismissal])(
    'offers optional editing after the first desktop Drive grant unless dismissed: %s',
    async (preference) => {
      mocks.readAuthTokens.mockResolvedValue(null);
      mocks.loadPreference.mockResolvedValue(preference);
      mocks.getAccessToken.mockResolvedValue('drive-token');
      const { result } = renderHook(() => useGoogleAuthorization(mocks));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.promptOpen).toBe(false);

      await act(() => result.current.allowDrive());

      expect(result.current.hasDrive).toBe(true);
      expect(result.current.promptOpen).toBe(preference === null);
    }
  );

  it.each([
    ['Drive', DRIVE_OAUTH_SCOPES, { hasDrive: true, hasCalendarWrite: false }],
    ['legacy base-only', BASE_OAUTH_SCOPES, { hasDrive: false, hasCalendarWrite: false }],
    [
      'Calendar write',
      CALENDAR_EDIT_OAUTH_SCOPES,
      { hasDrive: false, hasCalendarWrite: true, promptOpen: false },
    ],
  ])('derives desktop capability from a durable %s record', async (_, scopes, expected) => {
    const { result } = await renderWithRecord(scopes);

    expect(result.current).toMatchObject(expected);
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
  });

  it('uses interactive authorization only when Drive is explicitly allowed', async () => {
    mocks.getAccessToken.mockResolvedValue('drive-token');
    const { result } = await renderWithRecord(CALENDAR_EDIT_OAUTH_SCOPES);

    await act(async () => result.current.allowDrive());

    expect(mocks.getAccessToken).toHaveBeenCalledWith({ requireDrive: true, interactive: true });
    expect(result.current).toMatchObject({
      hasCalendarWrite: true,
      hasDrive: true,
      authorizationIncarnation: 1,
    });
  });

  it('leaves existing Calendar capability unchanged when Drive is denied', async () => {
    mocks.getAccessToken.mockRejectedValue(new Error('Google authorization was denied'));
    const { result } = await renderWithRecord(CALENDAR_EDIT_OAUTH_SCOPES);

    await act(async () => {
      await expect(result.current.allowDrive()).rejects.toThrow('Google authorization was denied');
    });

    expect(result.current).toMatchObject({
      error: 'Google authorization was denied',
      hasCalendarWrite: true,
      hasDrive: false,
      authorizationIncarnation: 0,
    });
  });

  it('checks Android capabilities passively without reading desktop credentials', async () => {
    mocks.isAndroid.mockReturnValue(true);
    mocks.getAccessToken.mockImplementation(async (options) => {
      if (options.requireCalendarWrite) return 'calendar-token';
      throw Object.assign(new Error('Authorization required'), {
        code: 'authorizationRequired',
      });
    });

    const { result } = renderHook(() => useGoogleAuthorization(mocks));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mocks.getAccessToken.mock.calls).toEqual([
      [{ requireCalendarWrite: true, interactive: false }],
      [{ requireDrive: true, interactive: false }],
    ]);
    expect(mocks.readAuthTokens).not.toHaveBeenCalled();
    expect(result.current.hasCalendarWrite).toBe(true);
    expect(result.current.hasDrive).toBe(false);
  });
});

describe('useGoogleAuthorization Calendar editing prompt', () => {
  it('opens immediately for an existing base-only grant and persists only current-version dismissal', async () => {
    const { result } = await renderWithRecord(BASE_OAUTH_SCOPES);
    expect(result.current.promptOpen).toBe(true);

    await act(async () => {
      await result.current.dismissCalendarEditingPrompt();
    });

    expect(mocks.savePreference).toHaveBeenCalledWith(currentVersionDismissal);
    expect(result.current.promptOpen).toBe(false);

    act(() => result.current.openCalendarEditingPrompt());
    expect(result.current.promptOpen).toBe(true);
  });

  it('suppresses the prompt after a WebView reload for the same authorization version', async () => {
    mocks.loadPreference.mockResolvedValue(currentVersionDismissal);

    const { result } = await renderWithRecord(BASE_OAUTH_SCOPES);

    expect(result.current.promptOpen).toBe(false);
    expect(result.current.hasCalendarWrite).toBe(false);
  });

  it('starts the write-scope upgrade and enables scope only after it succeeds', async () => {
    mocks.getAccessToken.mockResolvedValue('upgraded-access-token');
    const { result } = await renderWithRecord(BASE_OAUTH_SCOPES);

    await act(async () => {
      await result.current.allowCalendarEditing();
    });

    expect(mocks.getAccessToken).toHaveBeenCalledWith({
      requireCalendarWrite: true,
      interactive: true,
    });
    expect(result.current.hasCalendarWrite).toBe(true);
    expect(result.current.promptOpen).toBe(false);
    expect(mocks.savePreference).not.toHaveBeenCalled();
  });

  it.each([
    'Calendar authorization was denied',
    'Calendar authorization timed out or the browser was closed',
  ])(
    'keeps the app read-only and dismisses this version when upgrade fails: %s',
    async (message) => {
      mocks.getAccessToken.mockRejectedValue(new Error(message));
      const { result } = await renderWithRecord(BASE_OAUTH_SCOPES);

      await act(async () => {
        await result.current.allowCalendarEditing();
      });

      expect(result.current).toMatchObject({
        hasCalendarWrite: false,
        promptOpen: false,
        error: message,
      });
      expect(mocks.savePreference).toHaveBeenCalledWith(currentVersionDismissal);
    }
  );

  it.each([
    'Authorization response did not include all required scopes and tokens',
    'Token exchange failed (400): invalid_grant',
    'Authorization record changed before it could be saved',
  ])('keeps a retryable authorization failure visible: %s', async (message) => {
    mocks.getAccessToken
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce('upgraded-access-token');
    const { result } = await renderWithRecord(BASE_OAUTH_SCOPES);

    await act(async () => {
      await result.current.allowCalendarEditing();
    });

    expect(result.current).toMatchObject({
      hasCalendarWrite: false,
      promptOpen: true,
      error: message,
    });
    expect(mocks.savePreference).not.toHaveBeenCalled();

    act(() => result.current.openCalendarEditingPrompt());
    expect(result.current.error).toBe(message);

    await act(async () => {
      await result.current.allowCalendarEditing();
    });
    expect(result.current).toMatchObject({
      hasCalendarWrite: true,
      promptOpen: false,
      error: null,
    });
  });

  it('keeps an in-flight upgrade dismissed when it later fails recoverably', async () => {
    const pendingUpgrade = deferred<string>();
    const message = 'Authorization response did not include all required scopes and tokens';
    mocks.getAccessToken.mockReturnValue(pendingUpgrade.promise);
    const { result } = await renderWithRecord(BASE_OAUTH_SCOPES);

    let upgrade!: Promise<void>;
    act(() => {
      upgrade = result.current.allowCalendarEditing();
    });
    await waitFor(() => expect(result.current.isAuthorizing).toBe(true));

    await act(async () => {
      await result.current.dismissCalendarEditingPrompt();
    });
    expect(result.current.promptOpen).toBe(false);
    expect(mocks.savePreference).toHaveBeenCalledWith(currentVersionDismissal);

    await act(async () => {
      pendingUpgrade.reject(new Error(message));
      await upgrade;
    });
    expect(result.current).toMatchObject({
      isAuthorizing: false,
      promptOpen: false,
      error: message,
    });

    act(() => result.current.openCalendarEditingPrompt());
    expect(result.current.promptOpen).toBe(true);
    expect(result.current.error).toBe(message);
  });
});

afterEach(() => cleanup());
afterAll(() => restoreDom());
