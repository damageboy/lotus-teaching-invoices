import { describe, expect, it, vi } from 'vitest';
import {
  authorizeOnAndroid,
  clearEphemeralAccessToken,
  requiredScopes,
} from '../../src/lib/google/mobile-authorization.js';
import {
  CALENDAR_READONLY_SCOPE,
  DRIVE_SCOPE,
  GMAIL_COMPOSE_SCOPE,
} from '../../src/lib/gmail/constants.js';

const DRIVE_SCOPES = [GMAIL_COMPOSE_SCOPE, CALENDAR_READONLY_SCOPE, DRIVE_SCOPE];
const authorized = (accessToken: string, grantedScopes = DRIVE_SCOPES) => ({
  status: 'authorized',
  accessToken,
  grantedScopes,
});

describe('Android Google authorization', () => {
  it('requires the full Drive grant in addition to existing scopes', () => {
    expect(requiredScopes({ requireDrive: true })).toEqual(DRIVE_SCOPES);
  });

  it.each([
    ['omitted interaction', {}],
    ['a passive Drive capability check', { requireDrive: true, interactive: false }],
  ])('does not launch Android consent for %s', async (_, options) => {
    const invoke = vi.fn().mockResolvedValue({ status: 'needsUserAction' });

    await expect(authorizeOnAndroid(options, { invoke })).rejects.toMatchObject({
      code: 'authorizationRequired',
    });
    expect(invoke).toHaveBeenCalledWith('plugin:lotus-mobile|authorize', {
      request: expect.objectContaining({ interactive: false }),
    });
  });

  it('rejects a native token whose result omitted Drive', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValue(
        authorized('mobile-token', [GMAIL_COMPOSE_SCOPE, CALENDAR_READONLY_SCOPE])
      );

    await expect(
      authorizeOnAndroid({ requireDrive: true, interactive: true }, { invoke })
    ).rejects.toThrow('Google did not grant all required access');
  });

  it('clears the current native token before forcing a replacement', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(authorized('first-mobile-token'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(authorized('replacement-mobile-token'));
    const authorizeCall = [
      'plugin:lotus-mobile|authorize',
      { request: { scopes: DRIVE_SCOPES, interactive: true } },
    ];

    await authorizeOnAndroid({ requireDrive: true, interactive: true }, { invoke });
    await expect(
      authorizeOnAndroid({ requireDrive: true, forceRefresh: true, interactive: true }, { invoke })
    ).resolves.toEqual(authorized('replacement-mobile-token'));

    expect(invoke.mock.calls).toEqual([
      authorizeCall,
      ['plugin:lotus-mobile|clearAccessToken', { request: { accessToken: 'first-mobile-token' } }],
      authorizeCall,
    ]);

    await clearEphemeralAccessToken({ invoke });
    expect(invoke).toHaveBeenLastCalledWith('plugin:lotus-mobile|clearAccessToken', {
      request: { accessToken: 'replacement-mobile-token' },
    });
  });

  it('retains the ephemeral token when clearing fails so the clear can be retried', async () => {
    const authorize = vi.fn().mockResolvedValue(authorized('retryable-mobile-token'));
    await authorizeOnAndroid({ requireDrive: true, interactive: true }, { invoke: authorize });

    const clear = vi
      .fn()
      .mockRejectedValueOnce(new Error('Google token clear failed'))
      .mockResolvedValueOnce(null);
    await expect(clearEphemeralAccessToken({ invoke: clear })).rejects.toThrow(
      'Google token clear failed'
    );
    await expect(clearEphemeralAccessToken({ invoke: clear })).resolves.toBeUndefined();

    expect(clear).toHaveBeenLastCalledWith('plugin:lotus-mobile|clearAccessToken', {
      request: { accessToken: 'retryable-mobile-token' },
    });
  });
});
