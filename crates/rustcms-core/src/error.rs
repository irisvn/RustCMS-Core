//! Application error type and its Laravel-compatible JSON rendering.

use std::collections::BTreeMap;
use std::panic::Location;
use std::sync::Arc;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use crate::i18n::Issue;

/// Result alias used across rustcms.
pub type AppResult<T> = Result<T, AppError>;

/// Field-level and form-level validation messages (rendered as HTTP 422).
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationErrors {
    /// Messages keyed by field name.
    pub errors: BTreeMap<String, Vec<String>>,
    /// Messages that do not belong to a single field.
    pub form_errors: Vec<String>,
}

impl ValidationErrors {
    /// Creates an empty error bag.
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a message for `field`.
    pub fn add(&mut self, field: impl Into<String>, message: impl Into<String>) {
        self.errors.entry(field.into()).or_default().push(message.into());
    }

    /// Adds a form-level message.
    pub fn add_form(&mut self, message: impl Into<String>) {
        self.form_errors.push(message.into());
    }

    /// Returns `true` when no message was recorded.
    pub fn is_empty(&self) -> bool {
        self.errors.is_empty() && self.form_errors.is_empty()
    }

    /// Shorthand for a bag holding a single field message.
    pub fn field(field: impl Into<String>, message: impl Into<String>) -> Self {
        let mut bag = Self::new();
        bag.add(field, message);
        bag
    }

    /// The issue (stable code and parameters) of every field message, in order.
    pub fn issues(&self) -> BTreeMap<String, Vec<Issue>> {
        self.errors
            .iter()
            .map(|(field, messages)| (field.clone(), messages.iter().map(|m| Issue::of(m)).collect()))
            .collect()
    }

    /// The issue of every form-level message, in order.
    pub fn form_issues(&self) -> Vec<Issue> {
        self.form_errors.iter().map(|m| Issue::of(m)).collect()
    }

    /// Converts into `Err(AppError::Validation)` when not empty.
    pub fn into_result(self) -> AppResult<()> {
        if self.is_empty() { Ok(()) } else { Err(AppError::Validation(self)) }
    }
}

/// Every error a rustcms handler can return.
///
/// Internal details (database messages, panics) are logged, never rendered.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// 400: malformed request (e.g. invalid JSON).
    #[error("bad request: {0}")]
    BadRequest(String),
    /// 401: no valid credential.
    #[error("unauthenticated")]
    Unauthenticated,
    /// 403: authenticated but not allowed.
    #[error("forbidden")]
    Forbidden,
    /// The CSRF token is missing or wrong (403): fetch a new one, do not replay blindly.
    #[error("CSRF token mismatch")]
    CsrfMismatch,
    /// 404: resource or record not found (also used for records outside the user's scope).
    #[error("not found")]
    NotFound,
    /// 405: route exists but not for this method.
    #[error("method not allowed")]
    MethodNotAllowed,
    /// 409: the write could not run now (e.g. a lock wait timed out); nothing
    /// was applied and it may be retried. `code` is the stable error code.
    #[error("conflict: {code}")]
    Conflict {
        /// Stable machine-readable code (`write_conflict`, …).
        code: &'static str,
        /// Which conflict, for clients that explain it (`busy`, `upload_expired`, …).
        reason: &'static str,
        /// Human message.
        message: &'static str,
    },
    /// 413: request body exceeds the configured limit.
    #[error("payload too large")]
    PayloadTooLarge,
    /// 429: rate limit exceeded; retry after the given number of seconds.
    #[error("too many requests")]
    TooManyRequests {
        /// Seconds until the limit resets (`Retry-After`).
        retry_after: u64,
    },
    /// 422: input rejected.
    #[error("validation failed")]
    Validation(ValidationErrors),
    /// 500: anything unexpected. The message is logged only (and shown by the
    /// local debug page, see [`InternalError`]).
    #[error("internal error: {0}")]
    Internal(InternalError),
}

impl AppError {
    /// Wraps any displayable error as an internal error, recording where it
    /// was called (write `.map_err(|e| AppError::internal(e))` or use `?` to
    /// record your own line: a function path records the standard library's).
    #[track_caller]
    pub fn internal<E: std::fmt::Display>(err: E) -> Self {
        Self::Internal(InternalError::with_type(err.to_string(), std::any::type_name::<E>(), Vec::new()))
    }

    /// Like [`internal`](Self::internal), also recording the error's
    /// [`source`](std::error::Error::source) chain as its causes.
    #[track_caller]
    pub fn internal_error<E: std::error::Error>(err: E) -> Self {
        let causes = causes(err.source());
        Self::Internal(InternalError::with_type(err.to_string(), std::any::type_name::<E>(), causes))
    }

    /// HTTP status for this error.
    pub fn status(&self) -> StatusCode {
        match self {
            Self::BadRequest(_) => StatusCode::BAD_REQUEST,
            Self::Unauthenticated => StatusCode::UNAUTHORIZED,
            Self::Forbidden | Self::CsrfMismatch => StatusCode::FORBIDDEN,
            Self::NotFound => StatusCode::NOT_FOUND,
            Self::Conflict { .. } => StatusCode::CONFLICT,
            Self::MethodNotAllowed => StatusCode::METHOD_NOT_ALLOWED,
            Self::PayloadTooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            Self::Validation(_) => StatusCode::UNPROCESSABLE_ENTITY,
            Self::TooManyRequests { .. } => StatusCode::TOO_MANY_REQUESTS,
            Self::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    /// Stable machine-readable code.
    pub fn code(&self) -> &'static str {
        match self {
            Self::BadRequest(_) => "bad_request",
            Self::Unauthenticated => "unauthenticated",
            Self::Forbidden => "forbidden",
            Self::CsrfMismatch => "csrf_mismatch",
            Self::NotFound => "not_found",
            Self::Conflict { code, .. } => code,
            Self::MethodNotAllowed => "method_not_allowed",
            Self::PayloadTooLarge => "payload_too_large",
            Self::Validation(_) => "validation_failed",
            Self::TooManyRequests { .. } => "too_many_requests",
            Self::Internal(_) => "internal_error",
        }
    }
}

impl From<ValidationErrors> for AppError {
    fn from(errors: ValidationErrors) -> Self {
        Self::Validation(errors)
    }
}

impl From<sea_orm::DbErr> for AppError {
    /// Lock waits that timed out, a busy SQLite database, deadlocks and
    /// serialization failures roll the write back: 409 `write_conflict` (nothing
    /// applied, retryable). Anything else is an internal error.
    #[track_caller]
    fn from(err: sea_orm::DbErr) -> Self {
        if retryable(&err) {
            return Self::Conflict {
                code: "write_conflict",
                reason: "busy",
                message: "Another change to the same data is in progress. Nothing was saved; try again.",
            };
        }
        Self::internal_error(err)
    }
}

/// At most this many causes are kept, each at most [`MAX_TEXT`] characters.
const MAX_CAUSES: usize = 10;
/// Longest message or cause kept (characters).
const MAX_TEXT: usize = 4_000;

fn bounded(mut text: String) -> String {
    if let Some((cut, _)) = text.char_indices().nth(MAX_TEXT) {
        text.truncate(cut);
        text.push('…');
    }
    text
}

fn causes(mut source: Option<&(dyn std::error::Error + 'static)>) -> Vec<String> {
    let mut causes = Vec::new();
    while let Some(err) = source {
        if causes.len() == MAX_CAUSES {
            break;
        }
        causes.push(bounded(err.to_string()));
        source = err.source();
    }
    causes
}

/// The details of an [`AppError::Internal`]: its message, the Rust type it
/// came from, where it was made, its causes and (while the local debug page
/// is on) a backtrace.
///
/// None of it is sent to clients, except by the debug page (`APP_DEBUG=true`,
/// `APP_ENV=local`, a loopback client: see the errors guide). Logs carry the
/// message and the location.
#[derive(Clone)]
pub struct InternalError {
    message: String,
    type_name: &'static str,
    location: &'static Location<'static>,
    causes: Vec<String>,
    trace: Option<Arc<backtrace::Backtrace>>,
}

impl InternalError {
    /// An internal error with `message`, made here.
    #[track_caller]
    pub fn new(message: impl Into<String>) -> Self {
        Self::with_type(message.into(), "", Vec::new())
    }

    #[track_caller]
    fn with_type(message: String, type_name: &'static str, causes: Vec<String>) -> Self {
        // A bare message is not a type worth naming.
        let type_name = match type_name {
            "&str" | "alloc::string::String" | "&alloc::string::String" => "",
            name => name,
        };
        Self {
            message: bounded(message),
            type_name,
            location: Location::caller(),
            causes,
            trace: crate::http::debug::capturing().then(|| Arc::new(backtrace::Backtrace::new_unresolved())),
        }
    }

    /// The message (logged, never sent outside the debug page).
    pub fn message(&self) -> &str {
        &self.message
    }

    /// The Rust type of the wrapped error (`sea_orm::error::DbErr`), empty
    /// when it was only a message.
    pub fn type_name(&self) -> &'static str {
        self.type_name
    }

    /// Where it was made: the `?`, or the call to [`AppError::internal`].
    pub fn location(&self) -> &'static Location<'static> {
        self.location
    }

    /// The messages of the error's sources, outermost first.
    pub fn causes(&self) -> &[String] {
        &self.causes
    }

    /// Rewrites the message and every cause with `clean` (remove secrets a
    /// message may quote before it is logged or shown on the debug page).
    pub fn redact(mut self, clean: impl Fn(&mut String)) -> Self {
        clean(&mut self.message);
        self.causes.iter_mut().for_each(&clean);
        self
    }

    pub(crate) fn trace(&self) -> Option<&Arc<backtrace::Backtrace>> {
        self.trace.as_ref()
    }
}

impl std::fmt::Display for InternalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::fmt::Debug for InternalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("InternalError")
            .field("message", &self.message)
            .field("type_name", &self.type_name)
            .field("location", &format_args!("{}", self.location))
            .field("causes", &self.causes)
            .finish_non_exhaustive()
    }
}

impl From<String> for InternalError {
    #[track_caller]
    fn from(message: String) -> Self {
        Self::new(message)
    }
}

impl From<&str> for InternalError {
    #[track_caller]
    fn from(message: &str) -> Self {
        Self::new(message)
    }
}

/// Whether the database rolled the write back because of other writers: lock
/// wait timeouts, deadlocks, serialization failures, a busy SQLite database.
/// Decided by SQLSTATE (PostgreSQL) and error number (MySQL) where the driver
/// gives one, by the message otherwise.
fn retryable(err: &sea_orm::DbErr) -> bool {
    #[cfg(any(feature = "sqlite", feature = "postgres", feature = "mysql"))]
    if let Some(retryable) = retryable_code(err) {
        return retryable;
    }
    const MESSAGES: [&str; 6] = [
        "lock timeout",
        "deadlock detected",
        "could not serialize access",
        "database is locked",
        "Lock wait timeout exceeded",
        "Deadlock found when trying to get lock",
    ];
    let text = err.to_string();
    MESSAGES.iter().any(|m| text.contains(m))
}

/// The driver's verdict, when it has one (`None`: decide by the message).
#[cfg(any(feature = "sqlite", feature = "postgres", feature = "mysql"))]
fn retryable_code(err: &sea_orm::DbErr) -> Option<bool> {
    use sea_orm::{DbErr, RuntimeErr};
    if let DbErr::Exec(RuntimeErr::SqlxError(e))
    | DbErr::Query(RuntimeErr::SqlxError(e))
    | DbErr::Conn(RuntimeErr::SqlxError(e)) = err
        && let sea_orm::sqlx::Error::Database(db) = e.as_ref()
    {
        #[cfg(feature = "mysql")]
        if let Some(mysql) = db.try_downcast_ref::<sea_orm::sqlx::mysql::MySqlDatabaseError>() {
            // 1205 lock wait timeout, 1213 deadlock, 3572 NOWAIT.
            return Some(matches!(mysql.number(), 1205 | 1213 | 3572));
        }
        // PostgreSQL: lock timeout, deadlock, serialization failure.
        if matches!(db.code().as_deref(), Some("55P03" | "40P01" | "40001")) {
            return Some(true);
        }
    }
    None
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody<'a> {
    message: &'a str,
    code: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    errors: Option<&'a BTreeMap<String, Vec<String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    form_errors: Option<&'a Vec<String>>,
    /// The stable code and parameters of each message in `errors` (same order).
    #[serde(skip_serializing_if = "Option::is_none")]
    issues: Option<BTreeMap<String, Vec<Issue>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    form_issues: Option<Vec<Issue>>,
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let message = match &self {
            Self::BadRequest(detail) => detail.as_str(),
            Self::MethodNotAllowed => "Method not allowed.",
            Self::Internal(detail) => {
                tracing::error!(detail = %detail.message, location = %detail.location, "internal error");
                "Server error."
            }
            Self::Unauthenticated => "Unauthenticated.",
            Self::Forbidden => "This action is unauthorized.",
            Self::CsrfMismatch => "CSRF token mismatch.",
            Self::NotFound => "Not found.",
            Self::Conflict { message, .. } => message,
            Self::PayloadTooLarge => "Payload too large.",
            Self::Validation(_) => "The given data was invalid.",
            Self::TooManyRequests { .. } => "Too many attempts. Please try again later.",
        };
        let (errors, form_errors) = match &self {
            Self::Validation(v) => (Some(&v.errors), Some(&v.form_errors)),
            _ => (None, None),
        };
        let reason = match &self {
            Self::Conflict { reason, .. } => Some(*reason),
            _ => None,
        };
        let issues = match &self {
            Self::Validation(v) => Some((v.issues(), v.form_issues())),
            _ => None,
        };
        let (issues, form_issues) = issues.map_or((None, None), |(i, f)| (Some(i), Some(f)));
        let body = ErrorBody { message, code: self.code(), reason, errors, form_errors, issues, form_issues };
        let mut response = (self.status(), axum::Json(body)).into_response();
        match self {
            Self::TooManyRequests { retry_after } => {
                response.headers_mut().insert(axum::http::header::RETRY_AFTER, retry_after.into());
            }
            // For the debug page's middleware only: extensions never reach the wire.
            Self::Internal(detail) => {
                response.extensions_mut().insert(crate::http::debug::Report::error(detail));
            }
            _ => {}
        }
        response
    }
}

#[cfg(test)]
mod internal_tests {
    use super::*;

    fn question_mark() -> AppResult<()> {
        Err(sea_orm::DbErr::Custom("boom".into()))?;
        Ok(())
    }

    #[test]
    fn records_where_it_was_made() {
        let AppError::Internal(err) = question_mark().unwrap_err() else { panic!("internal") };
        assert_eq!(err.location().file(), file!());
        assert_eq!(err.location().line(), line!() - 8, "the `?`");
        assert_eq!(err.type_name(), "sea_orm::error::DbErr");
        let AppError::Internal(err) = "5x".parse::<u8>().map_err(|e| AppError::internal(e)).unwrap_err() else {
            panic!("internal")
        };
        assert_eq!(err.location().line(), line!() - 3);
        assert_eq!(err.type_name(), "core::num::error::ParseIntError");
        assert_eq!(InternalError::from("plain").type_name(), "");
    }

    #[test]
    fn causes_are_kept_and_redacted() {
        let io = std::io::Error::other(sea_orm::DbErr::Custom("token=secret".into()));
        #[derive(Debug)]
        struct Outer(std::io::Error);
        impl std::fmt::Display for Outer {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("outer secret")
            }
        }
        impl std::error::Error for Outer {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                Some(&self.0)
            }
        }
        let AppError::Internal(err) = AppError::internal_error(Outer(io)) else { panic!("internal") };
        // `io::Error` shows its inner error as its own message: one cause.
        assert_eq!(err.causes(), ["Custom Error: token=secret"], "{err:?}");
        let err = err.redact(|text| *text = text.replace("secret", "***"));
        assert_eq!(err.message(), "outer ***");
        assert!(err.causes().iter().all(|c| !c.contains("secret")), "{err:?}");
    }

    #[test]
    fn long_messages_are_bounded() {
        let err = InternalError::new("x".repeat(MAX_TEXT + 10));
        assert_eq!(err.message().chars().count(), MAX_TEXT + 1);
    }
}
