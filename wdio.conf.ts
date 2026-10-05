import { join, dirname } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Options } from '@wdio/types';
import { webdriverAppEnvironment } from './tests/e2e/helpers.js';
import {
  startFakeGoogleCalendar,
  type FakeGoogleCalendar,
} from './tests/e2e/fake-google-calendar.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtureCalendar = join(__dirname, 'tests', 'fixtures', 'e2e-google-calendar.json');
const fixtureConfig = join(__dirname, 'tests', 'fixtures', 'e2e-config.yaml');
// Built by `bun run e2e` (see package.json).
const e2eCacheDir = join(__dirname, '.cache', 'e2e');
const appBinary = join(e2eCacheDir, 'webdriver-target', 'debug', 'app');
const e2eDist = join(e2eCacheDir, 'dist');

let runRoot: string | undefined;
let fakeGoogle: FakeGoogleCalendar | undefined;
const children: ChildProcess[] = [];

async function assertPortAvailable(port: number): Promise<void> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', (error: NodeJS.ErrnoException) =>
      reject(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use`) : error)
    );
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()));
  });
}

/** Spawns in its own process group so the whole tree can be killed with `process.kill(-pid)`. */
function spawnGroup(command: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(command, args, {
    cwd: __dirname,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  children.push(child);
  child.stdout?.pipe(process.stdout);
  child.stderr?.pipe(process.stderr);
  return child;
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Group already gone.
  }
}

async function stopGroup(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return; // spawn failed; there is no exit event to wait for
  if (child.exitCode !== null || child.signalCode !== null) {
    killGroup(child, 'SIGKILL'); // leader is gone; reap any leftover group members
    return;
  }
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  killGroup(child, 'SIGTERM');
  const timer = setTimeout(() => killGroup(child, 'SIGKILL'), 3_000);
  await exited;
  clearTimeout(timer);
}

function waitForOutput(child: ChildProcess, marker: RegExp, label: string, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${label}`)), timeoutMs);
    const onData = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-16_384);
      if (marker.test(output)) finish();
    };
    const onExit = () => finish(new Error(`${label} exited before becoming ready`));
    const onError = (error: Error) =>
      finish(new Error(`${label} failed to start`, { cause: error }));
    const finish = (error?: Error) => {
      clearTimeout(timer);
      child.stdout?.off('data', onData);
      child.off('exit', onExit);
      child.off('error', onError);
      if (error) reject(error);
      else resolve();
    };
    child.stdout?.on('data', onData);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

function createRunRoot(): { root: string; dataDir: string; configPath: string; token: string } {
  // The webdriver binary only accepts a run root holding a marker file with the token passed
  // on its command line, plus its app-data/ and config.yaml children (see e2e_support.rs).
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'lotus-calendar-e2e-')));
  const token = randomBytes(32).toString('hex');
  writeFileSync(join(root, '.lotus-e2e-run'), token, { mode: 0o600 });
  const dataDir = join(root, 'app-data');
  mkdirSync(dataDir, { mode: 0o700 });
  const configPath = join(root, 'config.yaml');
  copyFileSync(fixtureConfig, configPath);
  return { root, dataDir, configPath, token };
}

function forceCleanup(): void {
  for (const child of children) killGroup(child, 'SIGKILL');
  if (runRoot) rmSync(runRoot, { recursive: true, force: true });
}

async function cleanup(): Promise<void> {
  for (const child of children.reverse()) await stopGroup(child);
  children.length = 0;
  await fakeGoogle?.close();
  fakeGoogle = undefined;
  if (runRoot) rmSync(runRoot, { recursive: true, force: true });
  runRoot = undefined;
}

export const config: Options.Testrunner = {
  runner: 'local',
  specs: [
    './tests/e2e/smoke.e2e.ts',
    './tests/e2e/calendar-editing.e2e.ts',
    './tests/e2e/drive-invoices.e2e.ts',
  ],
  maxInstances: 1,
  hostname: '127.0.0.1',
  port: 4445,
  path: '/',
  capabilities: [{ browserName: 'wry' }],
  logLevel: 'warn',
  bail: 0,
  waitforTimeout: 10000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 3,
  services: [],
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    timeout: 60000,
  },

  onPrepare: async () => {
    await assertPortAvailable(1420);
    await assertPortAvailable(4445);
    // Safety net for Ctrl-C: detached groups do not receive the terminal's SIGINT.
    process.once('exit', forceCleanup);
    try {
      const run = createRunRoot();
      runRoot = run.root;
      process.env.LOTUS_E2E_RUN_ROOT = run.root;
      process.env.LOTUS_E2E_CONFIG_PATH = run.configPath;

      fakeGoogle = await startFakeGoogleCalendar(fixtureCalendar);
      process.env.LOTUS_E2E_FAKE_CONTROL_URL = fakeGoogle.controlUrl;

      const vitePreview = spawnGroup(
        join(__dirname, 'node_modules', '.bin', 'vite'),
        ['preview', '--outDir', e2eDist, '--host', '127.0.0.1', '--port', '1420', '--strictPort'],
        { ...process.env, NO_COLOR: '1' }
      );
      await waitForOutput(vitePreview, /http:\/\/127\.0\.0\.1:1420\//, 'Vite preview', 15_000);

      const app = spawnGroup(
        appBinary,
        [
          '--config',
          run.configPath,
          '--e2e-data-dir',
          run.dataDir,
          '--e2e-run-marker-token',
          run.token,
        ],
        webdriverAppEnvironment(process.env, run.root, fakeGoogle.calendarBaseUrl)
      );
      await waitForOutput(app, /LOTUS_E2E_WEBDRIVER_READY/, 'Tauri application', 30_000);
    } catch (error) {
      await cleanup();
      throw error;
    }
  },

  onComplete: async () => {
    await cleanup();
  },
};
