use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use std::{collections::HashSet, error::Error as StdError, fmt, path::PathBuf, sync::Mutex};

pub const EVENT_IDENTITY_SCHEMA_VERSION: i64 = 1;

/// Database paths whose schema has already been migrated in this process.
static MIGRATED_PATHS: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

// The app uses one Calendar cache. Hold this async lock across each sync/edit's
// remote requests and cache commit so delayed responses cannot revert an edit.
static OPERATIONS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) async fn lock_calendar_operations() -> tokio::sync::MutexGuard<'static, ()> {
    OPERATIONS.lock().await
}

const EVENT_COLUMNS: &str = "calendar_id, event_id, recurring_event_id, original_start_time, etag,
    summary, description, start_ts, end_ts, updated_ts, status";

// Offsets differ between events, so order by the UTC instant, not the raw string.
const EVENT_ORDER: &str = "ORDER BY julianday(start_ts) ASC, event_id ASC";

#[derive(Debug)]
pub enum CalendarStoreError {
    Database(Box<rusqlite::Error>),
    SyncStateChanged { calendar_id: String },
}

impl fmt::Display for CalendarStoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(error) => error.fmt(formatter),
            Self::SyncStateChanged { calendar_id } => {
                write!(formatter, "calendar sync state changed for {calendar_id}")
            }
        }
    }
}

impl StdError for CalendarStoreError {
    fn source(&self) -> Option<&(dyn StdError + 'static)> {
        match self {
            Self::Database(error) => Some(error.as_ref()),
            Self::SyncStateChanged { .. } => None,
        }
    }
}

impl From<rusqlite::Error> for CalendarStoreError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(Box::new(error))
    }
}

pub type CalendarStoreResult<T> = Result<T, CalendarStoreError>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredCalendarEvent {
    pub calendar_id: String,
    pub event_id: String,
    pub recurring_event_id: Option<String>,
    pub original_start_time: Option<String>,
    pub etag: Option<String>,
    pub summary: String,
    pub description: String,
    pub start_ts: String,
    pub end_ts: String,
    pub updated_ts: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IncrementalEventChange {
    Upsert(Box<StoredCalendarEvent>),
    Delete(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CalendarStoreSyncStats {
    pub upserted: usize,
    pub deleted: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarSyncState {
    pub calendar_id: String,
    pub sync_token: Option<String>,
    pub last_synced_at: String,
    pub last_full_sync_at: Option<String>,
    pub identity_schema_version: i64,
}

fn upsert(conn: &Connection, event: &StoredCalendarEvent) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO calendar_events ({EVENT_COLUMNS})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(calendar_id, event_id) DO UPDATE SET
               recurring_event_id = excluded.recurring_event_id,
               original_start_time = excluded.original_start_time,
               etag = excluded.etag,
               summary = excluded.summary,
               description = excluded.description,
               start_ts = excluded.start_ts,
               end_ts = excluded.end_ts,
               updated_ts = excluded.updated_ts,
               status = excluded.status"
        ),
        params![
            event.calendar_id,
            event.event_id,
            event.recurring_event_id,
            event.original_start_time,
            event.etag,
            event.summary,
            event.description,
            event.start_ts,
            event.end_ts,
            event.updated_ts,
            event.status
        ],
    )?;
    Ok(())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for name in names {
        if name? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS calendar_sync_state (
          calendar_id TEXT PRIMARY KEY NOT NULL,
          sync_token TEXT,
          last_synced_at TEXT NOT NULL,
          last_full_sync_at TEXT
        );

        CREATE TABLE IF NOT EXISTS calendar_events (
          calendar_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          summary TEXT NOT NULL,
          description TEXT NOT NULL,
          start_ts TEXT NOT NULL,
          end_ts TEXT NOT NULL,
          updated_ts TEXT,
          status TEXT NOT NULL,
          PRIMARY KEY (calendar_id, event_id)
        );

        DROP TABLE IF EXISTS calendar_events_staging;
        DROP TABLE IF EXISTS calendar_full_sync_stages;
        ",
    )?;
    for column in ["recurring_event_id", "original_start_time", "etag"] {
        if !column_exists(&tx, "calendar_events", column)? {
            tx.execute(
                &format!("ALTER TABLE calendar_events ADD COLUMN {column} TEXT"),
                [],
            )?;
        }
    }
    if !column_exists(&tx, "calendar_sync_state", "identity_schema_version")? {
        tx.execute(
            "ALTER TABLE calendar_sync_state
             ADD COLUMN identity_schema_version INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    tx.commit()
}

pub struct CalendarStore {
    path: PathBuf,
}

impl CalendarStore {
    /// Opens the store, migrating the schema the first time a path is seen in this process.
    pub fn open(path: PathBuf) -> rusqlite::Result<Self> {
        let mut migrated = MIGRATED_PATHS
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let migrated = migrated.get_or_insert_with(HashSet::new);
        if !migrated.contains(&path) {
            migrate(&mut Connection::open(&path)?)?;
            migrated.insert(path.clone());
        }
        Ok(Self { path })
    }

    fn connect(&self) -> rusqlite::Result<Connection> {
        Connection::open(&self.path)
    }

    fn stored_event_from_row(row: &Row<'_>) -> rusqlite::Result<StoredCalendarEvent> {
        Ok(StoredCalendarEvent {
            calendar_id: row.get(0)?,
            event_id: row.get(1)?,
            recurring_event_id: row.get(2)?,
            original_start_time: row.get(3)?,
            etag: row.get(4)?,
            summary: row.get(5)?,
            description: row.get(6)?,
            start_ts: row.get(7)?,
            end_ts: row.get(8)?,
            updated_ts: row.get(9)?,
            status: row.get(10)?,
        })
    }

    pub fn list_events(&self, calendar_id: &str) -> rusqlite::Result<Vec<StoredCalendarEvent>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {EVENT_COLUMNS} FROM calendar_events WHERE calendar_id = ? {EVENT_ORDER}"
        ))?;
        let rows = stmt.query_map([calendar_id], Self::stored_event_from_row)?;
        rows.collect()
    }

    pub fn event(
        &self,
        calendar_id: &str,
        event_id: &str,
    ) -> rusqlite::Result<Option<StoredCalendarEvent>> {
        self.connect()?
            .query_row(
                &format!(
                    "SELECT {EVENT_COLUMNS} FROM calendar_events
                     WHERE calendar_id = ? AND event_id = ?"
                ),
                params![calendar_id, event_id],
                Self::stored_event_from_row,
            )
            .optional()
    }

    pub fn list_series_instances(
        &self,
        calendar_id: &str,
        recurring_event_id: &str,
    ) -> rusqlite::Result<Vec<StoredCalendarEvent>> {
        let conn = self.connect()?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {EVENT_COLUMNS} FROM calendar_events
             WHERE calendar_id = ? AND recurring_event_id = ? {EVENT_ORDER}"
        ))?;
        let rows = stmt.query_map(
            params![calendar_id, recurring_event_id],
            Self::stored_event_from_row,
        )?;
        rows.collect()
    }

    pub fn upsert_event(&self, event: &StoredCalendarEvent) -> rusqlite::Result<()> {
        upsert(&self.connect()?, event)
    }

    /// Replaces every cached event and the sync state of one calendar in a single transaction.
    pub fn replace_calendar(
        &self,
        calendar_id: &str,
        events: &[StoredCalendarEvent],
        next_sync_token: &str,
        synced_at: &str,
    ) -> CalendarStoreResult<CalendarStoreSyncStats> {
        let mut conn = self.connect()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let new_ids: HashSet<&str> = events.iter().map(|e| e.event_id.as_str()).collect();
        let old_ids = {
            let mut stmt =
                tx.prepare("SELECT event_id FROM calendar_events WHERE calendar_id = ?")?;
            let ids = stmt.query_map([calendar_id], |row| row.get::<_, String>(0))?;
            ids.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let deleted = old_ids
            .iter()
            .filter(|id| !new_ids.contains(id.as_str()))
            .count();
        tx.execute(
            "DELETE FROM calendar_events WHERE calendar_id = ?",
            [calendar_id],
        )?;
        for event in events {
            upsert(&tx, event)?;
        }
        tx.execute(
            "INSERT INTO calendar_sync_state (
               calendar_id, sync_token, last_synced_at, last_full_sync_at, identity_schema_version
             )
             VALUES (?1, ?2, ?3, ?3, ?4)
             ON CONFLICT(calendar_id) DO UPDATE SET
               sync_token = excluded.sync_token,
               last_synced_at = excluded.last_synced_at,
               last_full_sync_at = excluded.last_full_sync_at,
               identity_schema_version = excluded.identity_schema_version",
            params![
                calendar_id,
                next_sync_token,
                synced_at,
                EVENT_IDENTITY_SCHEMA_VERSION
            ],
        )?;
        tx.commit()?;
        Ok(CalendarStoreSyncStats {
            upserted: new_ids.len(),
            deleted,
        })
    }

    #[cfg(any(test, feature = "webdriver"))]
    pub fn clear_calendar(&self, calendar_id: &str) -> rusqlite::Result<()> {
        let mut conn = self.connect()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "DELETE FROM calendar_events WHERE calendar_id = ?",
            [calendar_id],
        )?;
        tx.execute(
            "DELETE FROM calendar_sync_state WHERE calendar_id = ?",
            [calendar_id],
        )?;
        tx.commit()
    }

    pub fn sync_state(&self, calendar_id: &str) -> rusqlite::Result<Option<CalendarSyncState>> {
        self.connect()?
            .query_row(
                "SELECT calendar_id, sync_token, last_synced_at, last_full_sync_at,
                        identity_schema_version
                 FROM calendar_sync_state WHERE calendar_id = ?",
                [calendar_id],
                |row| {
                    Ok(CalendarSyncState {
                        calendar_id: row.get(0)?,
                        sync_token: row.get(1)?,
                        last_synced_at: row.get(2)?,
                        last_full_sync_at: row.get(3)?,
                        identity_schema_version: row.get(4)?,
                    })
                },
            )
            .optional()
    }

    /// Applies one change per event (callers dedupe) and advances the token, but only if the
    /// stored token still equals `expected_sync_token`.
    pub fn apply_incremental_sync(
        &self,
        calendar_id: &str,
        expected_sync_token: &str,
        changes: &[IncrementalEventChange],
        next_sync_token: &str,
        synced_at: &str,
    ) -> CalendarStoreResult<CalendarStoreSyncStats> {
        let mut conn = self.connect()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let updated = tx.execute(
            "UPDATE calendar_sync_state SET sync_token = ?, last_synced_at = ?
             WHERE calendar_id = ? AND sync_token = ?",
            params![next_sync_token, synced_at, calendar_id, expected_sync_token],
        )?;
        if updated != 1 {
            return Err(CalendarStoreError::SyncStateChanged {
                calendar_id: calendar_id.to_string(),
            });
        }
        let mut stats = CalendarStoreSyncStats {
            upserted: 0,
            deleted: 0,
        };
        for change in changes {
            match change {
                IncrementalEventChange::Upsert(event) => {
                    upsert(&tx, event)?;
                    stats.upserted += 1;
                }
                IncrementalEventChange::Delete(event_id) => {
                    stats.deleted += tx.execute(
                        "DELETE FROM calendar_events WHERE calendar_id = ? AND event_id = ?",
                        params![calendar_id, event_id],
                    )?;
                }
            }
        }
        tx.commit()?;
        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_store() -> (tempfile::TempDir, CalendarStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = CalendarStore::open(dir.path().join("calendar-cache.sqlite")).unwrap();
        (dir, store)
    }

    fn event(calendar_id: &str, id: &str, start: &str) -> StoredCalendarEvent {
        StoredCalendarEvent {
            calendar_id: calendar_id.to_string(),
            event_id: id.to_string(),
            recurring_event_id: None,
            original_start_time: None,
            etag: Some(format!("etag-{id}")),
            summary: "Studio A / Flow".to_string(),
            description: "8".to_string(),
            start_ts: start.to_string(),
            end_ts: start.to_string(),
            updated_ts: None,
            status: "confirmed".to_string(),
        }
    }

    fn ids(events: Vec<StoredCalendarEvent>) -> Vec<String> {
        events.into_iter().map(|event| event.event_id).collect()
    }

    #[test]
    fn migration_upgrades_legacy_schema_and_drops_staging_tables() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("calendar-cache.sqlite");
        Connection::open(&path)
            .unwrap()
            .execute_batch(
                "CREATE TABLE calendar_sync_state (
                   calendar_id TEXT PRIMARY KEY NOT NULL, sync_token TEXT,
                   last_synced_at TEXT NOT NULL, last_full_sync_at TEXT);
                 CREATE TABLE calendar_events (
                   calendar_id TEXT NOT NULL, event_id TEXT NOT NULL, summary TEXT NOT NULL,
                   description TEXT NOT NULL, start_ts TEXT NOT NULL, end_ts TEXT NOT NULL,
                   updated_ts TEXT, status TEXT NOT NULL, PRIMARY KEY (calendar_id, event_id));
                 CREATE TABLE calendar_full_sync_stages (stage_id INTEGER PRIMARY KEY);
                 INSERT INTO calendar_sync_state VALUES ('legacy', 'tok', 'now', NULL);
                 INSERT INTO calendar_events VALUES
                   ('legacy', 'evt', 'S / F', '8', '2026-01-10T09:00:00Z',
                    '2026-01-10T10:00:00Z', NULL, 'confirmed');",
            )
            .unwrap();

        let store = CalendarStore::open(path.clone()).unwrap();

        let events = store.list_events("legacy").unwrap();
        assert_eq!(events[0].etag, None);
        assert_eq!(ids(events), ["evt"]);
        assert_eq!(
            store
                .sync_state("legacy")
                .unwrap()
                .unwrap()
                .identity_schema_version,
            0
        );
        let staging: i64 = Connection::open(&path)
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'calendar_full_sync_stages'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(staging, 0);
    }

    #[test]
    fn events_are_ordered_by_utc_instant_across_offsets() {
        let (_dir, store) = test_store();
        // a=10:00Z, b=09:00Z, c=08:30Z; raw string order would be b, c, a.
        for cached in [
            event("cal-1", "a", "2026-01-10T11:00:00+01:00"),
            event("cal-1", "b", "2026-01-10T09:00:00Z"),
            event("cal-1", "c", "2026-01-10T10:30:00+02:00"),
        ] {
            store.upsert_event(&cached).unwrap();
        }

        assert_eq!(ids(store.list_events("cal-1").unwrap()), ["c", "b", "a"]);
    }

    #[test]
    fn replace_calendar_swaps_rows_and_state_for_one_calendar_only() {
        let (_dir, store) = test_store();
        for cached in [
            event("cal-1", "old", "2026-01-01T09:00:00Z"),
            event("cal-1", "kept", "2026-01-02T09:00:00Z"),
            event("cal-2", "other", "2026-01-02T09:00:00Z"),
        ] {
            store.upsert_event(&cached).unwrap();
        }

        let stats = store
            .replace_calendar(
                "cal-1",
                &[
                    event("cal-1", "kept", "2026-01-02T09:00:00Z"),
                    event("cal-1", "new", "2026-01-03T09:00:00Z"),
                ],
                "token-1",
                "100",
            )
            .unwrap();

        assert_eq!(
            stats,
            CalendarStoreSyncStats {
                upserted: 2,
                deleted: 1
            }
        );
        assert_eq!(ids(store.list_events("cal-1").unwrap()), ["kept", "new"]);
        assert_eq!(ids(store.list_events("cal-2").unwrap()), ["other"]);
        let state = store.sync_state("cal-1").unwrap().unwrap();
        assert_eq!(state.sync_token.as_deref(), Some("token-1"));
        assert_eq!(state.last_full_sync_at.as_deref(), Some("100"));
        assert_eq!(state.identity_schema_version, EVENT_IDENTITY_SCHEMA_VERSION);
    }

    #[test]
    fn incremental_sync_applies_changes_only_with_the_expected_token() {
        let (_dir, store) = test_store();
        let gone = event("cal-1", "gone", "2026-01-01T09:00:00Z");
        store.replace_calendar("cal-1", &[gone], "t1", "1").unwrap();
        let changes = [
            IncrementalEventChange::Delete("gone".to_string()),
            IncrementalEventChange::Upsert(Box::new(event("cal-1", "new", "2026-01-02T09:00:00Z"))),
        ];

        let stale = store.apply_incremental_sync("cal-1", "other", &changes, "t2", "2");
        assert!(matches!(
            stale,
            Err(CalendarStoreError::SyncStateChanged { .. })
        ));
        assert_eq!(ids(store.list_events("cal-1").unwrap()), ["gone"]);

        let stats = store
            .apply_incremental_sync("cal-1", "t1", &changes, "t2", "2")
            .unwrap();
        assert_eq!(
            stats,
            CalendarStoreSyncStats {
                upserted: 1,
                deleted: 1
            }
        );
        assert_eq!(ids(store.list_events("cal-1").unwrap()), ["new"]);
        let state = store.sync_state("cal-1").unwrap().unwrap();
        assert_eq!(state.sync_token.as_deref(), Some("t2"));
        assert_eq!(state.last_full_sync_at.as_deref(), Some("1"));
    }

    #[test]
    fn lookups_filter_by_calendar_and_series_and_clear_removes_state() {
        let (_dir, store) = test_store();
        let mut first = event("cal-1", "i1", "2026-01-10T09:00:00Z");
        first.recurring_event_id = Some("series".to_string());
        let mut second = event("cal-1", "i2", "2026-01-11T09:00:00Z");
        second.recurring_event_id = Some("series".to_string());
        let mut other = event("cal-2", "i3", "2026-01-10T09:00:00Z");
        other.recurring_event_id = Some("series".to_string());
        for cached in [&second, &other, &first] {
            store.upsert_event(cached).unwrap();
        }

        assert_eq!(store.event("cal-1", "i1").unwrap(), Some(first.clone()));
        assert_eq!(store.event("cal-2", "i1").unwrap(), None);
        assert_eq!(
            store.list_series_instances("cal-1", "series").unwrap(),
            vec![first, second]
        );

        store.replace_calendar("cal-1", &[], "t", "1").unwrap();
        store.clear_calendar("cal-1").unwrap();
        assert!(store.sync_state("cal-1").unwrap().is_none());
        assert_eq!(ids(store.list_events("cal-2").unwrap()), ["i3"]);
    }
}
