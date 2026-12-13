//! Serves the admin SPA (`admin-ui/`, built into `assets/`) under the admin path.
//!
//! Assets are embedded in release builds and read from disk in debug builds
//! (`rust-embed`), so using the framework never needs Node. `index.html` gets
//! the runtime configuration as a `<meta>` tag (no inline script: the CSP
//! allows only `'self'`) and a `<base>` so deep links load the same assets.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use rust_embed::RustEmbed;
use rustcms_core::{AppError, AppState};

use crate::custom::AdminBranding;
use crate::custom::branding::Resolved;

#[derive(RustEmbed)]
#[folder = "assets/"]
struct Assets;

/// Marker in `admin-ui/index.html` replaced by the runtime configuration.
const CONFIG_MARKER: &str = "<!-- rustcms:config -->";

/// Content Security Policy of the panel, before its WebSocket sources (see
/// [`content_security_policy`]). It is never loosened (ADR 0019).
pub const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; script-src 'self'; style-src 'self'; \
     img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; \
     form-action 'self'; frame-ancestors 'none'";

const PLACEHOLDER: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Admin</title>\
     </head><body><h1>Admin assets are not built</h1><p>Run <code>just admin-build</code> \
     (Node 20+) to build <code>crates/rustcms-admin/assets</code>.</p></body></html>";

/// The panel's policy: [`CONTENT_SECURITY_POLICY`] with `connect-src` also
/// naming the WebSocket form of each of the panel's origins (`ws://` for
/// `http://`, `wss://` for `https://`), for browsers whose `'self'` does not
/// cover sockets. Nothing else is added.
pub fn content_security_policy(origins: &[String]) -> String {
    let sockets: Vec<String> = origins
        .iter()
        .filter_map(|o| {
            o.strip_prefix("https://")
                .map(|h| format!("wss://{h}"))
                .or_else(|| o.strip_prefix("http://").map(|h| format!("ws://{h}")))
        })
        // Header-safe hosts only (origins are normalized already).
        .filter(|s| s.bytes().all(|b| b.is_ascii_alphanumeric() || b".-:/[]".contains(&b)))
        .collect();
    if sockets.is_empty() {
        return CONTENT_SECURITY_POLICY.to_owned();
    }
    CONTENT_SECURITY_POLICY.replacen("connect-src 'self'", &format!("connect-src 'self' {}", sockets.join(" ")), 1)
}

/// Panel pages and assets as `(method, path)` (for `route:list`).
pub fn routes(admin_path: &str) -> Vec<(Method, String)> {
    let base = admin_path.trim_end_matches('/');
    vec![(Method::GET, base.to_owned()), (Method::GET, format!("{base}/")), (Method::GET, format!("{base}/{{*rest}}"))]
}

/// An asset the panel serves for the application: an extension script
/// (registering widgets, pages, cells) or a stylesheet, under a
/// content-hashed file name (immutable). The theme's own files are served
/// under `assets/brand/` (see [`crate::custom::AdminBranding`]).
#[derive(Debug, Clone)]
pub struct Extension {
    pub(crate) file: String,
    pub(crate) style: bool,
    pub(crate) content_type: &'static str,
    pub(crate) body: std::borrow::Cow<'static, [u8]>,
    /// A v2 script's requirements (checked before it runs).
    pub(crate) requires: Option<Requires>,
}

/// What a v2 extension script needs from the panel (ADR 0032), checked
/// before the script runs: `react` and `react_query` as `"major.minor"`
/// (the panel must have the same major and at least that minor), `ui` the
/// panel level it needs (the panel must have at least that one: 2 adds
/// `props.resources`, `props.toast` and more UI components; 3 adds
/// `registerEntry` and the `Infolist` component; 4 adds
/// `registerRichTextNode`). An SDK of level N registers only for scripts
/// declaring at least N. The host API version is 2.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Requires {
    /// React, `"19.3"`.
    pub react: &'static str,
    /// React Query, `"5.104"`.
    pub react_query: &'static str,
    /// The panel level, `1` to `4` (`rustcms make:page --react` writes the latest).
    pub ui: u32,
}

impl Extension {
    /// `name` (`[a-z0-9-]`, 1–64): a script, or a stylesheet with `style`.
    pub(crate) fn new(name: &str, body: &'static str, style: bool) -> Self {
        let (extension, content_type) =
            if style { ("css", "text/css; charset=utf-8") } else { ("js", "text/javascript; charset=utf-8") };
        let mut asset = Self::bytes(name, body.as_bytes().to_vec().into(), extension, content_type);
        asset.style = style;
        asset
    }

    fn bytes(name: &str, body: std::borrow::Cow<'static, [u8]>, extension: &str, content_type: &'static str) -> Self {
        assert!(
            (1..=64).contains(&name.len())
                && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
            "invalid extension name `{name}`"
        );
        use sha2::Digest;
        let hash = hex::encode(sha2::Sha256::digest(&body));
        Self { file: format!("{name}.{}.{extension}", &hash[..8]), style: false, content_type, body, requires: None }
    }

    pub(crate) fn is_script(&self) -> bool {
        self.content_type.starts_with("text/javascript")
    }
}

/// Languages of the interface: the default and those users may choose.
#[derive(Debug, Clone)]
pub(crate) struct Locales {
    pub(crate) default: String,
    pub(crate) all: Vec<String>,
    /// The sign-in page offers "Forgot password?" (`[auth] password_reset`).
    pub(crate) password_reset: bool,
    /// The sign-in page offers "Remember me" (`[auth] remember_days` > 0).
    pub(crate) remember: bool,
    /// How dates are shown without a pattern of their own (`AdminProvider::date_format`).
    pub(crate) date_format: Option<String>,
    /// How date-times are shown without a pattern of their own (`AdminProvider::datetime_format`).
    pub(crate) datetime_format: Option<String>,
    /// The panel's time zone, an IANA name (`AdminProvider::timezone`).
    pub(crate) time_zone: Option<String>,
}

/// What every page response needs.
struct Pages {
    base: String,
    extensions: Arc<Vec<Extension>>,
    locales: Locales,
    extension_timeout: std::time::Duration,
    branding: Arc<AdminBranding>,
    /// Rendered once, at the first page, when the branding is static.
    fixed: Option<std::sync::OnceLock<Arc<str>>>,
    csp: HeaderValue,
}

impl Pages {
    fn render(&self, app: &AppState, look: &Resolved) -> String {
        render_index(
            Assets::get("index.html").map(|f| f.data),
            &self.base,
            &self.extensions,
            &self.locales,
            look,
            self.extension_timeout,
            socket_max_bytes(app),
        )
    }

    async fn index(&self, app: &AppState) -> Arc<str> {
        match &self.fixed {
            Some(index) => index.get_or_init(|| self.render(app, &self.branding.fixed()).into()).clone(),
            None => self.render(app, &*self.branding.current(app).await).into(),
        }
    }
}

/// `[realtime] max_message_bytes` as the auth provider applied it (the
/// browser sends nothing larger on a socket).
fn socket_max_bytes(app: &AppState) -> Option<usize> {
    app.service::<rustcms_auth::realtime::Realtime>().map(|r| r.max_message_bytes())
}

pub(crate) fn router(
    router: Router<AppState>,
    admin_path: &str,
    extensions: Arc<Vec<Extension>>,
    locales: &Locales,
    branding: Arc<AdminBranding>,
    csp: &str,
    extension_timeout: std::time::Duration,
) -> Router<AppState> {
    let csp = HeaderValue::from_str(csp).expect("a header-safe policy");
    // `admin_path` is normalized by the auth config (`/admin`, never `/`).
    let base = admin_path.trim_end_matches('/').to_owned();
    let fixed = (!branding.is_runtime()).then(std::sync::OnceLock::new);
    let pages = Arc::new(Pages {
        base: base.clone(),
        extensions,
        locales: locales.clone(),
        extension_timeout,
        branding,
        fixed,
        csp,
    });
    let (root, slash) = (pages.clone(), pages.clone());
    router
        .route(
            &format!("{base}/{{*rest}}"),
            any(
                move |State(app): State<AppState>,
                      method: Method,
                      Path(rest): Path<String>,
                      RawQuery(query): RawQuery| { page(app, method, rest, query, pages) },
            ),
        )
        .route(&format!("{base}/"), any(move |State(app): State<AppState>, method: Method| shell(app, method, slash)))
        .route(&base, any(move |State(app): State<AppState>, method: Method| shell(app, method, root)))
}

async fn page(app: AppState, method: Method, rest: String, query: Option<String>, pages: Arc<Pages>) -> Response {
    // The admin API has its own JSON 404 (registered by the auth provider); this
    // guards the boundary should routes ever change.
    if rest == "api" || rest.starts_with("api/") {
        return AppError::NotFound.into_response();
    }
    let csp = &pages.csp;
    let readable = matches!(method, Method::GET | Method::HEAD);
    if let Some(kind) = rest.strip_prefix("assets/brand/") {
        if !readable {
            return brand_error(AppError::MethodNotAllowed, csp);
        }
        return brand_asset(&*pages.branding.current(&app).await, kind, query.as_deref(), csp);
    }
    if !readable {
        return AppError::MethodNotAllowed.into_response();
    }
    if let Some(file) = rest.strip_prefix("assets/ext/") {
        return match pages.extensions.iter().find(|e| e.file == file) {
            Some(extension) => extension_asset(extension, csp),
            None => AppError::NotFound.into_response(),
        };
    }
    match rest.strip_prefix("assets/") {
        Some(path) => asset(path, csp),
        // Pages whose URL carries a token (in the fragment): no `Referer` at all.
        None if matches!(rest.as_str(), "reset-password" | "invitation") => {
            let mut response = html(&pages.index(&app).await, csp);
            response.headers_mut().insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
            response
        }
        None => html(&pages.index(&app).await, csp),
    }
}

async fn shell(app: AppState, method: Method, pages: Arc<Pages>) -> Response {
    if matches!(method, Method::GET | Method::HEAD) {
        html(&pages.index(&app).await, &pages.csp)
    } else {
        AppError::MethodNotAllowed.into_response()
    }
}

/// An error of the brand route, with the headers of its files.
fn brand_error(error: AppError, csp: &HeaderValue) -> Response {
    let mut response = error.into_response();
    let headers = response.headers_mut();
    headers.extend(security_headers(csp));
    headers.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
    response
}

/// The current file of `kind`, whatever version `?v=` names: HTML from another
/// instance or before a change still gets an image, cached only when current.
fn brand_asset(look: &Resolved, kind: &str, query: Option<&str>, csp: &HeaderValue) -> Response {
    let Some(asset) = look.asset(kind) else {
        return brand_error(AppError::NotFound, csp);
    };
    let current = query.and_then(|q| q.strip_prefix("v=")).is_some_and(|v| v == asset.hash);
    let mut headers = security_headers(csp);
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(asset.mime));
    headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    headers.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if current { "public, max-age=31536000, immutable" } else { "no-cache" }),
    );
    (StatusCode::OK, headers, Body::from(asset.bytes.clone())).into_response()
}

fn asset(path: &str, csp: &HeaderValue) -> Response {
    let Some(file) = Assets::get(&format!("assets/{path}")) else {
        return AppError::NotFound.into_response();
    };
    let mut headers = security_headers(csp);
    let mime = file.metadata.mimetype();
    let mime = HeaderValue::from_str(mime).unwrap_or(HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CONTENT_TYPE, mime);
    // Built file names carry a content hash.
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    (StatusCode::OK, headers, Body::from(file.data.into_owned())).into_response()
}

fn extension_asset(extension: &Extension, csp: &HeaderValue) -> Response {
    let mut headers = security_headers(csp);
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(extension.content_type));
    // The file name carries the content hash.
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    (StatusCode::OK, headers, Body::from(extension.body.clone().into_owned())).into_response()
}

fn html(body: &str, csp: &HeaderValue) -> Response {
    let mut headers = security_headers(csp);
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (StatusCode::OK, headers, body.to_owned()).into_response()
}

fn security_headers(csp: &HeaderValue) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_SECURITY_POLICY, csp.clone());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    headers
}

/// `index.html` with the runtime configuration (before any relative asset
/// reference), or a placeholder when the SPA is not built.
fn render_index(
    template: Option<std::borrow::Cow<'static, [u8]>>,
    base: &str,
    extensions: &[Extension],
    locales: &Locales,
    look: &Resolved,
    extension_timeout: std::time::Duration,
    socket_max_bytes: Option<usize>,
) -> String {
    let Some(template) = template else {
        return PLACEHOLDER.to_owned();
    };
    let template = String::from_utf8_lossy(&template).into_owned();
    let scripts: Vec<String> =
        extensions.iter().filter(|e| e.is_script()).map(|e| format!("assets/ext/{}", e.file)).collect();
    // The theme's stylesheet first, so extension styles may refine it.
    let styles: Vec<String> = look
        .path("theme.css")
        .into_iter()
        .chain(extensions.iter().filter(|e| e.style).map(|e| format!("assets/ext/{}", e.file)))
        .collect();
    // Before sign-in the panel picks among these from the browser's languages.
    let mut config = serde_json::json!({ "basePath": base, "locale": locales.default, "locales": locales.all });
    if locales.password_reset || locales.remember {
        config["signIn"] = serde_json::json!({ "passwordReset": locales.password_reset, "remember": locales.remember });
    }
    if !scripts.is_empty() || !styles.is_empty() {
        // v2 scripts: what each needs, checked before it is inserted.
        let v2: serde_json::Map<String, serde_json::Value> = extensions
            .iter()
            .filter(|e| e.is_script())
            .filter_map(|e| {
                let r = e.requires?;
                Some((
                    format!("assets/ext/{}", e.file),
                    serde_json::json!({ "api": 2, "react": r.react, "reactQuery": r.react_query, "ui": r.ui }),
                ))
            })
            .collect();
        let timeout = u64::try_from(extension_timeout.as_millis()).unwrap_or(u64::MAX);
        config["extensions"] =
            serde_json::json!({ "scripts": scripts, "styles": styles, "v2": v2, "timeoutMs": timeout });
    }
    let mut theme = serde_json::json!({ "colorScheme": look.scheme });
    for (key, kind) in [("logo", "logo"), ("logoDark", "logo-dark"), ("favicon", "favicon")] {
        if let Some(path) = look.path(kind) {
            theme[key] = serde_json::json!(path);
        }
    }
    if let Some(pattern) = &locales.date_format {
        config["dateFormat"] = serde_json::json!(pattern);
    }
    if let Some(pattern) = &locales.datetime_format {
        config["dateTimeFormat"] = serde_json::json!(pattern);
    }
    if let Some(zone) = &locales.time_zone {
        config["timeZone"] = serde_json::json!(zone);
    }
    config["brand"] = serde_json::json!(look.brand);
    config["theme"] = theme;
    if let Some(bytes) = socket_max_bytes {
        config["realtime"] = serde_json::json!({ "maxMessageBytes": bytes });
    }
    let config = config.to_string();
    // Without a favicon of its own, an empty one: browsers would ask for
    // `/favicon.ico` on every page and log its 404 (`data:` is in `img-src`).
    let icon = if look.favicon.is_none() { "<link rel=\"icon\" href=\"data:,\">" } else { "" };
    let tags = format!(
        "<base href=\"{}/\"><meta name=\"rustcms-admin\" content=\"{}\">{icon}",
        escape_attr(base),
        escape_attr(&config)
    );
    template.replacen(CONFIG_MARKER, &tags, 1)
}

fn escape_attr(value: &str) -> String {
    value.replace('&', "&amp;").replace('"', "&quot;").replace('\'', "&#39;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEN: std::time::Duration = std::time::Duration::from_secs(10);

    fn look() -> Resolved {
        Resolved::new("rustcms", &crate::custom::Theme::default(), None)
    }

    fn en() -> Locales {
        Locales {
            default: "en".into(),
            all: vec!["en".into(), "vi".into()],
            password_reset: false,
            remember: false,
            date_format: None,
            datetime_format: None,
            time_zone: None,
        }
    }

    #[test]
    fn the_policy_adds_only_the_panels_socket_origins() {
        let origins = ["https://cms.example.com".to_owned(), "http://localhost:8000".to_owned()];
        let policy = content_security_policy(&origins);
        assert_eq!(
            policy,
            CONTENT_SECURITY_POLICY
                .replace("connect-src 'self'", "connect-src 'self' wss://cms.example.com ws://localhost:8000")
        );
        assert!(!policy.contains("unsafe"));
        assert_eq!(content_security_policy(&[]), CONTENT_SECURITY_POLICY);
        // Never anything that could end the directive.
        assert_eq!(content_security_policy(&["https://a.test; script-src *".to_owned()]), CONTENT_SECURITY_POLICY);
    }

    #[test]
    fn index_gets_base_and_escaped_config() {
        let template = b"<head><!-- rustcms:config --><script src=\"./assets/a.js\"></script></head>";
        let html = render_index(Some(template.as_slice().into()), "/back-office", &[], &en(), &look(), TEN, None);
        assert_eq!(
            html,
            "<head><base href=\"/back-office/\"><meta name=\"rustcms-admin\" \
             content=\"{&quot;basePath&quot;:&quot;/back-office&quot;,&quot;brand&quot;:&quot;rustcms&quot;,&quot;locale&quot;:&quot;en&quot;,&quot;locales&quot;:[&quot;en&quot;,&quot;vi&quot;],&quot;theme&quot;:{&quot;colorScheme&quot;:&quot;system&quot;}}\"><link rel=\"icon\" href=\"data:,\"><script src=\"./assets/a.js\"></script></head>"
        );
        assert!(render_index(None, "/admin", &[], &en(), &look(), TEN, None).contains("not built"));
        let ext = [Extension::new("acme", "x", false), Extension::new("acme", "y", true)];
        let html = render_index(Some(template.as_slice().into()), "/admin", &ext, &en(), &look(), TEN, None);
        assert!(html.contains("&quot;scripts&quot;:[&quot;assets/ext/acme.2d711642.js&quot;]"), "{html}");
        assert_eq!(escape_attr("\"'<&>"), "&quot;&#39;&lt;&amp;&gt;");
    }

    #[test]
    fn index_carries_the_socket_message_limit() {
        let template = b"<head><!-- rustcms:config --></head>";
        let html = render_index(Some(template.as_slice().into()), "/admin", &[], &en(), &look(), TEN, Some(4096));
        assert!(html.contains("&quot;realtime&quot;:{&quot;maxMessageBytes&quot;:4096}"), "{html}");
        // Without the auth provider's realtime state: nothing (the panel keeps its default).
        let html = render_index(Some(template.as_slice().into()), "/admin", &[], &en(), &look(), TEN, None);
        assert!(!html.contains("realtime"), "{html}");
    }

    #[test]
    fn index_carries_the_date_formats_and_zone_declared() {
        let template = b"<head><!-- rustcms:config --></head>";
        let html = render_index(Some(template.as_slice().into()), "/admin", &[], &en(), &look(), TEN, None);
        assert!(!html.contains("ateFormat"), "{html}");
        assert!(!html.contains("timeZone"), "{html}");
        let locales = Locales {
            date_format: Some("dd/MM/yyyy".into()),
            datetime_format: Some("HH:mm 'on' dd/MM/yyyy".into()),
            time_zone: Some("Asia/Ho_Chi_Minh".into()),
            ..en()
        };
        let html = render_index(Some(template.as_slice().into()), "/admin", &[], &locales, &look(), TEN, None);
        assert!(html.contains("&quot;dateFormat&quot;:&quot;dd/MM/yyyy&quot;"), "{html}");
        assert!(html.contains("&quot;dateTimeFormat&quot;:&quot;HH:mm &#39;on&#39; dd/MM/yyyy&quot;"), "{html}");
        assert!(html.contains("&quot;timeZone&quot;:&quot;Asia/Ho_Chi_Minh&quot;"), "{html}");
    }
}
