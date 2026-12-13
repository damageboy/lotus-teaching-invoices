import { expect, it } from 'vitest';
import { verifyAndroidRelease } from './verify-android-release';

// SDK output from v0.11.0 and the earlier v0.10.2 build.
const candidate = {
  certs: `Number of signers: 1
Signer #1 certificate SHA-256 digest: 4c575abd89cea60a8443b6d2aee451785a1571f382c2e630c39f087084e55743`,
  badging: `package: name='com.houmus.teaching_invoices' versionCode='11000' versionName='0.11.0' platformBuildVersionName='16'
native-code: 'arm64-v8a'`,
};
const previous = {
  ...candidate,
  badging: candidate.badging.replace('11000', '10002').replace('0.11.0', '0.10.2'),
};

it('accepts a correctly signed ARM64 upgrade matching the tag', () => {
  expect(() => verifyAndroidRelease('v0.11.0', candidate, previous)).not.toThrow();
});

it('recognizes the SDK 37 V2 signer label without accepting a different certificate', () => {
  const certs = candidate.certs.replace('Signer #1', 'V2 Signer:');
  expect(() => verifyAndroidRelease('v0.11.0', { ...candidate, certs }, previous)).not.toThrow();
  const wrong = { ...candidate, certs: certs.replace('4c575abd', '00000000') };
  expect(() => verifyAndroidRelease('v0.11.0', wrong, previous)).toThrow(/signer/);
});

it.each([
  ['teaching_invoices', 'teaching-invoices', /package/],
  ['arm64-v8a', 'x86_64', /ABI/],
  ['arm64-v8a', "arm64-v8a' 'x86_64", /ABI/],
  ['0.11.0', '0.11.1', /versionName/],
  ['11000', '10002', /versionCode/],
  ['11000', '9999', /versionCode/],
] as const)('rejects %s changed to %s', (from, to, reason) => {
  const changed = { ...candidate, badging: candidate.badging.replace(from, to) };
  expect(() => verifyAndroidRelease('v0.11.0', changed, previous)).toThrow(reason);
});

it.each(['4c575abd', 'signers: 1'])('rejects signer changes (%s) in either APK', (field) => {
  const certs = candidate.certs.replace(field, 'unexpected');
  expect(() => verifyAndroidRelease('v0.11.0', { ...candidate, certs }, previous)).toThrow(
    /signer/
  );
  expect(() => verifyAndroidRelease('v0.11.0', candidate, { ...previous, certs })).toThrow(
    /signer/
  );
});
