use crate::http::{send_with_retry, HttpError, Retry};
use async_trait::async_trait;
use reqwest::{RequestBuilder, Response, StatusCode};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, error::Error as StdError, fmt};
use url::Url;

#[cfg(not(feature = "webdriver"))]
const CALENDAR_API_BASE: &str = "https://www.googleapis.com/calendar/v3";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CalendarApiErrorCode {
    Unauthorized,
    RateLimited,
    PermissionDenied,
    ForbiddenForNonOrganizer,
    Forbidden,
    NotFound,
    Conflict,
    SyncTokenExpired,
    Network,
    InvalidResponse,
    Server,
}

#[derive(Debug)]
pub struct CalendarApiError {
    pub code: CalendarApiErrorCode,
    pub message: String,
}

impl CalendarApiError {
    fn new(code: CalendarApiErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for CalendarApiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.message)
    }
}

impl StdError for CalendarApiError {}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarListEntry {
    pub id: String,
    #[serde(default)]
    pub summary: String,
    pub access_role: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarEvent {
    pub id: String,
    pub etag: Option<String>,
    pub recurring_event_id: Option<String>,
    pub original_start_time: Option<GoogleEventDateTime>,
    pub summary: Option<String>,
    pub description: Option<String>,
    pub status: Option<String>,
    pub start: Option<GoogleEventDateTime>,
    pub end: Option<GoogleEventDateTime>,
    pub updated: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleEventDateTime {
    #[serde(rename = "dateTime")]
    pub date_time: Option<String>,
    pub date: Option<String>,
}

impl GoogleEventDateTime {
    pub fn identity_value(&self) -> Option<String> {
        self.date_time.clone().or_else(|| self.date.clone())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleCalendarEventsPage {
    #[serde(default)]
    pub items: Vec<GoogleCalendarEvent>,
    pub next_page_token: Option<String>,
    pub next_sync_token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CalendarEventPatch {
    Summary(String),
    Description(String),
}

impl CalendarEventPatch {
    fn body(&self) -> serde_json::Value {
        match self {
            Self::Summary(summary) => serde_json::json!({ "summary": summary }),
            Self::Description(description) => {
                serde_json::json!({ "description": description })
            }
        }
    }
}

#[async_trait]
pub trait CalendarApi: Send + Sync {
    async fn list_events_page(
        &self,
        access_token: &str,
        calendar_id: &str,
        sync_token: Option<&str>,
        page_token: Option<&str>,
    ) -> Result<GoogleCalendarEventsPage, CalendarApiError>;

    async fn list_calendars(
        &self,
        access_token: &str,
    ) -> Result<Vec<GoogleCalendarListEntry>, CalendarApiError>;

    async fn get_event(
        &self,
        access_token: &str,
        calendar_id: &str,
        event_id: &str,
    ) -> Result<GoogleCalendarEvent, CalendarApiError>;

    async fn patch_event(
        &self,
        access_token: &str,
        calendar_id: &str,
        event_id: &str,
        etag: &str,
        patch: CalendarEventPatch,
    ) -> Result<GoogleCalendarEvent, CalendarApiError>;
}

pub struct GoogleCalendarClient {
    client: reqwest::Client,
    base_url: Url,
}

impl GoogleCalendarClient {
    pub fn new() -> Self {
        #[cfg(feature = "webdriver")]
        {
            let override_value = std::env::var(crate::e2e_support::CALENDAR_API_BASE_ENV).ok();
            Self::new_for_webdriver_override(override_value.as_deref())
                .expect("webdriver Calendar API base was validated during app setup")
        }
        #[cfg(not(feature = "webdriver"))]
        Self {
            client: reqwest::Client::new(),
            base_url: Url::parse(CALENDAR_API_BASE).expect("fixed Calendar API URL is valid"),
        }
    }

    #[cfg(feature = "webdriver")]
    pub(crate) fn new_for_webdriver_override(raw: Option<&str>) -> Result<Self, String> {
        let base_url = crate::e2e_support::validate_calendar_api_base(
            raw.ok_or("LOTUS_E2E_CALENDAR_API_BASE is required")?,
        )?;
        Ok(Self {
            client: reqwest::Client::new(),
            base_url,
        })
    }

    #[cfg(test)]
    pub(crate) fn new_for_test(base_url: String) -> Self {
        Self {
            client: reqwest::Client::new(),
            base_url: Url::parse(&base_url).expect("test Calendar API URL is valid"),
        }
    }

    fn endpoint(&self, segments: &[&str]) -> Result<Url, CalendarApiError> {
        let mut url = self.base_url.clone();
        url.path_segments_mut()
            .map_err(|_| {
                CalendarApiError::new(
                    CalendarApiErrorCode::InvalidResponse,
                    "Calendar API base URL cannot be a base",
                )
            })?
            .extend(segments);
        Ok(url)
    }

    async fn send(
        &self,
        retry: Retry,
        incremental_event_list: bool,
        build: impl Fn() -> RequestBuilder,
    ) -> Result<Response, CalendarApiError> {
        send_with_retry(retry, build)
            .await
            .map_err(|error| api_error(error, incremental_event_list))
    }

    async fn decode<T: for<'de> Deserialize<'de>>(
        response: Response,
    ) -> Result<T, CalendarApiError> {
        response.json().await.map_err(|error| {
            CalendarApiError::new(CalendarApiErrorCode::InvalidResponse, error.to_string())
        })
    }
}

impl Default for GoogleCalendarClient {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleCalendarListPage {
    #[serde(default)]
    items: Vec<GoogleCalendarListEntry>,
    next_page_token: Option<String>,
}

fn api_error(error: HttpError, incremental_event_list: bool) -> CalendarApiError {
    let failure = match error {
        HttpError::Transport(error) => {
            return CalendarApiError::new(
                CalendarApiErrorCode::Network,
                error.without_url().to_string(),
            )
        }
        HttpError::Status(failure) => failure,
    };
    let status = failure.status;
    let code = if status == StatusCode::UNAUTHORIZED {
        CalendarApiErrorCode::Unauthorized
    } else if failure.is_rate_limited() {
        CalendarApiErrorCode::RateLimited
    } else if status == StatusCode::FORBIDDEN && failure.has_reason(&["forbiddenForNonOrganizer"]) {
        CalendarApiErrorCode::ForbiddenForNonOrganizer
    } else if status == StatusCode::FORBIDDEN
        && failure.has_reason(&["insufficientPermissions", "permissionDenied", "required"])
    {
        CalendarApiErrorCode::PermissionDenied
    } else if status == StatusCode::FORBIDDEN {
        CalendarApiErrorCode::Forbidden
    } else if status == StatusCode::NOT_FOUND {
        CalendarApiErrorCode::NotFound
    } else if status == StatusCode::CONFLICT || status == StatusCode::PRECONDITION_FAILED {
        CalendarApiErrorCode::Conflict
    } else if status == StatusCode::GONE && incremental_event_list {
        CalendarApiErrorCode::SyncTokenExpired
    } else if status.is_server_error() {
        CalendarApiErrorCode::Server
    } else {
        CalendarApiErrorCode::InvalidResponse
    };
    let message = failure
        .message
        .unwrap_or_else(|| format!("Google Calendar request failed ({status})"));
    CalendarApiError::new(code, message)
}

#[async_trait]
impl CalendarApi for GoogleCalendarClient {
    async fn list_events_page(
        &self,
        access_token: &str,
        calendar_id: &str,
        sync_token: Option<&str>,
        page_token: Option<&str>,
    ) -> Result<GoogleCalendarEventsPage, CalendarApiError> {
        let mut url = self.endpoint(&["calendars", calendar_id, "events"])?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("singleEvents", "true");
            query.append_pair("maxResults", "250");
            if let Some(token) = sync_token {
                query.append_pair("syncToken", token);
            }
            if let Some(token) = page_token {
                query.append_pair("pageToken", token);
            }
        }
        let response = self
            .send(Retry::Idempotent, sync_token.is_some(), || {
                self.client.get(url.clone()).bearer_auth(access_token)
            })
            .await?;
        Self::decode(response).await
    }

    async fn list_calendars(
        &self,
        access_token: &str,
    ) -> Result<Vec<GoogleCalendarListEntry>, CalendarApiError> {
        let mut calendars = Vec::new();
        let mut page_token: Option<String> = None;
        let mut seen_page_tokens = HashSet::new();
        loop {
            let mut url = self.endpoint(&["users", "me", "calendarList"])?;
            if let Some(token) = page_token.as_deref() {
                url.query_pairs_mut().append_pair("pageToken", token);
            }
            let response = self
                .send(Retry::Idempotent, false, || {
                    self.client.get(url.clone()).bearer_auth(access_token)
                })
                .await?;
            let page: GoogleCalendarListPage = Self::decode(response).await?;
            calendars.extend(page.items);
            page_token = match page.next_page_token {
                None => return Ok(calendars),
                Some(token) if token.trim().is_empty() => {
                    return Err(CalendarApiError::new(
                        CalendarApiErrorCode::InvalidResponse,
                        "Google Calendar calendar-list response contained a blank page token",
                    ));
                }
                Some(token) if !seen_page_tokens.insert(token.clone()) => {
                    return Err(CalendarApiError::new(
                        CalendarApiErrorCode::InvalidResponse,
                        "Google Calendar calendar-list response repeated a page token",
                    ));
                }
                Some(token) => Some(token),
            };
        }
    }

    async fn get_event(
        &self,
        access_token: &str,
        calendar_id: &str,
        event_id: &str,
    ) -> Result<GoogleCalendarEvent, CalendarApiError> {
        let url = self.endpoint(&["calendars", calendar_id, "events", event_id])?;
        let response = self
            .send(Retry::Idempotent, false, || {
                self.client.get(url.clone()).bearer_auth(access_token)
            })
            .await?;
        Self::decode(response).await
    }

    async fn patch_event(
        &self,
        access_token: &str,
        calendar_id: &str,
        event_id: &str,
        etag: &str,
        patch: CalendarEventPatch,
    ) -> Result<GoogleCalendarEvent, CalendarApiError> {
        let url = self.endpoint(&["calendars", calendar_id, "events", event_id])?;
        let body = patch.body();
        let response = self
            .send(Retry::RateLimitOnly, false, || {
                self.client
                    .patch(url.clone())
                    .bearer_auth(access_token)
                    .header(reqwest::header::IF_MATCH, etag)
                    .json(&body)
            })
            .await?;
        Self::decode(response).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::prelude::*;
    use httpmock::Method::PATCH;
    use serde_json::json;
    use std::time::Duration;

    fn client(server: &MockServer) -> GoogleCalendarClient {
        GoogleCalendarClient::new_for_test(format!("{}/calendar/v3", server.base_url()))
    }

    #[cfg(feature = "webdriver")]
    #[test]
    fn webdriver_constructor_accepts_only_the_guarded_loopback_base() {
        let client = GoogleCalendarClient::new_for_webdriver_override(Some(
            "http://127.0.0.1:43127/calendar/v3",
        ))
        .unwrap();
        assert_eq!(
            client.base_url.as_str(),
            "http://127.0.0.1:43127/calendar/v3"
        );
        assert!(GoogleCalendarClient::new_for_webdriver_override(Some(
            "https://www.googleapis.com/calendar/v3"
        ))
        .is_err());
        assert!(GoogleCalendarClient::new_for_webdriver_override(None).is_err());
    }

    fn google_error(reason: &str) -> serde_json::Value {
        json!({
            "error": {
                "message": "Google rejected the request",
                "errors": [{ "reason": reason }]
            }
        })
    }

    #[tokio::test]
    async fn event_pages_encode_calendar_ids_and_send_sync_and_page_tokens() {
        let server = MockServer::start_async().await;
        let page = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/calendar/v3/calendars/work%20%2F%20cal/events")
                    .query_param("singleEvents", "true")
                    .query_param("maxResults", "250")
                    .query_param("syncToken", "sync + token")
                    .query_param("pageToken", "page + two")
                    .header("authorization", "Bearer access-token");
                then.status(200).json_body(json!({
                    "items": [{ "id": "second" }],
                    "nextSyncToken": "next-sync"
                }));
            })
            .await;

        let result = client(&server)
            .list_events_page(
                "access-token",
                "work / cal",
                Some("sync + token"),
                Some("page + two"),
            )
            .await
            .unwrap();

        assert_eq!(result.items[0].id, "second");
        assert_eq!(result.next_sync_token.as_deref(), Some("next-sync"));
        page.assert_async().await;
    }

    #[tokio::test]
    async fn calendar_list_preserves_access_role_and_follows_pages() {
        let server = MockServer::start_async().await;
        let second = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/calendar/v3/users/me/calendarList")
                    .query_param("pageToken", "page-2");
                then.status(200).json_body(json!({
                    "items": [{ "id": "cal-reader", "summary": "Reader", "accessRole": "reader" }]
                }));
            })
            .await;
        let first = server
            .mock_async(|when, then| {
                when.method(GET).path("/calendar/v3/users/me/calendarList");
                then.status(200).json_body(json!({
                    "items": [{ "id": "cal-owner", "summary": "Owner", "accessRole": "owner" }],
                    "nextPageToken": "page-2"
                }));
            })
            .await;

        let calendars = client(&server)
            .list_calendars("access-token")
            .await
            .unwrap();

        let roles: Vec<_> = calendars
            .iter()
            .map(|calendar| (calendar.id.as_str(), calendar.access_role.as_str()))
            .collect();
        assert_eq!(roles, [("cal-owner", "owner"), ("cal-reader", "reader")]);
        first.assert_async().await;
        second.assert_async().await;
    }

    #[tokio::test]
    async fn calendar_list_rejects_blank_or_repeated_page_tokens_without_looping() {
        for next_token in [" ", "page-2"] {
            let server = MockServer::start_async().await;
            let repeated = server
                .mock_async(|when, then| {
                    when.method(GET)
                        .path("/calendar/v3/users/me/calendarList")
                        .query_param("pageToken", "page-2");
                    then.status(200)
                        .json_body(json!({ "nextPageToken": "page-2" }));
                })
                .await;
            let first = server
                .mock_async(|when, then| {
                    when.method(GET).path("/calendar/v3/users/me/calendarList");
                    then.status(200)
                        .json_body(json!({ "nextPageToken": next_token }));
                })
                .await;

            let error = tokio::time::timeout(
                Duration::from_secs(1),
                client(&server).list_calendars("access-token"),
            )
            .await
            .expect("pagination must stop")
            .unwrap_err();

            assert_eq!(error.code, CalendarApiErrorCode::InvalidResponse);
            assert_eq!(first.hits_async().await, 1);
            assert!(repeated.hits_async().await <= 1);
        }
    }

    #[tokio::test]
    async fn get_event_loads_the_encoded_event() {
        let server = MockServer::start_async().await;
        let request = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/calendar/v3/calendars/work%20cal/events/master%2Fid")
                    .header("authorization", "Bearer access-token");
                then.status(200)
                    .json_body(json!({ "id": "master/id", "etag": "etag-master" }));
            })
            .await;

        let event = client(&server)
            .get_event("access-token", "work cal", "master/id")
            .await
            .unwrap();

        assert_eq!(event.etag.as_deref(), Some("etag-master"));
        request.assert_async().await;
    }

    #[tokio::test]
    async fn patch_sends_only_the_patched_field_and_the_exact_etag() {
        for (patch, body) in [
            (
                CalendarEventPatch::Summary("Studio B / Pilates".to_string()),
                json!({ "summary": "Studio B / Pilates" }),
            ),
            (
                CalendarEventPatch::Description("12/30EUR".to_string()),
                json!({ "description": "12/30EUR" }),
            ),
        ] {
            let server = MockServer::start_async().await;
            let request = server
                .mock_async(|when, then| {
                    when.method(PATCH)
                        .path("/calendar/v3/calendars/cal-1/events/event-1")
                        .header("if-match", "\"etag exact\"")
                        .json_body(body.clone());
                    then.status(200).json_body(json!({ "id": "event-1" }));
                })
                .await;

            client(&server)
                .patch_event("token", "cal-1", "event-1", "\"etag exact\"", patch)
                .await
                .unwrap();

            request.assert_async().await;
        }
    }

    #[tokio::test]
    async fn maps_google_errors_and_retries_only_safe_failures() {
        use CalendarApiErrorCode::*;
        // (status, body, is patch, expected code, expected hits)
        let cases = [
            (401, json!({}), false, Unauthorized, 1),
            (
                403,
                google_error("insufficientPermissions"),
                false,
                PermissionDenied,
                1,
            ),
            (
                403,
                google_error("permissionDenied"),
                false,
                PermissionDenied,
                1,
            ),
            (
                403,
                google_error("forbiddenForNonOrganizer"),
                false,
                ForbiddenForNonOrganizer,
                1,
            ),
            (403, json!({}), false, Forbidden, 1),
            (404, google_error("quotaExceeded"), false, NotFound, 1),
            (
                403,
                google_error("rateLimitExceeded"),
                false,
                RateLimited,
                3,
            ),
            (429, json!({}), true, RateLimited, 3),
            (500, json!({}), false, Server, 3),
            (503, json!({}), true, Server, 1),
            (409, json!({}), true, Conflict, 1),
            (412, json!({}), true, Conflict, 1),
            (418, json!({}), false, InvalidResponse, 1),
        ];

        for (status, body, patch, expected_code, expected_hits) in cases {
            let server = MockServer::start_async().await;
            let request = server
                .mock_async(|when, then| {
                    when.path("/calendar/v3/calendars/cal/events/event");
                    then.status(status).json_body(body.clone());
                })
                .await;
            let client = client(&server);

            let error = if patch {
                client
                    .patch_event(
                        "token",
                        "cal",
                        "event",
                        "etag",
                        CalendarEventPatch::Summary("changed".to_string()),
                    )
                    .await
                    .unwrap_err()
            } else {
                client.get_event("token", "cal", "event").await.unwrap_err()
            };

            assert_eq!(error.code, expected_code, "{status} {body}");
            assert_eq!(request.hits_async().await, expected_hits, "{status} {body}");
        }
    }

    #[tokio::test]
    async fn maps_incremental_410_to_sync_token_expired() {
        let server = MockServer::start_async().await;
        server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/calendar/v3/calendars/cal/events")
                    .query_param("syncToken", "old-token");
                then.status(410).json_body(json!({}));
            })
            .await;

        let error = client(&server)
            .list_events_page("token", "cal", Some("old-token"), None)
            .await
            .unwrap_err();

        assert_eq!(error.code, CalendarApiErrorCode::SyncTokenExpired);
    }

    #[tokio::test]
    async fn transport_failure_maps_to_network_and_redacts_the_url() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let accepted = std::thread::spawn(move || drop(listener.accept().unwrap()));
        let base_url = format!("http://{address}/calendar/v3");

        let error = GoogleCalendarClient::new_for_test(base_url.clone())
            .list_events_page(
                "access-token",
                "cal",
                Some("secret-sync-token"),
                Some("secret-page-token"),
            )
            .await
            .unwrap_err();

        accepted.join().unwrap();
        assert_eq!(error.code, CalendarApiErrorCode::Network);
        let message = error.to_string();
        for secret in ["secret-sync-token", "secret-page-token", &base_url] {
            assert!(!message.contains(secret), "{message}");
        }
    }
}
