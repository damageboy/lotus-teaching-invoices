import { describe, expect, expectTypeOf, it } from 'vitest';
import { DriveError, type DriveFileRecord } from '../../src/lib/drive/types.js';

describe('Drive domain types', () => {
  it('does not treat a list-record ETag as guaranteed', () => {
    expectTypeOf<DriveFileRecord['etag']>().toEqualTypeOf<string | null>();
  });

  it('models a DriveError as an Error carrying code, retryability, status, and file ID', () => {
    const error = new DriveError('rateLimited', 'Drive failed', true, 503, 'file-1');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('DriveError');
    expect(error).toMatchObject({
      code: 'rateLimited',
      message: 'Drive failed',
      retryable: true,
      status: 503,
      fileId: 'file-1',
    });
  });
});
