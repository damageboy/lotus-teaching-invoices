use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::State;

const AUTH_TOKENS_FILE: &str = "google-tokens.json";
const LEGACY_AUTH_TOKENS_FILE: &str = "gmail-tokens.json";
const DRIVE_CONFIG_POINTER_FILE: &str = "drive-config-pointer.json";
const PROMPT_PREFERENCE_FILE: &str = "calendar-edit-prompt-preference.json";
const CALENDAR_CACHE_FILE: &str = "calendar-cache.sqlite";
const LEGACY_CONFIG_FILE: &str = "config.yaml";

/// Serializes every read-compare-write so compare-and-swap is atomic within the app.
static WRITE_MUTEX: Mutex<()> = Mutex::new(());

fn write_lock() -> MutexGuard<'static, ()> {
    WRITE_MUTEX
        .lock()
        .unwrap_or_else(|error| error.into_inner())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum StorageWriteOutcome {
    Durable,
    Conflict,
}

/// Renames the pre-Drive `gmail-tokens.json` to `google-tokens.json`. When both exist the
/// current file wins and the legacy one is removed.
fn migrate_auth_storage(root: &Path) -> io::Result<()> {
    let current = root.join(AUTH_TOKENS_FILE);
    let legacy = root.join(LEGACY_AUTH_TOKENS_FILE);
    if !legacy.exists() {
        return Ok(());
    }
    if current.exists() {
        log::warn!("Both {AUTH_TOKENS_FILE} and {LEGACY_AUTH_TOKENS_FILE} exist; removing legacy");
        std::fs::remove_file(legacy)
    } else {
        std::fs::rename(legacy, current)
    }
}

fn read_optional(path: &Path) -> io::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(raw) => Ok(Some(raw)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Writes `raw` to a sibling temp file (owner-only on unix) and renames it over `path`.
/// Callers hold `WRITE_MUTEX`, so a fixed temp name cannot collide.
fn write_atomic(path: &Path, raw: &str) -> io::Result<()> {
    let mut temp_name = path.file_name().unwrap_or_default().to_os_string();
    temp_name.push(".tmp");
    let temp_path = path.with_file_name(temp_name);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temp_path)?;
    file.write_all(raw.as_bytes())?;
    file.sync_all()?;
    std::fs::rename(&temp_path, path)
}

fn compare_and_write(
    path: &Path,
    raw: &str,
    expected_raw: Option<&str>,
) -> io::Result<StorageWriteOutcome> {
    let _guard = write_lock();
    if read_optional(path)?.as_deref() != expected_raw {
        return Ok(StorageWriteOutcome::Conflict);
    }
    write_atomic(path, raw)?;
    Ok(StorageWriteOutcome::Durable)
}

pub struct AppStorage {
    root: PathBuf,
}

impl AppStorage {
    /// Fails only when the app-data directory cannot be created.
    pub fn new(root: PathBuf) -> io::Result<Self> {
        std::fs::create_dir_all(&root)?;
        if let Err(error) = migrate_auth_storage(&root) {
            log::warn!("Could not migrate legacy auth tokens: {error}");
        }
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn auth_tokens_path(&self) -> PathBuf {
        self.root.join(AUTH_TOKENS_FILE)
    }

    pub fn drive_config_pointer_path(&self) -> PathBuf {
        self.root.join(DRIVE_CONFIG_POINTER_FILE)
    }

    pub fn prompt_preference_path(&self) -> PathBuf {
        self.root.join(PROMPT_PREFERENCE_FILE)
    }

    pub fn calendar_cache_path(&self) -> PathBuf {
        self.root.join(CALENDAR_CACHE_FILE)
    }

    fn legacy_config_path(&self, explicit_path: Option<&str>) -> PathBuf {
        explicit_path.map_or_else(|| self.root.join(LEGACY_CONFIG_FILE), PathBuf::from)
    }

    pub fn read_auth_tokens(&self) -> io::Result<Option<String>> {
        read_optional(&self.auth_tokens_path())
    }

    pub fn compare_and_write_auth_tokens(
        &self,
        raw: &str,
        expected_raw: Option<&str>,
    ) -> io::Result<StorageWriteOutcome> {
        compare_and_write(&self.auth_tokens_path(), raw, expected_raw)
    }

    pub fn read_drive_config_pointer(&self) -> io::Result<Option<String>> {
        read_optional(&self.drive_config_pointer_path())
    }

    pub fn compare_and_write_drive_config_pointer(
        &self,
        raw: &str,
        expected_raw: Option<&str>,
    ) -> io::Result<StorageWriteOutcome> {
        compare_and_write(&self.drive_config_pointer_path(), raw, expected_raw)
    }

    pub fn read_prompt_preference(&self) -> io::Result<Option<String>> {
        read_optional(&self.prompt_preference_path())
    }

    pub fn write_prompt_preference(&self, raw: &str) -> io::Result<StorageWriteOutcome> {
        let _guard = write_lock();
        write_atomic(&self.prompt_preference_path(), raw)?;
        Ok(StorageWriteOutcome::Durable)
    }

    pub fn read_legacy_config(&self, explicit_path: Option<&str>) -> io::Result<Option<String>> {
        read_optional(&self.legacy_config_path(explicit_path))
    }

    pub fn remove_verified_legacy_config(
        &self,
        explicit_path: Option<&str>,
        expected_raw: &str,
    ) -> io::Result<StorageWriteOutcome> {
        let _guard = write_lock();
        let path = self.legacy_config_path(explicit_path);
        if read_optional(&path)?.as_deref() != Some(expected_raw) {
            return Ok(StorageWriteOutcome::Conflict);
        }
        std::fs::remove_file(&path)?;
        Ok(StorageWriteOutcome::Durable)
    }
}

#[tauri::command]
pub fn read_auth_tokens(storage: State<'_, AppStorage>) -> Result<Option<String>, String> {
    storage
        .read_auth_tokens()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn write_auth_tokens(
    storage: State<'_, AppStorage>,
    raw: String,
    expected_raw: Option<String>,
) -> Result<StorageWriteOutcome, String> {
    storage
        .compare_and_write_auth_tokens(&raw, expected_raw.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn read_drive_config_pointer(storage: State<'_, AppStorage>) -> Result<Option<String>, String> {
    storage
        .read_drive_config_pointer()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn write_drive_config_pointer(
    storage: State<'_, AppStorage>,
    raw: String,
    expected_raw: Option<String>,
) -> Result<StorageWriteOutcome, String> {
    storage
        .compare_and_write_drive_config_pointer(&raw, expected_raw.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn read_legacy_config(
    storage: State<'_, AppStorage>,
    config_path: State<'_, crate::ConfigPath>,
) -> Result<Option<String>, String> {
    storage
        .read_legacy_config(config_path.0.as_deref())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn remove_verified_legacy_config(
    storage: State<'_, AppStorage>,
    config_path: State<'_, crate::ConfigPath>,
    expected_raw: String,
) -> Result<StorageWriteOutcome, String> {
    storage
        .remove_verified_legacy_config(config_path.0.as_deref(), &expected_raw)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn read_calendar_edit_prompt_preference(
    storage: State<'_, AppStorage>,
) -> Result<Option<String>, String> {
    storage
        .read_prompt_preference()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn write_calendar_edit_prompt_preference(
    storage: State<'_, AppStorage>,
    raw: String,
) -> Result<StorageWriteOutcome, String> {
    storage
        .write_prompt_preference(&raw)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{AppStorage, StorageWriteOutcome, AUTH_TOKENS_FILE, LEGACY_AUTH_TOKENS_FILE};
    use StorageWriteOutcome::{Conflict, Durable};

    fn storage() -> (tempfile::TempDir, AppStorage) {
        let root = tempfile::tempdir().unwrap();
        let storage = AppStorage::new(root.path().to_path_buf()).unwrap();
        (root, storage)
    }

    #[test]
    fn compare_and_write_requires_the_expected_bytes() {
        let (root, storage) = storage();
        type Write = fn(&AppStorage, &str, Option<&str>) -> std::io::Result<StorageWriteOutcome>;
        type Read = fn(&AppStorage) -> std::io::Result<Option<String>>;
        let cases: [(Write, Read); 2] = [
            (
                AppStorage::compare_and_write_auth_tokens,
                AppStorage::read_auth_tokens,
            ),
            (
                AppStorage::compare_and_write_drive_config_pointer,
                AppStorage::read_drive_config_pointer,
            ),
        ];
        for (write, read) in cases {
            assert_eq!(read(&storage).unwrap(), None);
            assert_eq!(write(&storage, "{\"v\":1}\n", None).unwrap(), Durable);
            assert_eq!(write(&storage, "{\"v\":2}", None).unwrap(), Conflict);
            assert_eq!(
                write(&storage, "{\"v\":2}", Some("stale")).unwrap(),
                Conflict
            );
            assert_eq!(read(&storage).unwrap().as_deref(), Some("{\"v\":1}\n"));
            assert_eq!(
                write(&storage, "{\"v\":2}", Some("{\"v\":1}\n")).unwrap(),
                Durable
            );
            assert_eq!(read(&storage).unwrap().as_deref(), Some("{\"v\":2}"));
        }
        // Only the two destination files remain; temp files were renamed away.
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 2);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(storage.auth_tokens_path())
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn startup_migrates_legacy_tokens_and_prefers_current_when_both_exist() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join(LEGACY_AUTH_TOKENS_FILE), "legacy").unwrap();
        let storage = AppStorage::new(root.path().to_path_buf()).unwrap();
        assert_eq!(
            storage.read_auth_tokens().unwrap().as_deref(),
            Some("legacy")
        );

        std::fs::write(root.path().join(LEGACY_AUTH_TOKENS_FILE), "older").unwrap();
        std::fs::write(root.path().join(AUTH_TOKENS_FILE), "current").unwrap();
        let storage = AppStorage::new(root.path().to_path_buf()).unwrap();
        assert_eq!(
            storage.read_auth_tokens().unwrap().as_deref(),
            Some("current")
        );
        assert!(!root.path().join(LEGACY_AUTH_TOKENS_FILE).exists());
    }

    #[test]
    fn prompt_preference_round_trips() {
        let (_root, storage) = storage();
        assert_eq!(
            storage.write_prompt_preference("{\"skip\":true}").unwrap(),
            Durable
        );
        assert_eq!(
            storage.read_prompt_preference().unwrap().as_deref(),
            Some("{\"skip\":true}")
        );
    }

    #[test]
    fn verified_legacy_config_removal_requires_exact_bytes_at_default_or_explicit_path() {
        let (root, storage) = storage();
        let explicit = root.path().join("profile.yaml");
        for (path, explicit_path) in [
            (root.path().join("config.yaml"), None),
            (explicit.clone(), explicit.to_str()),
        ] {
            std::fs::write(&path, "teacher: old\n").unwrap();
            assert_eq!(
                storage
                    .read_legacy_config(explicit_path)
                    .unwrap()
                    .as_deref(),
                Some("teacher: old\n")
            );
            assert_eq!(
                storage
                    .remove_verified_legacy_config(explicit_path, "other")
                    .unwrap(),
                Conflict
            );
            assert!(path.exists());
            assert_eq!(
                storage
                    .remove_verified_legacy_config(explicit_path, "teacher: old\n")
                    .unwrap(),
                Durable
            );
            assert!(!path.exists());
        }
    }

    #[test]
    fn write_outcomes_serialize_as_typed_statuses() {
        assert_eq!(
            serde_json::to_value(Durable).unwrap(),
            serde_json::json!({ "status": "durable" })
        );
        assert_eq!(
            serde_json::to_value(Conflict).unwrap(),
            serde_json::json!({ "status": "conflict" })
        );
    }
}
