use crate::calendar_api::{
    CalendarApi, CalendarApiError, CalendarApiErrorCode, CalendarEventPatch, GoogleCalendarEvent,
};
use crate::calendar_store::{CalendarStore, StoredCalendarEvent};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventIdentity {
    pub calendar_id: String,
    pub event_id: String,
    pub recurring_event_id: Option<String>,
    pub original_start_time: Option<String>,
    pub etag: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceStudioEditRequest {
    pub identity: CalendarEventIdentity,
    pub studio_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceStudioEditPreflight {
    pub identity: CalendarEventIdentity,
    pub current_summary: String,
    pub proposed_summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesStudioEditRequest {
    pub selected_identity: CalendarEventIdentity,
    pub studio_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesStudioEditPreflight {
    pub calendar_id: String,
    pub selected_event_id: String,
    pub master_event_id: String,
    pub master_etag: String,
    pub current_summary: String,
    pub proposed_summary: String,
    pub instance_count: usize,
    pub title_exception_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesStudioEditApplied {
    pub calendar_id: String,
    pub master_event_id: String,
    pub proposed_summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesStudioEditResult {
    pub applied: SeriesStudioEditApplied,
    pub reconciliation_pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
pub enum OccurrenceValueEditOperation {
    SetStudents {
        #[serde(rename = "studentCount")]
        student_count: u64,
    },
    SetEuroOverride {
        #[serde(rename = "studentCount")]
        student_count: u64,
        #[serde(rename = "euroOverride")]
        euro_override: String,
    },
    UseConfiguredRate {
        #[serde(rename = "studentCount")]
        student_count: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceValueEditRequest {
    pub identity: CalendarEventIdentity,
    #[serde(flatten)]
    pub operation: OccurrenceValueEditOperation,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceValueEditPreflight {
    pub identity: CalendarEventIdentity,
    pub current_description: String,
    pub proposed_description: String,
    pub requires_confirmation: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEditedEvent {
    pub identity: CalendarEventIdentity,
    pub summary: String,
    pub description: String,
    pub start: String,
    pub end: String,
    pub status: String,
    pub updated: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CalendarEditErrorCode {
    InvalidRequest,
    ReadOnly,
    NotFound,
    Conflict,
    Unauthorized,
    PermissionDenied,
    RateLimited,
    Network,
    GoogleError,
    LocalError,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEditCommandError {
    pub code: CalendarEditErrorCode,
    pub message: String,
    pub retryable: bool,
}

impl CalendarEditCommandError {
    fn new(code: CalendarEditErrorCode, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code,
            message: message.into(),
            retryable,
        }
    }
}

impl From<CalendarApiError> for CalendarEditCommandError {
    fn from(error: CalendarApiError) -> Self {
        let (code, retryable) = match error.code {
            CalendarApiErrorCode::Unauthorized => (CalendarEditErrorCode::Unauthorized, false),
            CalendarApiErrorCode::PermissionDenied
            | CalendarApiErrorCode::ForbiddenForNonOrganizer
            | CalendarApiErrorCode::Forbidden => (CalendarEditErrorCode::PermissionDenied, false),
            CalendarApiErrorCode::RateLimited => (CalendarEditErrorCode::RateLimited, true),
            CalendarApiErrorCode::NotFound => (CalendarEditErrorCode::NotFound, false),
            CalendarApiErrorCode::Conflict => (CalendarEditErrorCode::Conflict, true),
            CalendarApiErrorCode::Network | CalendarApiErrorCode::Server => {
                (CalendarEditErrorCode::Network, true)
            }
            CalendarApiErrorCode::SyncTokenExpired | CalendarApiErrorCode::InvalidResponse => {
                (CalendarEditErrorCode::GoogleError, false)
            }
        };
        Self::new(code, error.message, retryable)
    }
}

fn rewrite_studio_summary(
    summary: &str,
    studio_name: &str,
) -> Result<String, CalendarEditCommandError> {
    let parts = summary.split('/').collect::<Vec<_>>();
    let studio_name = studio_name.trim();
    if !matches!(parts.len(), 2 | 3)
        || parts.iter().any(|part| part.trim().is_empty())
        || studio_name.is_empty()
        || studio_name.contains('/')
    {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "This event title is not in a supported studio/class format",
            false,
        ));
    }
    let slash = summary
        .find('/')
        .expect("validated summary contains a slash");
    let whitespace = summary[..slash]
        .chars()
        .rev()
        .take_while(|character| character.is_whitespace())
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>();
    Ok(format!("{studio_name}{whitespace}{}", &summary[slash..]))
}

fn validate_identity(identity: &CalendarEventIdentity) -> Result<&str, CalendarEditCommandError> {
    if identity.calendar_id.trim().is_empty() || identity.event_id.trim().is_empty() {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "This lesson is missing its Google Calendar identity",
            false,
        ));
    }
    identity
        .etag
        .as_deref()
        .filter(|etag| !etag.trim().is_empty())
        .ok_or_else(|| {
            CalendarEditCommandError::new(
                CalendarEditErrorCode::InvalidRequest,
                "Refresh the calendar before editing this lesson",
                false,
            )
        })
}

fn supported_description_override(description: &str) -> Option<Option<&str>> {
    let trimmed = description.trim();
    if !trimmed.is_empty() && trimmed.bytes().all(|byte| byte.is_ascii_digit()) {
        return Some(None);
    }
    let (students, override_part) = trimmed.split_once('/')?;
    if students.trim().is_empty()
        || !students.trim().bytes().all(|byte| byte.is_ascii_digit())
        || override_part.contains('/')
    {
        return None;
    }
    let override_part = override_part.trim();
    if override_part.len() < 4
        || !override_part
            .get(override_part.len() - 3..)?
            .eq_ignore_ascii_case("EUR")
    {
        return None;
    }
    let amount = override_part[..override_part.len() - 3].trim();
    let mut pieces = amount.split('.');
    let whole = pieces.next().unwrap_or_default();
    let fraction = pieces.next();
    if whole.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || fraction.is_some_and(|value| {
            value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit())
        })
        || pieces.next().is_some()
    {
        return None;
    }
    Some(Some(amount))
}

fn valid_student_count(student_count: u64) -> Result<u64, CalendarEditCommandError> {
    if student_count == 0 || student_count > 9_007_199_254_740_991 {
        Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "Students must be a positive whole number",
            false,
        ))
    } else {
        Ok(student_count)
    }
}

fn canonical_euro_override(value: &str) -> Result<String, CalendarEditCommandError> {
    let mut pieces = value.split('.');
    let whole = pieces.next().unwrap_or_default();
    let fraction = pieces.next();
    let valid_whole = whole == "0"
        || (!whole.starts_with('0') && whole.bytes().all(|byte| byte.is_ascii_digit()));
    let valid_fraction = fraction.map_or(true, |part| {
        matches!(part.len(), 1 | 2) && part.bytes().all(|byte| byte.is_ascii_digit())
    });
    if !valid_whole || whole.is_empty() || !valid_fraction || pieces.next().is_some() {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "Euros must be a non-negative amount with at most two decimals",
            false,
        ));
    }
    let raw_fraction = fraction.unwrap_or_default();
    let canonical_fraction = raw_fraction.trim_end_matches('0');
    let canonical = if canonical_fraction.is_empty() {
        whole.to_string()
    } else {
        format!("{whole}.{canonical_fraction}")
    };
    let cents_fraction = match raw_fraction.len() {
        0 => "00".to_string(),
        1 => format!("{raw_fraction}0"),
        _ => raw_fraction.to_string(),
    };
    let cents = format!("{whole}{cents_fraction}");
    if cents
        .parse::<u64>()
        .map_or(true, |value| value > 9_007_199_254_740_991)
    {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "Euro amount is too large",
            false,
        ));
    }
    Ok(canonical)
}

fn local_error(error: impl std::fmt::Display) -> CalendarEditCommandError {
    CalendarEditCommandError::new(CalendarEditErrorCode::LocalError, error.to_string(), true)
}

fn changed_conflict(subject: &str) -> CalendarEditCommandError {
    CalendarEditCommandError::new(
        CalendarEditErrorCode::Conflict,
        format!("This {subject} changed. Refresh the calendar and try again."),
        true,
    )
}

/// Loads the cached event for `identity` and checks it still has `etag`.
fn load_cached_event(
    store: &CalendarStore,
    identity: &CalendarEventIdentity,
    etag: &str,
) -> Result<StoredCalendarEvent, CalendarEditCommandError> {
    let cached = store
        .event(&identity.calendar_id, &identity.event_id)
        .map_err(local_error)?
        .ok_or_else(|| {
            CalendarEditCommandError::new(
                CalendarEditErrorCode::NotFound,
                "This lesson is no longer in the calendar cache",
                false,
            )
        })?;
    if cached.etag.as_deref() != Some(etag) {
        return Err(changed_conflict("lesson"));
    }
    Ok(cached)
}

/// Re-derives the studio rewrite of `current` for the studio named in
/// `proposed`, so apply only writes a title preflight could have produced.
fn verify_proposed_summary(current: &str, proposed: &str) -> Result<(), CalendarEditCommandError> {
    let studio_name = proposed.split('/').next().unwrap_or_default();
    if rewrite_studio_summary(current, studio_name)? == proposed {
        Ok(())
    } else {
        Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "The proposed title does not match this lesson",
            false,
        ))
    }
}

/// Apply only writes descriptions in the canonical `students[/amountEUR]` form.
fn verify_proposed_description(proposed: &str) -> Result<(), CalendarEditCommandError> {
    let students = proposed.split('/').next().unwrap_or_default();
    let valid = !proposed.contains(char::is_whitespace)
        && supported_description_override(proposed).is_some()
        && students
            .parse::<u64>()
            .is_ok_and(|count| students == count.to_string() && valid_student_count(count).is_ok());
    if valid {
        Ok(())
    } else {
        Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "The proposed description is not in a supported format",
            false,
        ))
    }
}

/// Fails early, before the user confirms an edit, when the calendar is
/// read-only. Apply relies on Google's 403 instead of repeating this lookup.
async fn require_writable_calendar(
    api: &impl CalendarApi,
    access_token: &str,
    calendar_id: &str,
) -> Result<(), CalendarEditCommandError> {
    let calendars = api.list_calendars(access_token).await?;
    let role = calendars
        .iter()
        .find(|calendar| calendar.id == calendar_id)
        .map(|calendar| calendar.access_role.as_str());
    if matches!(role, Some("owner" | "writer")) {
        Ok(())
    } else {
        Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::ReadOnly,
            "You only have read access to this calendar",
            false,
        ))
    }
}

pub async fn preflight_occurrence_studio_edit(
    store: &CalendarStore,
    api: &impl CalendarApi,
    access_token: &str,
    request: OccurrenceStudioEditRequest,
) -> Result<OccurrenceStudioEditPreflight, CalendarEditCommandError> {
    let etag = validate_identity(&request.identity)?;
    require_writable_calendar(api, access_token, &request.identity.calendar_id).await?;
    let cached = load_cached_event(store, &request.identity, etag)?;
    let proposed_summary = rewrite_studio_summary(&cached.summary, &request.studio_name)?;
    Ok(OccurrenceStudioEditPreflight {
        identity: request.identity,
        current_summary: cached.summary,
        proposed_summary,
    })
}

pub async fn apply_occurrence_studio_edit(
    store: &CalendarStore,
    api: &impl CalendarApi,
    access_token: &str,
    preflight: OccurrenceStudioEditPreflight,
) -> Result<CalendarEditedEvent, CalendarEditCommandError> {
    let _operation = crate::calendar_store::lock_calendar_operations().await;
    let etag = validate_identity(&preflight.identity)?;
    let cached = load_cached_event(store, &preflight.identity, etag)?;
    if cached.summary != preflight.current_summary {
        return Err(changed_conflict("lesson"));
    }
    verify_proposed_summary(&cached.summary, &preflight.proposed_summary)?;
    patch_cached_event(
        store,
        api,
        access_token,
        &preflight.identity,
        etag,
        CalendarEventPatch::Summary(preflight.proposed_summary),
    )
    .await
}

async fn patch_cached_event(
    store: &CalendarStore,
    api: &impl CalendarApi,
    access_token: &str,
    identity: &CalendarEventIdentity,
    etag: &str,
    patch: CalendarEventPatch,
) -> Result<CalendarEditedEvent, CalendarEditCommandError> {
    let response = api
        .patch_event(
            access_token,
            &identity.calendar_id,
            &identity.event_id,
            etag,
            patch,
        )
        .await?;
    let stored = stored_event_from_google(&identity.calendar_id, response)?;
    if stored.event_id != identity.event_id {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::GoogleError,
            "Google Calendar returned a different lesson",
            false,
        ));
    }
    store.upsert_event(&stored).map_err(local_error)?;
    Ok(edited_event(stored))
}

pub async fn preflight_series_studio_edit(
    store: &CalendarStore,
    api: &impl CalendarApi,
    access_token: &str,
    request: SeriesStudioEditRequest,
) -> Result<SeriesStudioEditPreflight, CalendarEditCommandError> {
    let selected_etag = validate_identity(&request.selected_identity)?;
    let master_event_id = request
        .selected_identity
        .recurring_event_id
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            CalendarEditCommandError::new(
                CalendarEditErrorCode::InvalidRequest,
                "This lesson is not part of a recurring series",
                false,
            )
        })?;
    require_writable_calendar(api, access_token, &request.selected_identity.calendar_id).await?;
    let selected = load_cached_event(store, &request.selected_identity, selected_etag)?;
    if selected.recurring_event_id.as_deref() != Some(master_event_id) {
        return Err(changed_conflict("lesson"));
    }
    let instances = store
        .list_series_instances(&request.selected_identity.calendar_id, master_event_id)
        .map_err(local_error)?;
    if instances.is_empty() {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::NotFound,
            "No loaded lessons belong to this recurring series",
            false,
        ));
    }
    let master = api
        .get_event(
            access_token,
            &request.selected_identity.calendar_id,
            master_event_id,
        )
        .await?;
    let master_etag = master
        .etag
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            CalendarEditCommandError::new(
                CalendarEditErrorCode::GoogleError,
                "Google Calendar returned a series without an ETag",
                false,
            )
        })?;
    if master.id != master_event_id {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::GoogleError,
            "Google Calendar returned a different recurring series",
            false,
        ));
    }
    let current_summary = master.summary.ok_or_else(|| {
        CalendarEditCommandError::new(
            CalendarEditErrorCode::GoogleError,
            "Google Calendar returned a series without a title",
            false,
        )
    })?;
    let proposed_summary = rewrite_studio_summary(&current_summary, &request.studio_name)?;
    let title_exception_count = instances
        .iter()
        .filter(|instance| instance.summary != current_summary)
        .count();
    Ok(SeriesStudioEditPreflight {
        calendar_id: request.selected_identity.calendar_id,
        selected_event_id: request.selected_identity.event_id,
        master_event_id: master_event_id.to_string(),
        master_etag,
        current_summary,
        proposed_summary,
        instance_count: instances.len(),
        title_exception_count,
    })
}

pub async fn apply_series_studio_edit(
    api: &impl CalendarApi,
    access_token: &str,
    preflight: SeriesStudioEditPreflight,
) -> Result<SeriesStudioEditApplied, CalendarEditCommandError> {
    let _operation = crate::calendar_store::lock_calendar_operations().await;
    let current = api
        .get_event(
            access_token,
            &preflight.calendar_id,
            &preflight.master_event_id,
        )
        .await?;
    if current.id != preflight.master_event_id
        || current.etag.as_deref() != Some(preflight.master_etag.as_str())
        || current.summary.as_deref() != Some(preflight.current_summary.as_str())
    {
        return Err(changed_conflict("recurring series"));
    }
    verify_proposed_summary(&preflight.current_summary, &preflight.proposed_summary)?;
    let response = api
        .patch_event(
            access_token,
            &preflight.calendar_id,
            &preflight.master_event_id,
            &preflight.master_etag,
            CalendarEventPatch::Summary(preflight.proposed_summary.clone()),
        )
        .await?;
    if response.id != preflight.master_event_id
        || response.summary.as_deref() != Some(preflight.proposed_summary.as_str())
    {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::GoogleError,
            "Google Calendar returned an unexpected recurring series",
            false,
        ));
    }
    Ok(SeriesStudioEditApplied {
        calendar_id: preflight.calendar_id,
        master_event_id: preflight.master_event_id,
        proposed_summary: preflight.proposed_summary,
    })
}

pub async fn preflight_occurrence_value_edit(
    store: &CalendarStore,
    api: &impl CalendarApi,
    access_token: &str,
    request: OccurrenceValueEditRequest,
) -> Result<OccurrenceValueEditPreflight, CalendarEditCommandError> {
    let etag = validate_identity(&request.identity)?;
    require_writable_calendar(api, access_token, &request.identity.calendar_id).await?;
    let cached = load_cached_event(store, &request.identity, etag)?;

    let supported = supported_description_override(&cached.description);
    let requires_confirmation = supported.is_none();
    let proposed_description = match request.operation {
        OccurrenceValueEditOperation::SetStudents { student_count } => {
            let student_count = valid_student_count(student_count)?;
            match supported.flatten() {
                Some(euros) => format!("{student_count}/{euros}EUR"),
                None => student_count.to_string(),
            }
        }
        OccurrenceValueEditOperation::SetEuroOverride {
            student_count,
            euro_override,
        } => format!(
            "{}/{}EUR",
            valid_student_count(student_count)?,
            canonical_euro_override(&euro_override)?
        ),
        OccurrenceValueEditOperation::UseConfiguredRate { student_count } => {
            valid_student_count(student_count)?.to_string()
        }
    };

    Ok(OccurrenceValueEditPreflight {
        identity: request.identity,
        current_description: cached.description,
        proposed_description,
        requires_confirmation,
    })
}

pub async fn apply_occurrence_value_edit(
    store: &CalendarStore,
    api: &impl CalendarApi,
    access_token: &str,
    preflight: OccurrenceValueEditPreflight,
    confirm_unsupported_replacement: bool,
) -> Result<CalendarEditedEvent, CalendarEditCommandError> {
    let _operation = crate::calendar_store::lock_calendar_operations().await;
    let etag = validate_identity(&preflight.identity)?;
    let cached = load_cached_event(store, &preflight.identity, etag)?;
    if cached.description != preflight.current_description {
        return Err(changed_conflict("lesson"));
    }
    // Recomputed from the cached event; the client-supplied flag is ignored.
    let requires_confirmation = supported_description_override(&cached.description).is_none();
    if requires_confirmation && !confirm_unsupported_replacement {
        return Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::InvalidRequest,
            "Confirm replacement of the existing calendar description",
            false,
        ));
    }
    verify_proposed_description(&preflight.proposed_description)?;
    patch_cached_event(
        store,
        api,
        access_token,
        &preflight.identity,
        etag,
        CalendarEventPatch::Description(preflight.proposed_description),
    )
    .await
}

fn stored_event_from_google(
    calendar_id: &str,
    event: GoogleCalendarEvent,
) -> Result<StoredCalendarEvent, CalendarEditCommandError> {
    let start = event
        .start
        .as_ref()
        .and_then(|value| value.date_time.clone());
    let end = event.end.as_ref().and_then(|value| value.date_time.clone());
    let complete = !event.id.trim().is_empty()
        && event.summary.is_some()
        && event
            .etag
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());
    match (start, end) {
        (Some(start), Some(end)) if complete => Ok(crate::calendar_sync::stored_event(
            calendar_id,
            &event,
            start,
            end,
        )),
        _ => Err(CalendarEditCommandError::new(
            CalendarEditErrorCode::GoogleError,
            "Google Calendar returned an incomplete lesson",
            false,
        )),
    }
}

fn edited_event(event: StoredCalendarEvent) -> CalendarEditedEvent {
    CalendarEditedEvent {
        identity: CalendarEventIdentity {
            calendar_id: event.calendar_id,
            event_id: event.event_id,
            recurring_event_id: event.recurring_event_id,
            original_start_time: event.original_start_time,
            etag: event.etag,
        },
        summary: event.summary,
        description: event.description,
        start: event.start_ts,
        end: event.end_ts,
        status: event.status,
        updated: event.updated_ts,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar_api::{
        CalendarApi, CalendarApiError, CalendarEventPatch, GoogleCalendarEvent,
        GoogleCalendarEventsPage, GoogleCalendarListEntry, GoogleEventDateTime,
    };
    use crate::calendar_store::{CalendarStore, StoredCalendarEvent};
    use async_trait::async_trait;
    use std::sync::Mutex;
    use tokio::sync::Notify;

    struct PausedSync {
        event: GoogleCalendarEvent,
        started: Notify,
        resume: Notify,
    }

    struct FakeCalendarApi {
        calendars: Vec<GoogleCalendarListEntry>,
        patched: Mutex<Vec<(String, String, String, CalendarEventPatch)>>,
        sync: Option<PausedSync>,
    }

    #[async_trait]
    impl CalendarApi for FakeCalendarApi {
        async fn list_events_page(
            &self,
            _access_token: &str,
            _calendar_id: &str,
            _sync_token: Option<&str>,
            _page_token: Option<&str>,
        ) -> Result<GoogleCalendarEventsPage, CalendarApiError> {
            let sync = self.sync.as_ref().expect("test configured a sync page");
            sync.started.notify_one();
            sync.resume.notified().await;
            Ok(GoogleCalendarEventsPage {
                items: vec![sync.event.clone()],
                next_page_token: None,
                next_sync_token: Some("after-sync".to_string()),
            })
        }

        async fn list_calendars(
            &self,
            _access_token: &str,
        ) -> Result<Vec<GoogleCalendarListEntry>, CalendarApiError> {
            Ok(self.calendars.clone())
        }

        async fn get_event(
            &self,
            _access_token: &str,
            _calendar_id: &str,
            event_id: &str,
        ) -> Result<GoogleCalendarEvent, CalendarApiError> {
            assert_eq!(event_id, "series-master");
            Ok(GoogleCalendarEvent {
                id: event_id.to_string(),
                etag: Some("master-etag".to_string()),
                recurring_event_id: None,
                original_start_time: None,
                summary: Some("Old Studio / Flow".to_string()),
                description: Some("8".to_string()),
                status: Some("confirmed".to_string()),
                start: Some(GoogleEventDateTime {
                    date_time: Some("2026-08-16T09:00:00+02:00".to_string()),
                    date: None,
                }),
                end: Some(GoogleEventDateTime {
                    date_time: Some("2026-08-16T10:00:00+02:00".to_string()),
                    date: None,
                }),
                updated: Some("2026-08-15T12:00:00Z".to_string()),
            })
        }

        async fn patch_event(
            &self,
            _access_token: &str,
            calendar_id: &str,
            event_id: &str,
            etag: &str,
            patch: CalendarEventPatch,
        ) -> Result<GoogleCalendarEvent, CalendarApiError> {
            self.patched.lock().unwrap().push((
                calendar_id.to_string(),
                event_id.to_string(),
                etag.to_string(),
                patch.clone(),
            ));
            let (summary, description) = match patch {
                CalendarEventPatch::Summary(summary) => (summary, "5".to_string()),
                CalendarEventPatch::Description(description) => {
                    ("Old Studio / Flow".to_string(), description)
                }
            };
            Ok(GoogleCalendarEvent {
                id: event_id.to_string(),
                etag: Some("etag-new".to_string()),
                recurring_event_id: None,
                original_start_time: None,
                summary: Some(summary),
                description: Some(description),
                status: Some("confirmed".to_string()),
                start: Some(GoogleEventDateTime {
                    date_time: Some("2026-08-16T09:00:00+02:00".to_string()),
                    date: None,
                }),
                end: Some(GoogleEventDateTime {
                    date_time: Some("2026-08-16T10:00:00+02:00".to_string()),
                    date: None,
                }),
                updated: Some("2026-08-15T12:00:00Z".to_string()),
            })
        }
    }

    fn store() -> CalendarStore {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "lotus-calendar-edit-{}-{id}.sqlite",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        CalendarStore::open(path).unwrap()
    }

    fn cached_event() -> StoredCalendarEvent {
        StoredCalendarEvent {
            calendar_id: "calendar-1".to_string(),
            event_id: "instance-1".to_string(),
            recurring_event_id: None,
            original_start_time: None,
            etag: Some("etag-old".to_string()),
            summary: "Old Studio / Flow".to_string(),
            description: "5".to_string(),
            start_ts: "2026-08-16T09:00:00+02:00".to_string(),
            end_ts: "2026-08-16T10:00:00+02:00".to_string(),
            updated_ts: Some("2026-08-01T12:00:00Z".to_string()),
            status: "confirmed".to_string(),
        }
    }

    fn api(access_role: &str) -> FakeCalendarApi {
        FakeCalendarApi {
            calendars: vec![GoogleCalendarListEntry {
                id: "calendar-1".to_string(),
                summary: "Teaching".to_string(),
                access_role: access_role.to_string(),
            }],
            patched: Mutex::new(Vec::new()),
            sync: None,
        }
    }

    fn identity() -> CalendarEventIdentity {
        CalendarEventIdentity {
            calendar_id: "calendar-1".to_string(),
            event_id: "instance-1".to_string(),
            recurring_event_id: None,
            original_start_time: None,
            etag: Some("etag-old".to_string()),
        }
    }

    fn studio_request() -> OccurrenceStudioEditRequest {
        OccurrenceStudioEditRequest {
            identity: identity(),
            studio_name: "New Studio".to_string(),
        }
    }

    fn value_request(operation: OccurrenceValueEditOperation) -> OccurrenceValueEditRequest {
        OccurrenceValueEditRequest {
            identity: identity(),
            operation,
        }
    }

    fn store_with(description: &str) -> CalendarStore {
        let store = store();
        let mut event = cached_event();
        event.description = description.to_string();
        store.upsert_event(&event).unwrap();
        store
    }

    #[tokio::test]
    async fn occurrence_edit_survives_an_older_in_flight_sync() {
        for full_sync in [true, false] {
            for value_edit in [true, false] {
                let store = store_with("5");
                let mut old = cached_event();
                // Equal clocks cannot establish event revision ordering.
                old.updated_ts = Some("2026-08-15T12:00:00Z".to_string());
                if !full_sync {
                    store
                        .replace_calendar("calendar-1", &[old.clone()], "before-sync", "now")
                        .unwrap();
                }
                let mut api = api("owner");
                api.sync = Some(PausedSync {
                    event: GoogleCalendarEvent {
                        id: old.event_id,
                        etag: old.etag,
                        recurring_event_id: None,
                        original_start_time: None,
                        summary: Some(old.summary),
                        description: Some(old.description),
                        status: Some(old.status),
                        start: Some(GoogleEventDateTime {
                            date_time: Some(old.start_ts),
                            date: None,
                        }),
                        end: Some(GoogleEventDateTime {
                            date_time: Some(old.end_ts),
                            date: None,
                        }),
                        updated: old.updated_ts,
                    },
                    started: Notify::new(),
                    resume: Notify::new(),
                });
                let paused = api.sync.as_ref().unwrap();
                let syncing = crate::calendar_sync::sync_calendar_with_client(
                    &store,
                    &api,
                    "calendar-1",
                    "token",
                );
                tokio::pin!(syncing);
                tokio::select! {
                    biased;
                    _ = paused.started.notified() => {}
                    result = &mut syncing => panic!("sync completed before release: {result:?}"),
                }

                let editing = async {
                    if value_edit {
                        let preflight = preflight_occurrence_value_edit(
                            &store,
                            &api,
                            "token",
                            value_request(OccurrenceValueEditOperation::SetStudents {
                                student_count: 9,
                            }),
                        )
                        .await
                        .unwrap();
                        apply_occurrence_value_edit(&store, &api, "token", preflight, false)
                            .await
                            .unwrap();
                    } else {
                        let preflight = preflight_occurrence_studio_edit(
                            &store,
                            &api,
                            "token",
                            studio_request(),
                        )
                        .await
                        .unwrap();
                        apply_occurrence_studio_edit(&store, &api, "token", preflight)
                            .await
                            .unwrap();
                    }
                };
                let resume_sync = async {
                    // Poll editing first while sync is paused, without timers or threads.
                    tokio::task::yield_now().await;
                    paused.resume.notify_one();
                    syncing.await.unwrap();
                };
                tokio::join!(biased; resume_sync, editing);
                let cached = store.event("calendar-1", "instance-1").unwrap().unwrap();
                assert_eq!(cached.etag.as_deref(), Some("etag-new"));
                if value_edit {
                    assert_eq!(cached.description, "9");
                } else {
                    assert_eq!(cached.summary, "New Studio / Flow");
                }
            }
        }
    }

    #[tokio::test]
    async fn occurrence_studio_update_targets_the_instance_and_exact_etag() {
        let store = store_with("5");
        let preflight =
            preflight_occurrence_studio_edit(&store, &api("owner"), "token", studio_request())
                .await
                .unwrap();
        assert_eq!(preflight.current_summary, "Old Studio / Flow");
        assert_eq!(preflight.proposed_summary, "New Studio / Flow");

        // Apply does not repeat the calendar-role lookup; Google enforces access.
        let api = api("reader");
        let saved = apply_occurrence_studio_edit(&store, &api, "token", preflight)
            .await
            .unwrap();

        assert_eq!(saved.summary, "New Studio / Flow");
        assert_eq!(saved.identity.etag.as_deref(), Some("etag-new"));
        assert_eq!(
            api.patched.into_inner().unwrap(),
            vec![(
                "calendar-1".to_string(),
                "instance-1".to_string(),
                "etag-old".to_string(),
                CalendarEventPatch::Summary("New Studio / Flow".to_string()),
            )]
        );
        assert_eq!(
            store
                .event("calendar-1", "instance-1")
                .unwrap()
                .unwrap()
                .summary,
            "New Studio / Flow"
        );
    }

    #[tokio::test]
    async fn preflight_rejects_a_read_only_calendar() {
        let error = preflight_occurrence_studio_edit(
            &store_with("5"),
            &api("reader"),
            "token",
            studio_request(),
        )
        .await
        .unwrap_err();

        assert_eq!(error.code, CalendarEditErrorCode::ReadOnly);
    }

    #[tokio::test]
    async fn apply_rejects_client_tampered_titles_and_descriptions() {
        let store = store_with("5");
        let api = api("owner");
        let mut studio = preflight_occurrence_studio_edit(&store, &api, "token", studio_request())
            .await
            .unwrap();
        studio.proposed_summary = "New Studio / Other Class".to_string();
        let error = apply_occurrence_studio_edit(&store, &api, "token", studio)
            .await
            .unwrap_err();
        assert_eq!(error.code, CalendarEditErrorCode::InvalidRequest);

        for tampered in ["anything at all", "0", "5/30EUR extra", "05"] {
            let mut value = preflight_occurrence_value_edit(
                &store,
                &api,
                "token",
                value_request(OccurrenceValueEditOperation::SetStudents { student_count: 9 }),
            )
            .await
            .unwrap();
            value.proposed_description = tampered.to_string();
            let error = apply_occurrence_value_edit(&store, &api, "token", value, true)
                .await
                .unwrap_err();
            assert_eq!(
                error.code,
                CalendarEditErrorCode::InvalidRequest,
                "{tampered}"
            );
        }
        assert!(api.patched.into_inner().unwrap().is_empty());
    }

    #[tokio::test]
    async fn occurrence_values_preserve_overrides_and_are_canonical() {
        let store = store_with("5 / 30.50 eur");
        let api = api("writer");
        for (operation, expected) in [
            (
                OccurrenceValueEditOperation::SetStudents { student_count: 12 },
                "12/30.50EUR",
            ),
            (
                OccurrenceValueEditOperation::SetEuroOverride {
                    student_count: 5,
                    euro_override: "30.50".to_string(),
                },
                "5/30.5EUR",
            ),
            (
                OccurrenceValueEditOperation::UseConfiguredRate { student_count: 5 },
                "5",
            ),
        ] {
            let preflight =
                preflight_occurrence_value_edit(&store, &api, "token", value_request(operation))
                    .await
                    .unwrap();
            assert_eq!(preflight.proposed_description, expected);
            assert!(!preflight.requires_confirmation);
        }

        let preflight = preflight_occurrence_value_edit(
            &store,
            &api,
            "token",
            value_request(OccurrenceValueEditOperation::SetStudents { student_count: 12 }),
        )
        .await
        .unwrap();
        let saved = apply_occurrence_value_edit(&store, &api, "token", preflight, false)
            .await
            .unwrap();
        assert_eq!(saved.description, "12/30.50EUR");
        assert_eq!(
            api.patched.into_inner().unwrap(),
            vec![(
                "calendar-1".to_string(),
                "instance-1".to_string(),
                "etag-old".to_string(),
                CalendarEventPatch::Description("12/30.50EUR".to_string()),
            )]
        );
    }

    #[tokio::test]
    async fn unsupported_description_requires_confirmation_even_if_the_client_says_otherwise() {
        for description in ["students: 5", "2/€50", "2/💶💶"] {
            let store = store_with(description);
            let api = api("owner");

            let mut preflight = preflight_occurrence_value_edit(
                &store,
                &api,
                "token",
                value_request(OccurrenceValueEditOperation::SetStudents { student_count: 9 }),
            )
            .await
            .unwrap();
            assert_eq!(preflight.proposed_description, "9");
            assert!(preflight.requires_confirmation);

            preflight.requires_confirmation = false;
            let error =
                apply_occurrence_value_edit(&store, &api, "token", preflight.clone(), false)
                    .await
                    .unwrap_err();
            assert_eq!(error.code, CalendarEditErrorCode::InvalidRequest);
            assert!(api.patched.lock().unwrap().is_empty());

            apply_occurrence_value_edit(&store, &api, "token", preflight, true)
                .await
                .unwrap();
            assert_eq!(api.patched.into_inner().unwrap().len(), 1);
        }
    }

    #[tokio::test]
    async fn series_studio_edit_uses_master_etag_and_reports_title_exceptions() {
        let store = store();
        for (event_id, summary) in [
            ("instance-1", "Old Studio / Flow"),
            ("instance-2", "Cover Studio / Flow"),
        ] {
            let mut event = cached_event();
            event.event_id = event_id.to_string();
            event.recurring_event_id = Some("series-master".to_string());
            event.summary = summary.to_string();
            store.upsert_event(&event).unwrap();
        }
        let api = api("owner");
        let mut selected_identity = identity();
        selected_identity.recurring_event_id = Some("series-master".to_string());
        let preflight = preflight_series_studio_edit(
            &store,
            &api,
            "token",
            SeriesStudioEditRequest {
                selected_identity,
                studio_name: "New Studio".to_string(),
            },
        )
        .await
        .unwrap();

        assert_eq!(preflight.master_etag, "master-etag");
        assert_eq!(preflight.proposed_summary, "New Studio / Flow");
        assert_eq!(preflight.instance_count, 2);
        assert_eq!(preflight.title_exception_count, 1);

        let mut tampered = preflight.clone();
        tampered.proposed_summary = "New Studio / Other".to_string();
        assert_eq!(
            apply_series_studio_edit(&api, "token", tampered)
                .await
                .unwrap_err()
                .code,
            CalendarEditErrorCode::InvalidRequest
        );

        apply_series_studio_edit(&api, "token", preflight)
            .await
            .unwrap();
        assert_eq!(
            api.patched.into_inner().unwrap(),
            vec![(
                "calendar-1".to_string(),
                "series-master".to_string(),
                "master-etag".to_string(),
                CalendarEventPatch::Summary("New Studio / Flow".to_string()),
            )]
        );
    }
}
