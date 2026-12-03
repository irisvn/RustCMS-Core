//! The local debug page (ADR 0048): a 500 from [`AppError::Internal`] or a
//! caught panic answers its details (type, message, location, source around
//! it, causes, the request) instead of "Server error.".
//!
//! On only when the router is built with `app.debug` and `app.env = local`,
//! and only for a loopback client (resolved through the trusted proxies)
//! that names a local host: a tunnel (ngrok, …) that forwards the Internet
//! from 127.0.0.1, or a DNS-rebinding page, gets the usual answer.
//! Everything else answers as before: the [`Report`] put in a response's
//! extensions by `AppError::into_response` never reaches the wire unless the
//! middleware of a debug router renders it.

mod page;
mod source;

use std::cell::RefCell;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Once, OnceLock};

use axum::body::Body;
use axum::extract::{ConnectInfo, MatchedPath, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use super::ClientIp;
use crate::config::{Config, Environment};
use crate::error::{AppError, InternalError};

/// Whether a router built from `config` renders debug pages.
pub(crate) fn enabled(config: &Config) -> bool {
    config.app.debug && config.app.env == Environment::Local
}

/// Who may see the page, decided per request.
#[derive(Clone)]
pub(crate) struct Gate {
    on: bool,
    /// The host of `app.url`, also accepted as local.
    app_host: Option<String>,
}

/// Headers a proxy or tunnel adds (and any `x-forwarded-*`). Any of them
/// refuses the page: the request
/// may come from elsewhere through a process on this machine (ngrok,
/// cloudflared, a local reverse proxy), whatever its socket says.
const FORWARDING: [&str; 8] = [
    "forwarded",
    "via",
    "x-real-ip",
    "cf-connecting-ip",
    "true-client-ip",
    "x-original-forwarded-for",
    "x-client-ip",
    "fastly-client-ip",
];

impl Gate {
    pub(crate) fn of(config: &Config) -> Self {
        let app_host = axum::http::Uri::try_from(config.app.url.as_str())
            .ok()
            .and_then(|uri| uri.host().map(|h| h.trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase()));
        Self { on: enabled(config), app_host }
    }

    /// A debug router, a socket peer and resolved client on loopback, no proxy
    /// header, and a local host.
    fn allows(&self, req: &Request) -> bool {
        let loopback = |ip: IpAddr| ip.to_canonical().is_loopback();
        self.on
            && req.extensions().get::<ConnectInfo<SocketAddr>>().is_some_and(|c| loopback(c.0.ip()))
            && req.extensions().get::<ClientIp>().is_some_and(|ip| loopback(ip.0))
            && !req
                .headers()
                .keys()
                .any(|name| FORWARDING.contains(&name.as_str()) || name.as_str().starts_with("x-forwarded-"))
            && self.local_host(req)
    }

    /// The host the client asked for is a loopback name or address, or
    /// `app.url`'s host: one `Host` header (or only the URI's authority), no
    /// user info, a valid port, and the same host in both when both are given.
    fn local_host(&self, req: &Request) -> bool {
        let mut hosts = req.headers().get_all(header::HOST).iter();
        let header = hosts.next();
        if hosts.next().is_some() {
            return false;
        }
        let parse = |text: &str| -> Option<String> {
            let authority = text.parse::<axum::http::uri::Authority>().ok()?;
            // A `:` after the host (after `]` for IPv6) means a port, which must be a number.
            let text = authority.as_str();
            let after_host = text.rsplit_once(']').map_or(text, |(_, rest)| rest);
            if text.contains('@') || (after_host.contains(':') && authority.port_u16().is_none()) {
                return None;
            }
            Some(authority.host().trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase())
        };
        let from_header = match header {
            Some(value) => match value.to_str().ok().and_then(parse) {
                Some(name) => Some(name),
                None => return false,
            },
            None => None,
        };
        let from_uri = match req.uri().authority() {
            Some(authority) => match parse(authority.as_str()) {
                Some(name) => Some(name),
                None => return false,
            },
            None => None,
        };
        let name = match (from_header, from_uri) {
            (Some(a), Some(b)) if a != b => return false,
            (Some(name), _) | (None, Some(name)) => name,
            (None, None) => return false,
        };
        name == "localhost"
            || name.ends_with(".localhost")
            || name.parse::<IpAddr>().is_ok_and(|ip| ip.to_canonical().is_loopback())
            || self.app_host.as_deref() == Some(name.as_str())
    }
}

/// Backtraces are captured once any debug router was built in this process
/// (a cost, never an output: only a debug router renders them).
static CAPTURE: AtomicBool = AtomicBool::new(false);

pub(crate) fn capturing() -> bool {
    CAPTURE.load(Ordering::Relaxed)
}

/// Turns capture on and installs the panic hook (once per process).
pub(crate) fn enable() {
    CAPTURE.store(true, Ordering::Relaxed);
    install_panic_hook();
}

/// Longest message or cause shown (characters); at most this many causes.
const MAX_TEXT: usize = 4_000;
const MAX_CAUSES: usize = 10;

fn bounded(text: &str) -> String {
    match text.char_indices().nth(MAX_TEXT) {
        Some((cut, _)) => format!("{}…", &text[..cut]),
        None => text.to_owned(),
    }
}

/// What went wrong, for the debug page.
#[derive(Clone)]
pub(crate) struct Report(Arc<Details>);

pub(crate) struct Details {
    pub(crate) panic: bool,
    pub(crate) type_name: String,
    pub(crate) message: String,
    /// Where it was made (`file`, `line`), as recorded.
    pub(crate) location: Option<(String, u32)>,
    pub(crate) causes: Vec<String>,
    pub(crate) trace: Option<Arc<backtrace::Backtrace>>,
}

impl Report {
    /// The report of an internal error (bounded only now: redaction ran on
    /// the whole text).
    pub(crate) fn error(error: InternalError) -> Self {
        let location = error.location();
        Self(Arc::new(Details {
            panic: false,
            type_name: error.type_name().to_owned(),
            message: bounded(error.message()),
            location: Some((location.file().to_owned(), location.line())),
            causes: error.causes().iter().take(MAX_CAUSES).map(|c| bounded(c)).collect(),
            trace: error.trace().cloned(),
        }))
    }

    fn panic(message: Option<&str>, captured: Option<Panicked>) -> Self {
        let (location, trace) = captured.map_or((None, None), |p| (Some((p.file, p.line)), p.trace));
        Self(Arc::new(Details {
            panic: true,
            type_name: "panic".to_owned(),
            message: message.map_or_else(|| "(a panic without a message)".to_owned(), bounded),
            location,
            causes: Vec::new(),
            trace,
        }))
    }
}

// ---------------------------------------------------------------------------
// Request context: the matched route and the panic of this request

/// Made by [`render`] for a request that may see the page, filled inside the
/// router: survives a panic's unwinding, unlike response extensions.
pub(crate) struct Context {
    route: OnceLock<String>,
    /// Every panic seen while this request ran (bounded), caught or not.
    panics: Mutex<Vec<Panicked>>,
    /// More panics than [`MAX_PANICS`]: some were not kept.
    dropped: AtomicBool,
    /// [`OUTSIDE`] when the request started.
    outside: [usize; OUTSIDE_BUCKETS],
}

impl Context {
    fn new() -> Self {
        Self {
            route: OnceLock::new(),
            panics: Mutex::default(),
            dropped: AtomicBool::new(false),
            outside: std::array::from_fn(|i| OUTSIDE[i].load(Ordering::Relaxed)),
        }
    }

    /// Every panic with this message that may have reached this request was
    /// kept: none dropped, none outside any request meanwhile (a task's panic
    /// can be resumed here without the hook running again).
    fn complete(&self, message: Option<&str>) -> bool {
        let bucket = outside_bucket(message);
        !self.dropped.load(Ordering::Relaxed) && OUTSIDE[bucket].load(Ordering::Relaxed) == self.outside[bucket]
    }
}

/// Panics seen outside any request's context (spawned tasks, other threads),
/// counted by message (hashed into buckets: a collision only hides a location).
static OUTSIDE: [AtomicUsize; OUTSIDE_BUCKETS] = [const { AtomicUsize::new(0) }; OUTSIDE_BUCKETS];
const OUTSIDE_BUCKETS: usize = 64;

fn outside_bucket(message: Option<&str>) -> usize {
    use std::hash::{BuildHasher as _, BuildHasherDefault, DefaultHasher};
    // Fixed keys: the same message lands in the same bucket on every thread.
    (BuildHasherDefault::<DefaultHasher>::default().hash_one(message) % OUTSIDE_BUCKETS as u64) as usize
}

/// Panics kept per request: enough for a few caught ones before the last.
const MAX_PANICS: usize = 8;

struct Panicked {
    file: String,
    line: u32,
    message: Option<String>,
    trace: Option<Arc<backtrace::Backtrace>>,
}

thread_local! {
    /// The context of the request being polled on this thread, set by
    /// [`CaptureLayer`] around each call and poll: the hook writes the panic
    /// there, so a panic of anything else is never taken for this one.
    static CURRENT: RefCell<Option<Arc<Context>>> = const { RefCell::new(None) };
}

fn install_panic_hook() {
    static INSTALLED: Once = Once::new();
    INSTALLED.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if let Some(location) = info.location() {
                let context = CURRENT.try_with(|current| current.borrow().clone()).ok().flatten();
                if context.is_none() {
                    OUTSIDE[outside_bucket(info.payload_as_str())].fetch_add(1, Ordering::Relaxed);
                }
                if let Some(context) = context {
                    let panicked = Panicked {
                        file: location.file().to_owned(),
                        line: location.line(),
                        message: info.payload_as_str().map(str::to_owned),
                        trace: Some(Arc::new(backtrace::Backtrace::new_unresolved())),
                    };
                    if let Ok(mut panics) = context.panics.lock() {
                        if panics.len() < MAX_PANICS {
                            panics.push(panicked);
                        } else {
                            context.dropped.store(true, Ordering::Relaxed);
                        }
                    }
                }
            }
            previous(info);
        }));
    });
}

/// Runs `f` with `context` as this thread's current request context,
/// restoring the previous one afterwards, also when `f` unwinds.
fn scoped<R>(context: &Option<Arc<Context>>, f: impl FnOnce() -> R) -> R {
    struct Restore(Option<Arc<Context>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            let previous = self.0.take();
            let _ = CURRENT.try_with(|current| *current.borrow_mut() = previous);
        }
    }
    let previous = CURRENT.with(|current| std::mem::replace(&mut *current.borrow_mut(), context.clone()));
    let _restore = Restore(previous);
    f()
}

/// Inside the panic catcher: makes the request's [`Context`] current while
/// its service is called and its future polled.
#[derive(Clone, Copy)]
pub(crate) struct CaptureLayer;

impl<S> tower::Layer<S> for CaptureLayer {
    type Service = Capture<S>;

    fn layer(&self, inner: S) -> Capture<S> {
        Capture { inner }
    }
}

#[derive(Clone)]
pub(crate) struct Capture<S> {
    inner: S,
}

impl<S> tower::Service<Request> for Capture<S>
where
    S: tower::Service<Request, Response = Response>,
    S::Future: Send + 'static,
{
    type Response = Response;
    type Error = S::Error;
    type Future = Scoped<S::Future>;

    fn poll_ready(&mut self, cx: &mut std::task::Context<'_>) -> std::task::Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, req: Request) -> Self::Future {
        let context = req.extensions().get::<Arc<Context>>().cloned();
        let inner = &mut self.inner;
        let future = scoped(&context, || inner.call(req));
        Scoped { context, future: Box::pin(future) }
    }
}

pub(crate) struct Scoped<F> {
    context: Option<Arc<Context>>,
    future: Pin<Box<F>>,
}

impl<F: Future> Future for Scoped<F> {
    type Output = F::Output;

    fn poll(mut self: Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<F::Output> {
        let this = &mut *self;
        scoped(&this.context, || this.future.as_mut().poll(cx))
    }
}

fn payload_message(payload: &(dyn std::any::Any + Send)) -> Option<&str> {
    payload.downcast_ref::<&str>().copied().or_else(|| payload.downcast_ref::<String>().map(String::as_str))
}

/// The 500 of a caught panic. When the request may see the page, its
/// context gets the caught message; [`render`] joins it to what the hook
/// recorded in that context.
pub(crate) fn panic_response(payload: Box<dyn std::any::Any + Send>) -> Response {
    let mut response = AppError::Internal(InternalError::new("handler panicked")).into_response();
    response.extensions_mut().remove::<Report>();
    if capturing() {
        response.extensions_mut().insert(Caught(payload_message(payload.as_ref()).map(str::to_owned)));
    }
    response
}

/// The message of a caught panic, on its 500.
#[derive(Clone)]
struct Caught(Option<String>);

// ---------------------------------------------------------------------------
// Middleware

pub(crate) async fn remember_route(req: Request, next: Next) -> Response {
    if let (Some(context), Some(path)) = (req.extensions().get::<Arc<Context>>(), req.extensions().get::<MatchedPath>())
    {
        let _ = context.route.set(path.as_str().to_owned());
    }
    next.run(req).await
}

/// Headers shown on the page: an allowlist, so credentials an application
/// reads from its own headers are never shown.
const SHOWN_HEADERS: [&str; 15] = [
    "accept",
    "accept-language",
    "content-length",
    "content-type",
    "host",
    "origin",
    "user-agent",
    "sec-fetch-dest",
    "sec-fetch-mode",
    "sec-fetch-site",
    "sec-fetch-user",
    "sec-ch-ua",
    "sec-ch-ua-platform",
    "x-requested-with",
    "x-request-id",
];

/// What the page shows of the request.
pub(crate) struct RequestFacts {
    pub(crate) method: String,
    pub(crate) url: String,
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) route: Option<String>,
    pub(crate) request_id: Option<String>,
}

/// Renders the report of a 5xx for a loopback client of a debug router.
/// (Otherwise, or on a router built without the page, only the report is
/// dropped.)
pub(crate) async fn render(State(gate): State<Gate>, mut req: Request, next: Next) -> Response {
    if !gate.allows(&req) {
        let mut response = next.run(req).await;
        response.extensions_mut().remove::<Report>();
        response.extensions_mut().remove::<Caught>();
        return response;
    }
    let context = Arc::new(Context::new());
    req.extensions_mut().insert(context.clone());
    let html = wants_html(req.headers());
    let head = req.method() == Method::HEAD;
    let mut facts = RequestFacts {
        method: req.method().as_str().to_owned(),
        url: shown_url(req.headers(), req.uri()),
        headers: shown_headers(req.headers()),
        route: None,
        request_id: req.headers().get("x-request-id").and_then(|v| v.to_str().ok()).map(str::to_owned),
    };
    let mut response = next.run(req).await;
    let report = match response.extensions_mut().remove::<Caught>() {
        // A panic: where the hook saw it in this request, only when exactly
        // one panic of this request had this message (a panic caught, then
        // another with the same message, then the first resumed: no way to
        // tell which; no location rather than a wrong one).
        Some(Caught(message)) => {
            let mut panics = context.panics.lock().map(|mut p| std::mem::take(&mut *p)).unwrap_or_default();
            panics.retain(|p| p.message == message);
            // A panic not kept may have been this one.
            let captured = (context.complete(message.as_deref()) && panics.len() == 1).then(|| panics.remove(0));
            Some(Report::panic(message.as_deref(), captured))
        }
        None => response.extensions_mut().remove::<Report>(),
    };
    let Some(report) = report else {
        return response;
    };
    if !response.status().is_server_error() {
        return response;
    }
    facts.route = context.route.get().cloned();
    let status = response.status();
    // File reads and symbol resolution block: off the async workers. A
    // renderer that fails keeps the response it was given.
    let rendered = tokio::task::spawn_blocking(move || {
        std::panic::catch_unwind(|| {
            let found = source::locate(&report.0);
            if html {
                Rendered::Html(page::render(&report.0, &found, status, &facts))
            } else {
                Rendered::Json(json(&report.0, &found))
            }
        })
        .ok()
    })
    .await
    .ok()
    .flatten();
    let Some(rendered) = rendered else {
        return response;
    };
    let (mut parts, _) = response.into_parts();
    for name in [
        header::CONTENT_LENGTH,
        header::CONTENT_TYPE,
        header::CONTENT_ENCODING,
        header::ETAG,
        header::LAST_MODIFIED,
        header::CACHE_CONTROL,
        header::CONTENT_SECURITY_POLICY,
    ] {
        parts.headers.remove(name);
    }
    parts.headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    parts.headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    let body = match rendered {
        Rendered::Html(html) => {
            parts.headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
            if let Ok(csp) = HeaderValue::from_str(&page::content_security_policy()) {
                parts.headers.insert(header::CONTENT_SECURITY_POLICY, csp);
            }
            html
        }
        Rendered::Json(json) => {
            parts.headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
            json
        }
    };
    if head {
        return Response::from_parts(parts, Body::empty());
    }
    Response::from_parts(parts, Body::from(body))
}

enum Rendered {
    Html(String),
    Json(String),
}

#[derive(Serialize)]
struct DebugBody<'a> {
    message: &'static str,
    code: &'static str,
    debug: Debug<'a>,
}

#[derive(Serialize)]
struct Debug<'a> {
    #[serde(rename = "type")]
    type_name: &'a str,
    message: &'a str,
    location: Option<String>,
    causes: &'a [String],
    panic: bool,
}

fn json(details: &Details, found: &source::Found) -> String {
    let body = DebugBody {
        message: "Server error.",
        code: "internal_error",
        debug: Debug {
            type_name: shown_type(details),
            message: &details.message,
            location: found.location(),
            causes: &details.causes,
            panic: details.panic,
        },
    };
    serde_json::to_string(&body).unwrap_or_default()
}

pub(crate) fn shown_type(details: &Details) -> &str {
    if details.type_name.is_empty() { "rustcms::AppError::Internal" } else { &details.type_name }
}

/// A page for a browser navigation; JSON for fetch, XHR and API clients.
/// `text/html` must be accepted (q > 0) at least as much as JSON.
fn wants_html(headers: &HeaderMap) -> bool {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if header("sec-fetch-mode").is_some_and(|mode| mode != "navigate")
        || header("x-requested-with").is_some_and(|v| v.eq_ignore_ascii_case("xmlhttprequest"))
    {
        return false;
    }
    let accept = headers.get_all(header::ACCEPT).iter().filter_map(|v| v.to_str().ok()).collect::<Vec<_>>().join(",");
    let quality = |wanted: &str| {
        accept
            .split(',')
            .filter_map(|item| {
                let mut parts = item.split(';').map(str::trim);
                let kind = parts.next()?;
                if !kind.eq_ignore_ascii_case(wanted) {
                    return None;
                }
                let q = parts
                    .find_map(|p| p.strip_prefix("q=").or_else(|| p.strip_prefix("Q=")))
                    .map_or(Some(1.0), |q| q.trim().parse::<f32>().ok())?;
                Some(q)
            })
            .fold(None, |best: Option<f32>, q| Some(best.map_or(q, |b| b.max(q))))
    };
    let html = quality("text/html").unwrap_or(0.0);
    html > 0.0 && html >= quality("application/json").unwrap_or(0.0)
}

fn shown_headers(headers: &HeaderMap) -> Vec<(String, String)> {
    SHOWN_HEADERS
        .iter()
        .flat_map(|name| {
            headers
                .get_all(*name)
                .iter()
                .map(move |v| ((*name).to_owned(), String::from_utf8_lossy(v.as_bytes()).into_owned()))
        })
        .map(|(name, value)| (name, value.chars().take(1_000).collect()))
        .collect()
}

/// The URL as requested, with every query value replaced by `…` (a token in a
/// query string is not shown).
fn shown_url(headers: &HeaderMap, uri: &axum::http::Uri) -> String {
    let host =
        headers.get(header::HOST).and_then(|h| h.to_str().ok()).map(|h| format!("http://{h}")).unwrap_or_default();
    let mut url = format!("{host}{}", uri.path());
    if let Some(query) = uri.query() {
        let keys: Vec<String> = query
            .split('&')
            .filter(|pair| !pair.is_empty())
            .map(|pair| match pair.split_once('=') {
                Some((key, _)) => format!("{key}=…"),
                None => pair.to_owned(),
            })
            .collect();
        url.push('?');
        url.push_str(&keys.join("&"));
    }
    url.chars().take(2_000).collect()
}

/// The status line of the page's header.
pub(crate) fn reason(status: StatusCode) -> &'static str {
    match status {
        StatusCode::INTERNAL_SERVER_ERROR => "Server Error",
        other => other.canonical_reason().unwrap_or("Error"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accept(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::ACCEPT, value.parse().unwrap());
        headers
    }

    #[test]
    fn html_only_for_navigations_that_accept_it() {
        assert!(wants_html(&accept("text/html,application/xhtml+xml,*/*;q=0.8")));
        assert!(!wants_html(&accept("application/json")));
        assert!(!wants_html(&accept("text/html;q=0, application/json")));
        assert!(!wants_html(&accept("text/html;q=0.5, application/json")));
        assert!(!wants_html(&accept("*/*")));
        assert!(!wants_html(&HeaderMap::new()));
        let mut fetch = accept("text/html");
        fetch.insert("sec-fetch-mode", "cors".parse().unwrap());
        assert!(!wants_html(&fetch));
        let mut navigate = accept("text/html");
        navigate.insert("sec-fetch-mode", "navigate".parse().unwrap());
        assert!(wants_html(&navigate));
        let mut xhr = accept("text/html");
        xhr.insert("x-requested-with", "XMLHttpRequest".parse().unwrap());
        assert!(!wants_html(&xhr));
    }

    fn host_allowed(uri: &str, hosts: &[&str]) -> bool {
        let gate = Gate { on: true, app_host: Some("blog.test".to_owned()) };
        let mut builder = Request::builder().uri(uri);
        for host in hosts {
            builder = builder.header(header::HOST, *host);
        }
        gate.local_host(&builder.body(Body::empty()).unwrap())
    }

    #[test]
    fn hosts_must_be_local_and_unambiguous() {
        for ok in
            ["localhost", "localhost:8000", "LOCALHOST.", "api.localhost", "127.0.0.1:1", "[::1]:8000", "blog.test"]
        {
            assert!(host_allowed("/", &[ok]), "{ok}");
        }
        for refused in [
            "attacker.example",
            "localhost.attacker.example",
            "user@localhost",
            "localhost:invalid",
            "localhost:99999",
            "127.0.0.1.nip.io",
            "",
        ] {
            assert!(!host_allowed("/", &[refused]), "{refused}");
        }
        assert!(!host_allowed("/", &[]), "no host at all");
        assert!(!host_allowed("/", &["localhost", "localhost"]), "two Host headers");
        assert!(host_allowed("http://localhost:8000/x", &[]), "the authority alone (HTTP/2)");
        assert!(host_allowed("http://localhost:8000/x", &["localhost:8000"]));
        assert!(!host_allowed("http://attacker.example/x", &["localhost"]), "authority and Host disagree");
        assert!(!host_allowed("http://user@localhost/x", &[]), "user info in the authority");
    }

    #[test]
    fn reports_are_bounded_after_redaction() {
        let long = "é".repeat(MAX_TEXT + 50);
        let mut error = InternalError::new(long.clone());
        error = error.redact(|_| {});
        let report = Report::error(error);
        assert_eq!(report.0.message.chars().count(), MAX_TEXT + 1);
        let panic = Report::panic(Some(&long), None);
        assert_eq!(panic.0.message.chars().count(), MAX_TEXT + 1);
        assert_eq!(Report::panic(None, None).0.message, "(a panic without a message)");
    }

    #[test]
    fn query_values_are_hidden() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "localhost:8000".parse().unwrap());
        let uri: axum::http::Uri = "/posts?token=secret&page=2&flag".parse().unwrap();
        assert_eq!(shown_url(&headers, &uri), "http://localhost:8000/posts?token=…&page=…&flag");
    }

    #[test]
    fn only_listed_headers_are_shown() {
        let mut headers = accept("text/html");
        headers.insert(header::COOKIE, "session=secret".parse().unwrap());
        headers.insert(header::AUTHORIZATION, "Bearer secret".parse().unwrap());
        headers.insert("x-api-key", "secret".parse().unwrap());
        headers.insert(header::REFERER, "http://x/?token=secret".parse().unwrap());
        let shown = shown_headers(&headers);
        assert_eq!(shown, vec![("accept".to_owned(), "text/html".to_owned())]);
    }
}
