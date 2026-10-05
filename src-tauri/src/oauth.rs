use std::future::Future;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::task::JoinSet;

const MAX_REQUEST_LINE_BYTES: u64 = 8 * 1024;

struct PendingOAuth {
    listener: TcpListener,
    expected_state: String,
}

enum OAuthLifecycle {
    Idle,
    Pending(PendingOAuth),
    Waiting,
}

pub struct OAuthListener(Mutex<OAuthLifecycle>);

impl Default for OAuthListener {
    fn default() -> Self {
        Self(Mutex::new(OAuthLifecycle::Idle))
    }
}

struct ResetOAuthOnDrop<'a> {
    listener: &'a OAuthListener,
}

impl Drop for ResetOAuthOnDrop<'_> {
    fn drop(&mut self) {
        let mut lifecycle = self
            .listener
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *lifecycle = OAuthLifecycle::Idle;
    }
}

impl OAuthListener {
    fn start_flow(&self, expected_state: String) -> Result<u16, String> {
        if expected_state.len() < 32 || expected_state.len() > 256 {
            return Err("Invalid OAuth state".to_string());
        }

        let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
        let port = listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port();
        let mut lifecycle = self.0.lock().map_err(|error| error.to_string())?;
        if !matches!(*lifecycle, OAuthLifecycle::Idle) {
            return Err("An OAuth authorization is already in progress".to_string());
        }
        *lifecycle = OAuthLifecycle::Pending(PendingOAuth {
            listener,
            expected_state,
        });
        Ok(port)
    }

    fn cancel_pending(&self) -> Result<(), String> {
        let mut lifecycle = self.0.lock().map_err(|error| error.to_string())?;
        match &*lifecycle {
            OAuthLifecycle::Idle => Ok(()),
            OAuthLifecycle::Pending(_) => {
                *lifecycle = OAuthLifecycle::Idle;
                Ok(())
            }
            OAuthLifecycle::Waiting => {
                Err("OAuth authorization is already being awaited".to_string())
            }
        }
    }

    async fn wait_with<T, Fut>(
        &self,
        timeout: Duration,
        wait: impl FnOnce(PendingOAuth, Duration) -> Fut,
    ) -> Result<T, String>
    where
        Fut: Future<Output = Result<T, String>>,
    {
        let pending = {
            let mut lifecycle = self.0.lock().map_err(|error| error.to_string())?;
            match std::mem::replace(&mut *lifecycle, OAuthLifecycle::Waiting) {
                OAuthLifecycle::Pending(pending) => pending,
                OAuthLifecycle::Idle => {
                    *lifecycle = OAuthLifecycle::Idle;
                    return Err("No OAuth server running".to_string());
                }
                OAuthLifecycle::Waiting => {
                    *lifecycle = OAuthLifecycle::Waiting;
                    return Err("OAuth authorization is already being awaited".to_string());
                }
            }
        };

        let _reset = ResetOAuthOnDrop { listener: self };
        wait(pending, timeout).await
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum OAuthCallbackOutcome {
    Success { code: String },
    AccessDenied,
    Timeout,
    MalformedCallback,
    OAuthError { error: String },
}

#[tauri::command]
pub fn start_oauth_server(
    state: State<OAuthListener>,
    expected_state: String,
) -> Result<u16, String> {
    state.start_flow(expected_state)
}

#[tauri::command]
pub fn cancel_oauth_server(state: State<OAuthListener>) -> Result<(), String> {
    state.cancel_pending()
}

pub(crate) fn parse_oauth_callback_path(path: &str, expected_state: &str) -> OAuthCallbackOutcome {
    if !path.starts_with('/') {
        return OAuthCallbackOutcome::MalformedCallback;
    }

    let Ok(url) = url::Url::parse(&format!("http://localhost{path}")) else {
        return OAuthCallbackOutcome::MalformedCallback;
    };

    let codes: Vec<String> = url
        .query_pairs()
        .filter(|(key, _)| key == "code")
        .map(|(_, value)| value.into_owned())
        .collect();
    let errors: Vec<String> = url
        .query_pairs()
        .filter(|(key, _)| key == "error")
        .map(|(_, value)| value.into_owned())
        .collect();
    let states: Vec<String> = url
        .query_pairs()
        .filter(|(key, _)| key == "state")
        .map(|(_, value)| value.into_owned())
        .collect();

    if states.as_slice() != [expected_state] {
        return OAuthCallbackOutcome::MalformedCallback;
    }

    if !codes.is_empty() && !errors.is_empty() {
        return OAuthCallbackOutcome::MalformedCallback;
    }

    match (codes.as_slice(), errors.as_slice()) {
        ([code], []) if !code.is_empty() => OAuthCallbackOutcome::Success { code: code.clone() },
        ([], [error]) if error == "access_denied" => OAuthCallbackOutcome::AccessDenied,
        ([], [error]) if !error.is_empty() => OAuthCallbackOutcome::OAuthError {
            error: error.clone(),
        },
        _ => OAuthCallbackOutcome::MalformedCallback,
    }
}

fn parse_oauth_request_line(request_line: &str, expected_state: &str) -> OAuthCallbackOutcome {
    let mut parts = request_line.split_whitespace();
    let Some(method) = parts.next() else {
        return OAuthCallbackOutcome::MalformedCallback;
    };
    let Some(path) = parts.next() else {
        return OAuthCallbackOutcome::MalformedCallback;
    };
    let Some(version) = parts.next() else {
        return OAuthCallbackOutcome::MalformedCallback;
    };
    if method != "GET" || !version.starts_with("HTTP/") || parts.next().is_some() {
        return OAuthCallbackOutcome::MalformedCallback;
    }
    parse_oauth_callback_path(path, expected_state)
}

async fn send_browser_response(stream: &mut TcpStream, outcome: &OAuthCallbackOutcome) {
    let message = match outcome {
        OAuthCallbackOutcome::Success { .. } => {
            "Authorization response received. You can close this tab and return to the app."
        }
        OAuthCallbackOutcome::AccessDenied => {
            "Authorization was not granted. You can close this tab and return to the app."
        }
        OAuthCallbackOutcome::MalformedCallback | OAuthCallbackOutcome::OAuthError { .. } => {
            "Authorization could not be completed. You can close this tab and return to the app."
        }
        OAuthCallbackOutcome::Timeout => return,
    };
    let body = format!("<html><body><h2>Google authorization</h2><p>{message}</p></body></html>");
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[tauri::command]
pub async fn wait_oauth_code(
    state: State<'_, OAuthListener>,
    timeout_secs: Option<u64>,
) -> Result<OAuthCallbackOutcome, String> {
    let timeout = Duration::from_secs(timeout_secs.unwrap_or(120));
    state.wait_with(timeout, wait_for_oauth_callback).await
}

/// Accepts loopback connections until one carries the OAuth callback or the
/// timeout elapses. Connections are handled concurrently so an idle browser
/// preconnect cannot starve the real callback request.
async fn wait_for_oauth_callback(
    pending: PendingOAuth,
    timeout: Duration,
) -> Result<OAuthCallbackOutcome, String> {
    pending
        .listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let listener =
        tokio::net::TcpListener::from_std(pending.listener).map_err(|error| error.to_string())?;
    let expected_state: Arc<str> = pending.expected_state.into();
    let mut connections = JoinSet::new();
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            () = &mut deadline => return Ok(OAuthCallbackOutcome::Timeout),
            accepted = listener.accept() => {
                let (stream, _) = accepted.map_err(|error| error.to_string())?;
                connections.spawn(handle_connection(stream, Arc::clone(&expected_state)));
            }
            Some(handled) = connections.join_next() => {
                if let Ok(Some(outcome)) = handled {
                    return Ok(outcome);
                }
            }
        }
    }
}

/// Returns the outcome of a callback request, or `None` for anything else
/// (preconnects, favicon, other paths) so the wait continues.
async fn handle_connection(
    mut stream: TcpStream,
    expected_state: Arc<str>,
) -> Option<OAuthCallbackOutcome> {
    let mut request_line = String::new();
    BufReader::new((&mut stream).take(MAX_REQUEST_LINE_BYTES))
        .read_line(&mut request_line)
        .await
        .ok()?;
    if !is_callback_request(&request_line) {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return None;
    }
    let outcome = parse_oauth_request_line(&request_line, &expected_state);
    send_browser_response(&mut stream, &outcome).await;
    Some(outcome)
}

/// The redirect URI is the loopback root; a callback carries `code` or `error`.
fn is_callback_request(request_line: &str) -> bool {
    let Some(target) = request_line.split_whitespace().nth(1) else {
        return false;
    };
    url::Url::parse(&format!("http://localhost{target}")).is_ok_and(|url| {
        url.path() == "/"
            && url
                .query_pairs()
                .any(|(key, _)| key == "code" || key == "error")
    })
}

#[cfg(test)]
mod tests {
    use super::{
        parse_oauth_callback_path, parse_oauth_request_line, wait_for_oauth_callback,
        OAuthCallbackOutcome, OAuthListener,
    };
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    fn oauth_state(label: &str) -> String {
        format!("{label}-{}", "x".repeat(64))
    }

    async fn http_get(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream
            .write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    }

    #[tokio::test]
    async fn waits_past_preconnects_and_unrelated_requests_for_the_callback() {
        let state = OAuthListener::default();
        let expected_state = oauth_state("real");
        let port = state.start_flow(expected_state.clone()).unwrap();
        let browser = tokio::spawn(async move {
            let preconnect = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let favicon = http_get(port, "/favicon.ico").await;
            let no_code = http_get(port, &format!("/?state={expected_state}")).await;
            let callback = http_get(port, &format!("/?code=abc&state={expected_state}")).await;
            drop(preconnect);
            (favicon, no_code, callback)
        });

        let outcome = state
            .wait_with(Duration::from_secs(5), wait_for_oauth_callback)
            .await
            .unwrap();

        assert_eq!(
            outcome,
            OAuthCallbackOutcome::Success {
                code: "abc".to_string()
            }
        );
        let (favicon, no_code, callback) = browser.await.unwrap();
        assert!(favicon.starts_with("HTTP/1.1 404"));
        assert!(no_code.starts_with("HTTP/1.1 404"));
        assert!(callback.contains("Authorization response received"));
        state.start_flow(oauth_state("next")).unwrap();
    }

    #[tokio::test]
    async fn wait_times_out_without_a_callback() {
        let state = OAuthListener::default();
        state.start_flow(oauth_state("idle")).unwrap();

        let outcome = state
            .wait_with(Duration::from_millis(50), wait_for_oauth_callback)
            .await
            .unwrap();

        assert_eq!(outcome, OAuthCallbackOutcome::Timeout);
    }

    #[tokio::test]
    async fn second_start_does_not_replace_the_pending_flow() {
        let state = OAuthListener::default();
        let first_state = oauth_state("first");

        state.start_flow(first_state.clone()).unwrap();
        assert!(state.start_flow(oauth_state("second")).is_err());

        let observed_state = state
            .wait_with(Duration::from_secs(1), |pending, _| async move {
                Ok(pending.expected_state)
            })
            .await
            .unwrap();
        assert_eq!(observed_state, first_state);
    }

    #[test]
    fn cancelling_a_pending_flow_returns_the_listener_to_idle() {
        let state = OAuthListener::default();
        state.start_flow(oauth_state("abandoned")).unwrap();

        state.cancel_pending().unwrap();
        state.start_flow(oauth_state("retry")).unwrap();
    }

    #[tokio::test]
    async fn start_wait_and_cancel_are_rejected_while_a_wait_is_active() {
        let state = OAuthListener::default();
        state.start_flow(oauth_state("first")).unwrap();

        let attempts = state
            .wait_with(Duration::from_secs(1), |_, _| async {
                Ok((
                    state.start_flow(oauth_state("second")).is_err(),
                    state
                        .wait_with(Duration::from_secs(1), |_, _| async { Ok(()) })
                        .await
                        .is_err(),
                    state.cancel_pending().is_err(),
                ))
            })
            .await
            .unwrap();

        assert_eq!(attempts, (true, true, true));
        state.start_flow(oauth_state("after-wait")).unwrap();
    }

    #[tokio::test]
    async fn every_wait_result_returns_the_listener_to_idle() {
        let state = OAuthListener::default();
        for (index, result) in [
            Ok(OAuthCallbackOutcome::AccessDenied),
            Ok(OAuthCallbackOutcome::Timeout),
            Err("injected I/O error".to_string()),
        ]
        .into_iter()
        .enumerate()
        {
            state
                .start_flow(oauth_state(&format!("flow-{index}")))
                .unwrap();
            let observed = state
                .wait_with(Duration::from_secs(1), |_, _| async { result.clone() })
                .await;
            assert_eq!(observed, result);
        }
        state.start_flow(oauth_state("after-error")).unwrap();
    }

    #[test]
    fn parses_authorization_code_callback() {
        assert_eq!(
            parse_oauth_callback_path(
                "/callback?code=authorization%20code&scope=scope&state=expected-state",
                "expected-state"
            ),
            OAuthCallbackOutcome::Success {
                code: "authorization code".to_string()
            }
        );
    }

    #[test]
    fn parses_access_denied_callback() {
        assert_eq!(
            parse_oauth_callback_path(
                "/callback?error=access_denied&state=expected-state",
                "expected-state"
            ),
            OAuthCallbackOutcome::AccessDenied
        );
    }

    #[test]
    fn rejects_callback_without_code_or_error() {
        assert_eq!(
            parse_oauth_callback_path(
                "/callback?scope=scope&state=expected-state",
                "expected-state"
            ),
            OAuthCallbackOutcome::MalformedCallback
        );
    }

    #[test]
    fn rejects_empty_duplicate_or_conflicting_callback_values() {
        for path in [
            "/callback?code=&state=expected-state",
            "/callback?code=one&code=two&state=expected-state",
            "/callback?code=one&error=access_denied&state=expected-state",
            "not-a-relative-callback",
        ] {
            assert_eq!(
                parse_oauth_callback_path(path, "expected-state"),
                OAuthCallbackOutcome::MalformedCallback,
                "path: {path}"
            );
        }
    }

    #[test]
    fn preserves_other_explicit_oauth_errors() {
        assert_eq!(
            parse_oauth_callback_path(
                "/callback?error=server_error&state=expected-state",
                "expected-state"
            ),
            OAuthCallbackOutcome::OAuthError {
                error: "server_error".to_string()
            }
        );
    }

    #[test]
    fn rejects_malformed_http_request_line() {
        for line in [
            "POST /callback?code=one HTTP/1.1",
            "GET /callback?code=one",
            "GET /callback?code=one HTTP/1.1 extra",
        ] {
            assert_eq!(
                parse_oauth_request_line(line, "expected-state"),
                OAuthCallbackOutcome::MalformedCallback,
                "request line: {line}"
            );
        }
    }

    #[test]
    fn rejects_missing_or_mismatched_oauth_state() {
        for path in [
            "/callback?code=one",
            "/callback?code=one&state=wrong-state",
            "/callback?code=one&state=expected-state&state=expected-state",
        ] {
            assert_eq!(
                parse_oauth_callback_path(path, "expected-state"),
                OAuthCallbackOutcome::MalformedCallback,
                "path: {path}"
            );
        }
    }
}
