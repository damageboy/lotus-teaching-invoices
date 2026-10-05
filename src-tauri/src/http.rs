//! Shared Google REST transport: bounded retries with exponential backoff and
//! one parsed view of Google error responses.

use reqwest::header::RETRY_AFTER;
use reqwest::{RequestBuilder, Response, StatusCode};
use serde::Deserialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MAX_ATTEMPTS: u32 = 3;
const BASE_DELAY: Duration = if cfg!(test) {
    Duration::from_millis(1)
} else {
    Duration::from_secs(1)
};
const MAX_RETRY_AFTER: Duration = Duration::from_secs(10);

/// Which failures may be retried for a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Retry {
    /// Safe to repeat: retry rate limits and transient 5xx responses.
    Idempotent,
    /// A mutation that may already have applied after a 5xx: retry only
    /// rate limits, which Google guarantees were not processed.
    RateLimitOnly,
}

/// A non-success Google response.
#[derive(Debug)]
pub(crate) struct HttpFailure {
    pub(crate) status: StatusCode,
    /// Google's `error.message`, if present and non-empty.
    pub(crate) message: Option<String>,
    /// Google's `error.errors[].reason` values.
    pub(crate) reasons: Vec<String>,
}

impl HttpFailure {
    pub(crate) fn has_reason(&self, candidates: &[&str]) -> bool {
        self.reasons
            .iter()
            .any(|reason| candidates.contains(&reason.as_str()))
    }

    pub(crate) fn is_rate_limited(&self) -> bool {
        self.status == StatusCode::TOO_MANY_REQUESTS
            || (self.status == StatusCode::FORBIDDEN
                && self.has_reason(&[
                    "userRateLimitExceeded",
                    "rateLimitExceeded",
                    "quotaExceeded",
                ]))
    }

    pub(crate) fn is_transient(&self) -> bool {
        self.is_rate_limited() || matches!(self.status.as_u16(), 500 | 502 | 503 | 504)
    }

    fn may_retry(&self, retry: Retry) -> bool {
        match retry {
            Retry::Idempotent => self.is_transient(),
            Retry::RateLimitOnly => self.is_rate_limited(),
        }
    }
}

#[derive(Debug)]
pub(crate) enum HttpError {
    Transport(reqwest::Error),
    Status(HttpFailure),
}

#[derive(Deserialize)]
struct ErrorEnvelope {
    error: Option<ErrorBody>,
}

#[derive(Deserialize)]
struct ErrorBody {
    message: Option<String>,
    #[serde(default)]
    errors: Vec<ErrorDetail>,
}

#[derive(Deserialize)]
struct ErrorDetail {
    reason: Option<String>,
}

async fn failure(response: Response) -> HttpFailure {
    let status = response.status();
    let body = response
        .json::<ErrorEnvelope>()
        .await
        .ok()
        .and_then(|envelope| envelope.error);
    let (message, reasons) = body.map_or((None, Vec::new()), |body| {
        (
            body.message.filter(|message| !message.is_empty()),
            body.errors
                .into_iter()
                .filter_map(|detail| detail.reason)
                .collect(),
        )
    });
    HttpFailure {
        status,
        message,
        reasons,
    }
}

fn backoff(retry_after: Option<Duration>, attempt: u32) -> Duration {
    if let Some(delay) = retry_after {
        return delay.min(MAX_RETRY_AFTER);
    }
    let base = BASE_DELAY * 2u32.pow(attempt);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |now| now.subsec_nanos());
    // Up to +50% jitter so concurrent clients do not retry in lockstep.
    base + base.mul_f64(f64::from(nanos % 1000) / 2000.0)
}

/// Sends the request built by `build`, retrying per `retry` up to three
/// attempts. Transport errors are never retried: the request may have reached
/// Google, and callers surface them as offline.
pub(crate) async fn send_with_retry(
    retry: Retry,
    build: impl Fn() -> RequestBuilder,
) -> Result<Response, HttpError> {
    let mut attempt = 0;
    loop {
        let response = build().send().await.map_err(HttpError::Transport)?;
        if response.status().is_success() {
            return Ok(response);
        }
        let retry_after = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok())
            .map(Duration::from_secs);
        let failure = failure(response).await;
        attempt += 1;
        if attempt == MAX_ATTEMPTS || !failure.may_retry(retry) {
            return Err(HttpError::Status(failure));
        }
        tokio::time::sleep(backoff(retry_after, attempt - 1)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::prelude::*;
    use serde_json::json;

    fn rate_limit_body(reason: &str) -> serde_json::Value {
        json!({ "error": { "message": "slow down", "errors": [{ "reason": reason }] } })
    }

    #[tokio::test]
    async fn retry_policy_by_status_and_reason() {
        // (status, body, policy, expected hits)
        let cases = [
            (429, json!({}), Retry::RateLimitOnly, 3),
            (
                403,
                rate_limit_body("rateLimitExceeded"),
                Retry::RateLimitOnly,
                3,
            ),
            (
                403,
                rate_limit_body("userRateLimitExceeded"),
                Retry::Idempotent,
                3,
            ),
            (
                403,
                rate_limit_body("insufficientPermissions"),
                Retry::Idempotent,
                1,
            ),
            (503, json!({}), Retry::Idempotent, 3),
            (503, json!({}), Retry::RateLimitOnly, 1),
            (412, json!({}), Retry::Idempotent, 1),
            (404, rate_limit_body("quotaExceeded"), Retry::Idempotent, 1),
        ];
        for (status, body, retry, hits) in cases {
            let server = MockServer::start_async().await;
            let mock = server
                .mock_async(|when, then| {
                    when.path("/x");
                    then.status(status).json_body(body.clone());
                })
                .await;
            let client = reqwest::Client::new();
            let error = send_with_retry(retry, || client.get(server.url("/x")))
                .await
                .unwrap_err();
            assert_eq!(mock.hits_async().await, hits, "{status} {body} {retry:?}");
            let HttpError::Status(failure) = error else {
                panic!("expected status failure");
            };
            assert_eq!(failure.status.as_u16(), status);
        }
    }

    #[tokio::test]
    async fn parses_google_error_message_and_reasons() {
        let server = MockServer::start_async().await;
        server
            .mock_async(|when, then| {
                when.path("/x");
                then.status(403)
                    .json_body(rate_limit_body("forbiddenForNonOrganizer"));
            })
            .await;
        let client = reqwest::Client::new();
        let Err(HttpError::Status(failure)) =
            send_with_retry(Retry::Idempotent, || client.get(server.url("/x"))).await
        else {
            panic!("expected status failure");
        };
        assert_eq!(failure.message.as_deref(), Some("slow down"));
        assert!(failure.has_reason(&["forbiddenForNonOrganizer"]));
        assert!(!failure.is_rate_limited());
    }

    #[test]
    fn backoff_is_exponential_with_bounded_jitter_and_honours_retry_after() {
        for attempt in 0..2 {
            let base = BASE_DELAY * 2u32.pow(attempt);
            let delay = backoff(None, attempt);
            assert!(delay >= base && delay <= base + base / 2, "{delay:?}");
        }
        assert_eq!(
            backoff(Some(Duration::from_secs(3)), 0),
            Duration::from_secs(3)
        );
        assert_eq!(backoff(Some(Duration::from_secs(99)), 0), MAX_RETRY_AFTER);
    }
}
