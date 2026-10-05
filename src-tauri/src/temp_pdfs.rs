use serde::Serialize;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

const CACHE_DIRECTORY: &str = "invoice-pdfs";
const MAX_CACHE_AGE: Duration = Duration::from_secs(24 * 60 * 60);
static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum OpenPdfResult {
    Opened,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TempPdfCommandError {
    message: String,
}

impl TempPdfCommandError {
    fn new(message: &str) -> Self {
        Self {
            message: message.to_string(),
        }
    }
}

/// Accepts only a plain `name.pdf` basename so writes stay inside the cache directory.
pub(crate) fn validate_pdf_filename(filename: &str) -> io::Result<()> {
    let safe = filename.len() > ".pdf".len()
        && filename.ends_with(".pdf")
        && !filename.contains("..")
        && !filename.contains(['/', '\\', ':']);
    if safe {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "PDF filename must be a safe .pdf basename",
        ))
    }
}

/// Writes the PDF via temp file + rename into `<cache_root>/invoice-pdfs/` and returns its path.
fn write_pdf(cache_root: &Path, filename: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    validate_pdf_filename(filename)?;
    let directory = cache_root.join(CACHE_DIRECTORY);
    std::fs::create_dir_all(&directory)?;
    let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
    let temp_path = directory.join(format!(".{filename}.{id}.tmp"));
    let path = directory.join(filename);
    std::fs::write(&temp_path, bytes)?;
    std::fs::rename(&temp_path, &path).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp_path);
    })?;
    Ok(path)
}

/// Best-effort removal of cached files older than a day.
fn cleanup_expired(cache_root: &Path, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(cache_root.join(CACHE_DIRECTORY)) else {
        return;
    };
    for entry in entries.flatten() {
        let expired = entry
            .metadata()
            .ok()
            .filter(|metadata| metadata.is_file())
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > MAX_CACHE_AGE);
        if expired {
            if let Err(error) = std::fs::remove_file(entry.path()) {
                log::warn!("Could not remove expired PDF preview: {error}");
            }
        }
    }
}

pub(crate) fn cleanup_on_startup(app: &AppHandle) {
    match app.path().app_cache_dir() {
        Ok(cache_root) => cleanup_expired(&cache_root, SystemTime::now()),
        Err(error) => log::warn!("PDF preview cache unavailable: {error}"),
    }
}

fn open_pdf(app: &AppHandle, path: &Path) -> io::Result<()> {
    if cfg!(feature = "webdriver") {
        return Ok(());
    }
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_lotus_mobile::LotusMobileExt;
        app.lotus_mobile()
            .open_pdf(path)
            .map_err(|_| io::Error::other("No PDF viewer is available"))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        let status = std::process::Command::new("/usr/bin/open")
            .arg(path)
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(io::Error::other("The PDF viewer exited unsuccessfully"))
        }
    }
}

#[tauri::command]
pub(crate) fn write_and_open_temp_pdf(
    app: AppHandle,
    filename: String,
    pdf_bytes: Vec<u8>,
) -> Result<OpenPdfResult, TempPdfCommandError> {
    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|_| TempPdfCommandError::new("The application cache is unavailable."))?;
    let path = write_pdf(&cache_root, &filename, &pdf_bytes)
        .map_err(|_| TempPdfCommandError::new("The PDF preview could not be prepared safely."))?;
    open_pdf(&app, &path).map_err(|_| {
        TempPdfCommandError::new("The PDF was prepared, but no PDF viewer could open it.")
    })?;
    Ok(OpenPdfResult::Opened)
}

#[cfg(test)]
mod tests {
    use super::{cleanup_expired, validate_pdf_filename, write_pdf};
    use std::fs::FileTimes;
    use std::time::{Duration, SystemTime};

    #[test]
    fn accepts_only_a_single_pdf_basename() {
        assert!(validate_pdf_filename("studio-a-2026-08.pdf").is_ok());
        for rejected in [
            "",
            ".pdf",
            "../a.pdf",
            "a..pdf",
            "dir/a.pdf",
            r"dir\a.pdf",
            "C:a.pdf",
            "a.PDF",
            "a.pdf.exe",
        ] {
            assert!(
                validate_pdf_filename(rejected).is_err(),
                "accepted {rejected:?}"
            );
        }
    }

    #[test]
    fn write_replaces_the_cached_pdf_without_leaving_temp_files() {
        let cache_root = tempfile::tempdir().unwrap();
        write_pdf(cache_root.path(), "invoice.pdf", b"old").unwrap();
        let path = write_pdf(cache_root.path(), "invoice.pdf", b"%PDF-new").unwrap();

        assert_eq!(path, cache_root.path().join("invoice-pdfs/invoice.pdf"));
        assert_eq!(std::fs::read(&path).unwrap(), b"%PDF-new");
        assert_eq!(
            std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1
        );
        assert!(write_pdf(cache_root.path(), "../escape.pdf", b"x").is_err());
    }

    #[test]
    fn cleanup_removes_only_files_older_than_a_day() {
        let cache_root = tempfile::tempdir().unwrap();
        let old = write_pdf(cache_root.path(), "old.pdf", b"x").unwrap();
        let fresh = write_pdf(cache_root.path(), "fresh.pdf", b"x").unwrap();
        let now = SystemTime::now();
        std::fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_times(FileTimes::new().set_modified(now - Duration::from_secs(25 * 60 * 60)))
            .unwrap();

        cleanup_expired(cache_root.path(), now);
        cleanup_expired(&cache_root.path().join("missing"), now);

        assert!(!old.exists());
        assert!(fresh.exists());
    }
}
