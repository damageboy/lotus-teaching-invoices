use crate::app_storage::{AppStorage, StorageWriteOutcome};
use crate::calendar_store::{CalendarStore, StoredCalendarEvent};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use tauri::Manager;
use url::Url;

const DATA_DIR_ARG: &str = "--e2e-data-dir";
const RUN_MARKER_TOKEN_ARG: &str = "--e2e-run-marker-token";
const RUN_MARKER_FILE: &str = ".lotus-e2e-run";
pub(crate) const WEBDRIVER_READY_MARKER: &str = "LOTUS_E2E_WEBDRIVER_READY http://127.0.0.1:4445";
pub(crate) const RUN_ROOT_ENV: &str = "LOTUS_E2E_RUN_ROOT";
pub(crate) const CALENDAR_API_BASE_ENV: &str = "LOTUS_E2E_CALENDAR_API_BASE";
pub(crate) const DRIVE_API_BASE_ENV: &str = "LOTUS_E2E_DRIVE_API_BASE";
pub(crate) const DRIVE_UPLOAD_BASE_ENV: &str = "LOTUS_E2E_DRIVE_UPLOAD_BASE";
pub(crate) const GMAIL_API_BASE_ENV: &str = "LOTUS_E2E_GMAIL_API_BASE";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IsolatedStoragePaths {
    pub calendar_cache: PathBuf,
    pub auth_record: PathBuf,
    pub drive_config_pointer: PathBuf,
    pub prompt_preference: PathBuf,
    pub pending_edit_journal: PathBuf,
}

pub(crate) fn isolated_storage_paths(storage: &AppStorage) -> IsolatedStoragePaths {
    IsolatedStoragePaths {
        calendar_cache: storage.calendar_cache_path(),
        auth_record: storage.auth_tokens_path(),
        drive_config_pointer: storage.drive_config_pointer_path(),
        prompt_preference: storage.prompt_preference_path(),
        pending_edit_journal: storage.root().join("calendar-edit-operations.sqlite"),
    }
}

/// Returns the value following `name`; the flag must appear exactly once.
fn single_arg<'a>(args: &'a [OsString], name: &str) -> Result<&'a OsString, String> {
    let mut values = args
        .windows(2)
        .filter(|pair| pair[0] == name)
        .map(|pair| &pair[1]);
    let value = values.next().ok_or(format!("{name} is required"))?;
    if values.next().is_some() {
        return Err(format!("{name} may be supplied only once"));
    }
    Ok(value)
}

/// The data dir must be the existing `app-data` child of the run root.
fn resolve_isolated_data_root(
    args: &[OsString],
    run_root: &Path,
) -> Result<PathBuf, String> {
    let selected = PathBuf::from(single_arg(args, DATA_DIR_ARG)?);
    if selected != run_root.join("app-data") || !selected.is_dir() {
        return Err("The E2E data directory must be the existing app-data child".to_string());
    }
    Ok(selected)
}

pub(crate) fn validate_calendar_api_base(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw).map_err(|_| "Invalid E2E Calendar API base URL".to_string())?;
    let accepted = parsed.scheme() == "http"
        && parsed.host_str() == Some("127.0.0.1")
        && parsed.port().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.path() == "/calendar/v3"
        && parsed.query().is_none()
        && parsed.fragment().is_none();
    if !accepted {
        return Err(
            "E2E Calendar API base must be loopback HTTP at /calendar/v3 without credentials"
                .to_string(),
        );
    }
    Ok(parsed)
}

fn validate_drive_base(raw: &str, expected_path: &str, label: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw).map_err(|_| format!("Invalid E2E {label} base URL"))?;
    let is_loopback = match parsed.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    };
    let accepted = parsed.scheme() == "http"
        && is_loopback
        && parsed.port().is_some()
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.path() == expected_path
        && parsed.query().is_none()
        && parsed.fragment().is_none();
    if !accepted {
        return Err(format!(
            "E2E {label} base must be loopback HTTP at {expected_path} without credentials"
        ));
    }
    Ok(parsed)
}

pub(crate) fn validate_drive_api_base(raw: &str) -> Result<Url, String> {
    validate_drive_base(raw, "/drive/v3", "Drive API")
}

pub(crate) fn validate_drive_upload_base(raw: &str) -> Result<Url, String> {
    validate_drive_base(raw, "/upload/drive/v3", "Drive upload")
}

/// The run root must hold a marker file whose content matches the token on our command line,
/// so the webdriver binary only ever touches a directory the harness created for this run.
fn validate_run_marker(args: &[OsString], run_root: &Path) -> Result<(), String> {
    let expected = single_arg(args, RUN_MARKER_TOKEN_ARG)?;
    let installed = std::fs::read_to_string(run_root.join(RUN_MARKER_FILE))
        .map_err(|_| "The E2E run marker must be readable".to_string())?;
    if expected.to_str() != Some(installed.as_str()) {
        return Err("The E2E run marker does not match this process".to_string());
    }
    Ok(())
}

pub(crate) struct E2eRuntime {
    data_root: PathBuf,
    config_path: PathBuf,
    drive_api_base: Url,
    drive_upload_base: Url,
    gmail_api_base: Url,
}

impl E2eRuntime {
    #[cfg(test)]
    pub(crate) fn resolve(
        args: &[OsString],
        run_root: Option<&Path>,
        calendar_api_base: Option<&str>,
        config_path: Option<&Path>,
    ) -> Result<Self, String> {
        Self::resolve_with_drive_bases(
            args,
            run_root,
            calendar_api_base,
            Some("http://127.0.0.1:43128/drive/v3"),
            Some("http://127.0.0.1:43128/upload/drive/v3"),
            Some("http://127.0.0.1:43128/gmail/v1"),
            config_path,
        )
    }

    pub(crate) fn resolve_with_drive_bases(
        args: &[OsString],
        run_root: Option<&Path>,
        calendar_api_base: Option<&str>,
        drive_api_base: Option<&str>,
        drive_upload_base: Option<&str>,
        gmail_api_base: Option<&str>,
        config_path: Option<&Path>,
    ) -> Result<Self, String> {
        let run_root = run_root.ok_or("LOTUS_E2E_RUN_ROOT is required")?;
        let data_root = resolve_isolated_data_root(args, run_root)?;
        let config_path = config_path.ok_or("An isolated --config path is required")?;
        if config_path != run_root.join("config.yaml") || !config_path.is_file() {
            return Err("The E2E config path must be the existing config.yaml child".to_string());
        }
        validate_run_marker(args, run_root)?;
        validate_calendar_api_base(
            calendar_api_base.ok_or("LOTUS_E2E_CALENDAR_API_BASE is required")?,
        )?;
        let drive_api_base =
            validate_drive_api_base(drive_api_base.ok_or("LOTUS_E2E_DRIVE_API_BASE is required")?)?;
        let drive_upload_base = validate_drive_upload_base(
            drive_upload_base.ok_or("LOTUS_E2E_DRIVE_UPLOAD_BASE is required")?,
        )?;
        let gmail_api_base = crate::gmail_api::validate_webdriver_gmail_base(gmail_api_base)?;
        Ok(Self {
            data_root,
            config_path: config_path.to_path_buf(),
            drive_api_base,
            drive_upload_base,
            gmail_api_base,
        })
    }

    pub(crate) fn from_process(config_path: Option<&Path>) -> Result<Self, String> {
        let args: Vec<OsString> = std::env::args_os().collect();
        let run_root = std::env::var_os(RUN_ROOT_ENV)
            .ok_or("LOTUS_E2E_RUN_ROOT is required")
            .map(PathBuf::from)?;
        let calendar_api_base = std::env::var(CALENDAR_API_BASE_ENV)
            .map_err(|_| "LOTUS_E2E_CALENDAR_API_BASE is required")?;
        let drive_api_base = std::env::var(DRIVE_API_BASE_ENV)
            .map_err(|_| "LOTUS_E2E_DRIVE_API_BASE is required")?;
        let drive_upload_base = std::env::var(DRIVE_UPLOAD_BASE_ENV)
            .map_err(|_| "LOTUS_E2E_DRIVE_UPLOAD_BASE is required")?;
        let gmail_api_base = std::env::var(GMAIL_API_BASE_ENV)
            .map_err(|_| "LOTUS_E2E_GMAIL_API_BASE is required")?;
        Self::resolve_with_drive_bases(
            &args,
            Some(&run_root),
            Some(&calendar_api_base),
            Some(&drive_api_base),
            Some(&drive_upload_base),
            Some(&gmail_api_base),
            config_path,
        )
    }

    pub(crate) fn data_root(&self) -> &Path {
        &self.data_root
    }

    pub(crate) fn config_path(&self) -> &Path {
        &self.config_path
    }

    pub(crate) fn drive_api_base(&self) -> &Url {
        &self.drive_api_base
    }

    pub(crate) fn drive_upload_base(&self) -> &Url {
        &self.drive_upload_base
    }

    pub(crate) fn gmail_api_base(&self) -> &Url {
        &self.gmail_api_base
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct E2eAuthorizationSeed {
    access_token: String,
    refresh_token: String,
    expires_at: i64,
    authorization_version: i64,
    granted_scopes: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct E2eEventSeed {
    event_id: String,
    recurring_event_id: Option<String>,
    original_start_time: Option<String>,
    etag: Option<String>,
    summary: String,
    description: String,
    start: String,
    end: String,
    updated: Option<String>,
    status: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct E2eSeedRequest {
    config_yaml: String,
    calendar_id: String,
    #[serde(default)]
    drive_config_pointer_raw: Option<String>,
    authorization: E2eAuthorizationSeed,
    events: Vec<E2eEventSeed>,
    sync_token: String,
    synced_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct E2eRuntimeStatus {
    pub data_root: PathBuf,
    pub config_path: PathBuf,
    pub auth_record_present: bool,
    pub cached_event_count: usize,
    pub sync_state_present: bool,
    pub write_capable: bool,
    pub drive_config_pointer_status: String,
    pub drive_config_pointer_file_id: Option<String>,
    pub pending_edit_journal_path: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct E2eDriveConfigPointer {
    version: u64,
    config_file_id: String,
}

fn drive_config_pointer_status(storage: &AppStorage) -> Result<(String, Option<String>), String> {
    let Some(raw) = storage
        .read_drive_config_pointer()
        .map_err(|error| error.to_string())?
    else {
        return Ok(("absent".to_string(), None));
    };
    let parsed = serde_json::from_str::<E2eDriveConfigPointer>(&raw);
    match parsed {
        Ok(pointer) if pointer.version == 1 && !pointer.config_file_id.trim().is_empty() => {
            Ok(("valid".to_string(), Some(pointer.config_file_id)))
        }
        _ => Ok(("invalid".to_string(), None)),
    }
}

fn validate_nonempty(value: &str, label: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        Err(format!("E2E seed {label} must not be empty"))
    } else {
        Ok(())
    }
}

pub(crate) fn runtime_status(
    runtime: &E2eRuntime,
    storage: &AppStorage,
    store: &CalendarStore,
    calendar_id: &str,
) -> Result<E2eRuntimeStatus, String> {
    let auth_raw = storage
        .read_auth_tokens()
        .map_err(|error| error.to_string())?;
    let auth: Option<serde_json::Value> = auth_raw
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok());
    let write_capable = auth
        .as_ref()
        .and_then(|record| record.get("granted_scopes"))
        .and_then(serde_json::Value::as_array)
        .is_some_and(|scopes| {
            scopes.iter().any(|scope| {
                scope.as_str() == Some("https://www.googleapis.com/auth/calendar.events")
            })
        });
    let paths = isolated_storage_paths(storage);
    let (drive_config_pointer_status, drive_config_pointer_file_id) =
        drive_config_pointer_status(storage)?;
    Ok(E2eRuntimeStatus {
        data_root: runtime.data_root.clone(),
        config_path: runtime.config_path.clone(),
        auth_record_present: auth_raw.is_some(),
        cached_event_count: store
            .list_events(calendar_id)
            .map_err(|error| error.to_string())?
            .len(),
        sync_state_present: store
            .sync_state(calendar_id)
            .map_err(|error| error.to_string())?
            .is_some(),
        write_capable,
        drive_config_pointer_status,
        drive_config_pointer_file_id,
        pending_edit_journal_path: paths.pending_edit_journal,
    })
}

pub(crate) fn seed_runtime(
    runtime: &E2eRuntime,
    storage: &AppStorage,
    store: &CalendarStore,
    seed: E2eSeedRequest,
) -> Result<E2eRuntimeStatus, String> {
    validate_nonempty(&seed.config_yaml, "config YAML")?;
    validate_nonempty(&seed.calendar_id, "calendar ID")?;
    validate_nonempty(&seed.authorization.access_token, "access token")?;
    validate_nonempty(&seed.authorization.refresh_token, "refresh token")?;
    validate_nonempty(&seed.sync_token, "sync token")?;
    validate_nonempty(&seed.synced_at, "sync timestamp")?;
    if seed.authorization.expires_at <= 0 || seed.authorization.authorization_version <= 0 {
        return Err("E2E seed authorization metadata must be positive".to_string());
    }
    let mut scopes = HashSet::new();
    for scope in &seed.authorization.granted_scopes {
        validate_nonempty(scope, "granted scope")?;
        if !scopes.insert(scope) {
            return Err("E2E seed granted scopes must be unique".to_string());
        }
    }
    let mut event_ids = HashSet::new();
    for event in &seed.events {
        validate_nonempty(&event.event_id, "event ID")?;
        validate_nonempty(&event.start, "event start")?;
        validate_nonempty(&event.end, "event end")?;
        validate_nonempty(&event.status, "event status")?;
        if !event_ids.insert(event.event_id.as_str()) {
            return Err("E2E seed event IDs must be unique".to_string());
        }
    }

    std::fs::write(runtime.config_path(), seed.config_yaml.as_bytes())
        .map_err(|error| error.to_string())?;
    match seed.drive_config_pointer_raw {
        Some(raw) => {
            let expected = storage
                .read_drive_config_pointer()
                .map_err(|error| error.to_string())?;
            match storage
                .compare_and_write_drive_config_pointer(&raw, expected.as_deref())
                .map_err(|error| error.to_string())?
            {
                StorageWriteOutcome::Durable => {}
                StorageWriteOutcome::Conflict => {
                    return Err(
                        "E2E Drive config pointer seed conflicted with another writer".to_string(),
                    )
                }
            }
        }
        None => {
            let path = storage.drive_config_pointer_path();
            match std::fs::symlink_metadata(&path) {
                Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                    std::fs::remove_file(path).map_err(|error| error.to_string())?;
                }
                Ok(_) => return Err("The E2E Drive config pointer path is invalid".to_string()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
        }
    }
    let auth_raw = serde_json::to_string_pretty(&serde_json::json!({
        "access_token": seed.authorization.access_token,
        "refresh_token": seed.authorization.refresh_token,
        "expires_at": seed.authorization.expires_at,
        "authorization_version": seed.authorization.authorization_version,
        "granted_scopes": seed.authorization.granted_scopes,
    }))
    .map_err(|error| error.to_string())?;
    let expected = storage
        .read_auth_tokens()
        .map_err(|error| error.to_string())?;
    match storage
        .compare_and_write_auth_tokens(&auth_raw, expected.as_deref())
        .map_err(|error| error.to_string())?
    {
        StorageWriteOutcome::Durable => {}
        StorageWriteOutcome::Conflict => {
            return Err("E2E authorization seed conflicted with another writer".to_string())
        }
    }

    store
        .clear_calendar(&seed.calendar_id)
        .map_err(|error| error.to_string())?;
    let events: Vec<StoredCalendarEvent> = seed
        .events
        .into_iter()
        .map(|event| StoredCalendarEvent {
            calendar_id: seed.calendar_id.clone(),
            event_id: event.event_id,
            recurring_event_id: event.recurring_event_id,
            original_start_time: event.original_start_time,
            etag: event.etag,
            summary: event.summary,
            description: event.description,
            start_ts: event.start,
            end_ts: event.end,
            updated_ts: event.updated,
            status: event.status,
        })
        .collect();
    store
        .replace_calendar(
            &seed.calendar_id,
            &events,
            &seed.sync_token,
            &seed.synced_at,
        )
        .map_err(|error| error.to_string())?;
    runtime_status(runtime, storage, store, &seed.calendar_id)
}

fn open_store(storage: &AppStorage) -> Result<CalendarStore, String> {
    CalendarStore::open(storage.calendar_cache_path()).map_err(|error| error.to_string())
}

fn read_cached_pdf_bytes(cache_root: &Path, filename: &str) -> Result<Vec<u8>, String> {
    crate::temp_pdfs::validate_pdf_filename(filename).map_err(|_| "Invalid PDF filename")?;
    let cache_directory = cache_root.join("invoice-pdfs");
    let cache_metadata = std::fs::symlink_metadata(&cache_directory)
        .map_err(|_| "The webdriver PDF cache is unavailable")?;
    if !cache_metadata.is_dir() || cache_metadata.file_type().is_symlink() {
        return Err("The webdriver PDF cache is invalid".to_string());
    }
    let canonical_cache = cache_directory
        .canonicalize()
        .map_err(|_| "The webdriver PDF cache is unavailable")?;
    let path = cache_directory.join(filename);
    let metadata =
        std::fs::symlink_metadata(&path).map_err(|_| "The webdriver PDF was not written")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("The webdriver PDF is not a regular file".to_string());
    }
    let canonical = path
        .canonicalize()
        .map_err(|_| "The webdriver PDF was not written")?;
    if canonical.parent() != Some(canonical_cache.as_path()) {
        return Err("The webdriver PDF escaped its cache".to_string());
    }
    std::fs::read(canonical).map_err(|_| "The webdriver PDF could not be read".to_string())
}

#[tauri::command]
pub(crate) fn e2e_read_cached_pdf(
    app: tauri::AppHandle,
    filename: String,
) -> Result<Vec<u8>, String> {
    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|_| "The webdriver app cache is unavailable")?;
    read_cached_pdf_bytes(&cache_root, &filename)
}

#[tauri::command]
pub(crate) fn e2e_seed_runtime(
    runtime: tauri::State<'_, E2eRuntime>,
    storage: tauri::State<'_, AppStorage>,
    seed: E2eSeedRequest,
) -> Result<E2eRuntimeStatus, String> {
    let store = open_store(&storage)?;
    seed_runtime(&runtime, &storage, &store, seed)
}

#[tauri::command]
pub(crate) fn e2e_runtime_status(
    runtime: tauri::State<'_, E2eRuntime>,
    storage: tauri::State<'_, AppStorage>,
    calendar_id: String,
) -> Result<E2eRuntimeStatus, String> {
    let store = open_store(&storage)?;
    runtime_status(&runtime, &storage, &store, &calendar_id)
}

#[tauri::command]
pub(crate) fn e2e_confirm_invoice() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::{seed_runtime, E2eAuthorizationSeed, E2eEventSeed, E2eRuntime, E2eSeedRequest};
    use crate::app_storage::AppStorage;
    use crate::calendar_store::CalendarStore;
    use std::ffi::OsString;
    use std::path::Path;

    #[test]
    fn reads_only_one_regular_cached_pdf_for_viewer_checksum_assertions() {
        let cache_root = tempfile::tempdir().unwrap();
        let pdf_root = cache_root.path().join("invoice-pdfs");
        std::fs::create_dir(&pdf_root).unwrap();
        std::fs::write(pdf_root.join("invoice.pdf"), b"%PDF-1.7 test").unwrap();

        assert_eq!(
            super::read_cached_pdf_bytes(cache_root.path(), "invoice.pdf").unwrap(),
            b"%PDF-1.7 test"
        );
        assert!(super::read_cached_pdf_bytes(cache_root.path(), "../invoice.pdf").is_err());
        assert!(super::read_cached_pdf_bytes(cache_root.path(), "missing.pdf").is_err());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(pdf_root.join("invoice.pdf"), pdf_root.join("linked.pdf"))
                .unwrap();
            assert!(super::read_cached_pdf_bytes(cache_root.path(), "linked.pdf").is_err());
        }
    }

    fn runtime_args(data_dir: &Path, marker_token: &str) -> Vec<OsString> {
        vec![
            OsString::from("app"),
            OsString::from("--e2e-data-dir"),
            data_dir.as_os_str().to_owned(),
            OsString::from("--e2e-run-marker-token"),
            OsString::from(marker_token),
        ]
    }

    const VALID_MARKER_TOKEN: &str =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn seed_writes_only_the_isolated_config_auth_cache_and_sync_state() {
        let run_root = tempfile::tempdir().unwrap();
        let data_dir = run_root.path().join("app-data");
        let config_path = run_root.path().join("config.yaml");
        std::fs::create_dir(&data_dir).unwrap();
        std::fs::write(&config_path, "old config\n").unwrap();
        std::fs::write(run_root.path().join(".lotus-e2e-run"), VALID_MARKER_TOKEN).unwrap();
        let runtime = E2eRuntime::resolve(
            &runtime_args(&data_dir, VALID_MARKER_TOKEN),
            Some(run_root.path()),
            Some("http://127.0.0.1:43127/calendar/v3"),
            Some(&config_path),
        )
        .unwrap();
        let storage = AppStorage::new(runtime.data_root().to_path_buf()).unwrap();
        let store = CalendarStore::open(storage.calendar_cache_path()).unwrap();
        let config_yaml = "calendarId: teaching@example.test\ncalendarName: Teaching Calendar\ncalendarAccessRole: owner\nstudios: {}\n";
        let seed = E2eSeedRequest {
            config_yaml: config_yaml.to_string(),
            calendar_id: "teaching@example.test".to_string(),
            drive_config_pointer_raw: Some(
                r#"{"version":1,"configFileId":"config-file-1"}"#.to_string(),
            ),
            authorization: E2eAuthorizationSeed {
                access_token: "e2e-access-token".to_string(),
                refresh_token: "e2e-refresh-token".to_string(),
                expires_at: 4_102_444_800_000,
                authorization_version: 1,
                granted_scopes: vec![
                    "https://www.googleapis.com/auth/gmail.compose".to_string(),
                    "https://www.googleapis.com/auth/calendar.readonly".to_string(),
                    "https://www.googleapis.com/auth/calendar.events".to_string(),
                ],
            },
            events: vec![E2eEventSeed {
                event_id: "lesson-1".to_string(),
                recurring_event_id: None,
                original_start_time: None,
                etag: Some("\"lesson-v1\"".to_string()),
                summary: "Test Studio / Yoga".to_string(),
                description: "8".to_string(),
                start: "2026-08-17T17:00:00+02:00".to_string(),
                end: "2026-08-17T18:00:00+02:00".to_string(),
                updated: Some("2026-08-01T10:00:00.000Z".to_string()),
                status: "confirmed".to_string(),
            }],
            sync_token: "sync-0".to_string(),
            synced_at: "2026-08-15T10:00:00.000Z".to_string(),
        };

        let status = seed_runtime(&runtime, &storage, &store, seed).unwrap();

        assert_eq!(std::fs::read_to_string(&config_path).unwrap(), config_yaml);
        let auth_raw = storage.read_auth_tokens().unwrap().unwrap();
        let auth: serde_json::Value = serde_json::from_str(&auth_raw).unwrap();
        assert_eq!(auth["authorization_version"], 1);
        assert_eq!(auth["access_token"], "e2e-access-token");
        assert_eq!(store.list_events("teaching@example.test").unwrap().len(), 1);
        assert_eq!(
            store
                .sync_state("teaching@example.test")
                .unwrap()
                .unwrap()
                .sync_token
                .as_deref(),
            Some("sync-0")
        );
        assert_eq!(status.data_root, data_dir);
        assert!(status.auth_record_present);
        assert_eq!(status.cached_event_count, 1);
        assert!(status.write_capable);
        assert_eq!(status.drive_config_pointer_status, "valid");
        assert_eq!(
            status.drive_config_pointer_file_id.as_deref(),
            Some("config-file-1")
        );
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains("e2e-access-token"));
        assert!(!serialized.contains("e2e-refresh-token"));
        assert!(!serialized.contains(config_yaml));
    }
}
