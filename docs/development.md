# Development and releases

## Setup

Install Bun and stable Rust. macOS native builds need Xcode command-line tools.
Android builds need a JDK, Android SDK/NDK, platform-tools (`adb`), and an ARM64
device or emulator. Configure `ANDROID_HOME` (or `ANDROID_SDK_ROOT` for launcher
lookup), and `NDK_HOME` for Tauri builds. CI uses `ANDROID_NDK_HOME` as its NDK
source. Follow the installed Tauri version's platform prerequisites.

```bash
bun install
bun run dev          # native macOS app
bun run dev:vite     # frontend-only; native APIs unavailable
bun run build:vite   # frontend bundle
bun run build        # native macOS bundle
```

`bun install` installs the `prek` pre-commit/commit-msg hooks. CI installs with
`bun install --frozen-lockfile --ignore-scripts`. Keep secrets and local
`config.yaml`, keystores, and generated Android signing properties untracked.
The retained CLI cannot fetch Calendar or generate invoices (`NOT_SUPPORTED`).

## Tests and verification

Use `bun run test`, not Bun's built-in test runner: this repository uses Vitest.
Choose the smallest relevant suite during iteration and the complete applicable
checks before release.

| Command                                       | Coverage                                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------------- |
| `bun run test`                                | Unit/component/hook suite; excludes Android bundle/APK integration tests          |
| `bun run test:watch`                          | Unit suite in watch mode                                                          |
| `bun run test:integration`                    | Android bundle and APK-launcher integration tests                                 |
| `bun run verify:android-apk`                  | APK-launcher integration tests only                                               |
| `bun run verify:calendar-editing`             | Calendar edit slice, both TS checks, native edit tests                            |
| `bun run verify:drive-invoices`               | Drive/config/PDF/auth slice, Android bundle gate, TS checks, native API/PDF tests |
| `bun run verify:oauth-source`                 | Tracked-source OAuth secret boundary scan                                         |
| `bun run verify:android-oauth-bundle`         | Source/artifact scanner tests plus Android frontend build inspection              |
| `bun run verify:android-oauth-artifact <apk>` | Inspect a built APK for forbidden OAuth material                                  |
| `bun run e2e`                                 | Isolated real-app E2E run                                                         |
| `bun run e2e:full`                            | Harness self-tests, production isolation check, then isolated app E2E             |
| `bun run e2e:fake-server`                     | Fake Google server self-test only                                                 |
| `bun run e2e:lifecycle-selftest`              | Lifecycle/process-cleanup harness self-test only                                  |
| `bun run e2e:assert-production`               | Production build rejects E2E injection                                            |

Direct targeted unit example: `bun run test tests/hooks/useConfig.test.tsx`.
Use the integration config for its two excluded files instead of assuming the
unit command will include them. Vitest integration is separate from app E2E.

```bash
bunx tsc --project tsconfig.app.json --noEmit
bunx tsc --project tsconfig.json --noEmit
cargo test --manifest-path src-tauri/Cargo.toml --features webdriver
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --features webdriver -- -D warnings
git diff --check
```

Report literal formatter/Clippy failures; do not hide baseline warnings with
unrecorded allowances. Pre-commit runs OAuth source scan, Prettier, both TS
checks, and the unit suite; commit-msg runs Ad-Blocker.

E2E uses the Rust `webdriver` feature, injected fixtures, isolated local data,
and a fake Google server. It builds the webdriver frontend/native app and runs
app tests through WebdriverIO. Cargo still runs each invocation and decides
freshness using ignored checkout-local `.cache/e2e/webdriver-target` and
`.cache/e2e/production-target`. The global lifecycle lock covers builds/staging;
each run copies binaries into its isolated runtime snapshot. Cleanup removes run
roots and preserves build caches. `e2e:assert-production` separately builds
and checks production isolation. Production builds must exclude `VITE_LOTUS_E2E`:
`bun run build:vite:production` clears it explicitly. Changes to harness/process
cleanup need `e2e:full`; UI changes need the app E2E suite. Test fixtures do not
prove Google consent, production OAuth, or physical Android behavior.

Live Drive checks are opt-in and create/trash disposable PDF files. The My Drive
case starts at the Drive root and moves its file to the supplied test parent.
Supply `LOTUS_DRIVE_LIVE_DESKTOP_TOKEN`, `LOTUS_DRIVE_LIVE_ANDROID_TOKEN`,
and `LOTUS_DRIVE_LIVE_PARENT_ID` in the environment, then run
`bun run verify:drive-live`. `LOTUS_DRIVE_LIVE_SHARED_PARENT_ID` enables the
Shared Drive case; otherwise that case prints a skip. Use dedicated test parents
and never place tokens in command history, docs, or committed fixtures.

## Google client setup

Enable Drive, Calendar, and Gmail APIs in one Google Cloud project. Register the
macOS Desktop OAuth client and Android clients there, then use the same Google
account on devices that must share a config. The implemented scopes are:

- `https://www.googleapis.com/auth/gmail.compose`
- `https://www.googleapis.com/auth/calendar.readonly`
- `https://www.googleapis.com/auth/drive` (Drive setup/operations)
- `https://www.googleapis.com/auth/calendar.events` (optional editing grant)

The desktop client ID is in `src/lib/gmail/constants.ts`; desktop token
exchange/refresh and its client secret are in
`src/lib/gmail/oauth-client.desktop.ts`. The loopback redirect is
`http://127.0.0.1:<available-port>`; desktop requests offline access.
Android uses the separate GIS plugin and has no embedded desktop secret or
Lotus refresh record. Do not put desktop credentials in shared constants or
Android resources. Run the source, bundle, and APK checks after auth/build edits.

Android package: `com.houmus.teaching_invoices`. Register an Android OAuth client
for every installed signing certificate's SHA-1: debug, directly distributed
release, and Play app-signing certificate when applicable. For debug:

```bash
keytool -list -v -alias androiddebugkey -keystore "$HOME/.android/debug.keystore" -storepass android -keypass android
```

For a direct release, inspect its actual keystore/alias. For Play, use the app
signing certificate shown in Play Console, not an assumed upload certificate.
Keep consent/verification and production readiness evidence with the release
record; repository tests do not establish external approval.

## Android builds

```bash
bun run android:debug:device
bun run android:debug:emulator
bun run android:release:device
bun run android:release:emulator
```

These build an aarch64 APK, install, and launch it. Pass `-- --device <adb-serial>`
or `-- --avd <name>` when selection is ambiguous. Boot polling tolerates
transient `adb` failures. `bash scripts/android-apk.sh --help` lists all options.
APKs appear under `src-tauri/gen/android/app/build/outputs/apk/`.
An unsigned local release can be signed by the launcher with
`ANDROID_DEBUG_KEYSTORE` (default `~/.android/debug.keystore`); use production
signing for distributed releases.

## Build and release workflows

`.github/workflows/build-macos.yml` runs on `master`, `v*` tags, and manual
dispatch. It builds `universal-apple-darwin`, uploads `.app`/`.dmg`, and on tags
publishes a prerelease with signed `.app.tar.gz`, `.sig`, and updater `latest.json`.
Set `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets.
The updater endpoint/public key is configured in `src-tauri/tauri.conf.json`.

`build-android-debug.yml` runs on `master`/manual dispatch and uploads ARM64 debug
APKs. `build-android-release.yml` runs on `v*` tags/manual dispatch, builds/signs
ARM64 release APKs, verifies certificates and the OAuth artifact scan, records
SHA-256, and publishes tagged APKs as GitHub prereleases. It requires
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_BASE64`, and `ANDROID_KEY_PASSWORD` secrets and
writes temporary `src-tauri/gen/android/keystore.properties`.
Tag builds normalize the tag into `tauri.conf.json`'s app version.

Before publishing, run unit/integration/TS/native checks, applicable E2E, and
`bun run e2e:assert-production`;
inspect Android artifacts and verify migration, actual Google authorization,
finalize/re-finalize/open/Gmail draft, and cross-device refresh against dedicated
test roots. Record candidate commit, version, commands/results, signing identity,
and external evidence. Workflow artifact creation alone does not verify these
product flows.

Source-backed contracts: [architecture](architecture.md),
[onboarding](onboarding.md). Official setup references:
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/),
[desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app),
[Android authorization](https://developer.android.com/identity/authorization).
