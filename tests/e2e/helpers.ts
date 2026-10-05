import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';

export function webdriverAppEnvironment(
  inherited: NodeJS.ProcessEnv,
  runRoot: string,
  calendarApiBase: string
): NodeJS.ProcessEnv {
  const fakeGoogleOrigin = new URL(calendarApiBase).origin;
  return {
    ...inherited,
    LOTUS_E2E_RUN_ROOT: runRoot,
    LOTUS_E2E_CALENDAR_API_BASE: calendarApiBase,
    LOTUS_E2E_DRIVE_API_BASE: `${fakeGoogleOrigin}/drive/v3`,
    LOTUS_E2E_DRIVE_UPLOAD_BASE: `${fakeGoogleOrigin}/upload/drive/v3`,
    LOTUS_E2E_GMAIL_API_BASE: `${fakeGoogleOrigin}/gmail/v1`,
  };
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run the suite via \`bun run e2e\``);
  return value;
}

export function e2eRunRoot(): string {
  return requiredEnvironment('LOTUS_E2E_RUN_ROOT');
}

export function e2eConfigPath(): string {
  return requiredEnvironment('LOTUS_E2E_CONFIG_PATH');
}

export function fakeGoogleControlUrl(): string {
  return requiredEnvironment('LOTUS_E2E_FAKE_CONTROL_URL');
}

export function readTmpConfig(): Record<string, unknown> {
  return parse(readFileSync(e2eConfigPath(), 'utf-8'));
}

export function editingConfigYaml(): string {
  const fixturePath = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'fixtures',
    'e2e-config.yaml'
  );
  const config = parse(readFileSync(fixturePath, 'utf8')) as Record<string, unknown>;
  config.calendarId = 'teaching@example.test';
  config.calendarName = 'Teaching Calendar';
  config.calendarAccessRole = 'owner';
  return stringify(config);
}
