# Debug error page (from Laravel for Rust)

Status: draft for review, 2026-12-03. Target: 0.17.0.

## Goal

When a developer runs an app locally with `APP_DEBUG=true`, a 500 should say what failed and
where, without opening the logs:

- a browser request gets an HTML page (as Laravel for Rust's): error type, message, the
  location (`src/http/posts.rs:42`), the source lines around it with the line marked, the
  causes, the request (method, URL, headers without secrets, matched route);
- a JSON request (the admin SPA, API clients) gets the usual body plus a `debug` object with
  the same facts, and the panel shows them in its error notification.

Outside debug nothing changes: "Server error." and the details only in the log.

## Source studied

`laravel/rust-framework` at 8e5cd9b (MIT): `crates/core/src/error.rs` (`#[track_caller]` on
every constructor and on `From`, so `?` records its own line; an unresolved backtrace kept only
when debug is on), `crates/core/src/errors/panic.rs` (panic hook stores the panic's location
and backtrace in a thread-local that the catcher reads), `crates/http/src/errors/page.rs` (the
page: first backtrace frame in the application's own files, else the caller location; source
excerpt of 17 lines; causes; headers without `cookie`/`authorization`/`proxy-authorization`;
route). Their page uses Laravel Classic's compiled Tailwind (37 KB) and Shiki (230 KB of JS).

Measured here: `#[track_caller]` gives the `?` line for `From` and the call line for
`AppError::internal(e)` in a closure, but `map_err(AppError::internal)` (a function path, most of
our 180 calls) reports `core/src/ops/function.rs`. So a location alone is not enough: we also
need the backtrace.

## Design

### When it is on

`debug_errors = app.debug && app.env == Local`. Not in `testing` (tests build a Local config
when they want it) and never in `production`: with `APP_DEBUG=true` and `APP_ENV=production`
`serve` logs a warning at boot and keeps it off (deny by default; a new `.env` has
`APP_DEBUG=true`, so a forgotten value in production must stay harmless).

### Capturing (rustcms-core `error`)

`AppError::Internal(String)` becomes `AppError::Internal(Internal)` (**breaking**, upgrade note):

```rust
pub struct Internal { message: String, type_name: &'static str, location: &'static Location<'static>,
                      causes: Vec<String>, trace: Option<Arc<backtrace::Backtrace>> }
```

- `Internal: Display` (the message), `From<String>`, `From<&str>`, `message()`, `location()`,
  `type_name()`, `causes()`. `AppError::Internal(_)` patterns keep working; only code that builds
  or destructures the variant changes (`AppError::Internal(msg.into())`, `.message()`).
- `AppError::internal(err)` and `From<DbErr>` are `#[track_caller]`; `internal` records
  `type_name::<E>()`. A new `AppError::internal_error(err: impl Error)` also records the
  `source()` chain (`From<DbErr>` uses it).
- The backtrace (`backtrace` crate, unresolved: cheap) is captured only when a process-wide
  `AtomicBool` is set, which `serve` sets when debug errors are on. Resolution happens only when
  the page is rendered.
- Panics: in debug mode a panic hook (installed once, chaining the previous one) keeps the
  panic's location, message and unresolved backtrace in a thread-local; `panic_response` (same
  thread as the poll) takes it. Outside debug, panics are handled as today (payload never sent).

### Rendering (rustcms-core `http::debug`)

`AppError::into_response` puts an `Arc<Report>` in the response's extensions for 500s
(extensions never reach the wire). A middleware, added by `router()` only when debug errors are
on, just inside the request id layer (outside the admin panel's own layers), replaces a 5xx
response that carries a `Report`:

- **HTML** when the request prefers `text/html` (navigation) and is not a fetch/XHR
  (`sec-fetch-mode: navigate` or `Accept` with `text/html` before JSON): a self-contained page,
  `Content-Security-Policy: default-src 'none'; style-src 'nonce-…'; img-src data:; base-uri
  'none'; form-action 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`. No script.
  Stricter than the panel's CSP, so the ADR 0019 rule ("never loosen the CSP") holds.
- **JSON** otherwise: the body (read with a 64 KB bound) gets `debug: { type, message,
  location, frame, causes }`. Headers kept (`x-request-id`, `Retry-After`, …).

The page (Laravel's layout, our own ~5 KB CSS instead of Tailwind, MIT notice kept for the
layout idea): status bar, `h1` type, location, message, `RUSTCMS x.y.z` badge, request bar
(status, method, URL), "Application frame" / "Caller location" / "Panic location" with 17
source lines and the line marked, "Caused by", then "Request" (headers without `cookie`,
`authorization`, `proxy-authorization`, `x-csrf-token`, `x-xsrf-token`, `set-cookie`), "Route"
(axum `MatchedPath`), request id. Light/dark by `prefers-color-scheme`. Rust lines get a small
server-side highlighter (comments, strings, keywords, macros, numbers, types), all text escaped
first. Everything inline, nothing loaded from outside.

Frame choice (Laravel's rule, adapted): resolve the trace, take the first frame whose file is
under the current directory and not in `target/`, not under `$CARGO_HOME`/rustlib, and not in
rustcms-core's `error.rs`/`http/debug.rs`; else the recorded location when it is not inside the
standard library; else "unknown". Source is read only from `.rs` files under the current
directory or `$CARGO_HOME/registry/src` (or the git checkouts), at most 1 MB. When the build has
no line tables (`CARGO_PROFILE_DEV_DEBUG=0`), the location still works for `?` and closures.

### Admin SPA

`ErrorBody.debug?` in `admin-ui/src/api/client.ts`; the error notification (and the full-page
error state) shows `type at location` and the message under the usual text when present, and
logs the object with `console.error`? No: E2E fails on console errors; show it only. i18n key for
the label ("Debug details"). No contract/vocabulary change (errors are not in the schema
contract); rebuild assets.

## What we do not take

Shiki (230 KB JS, needs a script and a looser CSP), Tailwind, Inertia error pages, per-status
error views (`errors/404.html`) and `errors.render/report` hooks: separate features, later if
asked.

## Security

- Off unless `debug && env == local`; warning when debug is set in production.
- Never: cookies, authorization, CSRF tokens, request bodies, query values? (the URL is shown as
  requested: a token in a query string would show; acceptable on a developer's machine, noted in
  the guide).
- All text escaped; page has its own strict CSP with a nonce and no script.
- Files read only under the two roots, `.rs`, size bound; paths shown relative.
- The JSON `debug` object is added only by the debug middleware, never by `AppError` itself, so
  a router built without it cannot leak.
- Production checklist (`security/production.md`) and the agent kit's `AGENTS.md` updated.

## Tests

- core unit: `Internal` records the caller line for `?` on `DbErr` and for `internal(e)` in a
  closure; type name; causes chain; no trace when the flag is off.
- core integration (`tests/debug_errors.rs`): handler returning `internal`, handler panicking,
  a 404 (unchanged); with debug+local: HTML page for `Accept: text/html` + navigate (type,
  location, marked line, CSP header with nonce, no-store, no cookie/authorization values even
  when sent), JSON `debug` for fetch, `x-request-id` kept; with debug+production and
  debug=false: byte-identical to today's bodies. Escaping: a message with `<script>`.
- highlighter unit tests (escaping inside strings/comments, multi-line block comments).
- admin: the notification shows the details (vitest), one E2E not needed (demo cannot 500 on
  purpose); assets rebuilt.

## Docs

- Guide `basics/errors.md`: new section "Debug page" (when on, what it shows, what it hides, the
  JSON `debug` object, line tables), screenshot from the demo (a demo route only in local:
  `/debug/fail`? — see open question).
- `getting-started/configuration.md`: `app.debug` now shows details locally.
- `security/production.md`: `APP_DEBUG=false` and why.
- `upgrade.md` 0.16 → 0.17: `AppError::Internal(String)` → `Internal`.
- CHANGELOG, `docs/core/architecture.md` (new module), ADR 0048 (debug details are shown
  locally: changes the "never show internals" rule), agent kit `AGENTS.md` rule.

## Open questions for review

1. `Internal` struct (breaking) vs keeping `Internal(String)` and carrying the details another way.
2. Gate: `env == local` only, or also require the client to be loopback?
3. Screenshot: add a local-only failing route to `examples/demo`, or render the page in a test
   and capture that HTML?
4. `backtrace` crate as a new dependency (mature, 0.3.x) vs parsing `std::backtrace` text.

## Decisions after Codex review (2026-12-03)

Codex (read-only plan review) raised 10 points; all taken:

1. `Cache-Control: no-store` on every debug response, HTML and JSON.
2. Redaction covers the whole report: `Internal::redact(f)` maps the message and every cause
   (settings hooks use it instead of rewriting the string).
3. Headers by **allowlist** (`accept`, `accept-language`, `content-type`, `content-length`, `host`,
   `origin`, `user-agent`, `sec-fetch-*`, `x-requested-with`, `x-request-id`); query **values**
   shown as `…` (keys kept); no `Referer`. The guide says messages, causes and source can still
   hold secrets.
4. Gate per router, decided when `http::router()` is built from the config: `debug && env ==
   local` **and** the resolved client (`ClientIp`, trusted proxies honoured) is loopback; no peer
   info means no page. Trace capture uses a process-wide flag turned on when such a router is
   built (cost only, never output). Remote debugging is not offered.
5. Panics: the hook (installed once when a debug router is built, chaining the previous hook)
   stores location, message and trace in a thread-local; `panic_response` takes it only when the
   message matches the payload, and clears it; missing capture degrades to "Panic" without a
   location. Hook tests run in a subprocess.
6. Coverage stated in the guide: `AppError::Internal` and caught panics only; 408, 503 from
   `/health`, hand-built responses and failures after a stream started are not diagnosed. The
   matched route is copied from inside the router (route layer) into the response extensions.
7. No body parsing: the JSON body is built from the `Report` (`message`, `code`, `debug`);
   `content-length`, `content-encoding`, `etag`, `last-modified` dropped, other headers kept;
   HEAD gets no body. The middleware sits inside the request timeout (between it and the panic
   catcher); file reads and symbol resolution run in `spawn_blocking`; a renderer failure keeps
   the original response.
8. CSP: `style-src 'sha256-…'` (hash of the constant stylesheet, no nonce), `default-src 'none'`,
   no script. ADR 0048 records this as a separate document, not a panel page. Escaping tests
   cover `</style>`, quotes, paths, causes, headers. SPA shows details as React text.
9. Source reads: canonical roots (current directory, the rustcms workspace at build time,
   `$CARGO_HOME/registry/src`, `$CARGO_HOME/git/checkouts`), canonical file under one of them,
   regular `.rs` file, read capped at 1 MB; anything else "Source unavailable". Causes capped at
   10, each at 2 000 chars; message at 4 000.
10. Tests extended (matrix local/testing/production × debug, loopback, Accept q-values incl.
    `text/html;q=0`, HEAD, panic after a yield); highlighting kept minimal (comments, strings,
    keywords, macros, numbers) with escape-after-tokenize tests.

Own review afterwards: a tunnel (ngrok, cloudflared) on the developer's
machine forwards the Internet from 127.0.0.1, and a DNS-rebinding page reaches
127.0.0.1 under its own name. The gate also requires a local `Host` (loopback
name or address, or `app.url`'s host) and no proxy header unless the peer is
a trusted proxy.

Codex verify of c3cf105 (11 findings, all fixed): IPv4-mapped peers and
trusted proxies (any proxy header now refuses the page); redaction before
truncation (bounds moved to the report); ambiguous hosts (duplicates, user
info, ports, authority mismatch); source opened by its resolved name with
`O_NOFOLLOW | O_NONBLOCK`, cwd a root only when a Cargo project; panics
captured in a request context made current by a layer inside the catcher
(no thread-wide "latest"), which also keeps the route across unwinding;
panic text bounded; the SPA keeps `debug` on unknown-outcome writes. Hook
tests stay in `debug_page.rs`, a test binary of its own (every test there
expects the hook), not a subprocess.

Open questions answered: `Internal(Internal)` (breaking, 0.17); loopback required; screenshot
from a page rendered by a test fixture (no failing demo route); `backtrace` crate.

## Owner's review (2026-12-03)

Asked for a "Copy as Markdown" button to send the error to an AI assistant:
on the page (one constant script allowed by its hash; the report escaped in a
`<textarea>`) and on the panel's error state (`debugMarkdown`). Approved the
look ("oke").

## Codex verify round 2 (d7843b5)

Five findings, all fixed: `Via` and every `X-Forwarded-*` refuse the page;
source opened through `cap-std` under its root (a directory swapped for a
link after resolving is not followed); a panic's location only when exactly
one panic of the request had its message (caught-then-resumed panics get
none); the panel's Copy works without a clipboard API (text shown to copy by
hand); the page's fallback shows the report when the clipboard is refused.

## Codex verify round 3 (e48c861)

Three findings, all fixed: the last component, not followed, must be the
very file opened (same device and inode), since cap-std may resolve a final
link itself; each root's directory is opened once, so a root swapped for a
link later changes nothing; a request with more panics than are kept gets no
location (the one dropped may have been the right one).

## Codex verify round 4 (55e18a0)

Two findings, both fixed: a root's directory is kept only if it is the one
its canonical path names after opening (same device and inode, not a link),
so a link swapped in while opening then put back is not used; a panic gets no
location when a panic with the same message happened outside any request
meanwhile (counted per message in 64 buckets), since a spawned task's panic
resumed with `resume_unwind` runs no hook.

## Codex verify round 5 (3d78bbd)

The first run stalled on a Codex reconnect (no findings, killed); a narrower
rerun found two, both fixed: a root is opened one component at a time from
`/`, each through its parent's handle and checked to be the directory its
name holds (a parent swapped for a link while opening, then restored, made
the old dev/ino check pass); a panic gets no location once any panic with its
message happened outside a request, even before this request (a `JoinError`
kept from earlier can be resumed). Fifth round: the review loop stops here;
CI on the draft PR is the next gate.

## Codex check of the round-5 fixes (1965ea4)

Run with the owner's approval after the loop's cap: the Unix component walk
and `Context::complete` are clean. One finding, fixed: on Windows a canonical
path starts with a drive or UNC prefix, so the walk opened no root; there
(no device and inode to compare) the root is opened directly, reads still
going through its handle.
