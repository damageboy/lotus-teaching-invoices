import { execFileSync } from 'node:child_process';

// Public certificate on the v0.11.0 GitHub APK (not the public-key digest).
const SIGNER_SHA256 = '4c575abd89cea60a8443b6d2aee451785a1571f382c2e630c39f087084e55743';

function inspect(apk: string) {
  const certs = execFileSync('apksigner', ['verify', '--verbose', '--print-certs', apk], {
    encoding: 'utf8',
  });
  const badging = execFileSync('aapt2', ['dump', 'badging', apk], { encoding: 'utf8' });
  return { certs, badging };
}

type Report = ReturnType<typeof inspect>;

function metadata({ certs, badging }: Report) {
  const signer = /^(?:Signer #1|V2 Signer:) certificate SHA-256 digest: (\S+)$/m.exec(certs)?.[1];
  if (!/^Number of signers: 1$/m.test(certs) || signer !== SIGNER_SHA256) {
    throw new Error('Expected only the v0.11.0 release signer');
  }
  const match = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m.exec(badging);
  if (!match) throw new Error('Missing APK package, versionCode or versionName');
  if (match[1] !== 'com.houmus.teaching_invoices') throw new Error(`Wrong package: ${match[1]}`);
  if (!/^native-code: 'arm64-v8a'$/m.test(badging)) throw new Error('Expected arm64-v8a ABI only');
  return { versionCode: Number(match[2]), versionName: match[3] };
}

export function verifyAndroidRelease(tag: string, candidate: Report, stable: Report) {
  const next = metadata(candidate);
  const previous = metadata(stable);
  if (tag !== `v${next.versionName}`) {
    throw new Error(`versionName ${next.versionName} does not match tag ${tag}`);
  }
  if (next.versionCode <= previous.versionCode) {
    throw new Error(`versionCode ${next.versionCode} must exceed stable ${previous.versionCode}`);
  }
  return { previous, next };
}

if (import.meta.main) {
  const [tag, candidate, stable] = process.argv.slice(2);
  const upgrade = verifyAndroidRelease(tag, inspect(candidate), inspect(stable));
  console.log('Verified Android upgrade:', upgrade, 'signer SHA-256:', SIGNER_SHA256);
}
