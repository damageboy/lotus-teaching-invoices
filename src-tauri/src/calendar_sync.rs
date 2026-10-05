use crate::{
    calendar_api::{
        CalendarApi, CalendarApiError, CalendarApiErrorCode, GoogleCalendarClient,
        GoogleCalendarEvent, GoogleEventDateTime,
    },
    calendar_store::{
        CalendarStore, CalendarStoreError, IncrementalEventChange, StoredCalendarEvent,
        EVENT_IDENTITY_SCHEMA_VERSION,
    },
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    error::Error as StdError,
    fmt,
};

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub full_sync: bool,
    pub fetched: usize,
    pub upserted: usize,
    pub deleted: usize,
    pub sync_token: Option<String>,
}

#[derive(Debug)]
pub(crate) enum CalendarSyncError {
    Api(Box<CalendarApiError>),
    Store(Box<CalendarStoreError>),
    InvalidPageToken,
    MissingSyncToken,
    Clock(String),
}

impl fmt::Display for CalendarSyncError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Api(error) => error.fmt(formatter),
            Self::Store(error) => error.fmt(formatter),
            Self::InvalidPageToken => {
                formatter.write_str("Calendar sync returned an invalid page token")
            }
            Self::MissingSyncToken => {
                formatter.write_str("Calendar sync did not return a final sync token")
            }
            Self::Clock(message) => formatter.write_str(message),
        }
    }
}

impl StdError for CalendarSyncError {
    fn source(&self) -> Option<&(dyn StdError + 'static)> {
        match self {
            Self::Api(error) => Some(error.as_ref()),
            Self::Store(error) => Some(error.as_ref()),
            _ => None,
        }
    }
}

impl From<CalendarApiError> for CalendarSyncError {
    fn from(error: CalendarApiError) -> Self {
        Self::Api(Box::new(error))
    }
}

impl From<CalendarStoreError> for CalendarSyncError {
    fn from(error: CalendarStoreError) -> Self {
        Self::Store(Box::new(error))
    }
}

impl From<rusqlite::Error> for CalendarSyncError {
    fn from(error: rusqlite::Error) -> Self {
        CalendarStoreError::from(error).into()
    }
}

/// How one fetched Google event maps onto the local cache.
enum Mapped {
    Timed(Box<StoredCalendarEvent>),
    /// Cancelled or all-day: must not be cached.
    Absent,
    /// Mixed or missing start/end: skipped and logged.
    Invalid,
}

enum EventTime {
    Timed(String),
    AllDay,
}

fn event_time(value: Option<&GoogleEventDateTime>) -> Option<EventTime> {
    let value = value?;
    match (&value.date_time, &value.date) {
        (Some(date_time), None) if !date_time.trim().is_empty() => {
            Some(EventTime::Timed(date_time.clone()))
        }
        (None, Some(date)) if !date.trim().is_empty() => Some(EventTime::AllDay),
        _ => None,
    }
}

fn map_event(calendar_id: &str, event: &GoogleCalendarEvent) -> Mapped {
    if event.status.as_deref() == Some("cancelled") {
        return Mapped::Absent;
    }
    let (start_ts, end_ts) = match (
        event_time(event.start.as_ref()),
        event_time(event.end.as_ref()),
    ) {
        (Some(EventTime::Timed(start)), Some(EventTime::Timed(end))) => (start, end),
        (Some(EventTime::AllDay), Some(EventTime::AllDay)) => return Mapped::Absent,
        _ => {
            log::warn!(
                "Skipping Calendar event {} with invalid start/end boundaries",
                event.id
            );
            return Mapped::Invalid;
        }
    };
    Mapped::Timed(Box::new(stored_event(calendar_id, event, start_ts, end_ts)))
}

/// Cache row for a timed Google event whose start/end the caller already validated.
pub(crate) fn stored_event(
    calendar_id: &str,
    event: &GoogleCalendarEvent,
    start_ts: String,
    end_ts: String,
) -> StoredCalendarEvent {
    StoredCalendarEvent {
        calendar_id: calendar_id.to_string(),
        event_id: event.id.clone(),
        recurring_event_id: event.recurring_event_id.clone(),
        original_start_time: event
            .original_start_time
            .as_ref()
            .and_then(|start| start.identity_value()),
        etag: event.etag.clone(),
        summary: event.summary.clone().unwrap_or_default(),
        description: event.description.clone().unwrap_or_default(),
        start_ts,
        end_ts,
        updated_ts: event.updated.clone(),
        status: event
            .status
            .clone()
            .unwrap_or_else(|| "confirmed".to_string()),
    }
}

fn synced_at() -> Result<String, CalendarSyncError> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs().to_string())
        .map_err(|error| CalendarSyncError::Clock(error.to_string()))
}

/// Fetches every page and returns the items plus the final sync token.
async fn fetch_all_pages<A: CalendarApi>(
    client: &A,
    access_token: &str,
    calendar_id: &str,
    sync_token: Option<&str>,
) -> Result<(Vec<GoogleCalendarEvent>, String), CalendarSyncError> {
    let mut items = Vec::new();
    let mut page_token: Option<String> = None;
    let mut seen_page_tokens = HashSet::new();
    loop {
        let page = client
            .list_events_page(access_token, calendar_id, sync_token, page_token.as_deref())
            .await?;
        items.extend(page.items);
        match page.next_page_token {
            Some(next) => {
                if next.trim().is_empty() || !seen_page_tokens.insert(next.clone()) {
                    return Err(CalendarSyncError::InvalidPageToken);
                }
                page_token = Some(next);
            }
            None => {
                let token = page
                    .next_sync_token
                    .filter(|token| !token.trim().is_empty())
                    .ok_or(CalendarSyncError::MissingSyncToken)?;
                return Ok((items, token));
            }
        }
    }
}

async fn run_full_sync<A: CalendarApi>(
    store: &CalendarStore,
    client: &A,
    calendar_id: &str,
    access_token: &str,
) -> Result<SyncResult, CalendarSyncError> {
    let (items, next_sync_token) = fetch_all_pages(client, access_token, calendar_id, None).await?;
    let events: Vec<StoredCalendarEvent> = items
        .iter()
        .filter_map(|event| match map_event(calendar_id, event) {
            Mapped::Timed(stored) => Some(*stored),
            Mapped::Absent | Mapped::Invalid => None,
        })
        .collect();
    let stats = store.replace_calendar(calendar_id, &events, &next_sync_token, &synced_at()?)?;
    Ok(SyncResult {
        full_sync: true,
        fetched: items.len(),
        upserted: stats.upserted,
        deleted: stats.deleted,
        sync_token: Some(next_sync_token),
    })
}

async fn run_incremental_sync<A: CalendarApi>(
    store: &CalendarStore,
    client: &A,
    calendar_id: &str,
    access_token: &str,
    expected_sync_token: &str,
) -> Result<SyncResult, CalendarSyncError> {
    let (items, next_sync_token) =
        fetch_all_pages(client, access_token, calendar_id, Some(expected_sync_token)).await?;
    // Last change per event wins; invalid events leave the cached copy untouched.
    let mut changes = BTreeMap::new();
    for event in &items {
        let change = match map_event(calendar_id, event) {
            Mapped::Timed(stored) => IncrementalEventChange::Upsert(stored),
            Mapped::Absent => IncrementalEventChange::Delete(event.id.clone()),
            Mapped::Invalid => {
                changes.remove(&event.id);
                continue;
            }
        };
        changes.insert(event.id.clone(), change);
    }
    let changes: Vec<_> = changes.into_values().collect();
    let stats = store.apply_incremental_sync(
        calendar_id,
        expected_sync_token,
        &changes,
        &next_sync_token,
        &synced_at()?,
    )?;
    Ok(SyncResult {
        full_sync: false,
        fetched: items.len(),
        upserted: stats.upserted,
        deleted: stats.deleted,
        sync_token: Some(next_sync_token),
    })
}

pub(crate) async fn sync_calendar_with_client<A: CalendarApi>(
    store: &CalendarStore,
    client: &A,
    calendar_id: &str,
    access_token: &str,
) -> Result<SyncResult, CalendarSyncError> {
    let _operation = crate::calendar_store::lock_calendar_operations().await;
    let sync_token = store
        .sync_state(calendar_id)?
        .filter(|state| state.identity_schema_version == EVENT_IDENTITY_SCHEMA_VERSION)
        .and_then(|state| state.sync_token);
    let Some(sync_token) = sync_token else {
        return run_full_sync(store, client, calendar_id, access_token).await;
    };
    match run_incremental_sync(store, client, calendar_id, access_token, &sync_token).await {
        Err(CalendarSyncError::Api(error))
            if error.code == CalendarApiErrorCode::SyncTokenExpired =>
        {
            run_full_sync(store, client, calendar_id, access_token).await
        }
        result => result,
    }
}

pub async fn sync_calendar(
    store: &CalendarStore,
    calendar_id: &str,
    access_token: &str,
) -> Result<SyncResult, String> {
    sync_calendar_with_client(
        store,
        &GoogleCalendarClient::new(),
        calendar_id,
        access_token,
    )
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::prelude::*;
    use serde_json::{json, Value};

    const EVENTS_PATH: &str = "/calendar/v3/calendars/cal-1/events";

    fn timed(id: &str, start: &str) -> Value {
        json!({
            "id": id,
            "etag": format!("etag-{id}"),
            "summary": "Studio A / Flow",
            "status": "confirmed",
            "start": { "dateTime": start },
            "end": { "dateTime": start },
        })
    }

    fn test_store() -> (tempfile::TempDir, CalendarStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = CalendarStore::open(dir.path().join("calendar-cache.sqlite")).unwrap();
        (dir, store)
    }

    fn client(server: &MockServer) -> GoogleCalendarClient {
        GoogleCalendarClient::new_for_test(format!("{}/calendar/v3", server.base_url()))
    }

    async fn mock_page(server: &MockServer, query: Option<(&str, &str)>, status: u16, body: Value) {
        server
            .mock_async(|when, then| {
                let when = when.method(GET).path(EVENTS_PATH);
                if let Some((key, value)) = query {
                    when.query_param(key, value);
                }
                then.status(status).json_body(body);
            })
            .await;
    }

    async fn sync(
        server: &MockServer,
        store: &CalendarStore,
    ) -> Result<SyncResult, CalendarSyncError> {
        sync_calendar_with_client(store, &client(server), "cal-1", "token").await
    }

    fn ids(store: &CalendarStore) -> Vec<String> {
        store
            .list_events("cal-1")
            .unwrap()
            .into_iter()
            .map(|event| event.event_id)
            .collect()
    }

    fn token(store: &CalendarStore) -> Option<String> {
        store
            .sync_state("cal-1")
            .unwrap()
            .and_then(|s| s.sync_token)
    }

    #[tokio::test]
    async fn full_sync_pages_skips_unstorable_events_and_maps_identity() {
        let server = MockServer::start_async().await;
        let mut recurring = timed("recurring", "2026-01-11T09:00:00+01:00");
        recurring["recurringEventId"] = json!("master");
        recurring["originalStartTime"] = json!({ "date": "2026-01-11" });
        mock_page(
            &server,
            Some(("pageToken", "p2")),
            200,
            json!({
                "items": [
                    recurring,
                    { "id": "all-day", "start": { "date": "2026-01-12" }, "end": { "date": "2026-01-13" } },
                    { "id": "mixed", "start": { "date": "2026-01-12" }, "end": { "dateTime": "2026-01-12T10:00:00Z" } },
                    { "id": "cancelled", "status": "cancelled" }
                ],
                "nextSyncToken": "full-token"
            }),
        )
        .await;
        mock_page(
            &server,
            None,
            200,
            json!({ "items": [timed("first", "2026-01-10T09:00:00+01:00")], "nextPageToken": "p2" }),
        )
        .await;
        let (_dir, store) = test_store();
        store
            .upsert_event(&StoredCalendarEvent {
                calendar_id: "cal-1".into(),
                event_id: "stale".into(),
                recurring_event_id: None,
                original_start_time: None,
                etag: None,
                summary: String::new(),
                description: String::new(),
                start_ts: "2026-01-01T00:00:00Z".into(),
                end_ts: "2026-01-01T01:00:00Z".into(),
                updated_ts: None,
                status: "confirmed".into(),
            })
            .unwrap();

        let result = sync(&server, &store).await.unwrap();

        assert_eq!(
            result,
            SyncResult {
                full_sync: true,
                fetched: 5,
                upserted: 2,
                deleted: 1,
                sync_token: Some("full-token".into()),
            }
        );
        assert_eq!(ids(&store), ["first", "recurring"]);
        let recurring = store.event("cal-1", "recurring").unwrap().unwrap();
        assert_eq!(recurring.recurring_event_id.as_deref(), Some("master"));
        assert_eq!(recurring.original_start_time.as_deref(), Some("2026-01-11"));
    }

    #[tokio::test]
    async fn failed_full_sync_keeps_previous_cache() {
        let (_dir, store) = test_store();
        let seed = MockServer::start_async().await;
        mock_page(
            &seed,
            None,
            200,
            json!({ "items": [timed("live", "2026-01-10T09:00:00Z")], "nextSyncToken": "t1" }),
        )
        .await;
        sync(&seed, &store).await.unwrap();

        for (status, body) in [
            (
                200,
                json!({ "items": [timed("new", "2026-01-10T09:00:00Z")] }),
            ),
            (200, json!({ "items": [], "nextPageToken": " " })),
            (500, json!({})),
        ] {
            let failing = MockServer::start_async().await;
            mock_page(&failing, None, status, body).await;
            assert!(run_full_sync(&store, &client(&failing), "cal-1", "token")
                .await
                .is_err());
            assert_eq!(ids(&store), ["live"]);
            assert_eq!(token(&store).as_deref(), Some("t1"));
        }
    }

    #[tokio::test]
    async fn incremental_sync_upserts_deletes_and_skips_invalid_events() {
        let (_dir, store) = test_store();
        let seed = MockServer::start_async().await;
        mock_page(
            &seed,
            None,
            200,
            json!({
                "items": [
                    timed("keep", "2026-01-10T09:00:00Z"),
                    timed("cancel", "2026-01-11T09:00:00Z"),
                    timed("to-all-day", "2026-01-12T09:00:00Z")
                ],
                "nextSyncToken": "t1"
            }),
        )
        .await;
        sync(&seed, &store).await.unwrap();

        let server = MockServer::start_async().await;
        let mut moved = timed("keep", "2026-01-09T09:00:00Z");
        moved["summary"] = json!("Studio A / Moved");
        mock_page(
            &server,
            Some(("syncToken", "t1")),
            200,
            json!({
                "items": [
                    { "id": "keep", "start": { "dateTime": "2026-01-09T09:00:00Z" } },
                    { "id": "cancel", "status": "cancelled" },
                    { "id": "to-all-day", "start": { "date": "2026-01-12" }, "end": { "date": "2026-01-13" } },
                    timed("added", "2026-01-13T09:00:00Z"),
                    moved.clone(),
                    { "id": "broken", "start": { "dateTime": "2026-01-14T09:00:00Z" } }
                ],
                "nextSyncToken": "t2"
            }),
        )
        .await;

        let result = sync(&server, &store).await.unwrap();

        assert!(!result.full_sync);
        assert_eq!((result.fetched, result.upserted, result.deleted), (6, 2, 2));
        assert_eq!(ids(&store), ["keep", "added"]);
        assert_eq!(
            store.event("cal-1", "keep").unwrap().unwrap().summary,
            "Studio A / Moved"
        );
        assert_eq!(token(&store).as_deref(), Some("t2"));
    }

    #[tokio::test]
    async fn expired_sync_token_falls_back_to_full_sync() {
        let (_dir, store) = test_store();
        store
            .replace_calendar("cal-1", &[], "old-token", "0")
            .unwrap();
        let server = MockServer::start_async().await;
        mock_page(&server, Some(("syncToken", "old-token")), 410, json!({})).await;
        mock_page(
            &server,
            None,
            200,
            json!({ "items": [timed("fresh", "2026-01-10T09:00:00Z")], "nextSyncToken": "new-token" }),
        )
        .await;

        let result = sync(&server, &store).await.unwrap();

        assert!(result.full_sync);
        assert_eq!(ids(&store), ["fresh"]);
        assert_eq!(token(&store).as_deref(), Some("new-token"));
    }
}
