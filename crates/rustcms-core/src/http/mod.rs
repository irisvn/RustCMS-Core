//! HTTP stack: middleware, JSON extractor, client IP, health check.

pub mod api;
pub(crate) mod debug;

pub use api::{ApiPage, ApiPageMeta, Pagination, Validate, Validated};

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use tokio::time::Instant;

use axum::Router;
use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::{ConnectInfo, DefaultBodyLimit, FromRequest, Request, State};
use axum::http::{HeaderName, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use http_body_util::Limited;
use ipnet::IpNet;
use serde::Serialize;
use serde::de::DeserializeOwned;
use tower_http::catch_panic::CatchPanicLayer;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, RequestId, SetRequestIdLayer};
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;

use crate::app::{AppState, MiddlewareFn, RouteFn};
use crate::error::AppError;

pub(crate) const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");

/// JSON body extractor and response, with rustcms errors:
/// an oversized body is a 413, malformed JSON a 400, a shape mismatch a 422.
#[derive(Debug, Clone, Copy, Default)]
pub struct Json<T>(pub T);

impl<T: DeserializeOwned, S: Send + Sync> FromRequest<S> for Json<T> {
    type Rejection = AppError;

    async fn from_request(req: Request, state: &S) -> Result<Self, AppError> {
        match axum::Json::<T>::from_request(req, state).await {
            Ok(axum::Json(value)) => Ok(Self(value)),
            Err(rejection) => Err(json_rejection(rejection)),
        }
    }
}

fn json_rejection(rejection: JsonRejection) -> AppError {
    match rejection.status() {
        StatusCode::PAYLOAD_TOO_LARGE => AppError::PayloadTooLarge,
        StatusCode::UNPROCESSABLE_ENTITY => AppError::Validation(crate::ValidationErrors {
            form_errors: vec![rejection.body_text()],
            ..Default::default()
        }),
        _ => AppError::BadRequest(rejection.body_text()),
    }
}

impl<T: Serialize> IntoResponse for Json<T> {
    fn into_response(self) -> Response {
        axum::Json(self.0).into_response()
    }
}

/// IP address of the client, resolved through trusted proxies. Inserted for every request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClientIp(pub IpAddr);

impl<S: Send + Sync> axum::extract::FromRequestParts<S> for ClientIp {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut axum::http::request::Parts, _: &S) -> Result<Self, AppError> {
        parts.extensions.get::<ClientIp>().copied().ok_or_else(|| AppError::internal("ClientIp middleware missing"))
    }
}

/// Resolves the client address.
///
/// `X-Forwarded-For` is only read when the socket peer is a trusted proxy; the
/// client is then the right-most address that is not itself a trusted proxy,
/// so values injected by the client on the left are ignored.
pub fn resolve_client_ip<'a>(
    peer: IpAddr,
    forwarded_for: impl IntoIterator<Item = &'a str>,
    trusted: &[IpNet],
) -> IpAddr {
    let is_trusted = |ip: &IpAddr| trusted.iter().any(|net| net.contains(ip));
    if !is_trusted(&peer) {
        return peer;
    }
    let mut chain = Vec::new();
    for value in forwarded_for {
        for part in value.split(',') {
            match part.trim().parse::<IpAddr>() {
                Ok(ip) => chain.push(ip),
                Err(_) => return peer,
            }
        }
    }
    chain.iter().rev().find(|ip| !is_trusted(ip)).or(chain.first()).copied().unwrap_or(peer)
}

/// A body limit for one method and exact path (see `AppBuilder::body_limit`).
#[derive(Debug, Clone)]
pub(crate) struct BodyLimit {
    pub(crate) method: axum::http::Method,
    pub(crate) path: String,
    pub(crate) bytes: usize,
}

#[derive(Clone)]
struct BodyLimits {
    default: usize,
    routes: std::sync::Arc<Vec<BodyLimit>>,
}

impl BodyLimits {
    /// The limit of this request: its exact route's, otherwise the default.
    fn of(&self, req: &Request) -> usize {
        self.routes
            .iter()
            .find(|r| r.method == req.method() && r.path == req.uri().path())
            .map_or(self.default, |r| r.bytes)
    }
}

/// Caps every request body at its limit, whatever reads it.
///
/// A declared `Content-Length` above the limit is rejected before the handler
/// runs; other bodies (chunked) are wrapped so reading past the limit fails.
/// Any 413 produced downstream (e.g. by axum's `Bytes` extractor) is rendered
/// in the standard JSON error format.
async fn limit_body(State(limits): State<BodyLimits>, req: Request, next: Next) -> Response {
    let limit = limits.of(&req);
    let declared = req.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()?.parse::<u64>().ok());
    if declared.is_some_and(|len| len > limit as u64) {
        return AppError::PayloadTooLarge.into_response();
    }
    let req = req.map(|body| Body::new(Limited::new(body, limit)));
    let response = next.run(req).await;
    let is_json =
        response.headers().get(header::CONTENT_TYPE).is_some_and(|v| v.as_bytes().starts_with(b"application/json"));
    if response.status() == StatusCode::PAYLOAD_TOO_LARGE && !is_json {
        return AppError::PayloadTooLarge.into_response();
    }
    response
}

tokio::task_local! {
    static REQUEST_DEADLINE: Instant;
}

/// When the current request will be cut off by the request timeout (408), if
/// called while serving one. Lets handlers finish optional work in time, e.g.
/// answer with a committed record's key before the deadline.
pub fn request_deadline() -> Option<Instant> {
    REQUEST_DEADLINE.try_with(|deadline| *deadline).ok()
}

async fn with_deadline(State(timeout): State<Duration>, req: Request, next: Next) -> Response {
    REQUEST_DEADLINE.scope(Instant::now() + timeout, next.run(req)).await
}

async fn client_ip(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let peer =
        req.extensions().get::<ConnectInfo<SocketAddr>>().map_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED), |c| c.0.ip());
    let forwarded = req.headers().get_all("x-forwarded-for").iter().filter_map(|v| v.to_str().ok());
    let ip = resolve_client_ip(peer, forwarded, &state.config().http.trusted_proxies);
    req.extensions_mut().insert(ClientIp(ip));
    next.run(req).await
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
    database: &'static str,
}

async fn health(State(state): State<AppState>) -> (StatusCode, Json<Health>) {
    if crate::db::ping(state.db()).await {
        (StatusCode::OK, Json(Health { status: "ok", database: "ok" }))
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, Json(Health { status: "degraded", database: "unavailable" }))
    }
}

pub(crate) fn router(
    state: AppState,
    routes: Vec<RouteFn>,
    middleware: Vec<MiddlewareFn>,
    body_limits: Vec<BodyLimit>,
    refused: Vec<String>,
) -> Router {
    let http = state.config().http.clone();
    // Extractors may read up to the largest limit; `limit_body` enforces each
    // request's own limit around the body itself.
    let largest = body_limits.iter().map(|r| r.bytes).fold(http.body_limit, usize::max);
    let limits = BodyLimits { default: http.body_limit, routes: std::sync::Arc::new(body_limits) };
    let mut router = Router::new();
    for add in routes {
        router = add(router);
    }
    for wrap in middleware {
        router = wrap(router, state.clone());
    }
    let debug = debug::enabled(state.config());
    if debug {
        debug::enable();
    } else if state.config().app.debug && state.config().app.env == crate::config::Environment::Production {
        tracing::warn!("APP_DEBUG is set in production: ignored, the debug error page stays off");
    }
    let router = router
        .route("/health", get(health))
        .fallback(|| async { AppError::NotFound })
        .method_not_allowed_fallback(|| async { AppError::MethodNotAllowed })
        .layer(DefaultBodyLimit::max(largest))
        // Debug page: the matched route, read inside routing.
        .layer(middleware::from_fn(debug::remember_route))
        .layer(middleware::from_fn_with_state(limits, limit_body))
        .with_state(state.clone());
    // API mode: the panel's paths are refused in front of the routes (a
    // `Router::layer` runs after the route and method are chosen, and the
    // method router would still add its `Allow`): no route there is reached,
    // whatever its method, and no body is read.
    let router = if refused.is_empty() {
        router
    } else {
        Router::new()
            .fallback_service(router)
            .layer(middleware::from_fn_with_state(std::sync::Arc::new(refused), refuse_paths))
    };
    router
        .layer(middleware::from_fn_with_state(Duration::from_secs(http.timeout_secs), with_deadline))
        // Inside the timeout, request id and trace: the 500 keeps the request's
        // id and is logged in its span.
        // Debug page: the request's context is current while it runs, so a
        // panic is recorded with the request that panicked.
        .layer(debug::CaptureLayer)
        .layer(CatchPanicLayer::custom(debug::panic_response))
        // Debug page: inside the timeout, outside the panic catcher (sees its 500).
        .layer(middleware::from_fn_with_state(debug::Gate::of(state.config()), debug::render))
        .layer(TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, Duration::from_secs(http.timeout_secs)))
        .layer(middleware::from_fn_with_state(state.clone(), client_ip))
        .layer(PropagateRequestIdLayer::new(REQUEST_ID))
        .layer(TraceLayer::new_for_http().make_span_with(|req: &Request| {
            let id = req.extensions().get::<RequestId>().and_then(|id| id.header_value().to_str().ok()).unwrap_or("-");
            tracing::info_span!("request", method = %req.method(), path = %req.uri().path(), request_id = %id)
        }))
        .layer(SetRequestIdLayer::new(REQUEST_ID, MakeRequestUuid))
        .layer(middleware::from_fn(sanitize_request_id))
}

/// Answers a JSON 404 for paths under one of `refused` (API mode's panel paths).
async fn refuse_paths(State(refused): State<std::sync::Arc<Vec<String>>>, req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let under = |base: &String| path == base || path.strip_prefix(base.as_str()).is_some_and(|r| r.starts_with('/'));
    if refused.iter().any(under) {
        return AppError::NotFound.into_response();
    }
    next.run(req).await
}

/// Keeps a client's `x-request-id` only when it is a short token (letters,
/// digits, `.`, `_`, `-`, `:`; at most 64): otherwise a new one is made, so
/// logs and the audit log never hold arbitrary client text there.
async fn sanitize_request_id(mut req: Request, next: Next) -> Response {
    let valid = |value: &axum::http::HeaderValue| {
        let bytes = value.as_bytes();
        !bytes.is_empty()
            && bytes.len() <= 64
            && bytes.iter().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':'))
    };
    if req.headers().get_all(REQUEST_ID).iter().count() > 1 || req.headers().get(REQUEST_ID).is_some_and(|v| !valid(v))
    {
        req.headers_mut().remove(REQUEST_ID);
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nets(list: &[&str]) -> Vec<IpNet> {
        list.iter().map(|n| n.parse().unwrap()).collect()
    }

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn untrusted_peer_ignores_forwarded_for() {
        let trusted = nets(&["10.0.0.0/8"]);
        assert_eq!(resolve_client_ip(ip("203.0.113.9"), ["1.2.3.4"], &trusted), ip("203.0.113.9"));
        assert_eq!(resolve_client_ip(ip("203.0.113.9"), ["1.2.3.4"], &[]), ip("203.0.113.9"));
    }

    #[test]
    fn trusted_proxy_yields_rightmost_untrusted_hop() {
        let trusted = nets(&["10.0.0.0/8"]);
        // The client spoofed 6.6.6.6; the proxy appended the real address.
        assert_eq!(resolve_client_ip(ip("10.0.0.2"), ["6.6.6.6, 198.51.100.7"], &trusted), ip("198.51.100.7"));
        assert_eq!(
            resolve_client_ip(ip("10.0.0.2"), ["6.6.6.6", "198.51.100.7, 10.0.0.5"], &trusted),
            ip("198.51.100.7")
        );
    }

    #[test]
    fn malformed_or_missing_header_falls_back_to_peer() {
        let trusted = nets(&["10.0.0.0/8"]);
        assert_eq!(resolve_client_ip(ip("10.0.0.2"), ["nonsense"], &trusted), ip("10.0.0.2"));
        assert_eq!(resolve_client_ip(ip("10.0.0.2"), [], &trusted), ip("10.0.0.2"));
    }
}
