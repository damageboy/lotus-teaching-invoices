use crate::http::{send_with_retry, HttpError, HttpFailure, Retry};
use reqwest::StatusCode;
use serde::Serialize;
use tauri::State;
use url::Url;

#[cfg(any(test, not(feature = "webdriver")))]
pub(crate) const PRODUCTION_GMAIL_API_BASE: &str = "https://gmail.googleapis.com/gmail/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum GmailApiErrorCode {
    Unauthorized,
    Forbidden,
    RateLimited,
    ServerError,
    RequestFailed,
    Offline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GmailApiError {
    pub(crate) code: GmailApiErrorCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) status: Option<u16>,
    pub(crate) message: String,
}

fn api_error(code: GmailApiErrorCode, status: Option<u16>, message: &str) -> GmailApiError {
    GmailApiError {
        code,
        status,
        message: message.to_string(),
    }
}

fn map_gmail_failure(failure: &HttpFailure) -> GmailApiError {
    let (code, message) = match failure.status {
        _ if failure.is_rate_limited() => (
            GmailApiErrorCode::RateLimited,
            "Gmail is temporarily busy. Please try again.",
        ),
        StatusCode::UNAUTHORIZED => (
            GmailApiErrorCode::Unauthorized,
            "Google authorization expired. Please try again.",
        ),
        StatusCode::FORBIDDEN => (
            GmailApiErrorCode::Forbidden,
            "Gmail did not allow this draft to be created.",
        ),
        status if status.is_server_error() => (
            GmailApiErrorCode::ServerError,
            "Gmail is temporarily unavailable. Please try again.",
        ),
        _ => (
            GmailApiErrorCode::RequestFailed,
            "Gmail could not create the draft.",
        ),
    };
    api_error(code, Some(failure.status.as_u16()), message)
}

#[cfg(any(test, feature = "webdriver"))]
pub(crate) fn validate_webdriver_gmail_base(raw: Option<&str>) -> Result<Url, String> {
    let raw = raw.ok_or("LOTUS_E2E_GMAIL_API_BASE is required")?;
    let parsed = Url::parse(raw).map_err(|_| "Invalid E2E Gmail API base URL".to_string())?;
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
        && parsed.path() == "/gmail/v1"
        && parsed.query().is_none()
        && parsed.fragment().is_none();
    if !accepted {
        return Err(
            "E2E Gmail API base must be loopback HTTP at /gmail/v1 without credentials".to_string(),
        );
    }
    Ok(parsed)
}

pub(crate) struct GmailClient {
    http: reqwest::Client,
    api_base: Url,
}

impl GmailClient {
    #[cfg(any(test, not(feature = "webdriver")))]
    pub(crate) fn new() -> Self {
        Self::with_base(
            Url::parse(PRODUCTION_GMAIL_API_BASE).expect("fixed Gmail API URL is valid"),
        )
    }

    /// Client against an explicit base (production, webdriver fake Google, unit-test servers).
    pub(crate) fn with_base(api_base: Url) -> Self {
        Self {
            http: reqwest::Client::new(),
            api_base,
        }
    }

    #[cfg(test)]
    fn api_base(&self) -> &Url {
        &self.api_base
    }

    fn drafts_url(&self) -> Result<Url, GmailApiError> {
        let mut url = self.api_base.clone();
        url.path_segments_mut()
            .map_err(|_| {
                api_error(
                    GmailApiErrorCode::RequestFailed,
                    None,
                    "Gmail could not create the draft.",
                )
            })?
            .pop_if_empty()
            .extend(["users", "me", "drafts"]);
        Ok(url)
    }

    pub(crate) async fn create_draft(
        &self,
        access_token: &str,
        raw_message: &str,
    ) -> Result<(), GmailApiError> {
        let url = self.drafts_url()?;
        let body = serde_json::json!({ "message": { "raw": raw_message } });
        // Creating a draft is not idempotent: retry only rate limits.
        send_with_retry(Retry::RateLimitOnly, || {
            self.http
                .post(url.clone())
                .bearer_auth(access_token)
                .json(&body)
        })
        .await
        .map(|_| ())
        .map_err(|error| match error {
            HttpError::Transport(_) => api_error(
                GmailApiErrorCode::Offline,
                None,
                "Gmail could not be reached. Check your connection and try again.",
            ),
            HttpError::Status(failure) => map_gmail_failure(&failure),
        })
    }
}

#[tauri::command]
pub(crate) async fn gmail_create_draft(
    client: State<'_, GmailClient>,
    access_token: String,
    raw_message: String,
) -> Result<(), GmailApiError> {
    client.create_draft(&access_token, &raw_message).await
}

#[cfg(test)]
mod tests {
    use super::{
        map_gmail_failure, validate_webdriver_gmail_base, GmailApiErrorCode, GmailClient,
        HttpFailure, PRODUCTION_GMAIL_API_BASE,
    };
    use httpmock::prelude::*;
    use reqwest::StatusCode;
    use url::Url;

    #[test]
    fn maps_google_statuses_to_typed_redacted_errors() {
        for (status, expected) in [
            (StatusCode::UNAUTHORIZED, GmailApiErrorCode::Unauthorized),
            (StatusCode::FORBIDDEN, GmailApiErrorCode::Forbidden),
            (
                StatusCode::TOO_MANY_REQUESTS,
                GmailApiErrorCode::RateLimited,
            ),
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                GmailApiErrorCode::ServerError,
            ),
            (StatusCode::IM_A_TEAPOT, GmailApiErrorCode::RequestFailed),
        ] {
            let error = map_gmail_failure(&HttpFailure {
                status,
                message: None,
                reasons: Vec::new(),
            });
            assert_eq!(error.code, expected);
            assert_eq!(error.status, Some(status.as_u16()));
            assert!(!error.message.contains(status.as_str()));
        }
        let quota = map_gmail_failure(&HttpFailure {
            status: StatusCode::FORBIDDEN,
            message: None,
            reasons: vec!["userRateLimitExceeded".to_string()],
        });
        assert_eq!(quota.code, GmailApiErrorCode::RateLimited);
    }

    #[test]
    fn production_base_is_fixed_and_webdriver_requires_an_exact_loopback_base() {
        assert_eq!(
            GmailClient::new().api_base().as_str(),
            PRODUCTION_GMAIL_API_BASE
        );
        assert_eq!(
            validate_webdriver_gmail_base(Some("http://127.0.0.1:43129/gmail/v1"))
                .unwrap()
                .as_str(),
            "http://127.0.0.1:43129/gmail/v1"
        );
        for rejected in [
            None,
            Some("https://127.0.0.1:43129/gmail/v1"),
            Some("http://192.0.2.10:43129/gmail/v1"),
            Some("http://user:secret@127.0.0.1:43129/gmail/v1"),
            Some("http://127.0.0.1/gmail/v1"),
            Some("http://127.0.0.1:43129/gmail/v1/"),
            Some("http://127.0.0.1:43129/drive/v3"),
            Some("http://127.0.0.1:43129/gmail/v1?access_token=secret"),
        ] {
            assert!(
                validate_webdriver_gmail_base(rejected).is_err(),
                "accepted {rejected:?}"
            );
        }
    }

    #[tokio::test]
    async fn posts_only_the_supplied_token_and_raw_message() {
        let server = MockServer::start();
        let request = server.mock(|when, then| {
            when.method(POST)
                .path("/gmail/v1/users/me/drafts")
                .header("authorization", "Bearer exact-access-token")
                .json_body(serde_json::json!({ "message": { "raw": "exact-raw-message" } }));
            then.status(200)
                .json_body(serde_json::json!({ "id": "draft-1" }));
        });
        let client =
            GmailClient::with_base(Url::parse(&format!("{}/gmail/v1", server.base_url())).unwrap());

        client
            .create_draft("exact-access-token", "exact-raw-message")
            .await
            .unwrap();

        request.assert_hits(1);
    }

    #[tokio::test]
    async fn remote_and_transport_details_are_not_exposed() {
        let server = MockServer::start();
        let secret_body = "remote said token=secret raw=secret";
        server.mock(|when, then| {
            when.method(POST).path("/gmail/v1/users/me/drafts");
            then.status(403).body(secret_body);
        });
        let api_base = format!("{}/gmail/v1", server.base_url());
        let client = GmailClient::with_base(Url::parse(&api_base).unwrap());

        let error = client
            .create_draft("access-secret", "raw-secret")
            .await
            .unwrap_err();

        assert_eq!(error.code, GmailApiErrorCode::Forbidden);
        assert!(!error.message.contains(secret_body));
        assert!(!error.message.contains("access-secret"));
        assert!(!error.message.contains("raw-secret"));
        assert!(!error.message.contains(&api_base));
    }
}
