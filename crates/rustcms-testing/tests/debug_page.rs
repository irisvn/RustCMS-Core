//! The local debug page (ADR 0048): shown only with `app.debug`, `app.env =
//! local` and a loopback client; everything else answers as before.
//!
//! SQLite only: this is the HTTP stack, not the database.

use std::net::SocketAddr;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{Method, Request, StatusCode};
use axum::routing::get;
use rustcms_core::{AppBuilder, AppError, AppResult, AppState, Config, InternalError};
use rustcms_testing::{TestApp, TestDb, TestResponse, test_config};
use sea_orm::{ConnectionTrait, Statement};
use serde_json::{Value, json};
use tower::ServiceExt as _;

#[derive(Debug)]
struct StoreDown(std::io::Error);

impl std::fmt::Display for StoreDown {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the receipt store is down")
    }
}

impl std::error::Error for StoreDown {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.0)
    }
}

fn store_down() -> Result<(), StoreDown> {
    Err(StoreDown(std::io::Error::other("connection refused </style><script>x</script>")))
}

async fn failing() -> AppResult<&'static str> {
    store_down().map_err(|e| AppError::internal_error(e))?; // FAILING LINE
    Ok("unreachable")
}

async fn function_path() -> AppResult<&'static str> {
    "5x".parse::<u8>().map_err(AppError::internal)?; // FUNCTION PATH
    Ok("unreachable")
}

/// A database error through `?` (the guide's screenshot).
async fn show_post(State(app): State<AppState>, Path(id): Path<i64>) -> AppResult<String> {
    let sql = format!("SELECT title FROM posts WHERE id = {id}");
    let row = app.db().query_one_raw(Statement::from_string(app.db().get_database_backend(), sql)).await?;
    Ok(format!("{row:?}"))
}

async fn with_secret_query() -> AppResult<&'static str> {
    Err(AppError::Internal(InternalError::new("quoted \"<b>\" & 'x'")))
}

fn build(config: Config) -> AppBuilder {
    let mut app = AppBuilder::new(config);
    app.routes(|r| {
        r.route("/posts/{id}/fail", get(failing))
            .route("/posts/{id}", get(show_post))
            .route("/quoted", get(with_secret_query))
            .route("/function-path", get(function_path))
            .route("/missing", get(|| async { AppError::NotFound }))
            .route(
                "/panic",
                get(|| async {
                    tokio::task::yield_now().await;
                    boom()
                }),
            )
    });
    app
}

fn boom() -> &'static str {
    panic!("boom after a yield")
}

async fn app(debug: bool, env: &str) -> TestApp {
    let db = TestDb::sqlite().await;
    let config = test_config(db.url()).with("app.debug", debug).unwrap().with("app.env", env).unwrap();
    TestApp::with_config(build, config, db).await
}

const LOCAL: &str = "127.0.0.1:50000";

fn navigate(path: &str) -> Request<Body> {
    Request::get(path)
        .header("accept", "text/html,application/xhtml+xml,*/*;q=0.8")
        .header("sec-fetch-mode", "navigate")
        .header("host", "localhost:8000")
        .header("cookie", "session=cookie-secret")
        .header("authorization", "Bearer bearer-secret")
        .header("x-api-key", "key-secret")
        .body(Body::empty())
        .unwrap()
}

fn fetch(path: &str) -> Request<Body> {
    Request::get(path)
        .header("accept", "application/json")
        .header("sec-fetch-mode", "cors")
        .header("host", "127.0.0.1:8000")
        .body(Body::empty())
        .unwrap()
}

async fn from(app: &TestApp, peer: &str, request: Request<Body>) -> TestResponse {
    app.request_from(peer.parse::<SocketAddr>().unwrap(), request).await
}

fn text(response: &TestResponse) -> String {
    String::from_utf8_lossy(&response.body).into_owned()
}

const PLAIN: &str = r#"{"message":"Server error.","code":"internal_error"}"#;

#[tokio::test]
async fn a_browser_gets_the_page() {
    let app = app(true, "local").await;
    let response = from(&app, LOCAL, navigate("/posts/7/fail?token=query-secret&page=2")).await;
    response.assert_status(StatusCode::INTERNAL_SERVER_ERROR);
    let page = text(&response);
    let headers = &response.headers;
    assert_eq!(headers["content-type"], "text/html; charset=utf-8");
    assert_eq!(headers["cache-control"], "no-store");
    let csp = headers["content-security-policy"].to_str().unwrap();
    assert!(csp.starts_with("default-src 'none'; style-src 'sha256-"), "{csp}");
    // Only the page's own script and stylesheet, by hash.
    assert!(csp.contains("; script-src 'sha256-") && !csp.contains("unsafe") && !csp.contains("nonce"), "{csp}");
    assert!(headers.contains_key("x-request-id"));

    assert!(page.contains("<h1>debug_page::StoreDown</h1>"), "{page}");
    assert!(page.contains("the receipt store is down"));
    assert!(page.contains("Caused by"));
    // The cause is escaped: it cannot close the stylesheet or open a script.
    assert!(page.contains("connection refused &lt;/style&gt;&lt;script&gt;x&lt;/script&gt;"));
    assert_eq!(page.matches("</style>").count(), 1);
    assert_eq!(page.matches("<script").count(), 1, "the button's script only");
    assert_eq!(page.matches("</textarea>").count(), 1, "the report cannot close its textarea");
    // Where: this file, the failing line marked.
    let line = include_str!("debug_page.rs").lines().position(|l| l.contains("// FAILING LINE")).unwrap() + 1;
    assert!(page.contains(&format!("debug_page.rs:{line}")), "{page}");
    assert!(page.contains("aria-current=\"true\"><span class=\"no\">"));
    assert!(page.contains("FAILING LINE"));
    // The request: the route, query values and secrets hidden.
    assert!(page.contains("/posts/{id}/fail"));
    assert!(page.contains("http://localhost:8000/posts/7/fail?token=…&amp;page=…"));
    for secret in ["query-secret", "cookie-secret", "bearer-secret", "key-secret"] {
        assert!(!page.contains(secret), "{secret} shown");
    }
}

#[tokio::test]
async fn a_fetch_gets_json_details() {
    let app = app(true, "local").await;
    let response = from(&app, LOCAL, fetch("/posts/7/fail")).await;
    response.assert_status(StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(response.headers["cache-control"], "no-store");
    assert_eq!(response.headers["content-type"], "application/json");
    let body: Value = serde_json::from_slice(&response.body).unwrap();
    assert_eq!(body["message"], "Server error.");
    assert_eq!(body["code"], "internal_error");
    assert_eq!(body["debug"]["type"], "debug_page::StoreDown");
    assert_eq!(body["debug"]["message"], "the receipt store is down");
    assert_eq!(body["debug"]["panic"], false);
    assert_eq!(body["debug"]["causes"], json!(["connection refused </style><script>x</script>"]));
    assert!(body["debug"]["location"].as_str().unwrap().contains("debug_page.rs:"), "{body}");
}

#[tokio::test]
async fn a_panic_after_a_yield_names_its_line() {
    let app = app(true, "local").await;
    let body: Value = serde_json::from_slice(&from(&app, LOCAL, fetch("/panic")).await.body).unwrap();
    assert_eq!(body["debug"]["panic"], true);
    assert_eq!(body["debug"]["type"], "panic");
    assert_eq!(body["debug"]["message"], "boom after a yield");
    let line =
        include_str!("debug_page.rs").lines().position(|l| l.contains("panic!(\"boom after a yield\")")).unwrap() + 1;
    assert!(body["debug"]["location"].as_str().unwrap().ends_with(&format!("debug_page.rs:{line}")), "{body}");
}

#[tokio::test]
async fn messages_are_escaped_on_the_page() {
    let app = app(true, "local").await;
    let page = text(&from(&app, LOCAL, navigate("/quoted")).await);
    assert!(page.contains("quoted &quot;&lt;b&gt;&quot; &amp; &#39;x&#39;"), "{page}");
    assert!(page.contains("<h1>rustcms::AppError::Internal</h1>"));
}

#[tokio::test]
async fn head_gets_no_body() {
    let app = app(true, "local").await;
    let mut request = navigate("/posts/1/fail");
    *request.method_mut() = Method::HEAD;
    let response = from(&app, LOCAL, request).await;
    response.assert_status(StatusCode::INTERNAL_SERVER_ERROR);
    assert!(response.body.is_empty());
}

#[tokio::test]
async fn other_errors_are_unchanged() {
    let app = app(true, "local").await;
    let response = from(&app, LOCAL, navigate("/missing")).await;
    response.assert_status(StatusCode::NOT_FOUND).assert_json("/code", json!("not_found"));
}

#[tokio::test]
async fn off_everywhere_else() {
    // Debug in production or testing, no debug, or a client that is not loopback
    // (or unknown): today's answer, byte for byte, and no debug headers.
    for (debug, env, peer) in [
        (true, "production", Some(LOCAL)),
        (true, "testing", Some(LOCAL)),
        (false, "local", Some(LOCAL)),
        (true, "local", Some("192.168.1.20:50000")),
        (true, "local", None),
    ] {
        let app = app(debug, env).await;
        for request in [navigate("/posts/1/fail"), fetch("/posts/1/fail"), fetch("/panic")] {
            let (status, headers, body) = match peer {
                Some(peer) => {
                    let response = from(&app, peer, request).await;
                    (response.status, response.headers, response.body)
                }
                // No socket peer known (the router used directly).
                None => {
                    let (parts, body) = app.router().oneshot(request).await.unwrap().into_parts();
                    (parts.status, parts.headers, axum::body::to_bytes(body, usize::MAX).await.unwrap())
                }
            };
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert!(!headers.contains_key("content-security-policy"));
            assert_eq!(body, PLAIN, "{debug} {env} {peer:?}");
        }
    }
}

#[tokio::test]
async fn a_forwarded_loopback_from_an_untrusted_peer_is_not_local() {
    let app = app(true, "local").await;
    let mut request = fetch("/posts/1/fail");
    request.headers_mut().insert("x-forwarded-for", "127.0.0.1".parse().unwrap());
    let response = from(&app, "203.0.113.9:4000", request).await;
    assert_eq!(text(&response), PLAIN);
}

#[tokio::test]
async fn a_function_path_is_found_by_the_backtrace() {
    // `map_err(AppError::internal)` records the standard library's line; the
    // backtrace finds the application's, when the build has line tables
    // (otherwise no location, never the standard library's).
    let app = app(true, "local").await;
    let body: Value = serde_json::from_slice(&from(&app, LOCAL, fetch("/function-path")).await.body).unwrap();
    assert_eq!(body["debug"]["type"], "core::num::error::ParseIntError");
    let line = include_str!("debug_page.rs").lines().position(|l| l.contains("// FUNCTION PATH")).unwrap() + 1;
    match body["debug"]["location"].as_str() {
        Some(location) => assert!(location.ends_with(&format!("debug_page.rs:{line}")), "{body}"),
        // `EXPECT_FRAME=1` with line tables (`CARGO_PROFILE_TEST_DEBUG=line-tables-only`) requires the frame.
        None => assert!(body["debug"]["location"].is_null() && std::env::var_os("EXPECT_FRAME").is_none(), "{body}"),
    }
}

/// A database error through `?`. With `DEBUG_PAGE_SHOT=<file>`, the page is
/// also written there: the guide's screenshot (`basics/debug-page.webp`) is
/// captured from it.
#[tokio::test]
async fn a_database_error_through_the_question_mark() {
    let app = app(true, "local").await;
    let response = from(&app, LOCAL, navigate("/posts/42")).await;
    let page = text(&response);
    assert!(page.contains("<h1>sea_orm::error::DbErr</h1>"), "{page}");
    assert!(page.contains("no such table: posts"));
    if let Some(file) = std::env::var_os("DEBUG_PAGE_SHOT") {
        std::fs::write(file, &page).unwrap();
    }
}

#[tokio::test]
async fn a_tunnel_or_a_rebound_name_gets_the_usual_answer() {
    let app = app(true, "local").await;
    // ngrok, cloudflared…: the peer is 127.0.0.1 but the request comes from elsewhere.
    for header in
        ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "x-forwarded-host", "x-forwarded-port", "via"]
    {
        let mut request = fetch("/posts/1/fail");
        request.headers_mut().insert(header, "203.0.113.9".parse().unwrap());
        assert_eq!(text(&from(&app, LOCAL, request).await), PLAIN, "{header}");
    }
    // DNS rebinding: a page of another site whose name now points at 127.0.0.1.
    for host in ["attacker.example", "attacker.example:8000", "127.0.0.1.attacker.example"] {
        let mut request = fetch("/posts/1/fail");
        request.headers_mut().insert("host", host.parse().unwrap());
        assert_eq!(text(&from(&app, LOCAL, request).await), PLAIN, "{host}");
    }
    let mut request = fetch("/posts/1/fail");
    request.headers_mut().remove("host");
    assert_eq!(text(&from(&app, LOCAL, request).await), PLAIN, "no host");
    // Local names, IPv6 loopback, and `app.url`'s host are local.
    for (peer, host) in
        [(LOCAL, "localhost:8000"), (LOCAL, "blog.localhost"), ("[::1]:50000", "[::1]:8000"), (LOCAL, "localhost")]
    {
        let mut request = fetch("/posts/1/fail");
        request.headers_mut().insert("host", host.parse().unwrap());
        let body: Value = serde_json::from_slice(&from(&app, peer, request).await.body).unwrap();
        assert!(body.get("debug").is_some(), "{peer} {host}");
    }
}

#[tokio::test]
async fn even_a_trusted_local_proxy_gets_the_usual_answer() {
    // A proxy on this machine may forward anyone: any proxy header refuses the
    // page, whatever `http.trusted_proxies` says (including an IPv4-mapped peer).
    let db = TestDb::sqlite().await;
    let config = test_config(db.url())
        .with("app.debug", true)
        .unwrap()
        .with("app.env", "local")
        .unwrap()
        .with("http.trusted_proxies", vec!["127.0.0.1/32", "::1/128"])
        .unwrap();
    let app = TestApp::with_config(build, config, db).await;
    for peer in [LOCAL, "[::ffff:127.0.0.1]:50000", "[::1]:50000"] {
        for forwarded in ["127.0.0.1", "198.51.100.7", "not an address"] {
            let mut request = fetch("/posts/1/fail");
            request.headers_mut().insert("x-forwarded-for", forwarded.parse().unwrap());
            assert_eq!(text(&from(&app, peer, request).await), PLAIN, "{peer} {forwarded}");
        }
    }
}

fn panics() -> Router<AppState> {
    Router::new()
        .route(
            "/same-message",
            get(|| async {
                // A panic caught inside the handler, then one with the same message.
                let _ = std::panic::catch_unwind(|| panic!("twice"));
                twice()
            }),
        )
        .route(
            "/from-a-task",
            get(|| async {
                // A panic caught here, then a task's panic (same message) resumed:
                // the hook never ran for it in this request.
                let _ = std::panic::catch_unwind(|| panic!("task"));
                let failed = tokio::task::spawn_blocking(|| panic!("task")).await.unwrap_err();
                std::panic::resume_unwind(failed.into_panic())
            }),
        )
        .route(
            "/caught-then-other",
            get(|| async {
                // A panic caught inside the handler, then another one.
                let _ = std::panic::catch_unwind(|| panic!("first"));
                second()
            }),
        )
        .route(
            "/many",
            get(|| async {
                // More panics than are kept: the last may not be the one kept.
                let _ = std::panic::catch_unwind(|| panic!("many"));
                for _ in 0..8 {
                    let _ = std::panic::catch_unwind(|| panic!("other"));
                }
                many()
            }),
        )
        .route(
            "/resumed",
            get(|| async {
                // A caught, B (same message) caught, A resumed: ambiguous.
                let a = std::panic::catch_unwind(|| panic!("same")).unwrap_err();
                let _b = std::panic::catch_unwind(|| panic!("same"));
                std::panic::resume_unwind(a)
            }),
        )
        .route("/not-a-string", get(|| async { not_a_string() }))
}

fn twice() -> &'static str {
    panic!("twice")
}

fn many() -> &'static str {
    panic!("many")
}

fn second() -> &'static str {
    panic!("second") // SECOND PANIC
}

fn not_a_string() -> &'static str {
    std::panic::panic_any(7_u8) // NOT A STRING
}

fn line_of(marker: &str) -> usize {
    include_str!("debug_page.rs").lines().position(|l| l.contains(marker) && !l.contains("line_of")).unwrap() + 1
}

async fn nested_app() -> TestApp {
    let db = TestDb::sqlite().await;
    let config = test_config(db.url()).with("app.debug", true).unwrap().with("app.env", "local").unwrap();
    TestApp::with_config(
        |config| {
            let mut app = build(config);
            app.routes(|r| r.nest("/nested", panics()));
            app
        },
        config,
        db,
    )
    .await
}

#[tokio::test]
async fn each_panic_is_its_own_in_nested_routers() {
    let app = nested_app().await;
    let body: Value =
        serde_json::from_slice(&from(&app, LOCAL, fetch("/nested/caught-then-other")).await.body).unwrap();
    assert_eq!(body["debug"]["message"], "second");
    let location = body["debug"]["location"].as_str().unwrap_or_default().to_owned();
    assert!(location.ends_with(&format!(":{}", line_of("// SECOND PANIC"))), "{body}");

    // Two panics with the panic's message: which one is unknown, so no location.
    for path in ["/nested/same-message", "/nested/resumed", "/nested/many", "/nested/from-a-task"] {
        let body: Value = serde_json::from_slice(&from(&app, LOCAL, fetch(path)).await.body).unwrap();
        assert_eq!(body["debug"]["panic"], true, "{path}");
        assert!(body["debug"]["location"].is_null(), "{path}: {body}");
    }

    let body: Value = serde_json::from_slice(&from(&app, LOCAL, fetch("/nested/not-a-string")).await.body).unwrap();
    assert_eq!(body["debug"]["message"], "(a panic without a message)");
    let location = body["debug"]["location"].as_str().unwrap_or_default().to_owned();
    assert!(location.ends_with(&format!(":{}", line_of("// NOT A STRING"))), "{body}");

    // The route survives the unwinding.
    let page = text(&from(&app, LOCAL, navigate("/nested/not-a-string")).await);
    assert!(page.contains("<dd>/nested/not-a-string</dd>"), "{page}");
}

#[tokio::test]
async fn the_page_copies_the_error_as_markdown() {
    let app = app(true, "local").await;
    let page = text(&from(&app, LOCAL, navigate("/posts/7/fail?token=query-secret")).await);
    assert!(page.contains(">Copy as Markdown</button>"));
    let start = page.find("<textarea id=\"report\"").unwrap();
    let report = &page[start..page[start..].find("</textarea>").unwrap() + start];
    assert!(report.contains("# debug_page::StoreDown"), "{report}");
    assert!(report.contains("the receipt store is down"));
    assert!(report.contains("## Caused by"));
    // Escaped in the page; a copy gives the original text.
    assert!(report.contains("1. connection refused &lt;/style&gt;&lt;script&gt;x&lt;/script&gt;"), "{report}");
    assert!(report.contains("- Route: `/posts/{id}/fail`"));
    assert!(report.contains("token=…") && !report.contains("query-secret"));
    for secret in ["cookie-secret", "bearer-secret", "key-secret"] {
        assert!(!report.contains(secret), "{secret}");
    }
    let line = include_str!("debug_page.rs").lines().position(|l| l.contains("// FAILING LINE")).unwrap() + 1;
    assert!(report.contains(&format!("&gt;{line:>5} | ")), "the failing line is marked: {report}");
}
