# ADR 0048: The local debug page

- Status: accepted (unreleased)
- Date: 2026-12-03
- Plan: `docs/core/plans/debug-error-page.md` (reviewed by Codex)

## Context

A 500 answered "Server error." everywhere; the developer had to find the log
line. Laravel for Rust (and Laravel) show a debug page when `APP_DEBUG` is on.
Until now `app.debug` was explicitly ignored by the framework ("error
responses never carry internal details"), and a new `.env` sets it to `true`,
so a forgotten value in production must stay harmless.

## Decision

1. **Gate.** The page exists only on a router built with `app.debug` and
   `app.env = local`, and only for a loopback client as resolved by
   `ClientIp` (trusted proxies honoured; no socket peer means no page) that
   names a local host (`localhost`, `*.localhost`, a loopback address, or
   `app.url`'s host: against DNS rebinding) and carries no proxy header
   unless its peer is a trusted proxy (a tunnel forwards the Internet from
   127.0.0.1). With
   `debug` in `production`, `serve` logs a warning and ignores it. Remote
   debugging is not offered.
2. **Capture.** `AppError::Internal` holds `InternalError` (message, type
   name, `#[track_caller]` location, causes, an unresolved backtrace while any
   debug router exists in the process). A panic hook (installed once,
   chaining) keeps the panic's location in a thread-local, used only when its
   message is the caught payload's.
3. **Rendering.** `AppError::into_response` puts a `Report` in the response's
   extensions (never on the wire); the debug middleware (inside the timeout,
   outside the panic catcher) renders it as HTML for a navigation or JSON with
   `debug` otherwise, `Cache-Control: no-store`. The JSON is built from the
   report, never by parsing a body.
4. **The page is its own document**, not a panel page: no script,
   `default-src 'none'; style-src 'sha256-…'` (the hash of its constant
   stylesheet). This is not an exception to ADR 0019: no panel or custom
   HTML policy is loosened, and every piece of text is escaped.
5. **What is shown.** Allowlisted headers, query values replaced by `…`, no
   body; source read only from regular `.rs` files under fixed canonical
   roots (current directory, rustcms's workspace, Cargo's registry and git
   checkouts), at most 1 MB; messages and causes bounded.
   `InternalError::redact` cleans the message and the causes (settings hooks
   use it).

## Consequences

- Breaking: code building or destructuring `AppError::Internal(String)`
  changes (upgrade note).
- Not covered: 408 timeouts, `/health`'s 503, hand-built responses, failures
  after a stream started.
- Messages, causes and source can quote data: documented as a tool for the
  developer's machine.
