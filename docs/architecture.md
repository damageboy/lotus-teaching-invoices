# Architecture

## Runtime boundaries

The React/TypeScript frontend owns lesson parsing, rate calculations, invoice
models, PDF rendering, setup state, and desktop/mobile views. `src/App.tsx`
coordinates the hooks; `src/lib/types.ts` defines the shared data models.

Tauri Rust commands own HTTP transport for Calendar, Drive, and Gmail, SQLite
calendar storage/sync, durable local writes, temporary PDF files, and desktop
OAuth loopback handling. The Android `lotus-mobile` plugin uses Google Identity
Services `AuthorizationClient` and opens PDFs through Android intents/FileProvider.
The frontend selects platform-specific OAuth code through the Vite build.

```text
src/components/        desktop/mobile screens and setup dialogs
src/hooks/             config, authorization, calendar, and Drive controllers
src/lib/calendar/      event parsing and edit formats
src/lib/config/        YAML validation and defaults
src/lib/drive/         config repository, folders, catalog, invoice transactions
src/lib/invoice/       grouping, rates, numbering, source fingerprints
src/lib/pdf/           React PDF document and rendering
src-tauri/src/         native commands, storage, API clients, calendar sync
src-tauri/plugins/lotus-mobile/  Android authorization and PDF opening
scripts/               Android launch/build and OAuth artifact checks
tests/                 unit, integration, and isolated app E2E tests
```

## Models and ownership

`CalendarEvent` retains Calendar/event IDs, recurrence identity, original start
time, ETag, summary, description, and timestamps. `ParsedClass` carries lesson
values plus that source identity. Calendar summaries use `Studio / Class Type`;
studio keys match the parsed studio name. Descriptions provide a student count
or a supported EUR rate override. Unknown studios and missing/ambiguous counts
remain visible as warnings; they require configuration or correction.

`AppConfig` owns teacher details, the selected Calendar, studio rates/settings,
and yearly invoice allocation counters. `Invoice` holds its studio, period,
issue date, line items, totals, and an optional finalized `N/YYYY` number.
`DriveConfigSnapshot` couples validated config with Drive file identity/ETag.
`DriveStoreSnapshot` adds the validated root and scanned invoice catalog.

Google Calendar owns source events. Drive owns business configuration and final
PDFs. Local SQLite rows and rendered previews are derived data. A local pointer
selects a cloud config file; it does not replace the cloud configuration.

## Cloud files

Each selected Drive root has this shape:

```text
<invoice root>/
  lotus-invoices-config.yaml
  Final/
    8-2026-yogibar-2026-01.pdf
```

The visible configuration file has MIME type `application/yaml`, standard Drive
property `lotusConfigSchema=1`, and exactly one parent: the invoice root. Root and
file identity use Drive IDs, including Shared Drive IDs when applicable. `Final`
is exactly one direct child folder. There is no separate cloud root-pointer file.

The YAML fields are:

| Field                   | Contents                                                             |
| ----------------------- | -------------------------------------------------------------------- |
| `teacher`               | `name`, `address`, `taxNumber`, `bankDetails`                        |
| `teacher.bankDetails`   | `accountOwner`, `iban`, `bic`                                        |
| `calendarId`            | Selected Google Calendar ID                                          |
| `calendarName`          | Calendar display name                                                |
| `calendarAccessRole`    | Last observed `owner`, `writer`, `reader`, or `freeBusyReader` role  |
| `studios`               | Map keyed by calendar studio name                                    |
| `studios.<name>`        | `fullName`, `address`, `invoiceEmail`, `rateTiers`, optional `color` |
| `rateTiers[]`           | `minStudents`, `maxStudents` (last tier: `null`), positive `rate`    |
| `invoiceSequenceByYear` | Four-digit year → greatest allocated non-negative safe integer       |
| `pendingInvoices`       | Optional map from `studioSlug:YYYY-MM` to PDF creation reservations  |

Tiers cover consecutive student counts starting at one, without gaps/overlaps;
the last tier is unbounded. YAML parsing accepts legacy `calendarUrl` only to
extract a Calendar ID; serialization uses the current fields above.

Canonical final filenames encode invoice number, studio slug, and month:
`<N>-<invoiceYear>-<studioSlug>-<periodYear>-<periodMonth>.pdf`.
Managed PDFs have MIME type `application/pdf` and these standard Drive
`properties`, shared by desktop and Android clients:

| Property             | Meaning                           |
| -------------------- | --------------------------------- |
| `lotusSchema`        | `1`                               |
| `lotusCalendarHash`  | Calendar ID and class-source hash |
| `lotusStudioSlug`    | Canonical studio slug             |
| `lotusMonth`         | `YYYY-MM`                         |
| `lotusInvoiceNumber` | `N/YYYY`                          |
| `lotusSourceSha256`  | Invoice source/config fingerprint |
| `lotusPdfSha256`     | Uploaded PDF bytes hash           |
| `lotusOperationId`   | Upload operation identity         |

Explicit historical imports use `lotusSchema=historical-1` plus `lotusStudioSlug`,
`lotusMonth`, `lotusInvoiceNumber`, `lotusPdfSha256`, and `lotusOperationId`.
They must omit `lotusCalendarHash` and `lotusSourceSha256`: integrity of the original
PDF is verified, but its agreement with current Calendar/settings is unknown.
They remain `historical` after scans, even when current invoice sources exist.

The catalog checks identity, metadata, hashes, duplicates, and filename conflicts.
Scans are read-only: PDFs without Lotus metadata (e.g. manually copied) are
listed as `unmanaged` and never modified or adopted.
Configuration uses ordinary storage and `properties`, never `appDataFolder` or
client-private `appProperties`.

The explicit Import action refreshes the catalog, validates the selected unmanaged
file, downloads its bytes, and conditionally patches only its properties using
`If-Match`. It preserves unrelated properties, filename, file ID, parents, bytes,
and config counters. Account/config selection is checked before the write; the
result is verified before publication. Historical PDFs can be opened/emailed with
checksum validation without old Calendar inputs; they cannot be re-finalized.
Their numbers still reserve allocation space and participate in duplicate checks.

## Writes and concurrency

Config writes use the Drive ETag (`If-Match`). A settings draft retains the
snapshot from which editing began. Saving reloads cloud state: newer invoice
counters are preserved, but changed business settings, file identity, drive, or
parent cause a conflict. The UI reloads the fresh config and reports the error;
the user repeats the edit. Validation failures retain the draft and show the error.

First-time finalization scans the catalog and allocates one above the greater of
the yearly counter and scanned PDF maximum. Before rendering, one conditional
config write advances the counter and reserves the studio/month. A reservation
stores `sequence`, `operationId`, a pre-generated Drive `fileId` and `expiresAt`
(Unix milliseconds). Allocation retries ETag conflicts up to three attempts.
Another device can finalize a different invoice, but a live reservation blocks
the same key and prevents moving the config. Settings saves preserve reservations.

After a crash, a retry can take over after five minutes. A reported failure
expires the reservation immediately if Drive is reachable. A retry checks the
reserved file directly and stops if it already exists. Otherwise it consumes a
new number and **reuses the file ID**: Drive rejects a second create with the
same ID even if the first upload arrives late. A verified upload clears only
its own reservation, leaving any number gaps intact. Re-finalization keeps the
existing number and updates the exact PDF conditionally.

Finish in-flight uploads and update all devices before using this protocol.
Older clients reject YAML containing `pendingInvoices` and cannot protect
uploads they already started. The serializer omits an empty map.

Finalization and re-finalization reject inputs whose business settings differ
from the refreshed cloud config; counters alone do not invalidate inputs.
Repeated invoice numbers across different months or studios block the catalog.

Drive mutations are queued in the frontend. Source/config snapshots and operation
context checks prevent stale work from publishing into a changed account, root,
or Calendar session. These guards supplement server ETags, not replace them.

## Local storage and availability

Production storage uses Tauri `app_data_dir()`. On macOS this is
`~/Library/Application Support/com.houmus.teaching-invoices/`; on Android it is
the app-private data directory returned by Tauri
(`Activity.dataDir`, typically `/data/user/0/com.houmus.teaching_invoices/`).

| Path relative to app data              | Category and contents                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `google-tokens.json`                   | Desktop-only durable OAuth record: access/refresh tokens, expiry, authorization version, granted scopes |
| `drive-config-pointer.json`            | Durable per-device selection: `{version: 1, configFileId: <Drive file ID>}`                             |
| `calendar-edit-prompt-preference.json` | Local dismissal preference: `dismissed_authorization_version`                                           |
| `calendar-cache.sqlite`                | Disposable Calendar events and sync state                                                               |
| `config.yaml`                          | Legacy migration input, removed after verified cloud migration                                          |

Native durable writes serialize through one in-process lock, use compare-and-write
where applicable, and replace files atomically (temp file + rename). Android keeps its access token in memory and asks the GIS provider
again in later sessions; Lotus stores no Android refresh-token record.

SQLite tables are `calendar_events` (including recurrence identity/ETag),
`calendar_sync_state` (Calendar ID, sync token, last sync/full-sync timestamps,
identity schema version). Full sync collects pages in memory and replaces the
cache atomically after receiving a final sync token. Incremental sync applies
changes atomically; an expired token or outdated identity schema triggers full
sync. One native async lock serializes sync and edit requests through cache
commit, preventing an older sync response from overwriting an acknowledged edit.

Temporary PDFs live under `app_cache_dir()/invoice-pdfs/`, on macOS
`~/Library/Caches/com.houmus.teaching-invoices/invoice-pdfs/`. Startup removes
regular cached files older than 24 hours. This is temporary opening/preview
storage, not a finalized-invoice authority or offline fallback.

Logs go to stdout, the webview log panel, and Tauri `app_log_dir()` in production
(macOS: `~/Library/Logs/com.houmus.teaching-invoices/`). Android uses `app_config_dir()/logs/` for logs and `app_cache_dir()`
(the Android cache directory) for temporary PDFs. Webdriver builds disable the
file log target.

Finalized listing, finalize/re-finalize, opening finalized PDFs, and Gmail drafts
require online verified Drive state/bytes. Cached Calendar rows can still render
lessons after a sync failure, and preview rendering uses available local models.
A fresh session still needs cloud config/readiness validation; these cached paths
do not establish a general offline-use guarantee.

See [onboarding](onboarding.md) for selection/migration and
[development](development.md) for verification commands.
