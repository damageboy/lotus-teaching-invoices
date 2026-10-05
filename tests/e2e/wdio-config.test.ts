import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createVitest } from 'vitest/node';
import { join, relative, resolve } from 'node:path';
import * as e2eHelpers from './helpers.js';

type WebdriverAppEnvironment = (
  inherited: NodeJS.ProcessEnv,
  runRoot: string,
  calendarApiBase: string
) => NodeJS.ProcessEnv;

describe('WDIO application environment', () => {
  it('supplies Calendar, Drive, and Gmail bases from the one fake Google origin', () => {
    const builder = Reflect.get(e2eHelpers, 'webdriverAppEnvironment') as
      | WebdriverAppEnvironment
      | undefined;
    expect(builder).toBeTypeOf('function');
    if (!builder) return;

    expect(
      builder(
        { PATH: '/usr/bin' },
        '/tmp/lotus-calendar-e2e-test',
        'http://127.0.0.1:43127/calendar/v3'
      )
    ).toMatchObject({
      PATH: '/usr/bin',
      LOTUS_E2E_RUN_ROOT: '/tmp/lotus-calendar-e2e-test',
      LOTUS_E2E_CALENDAR_API_BASE: 'http://127.0.0.1:43127/calendar/v3',
      LOTUS_E2E_DRIVE_API_BASE: 'http://127.0.0.1:43127/drive/v3',
      LOTUS_E2E_DRIVE_UPLOAD_BASE: 'http://127.0.0.1:43127/upload/drive/v3',
      LOTUS_E2E_GMAIL_API_BASE: 'http://127.0.0.1:43127/gmail/v1',
      LOTUS_E2E_SUPPRESS_OPEN_FILE: '1',
    });
  });
});

const projectRoot = resolve(import.meta.dirname, '../..');

async function selectedTestFiles(config: string, filters: string[] = []): Promise<string[]> {
  const runner = await createVitest('test', { root: projectRoot, config, watch: false });
  try {
    return (await runner.listFiles(filters))
      .map((spec) => relative(projectRoot, spec.moduleId))
      .sort();
  } finally {
    await runner.close();
  }
}

describe('test gate selection', () => {
  it('keeps bundle builds and APK script integration out of the unit gate', async () => {
    expect(
      await selectedTestFiles('vitest.config.ts', [
        'tests/e2e/wdio-config.test.ts',
        'tests/build/android-oauth-bundle.test.ts',
        'tests/scripts/android-apk.test.ts',
      ])
    ).toEqual(['tests/e2e/wdio-config.test.ts']);
  });

  it('selects the bundle build through its explicit integration gate', async () => {
    expect(
      await selectedTestFiles('vitest.integration.config.ts', [
        'tests/build/android-oauth-bundle.test.ts',
      ])
    ).toEqual(['tests/build/android-oauth-bundle.test.ts']);
  });

  it('keeps both expensive suites available through the full integration gate', async () => {
    expect(await selectedTestFiles('vitest.integration.config.ts')).toEqual([
      'tests/build/android-oauth-bundle.test.ts',
      'tests/scripts/android-apk.test.ts',
    ]);
  });
});

describe('full E2E validation command', () => {
  it('runs fake contracts, lifecycle checks, production boundary, then application E2E', () => {
    const root = mkdtempSync(join(tmpdir(), 'lotus-e2e-gate-selection-'));
    const logPath = join(root, 'gates.log');
    try {
      const bun = join(root, 'bun');
      writeFileSync(bun, '#!/bin/sh\nprintf \'%s\\n\' "$2" >> "$GATE_LOG"\n');
      chmodSync(bun, 0o755);
      const { scripts } = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
      const result = spawnSync('/bin/sh', ['-c', scripts['e2e:full'] ?? ''], {
        env: { ...process.env, PATH: `${root}:${process.env.PATH}`, GATE_LOG: logPath },
        encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(logPath, 'utf8').trim().split('\n')).toEqual([
        'e2e:fake-server',
        'e2e:lifecycle-selftest',
        'e2e:assert-production',
        'e2e',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
